import fs from "node:fs";
import path from "node:path";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

const posix = process.platform !== "win32";
const noFollow = fs.constants.O_NOFOLLOW || 0;
const unsafePermissions = (stat) =>
  posix && ((stat.mode & 0o077) !== 0 || stat.uid !== process.getuid());
const privateRead = (file, limit) => {
  // Windows stores permissions in ACLs. The data directory must be private
  // to the service account, and the file must not be substituted via a link.
  const before = posix ? null : fs.lstatSync(file, { bigint: true });
  if (before && !before.isFile()) throw Error("Unsafe session storage file");
  const fd = fs.openSync(file, fs.constants.O_RDONLY | noFollow);
  try {
    const stat = fs.fstatSync(fd, { bigint: !posix });
    if (
      !stat.isFile() ||
      stat.size > limit ||
      unsafePermissions(stat) ||
      (before && (before.dev !== stat.dev || before.ino !== stat.ino))
    )
      throw Error("Unsafe session storage permissions");
    return fs.readFileSync(fd);
  } finally {
    fs.closeSync(fd);
  }
};
const userFields = ["id", "name", "email", "avatar_url"];

// The cookie is opaque. Only this private, encrypted server file holds upstream
// credentials. Socket handles and cached workspace authorization never persist.
export class AuthSessions extends Map {
  constructor({ file, binding, now = Date.now } = {}) {
    super();
    this.file = file;
    this.binding = binding;
    this.now = now;
    if (!file) return;
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const directory = fs.lstatSync(path.dirname(file));
    if (
      !directory.isDirectory() ||
      directory.isSymbolicLink() ||
      unsafePermissions(directory)
    )
      throw Error("Unsafe session storage directory");
    try {
      this.key = privateRead(file + ".key", 32);
    } catch (error) {
      if (error.code !== "ENOENT" || fs.existsSync(file)) throw error;
      const fd = fs.openSync(
        file + ".key",
        fs.constants.O_WRONLY |
          fs.constants.O_CREAT |
          fs.constants.O_EXCL |
          noFollow,
        0o600,
      );
      try {
        this.key = randomBytes(32);
        fs.writeFileSync(fd, this.key);
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
    }
    if (this.key.length !== 32) throw Error("Invalid session encryption key");
    let encoded;
    try {
      encoded = JSON.parse(privateRead(file, 8 * 1024 * 1024).toString());
    } catch (error) {
      if (error.code === "ENOENT") return;
      throw Error("Session storage cannot be read");
    }
    try {
      if (encoded.version !== 1) throw Error();
      const decipher = createDecipheriv(
        "aes-256-gcm",
        this.key,
        Buffer.from(encoded.iv, "base64"),
      );
      decipher.setAAD(Buffer.from(binding));
      decipher.setAuthTag(Buffer.from(encoded.tag, "base64"));
      const rows = JSON.parse(
        Buffer.concat([
          decipher.update(Buffer.from(encoded.data, "base64")),
          decipher.final(),
        ]).toString(),
      );
      if (!Array.isArray(rows) || rows.length > 1000) throw Error();
      for (const row of rows) {
        if (
          !/^[a-f0-9]{64}$/.test(row.id) ||
          !/^[a-f0-9]{32}$/.test(row.generation) ||
          typeof row.token !== "string" ||
          row.token.length > 16384 ||
          !row.token ||
          typeof row.user?.id !== "string" ||
          !Number.isFinite(row.expires)
        )
          throw Error();
        if (row.expires > now())
          super.set(row.id, {
            ...row,
            connections: new Set(),
            overviews: new Map(),
            workspaces: new Set(),
          });
      }
    } catch {
      throw Error("Session storage authentication failed");
    }
  }
  persist(next) {
    if (!this.file) return;
    const rows = [...next.entries()]
      .filter(([, s]) => s.expires > this.now())
      .map(([id, s]) => ({
        id,
        connectionId: s.connectionId,
        generation: s.generation,
        token: s.token,
        authKind: s.authKind,
        user: Object.fromEntries(
          userFields
            .filter((k) => s.user[k] !== undefined)
            .map((k) => [k, s.user[k]]),
        ),
        expires: s.expires,
      }));
    if (rows.length > 1000) throw Error("Session storage capacity exceeded");
    const iv = randomBytes(12),
      cipher = createCipheriv("aes-256-gcm", this.key, iv);
    cipher.setAAD(Buffer.from(this.binding));
    const data = Buffer.concat([
      cipher.update(JSON.stringify(rows)),
      cipher.final(),
    ]);
    const content = JSON.stringify({
      version: 1,
      iv: iv.toString("base64"),
      tag: cipher.getAuthTag().toString("base64"),
      data: data.toString("base64"),
    });
    if (Buffer.byteLength(content) > 8 * 1024 * 1024)
      throw Error("Session storage capacity exceeded");
    const temp = this.file + ".next-" + randomBytes(8).toString("hex");
    const fd = fs.openSync(
      temp,
      fs.constants.O_WRONLY |
        fs.constants.O_CREAT |
        fs.constants.O_EXCL |
        noFollow,
      0o600,
    );
    try {
      fs.writeFileSync(fd, content);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    try {
      fs.renameSync(temp, this.file);
    } finally {
      if (fs.existsSync(temp)) fs.unlinkSync(temp);
    }
  }
  set(id, session) {
    const next = new Map(this);
    next.set(id, session);
    this.persist(next);
    return super.set(id, session);
  }
  delete(id) {
    if (!this.has(id)) return false;
    const next = new Map(this);
    next.delete(id);
    this.persist(next);
    return super.delete(id);
  }
  rotate(oldID, id, session) {
    const next = new Map(this);
    if (oldID) next.delete(oldID);
    next.set(id, session);
    this.persist(next);
    if (oldID) super.delete(oldID);
    super.set(id, session);
  }
  clear() {
    this.persist(new Map());
    super.clear();
  }
  close() {
    for (const session of this.values())
      for (const close of session.connections) close();
    super.clear(); // Shutdown is not logout: retain the committed encrypted rows.
  }
}
