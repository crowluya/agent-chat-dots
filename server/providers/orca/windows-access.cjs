// Node's POSIX mode/uid fields do not describe NTFS permissions. Read the
// owner and DACL on a locked handle, then release the security descriptor.
const koffi = require("koffi");
const kernel = koffi.load("kernel32.dll");
const security = koffi.load("advapi32.dll");
const createFile = kernel.func(
  "intptr_t __stdcall CreateFileW(const char16_t *, uint32_t, uint32_t, void *, uint32_t, uint32_t, intptr_t)",
);
const fileInfo = kernel.func(
  "int __stdcall GetFileInformationByHandle(intptr_t, _Out_ void *)",
);
const closeHandle = kernel.func("int __stdcall CloseHandle(intptr_t)");
const free = kernel.func("void * __stdcall LocalFree(void *)");
const tokenInfo = security.func(
  "int __stdcall GetTokenInformation(intptr_t, int, _Out_ void *, uint32_t, _Out_ uint32_t *)",
);
const getSecurity = security.func(
  "uint32_t __stdcall GetSecurityInfo(intptr_t, int, uint32_t, _Out_ void **, void *, _Out_ void **, void *, _Out_ void **)",
);
const getAce = security.func(
  "int __stdcall GetAce(void *, uint32_t, _Out_ void **)",
);
const lengthSid = security.func("uint32_t __stdcall GetLengthSid(void *)");

function sid(ptr) {
  return Buffer.from(koffi.view(ptr, lengthSid(ptr))).toString("hex");
}

function userSid() {
  const user = Buffer.alloc(256);
  // GetCurrentProcessToken pseudo-handle, TokenUser
  if (!tokenInfo(-4, 1, user, user.length, [0]))
    throw Error("Missing process SID");
  return sid(koffi.decode(user, "void *"));
}
const current = userSid();
const administrators = "01020000000000052000000020020000"; // S-1-5-32-544
const system = "010100000000000512000000"; // S-1-5-18

exports.isPrivate = (file, info) => {
  // READ_CONTROL | FILE_READ_ATTRIBUTES, share read/write but not delete, OPEN_EXISTING, open reparse point
  const handle = createFile(file, 0x20080, 3, null, 3, 0x200000, 0);
  if (Number(handle) === -1) return false;
  const descriptor = [null],
    owner = [null],
    acl = [null];
  try {
    // BY_HANDLE_FILE_INFORMATION. Match the exact open file, including the
    // high bits of its NTFS file index, and exclude reparse points.
    const data = Buffer.alloc(52);
    if (!fileInfo(handle, data) || data.readUInt32LE(0) & 0x400) return false;
    const volume = BigInt(data.readUInt32LE(28));
    const index =
      (BigInt(data.readUInt32LE(44)) << 32n) | BigInt(data.readUInt32LE(48));
    if (volume !== info.dev || index !== info.ino) return false;
    // SE_FILE_OBJECT, OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION
    if (
      getSecurity(handle, 1, 5, owner, null, acl, null, descriptor) !== 0 ||
      !owner[0] ||
      !acl[0]
    )
      return false;
    if (![current, administrators].includes(sid(owner[0]))) return false;
    const count = koffi.decode(acl[0], 4, "uint16_t");
    for (let i = 0; i < count; i++) {
      const ace = [null];
      if (!getAce(acl[0], i, ace)) return false;
      const type = koffi.decode(ace[0], "uint8_t");
      if (type === 1 || koffi.decode(ace[0], 1, "uint8_t") & 8) continue; // deny or inherit-only
      // Only standard ACCESS_ALLOWED_ACE has SidStart at byte 8.
      if (
        type !== 0 ||
        ![current, administrators, system].includes(sid(ace[0] + 8n))
      )
        return false;
    }
    return true;
  } finally {
    if (descriptor[0]) free(descriptor[0]);
    closeHandle(handle);
  }
};
