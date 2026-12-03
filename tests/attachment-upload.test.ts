import { test } from "node:test";
import assert from "node:assert/strict";
import {
  uploadAttachmentBatch,
  type FileUpload,
  type UploadProgress,
} from "../src/attachment-upload.ts";
import type { Attachment } from "../src/api.ts";
import { installSession } from "../src/browser-session.ts";
import { networkRequests } from "../src/request-scheduler.ts";
const files = () =>
  Array.from({ length: 4 }, (_, i) => new File(["hello"], `${i}.txt`));
const attachment = (file: File) =>
  ({
    id: file.name,
    filename: file.name,
    size_bytes: file.size,
    content_type: file.type,
  }) as Attachment;
test("upload batch runs at most two files and binds out-of-order completions to original composer positions", async () => {
  let active = 0,
    peak = 0;
  const releases = new Map<string, () => void>(),
    positions: [string, number][] = [],
    states: UploadProgress[] = [];
  const transport: FileUpload = (
    file,
    session,
    workspace,
    signal,
    progress,
  ) => {
    assert.equal(session, "s");
    assert.equal(workspace, "w");
    assert.equal(signal.aborted, false);
    active++;
    peak = Math.max(peak, active);
    progress(3, 5);
    return new Promise((resolve) =>
      releases.set(file.name, () => {
        active--;
        resolve(attachment(file));
      }),
    );
  };
  const pending = uploadAttachmentBatch(files(), {
    session: "s",
    workspace: "w",
    signal: new AbortController().signal,
    transport,
    changed: (index, row) => {
      states[index] = row;
    },
    uploaded: (file, index) => positions.push([file.id, index]),
  });
  assert.equal(releases.size, 2);
  releases.get("1.txt")!();
  await new Promise(queueMicrotask);
  assert.equal(releases.size, 3);
  releases.get("0.txt")!();
  await new Promise(queueMicrotask);
  releases.get("3.txt")!();
  releases.get("2.txt")!();
  await pending;
  assert.equal(peak, 2);
  assert.deepEqual(positions, [
    ["1.txt", 1],
    ["0.txt", 0],
    ["3.txt", 3],
    ["2.txt", 2],
  ]);
  assert(states.every((row) => row.state === "complete"));
});
test("oversize selection starts no uploads; partial failure preserves accepted files and never retries a POST", async () => {
  let calls = 0;
  const oversized = new File(
    [new Uint8Array(20 * 1024 * 1024 + 1)],
    "large.bin",
  );
  const opts = {
    session: "s",
    workspace: "w",
    signal: new AbortController().signal,
    changed: () => {},
    uploaded: () => {},
    transport: async (f: File) => {
      calls++;
      return attachment(f);
    },
  };
  await assert.rejects(
    uploadAttachmentBatch([files()[0], oversized], opts),
    /20 MB/,
  );
  assert.equal(calls, 0);
  const accepted: string[] = [];
  await assert.rejects(
    uploadAttachmentBatch(files(), {
      ...opts,
      transport: async (file) => {
        calls++;
        if (file.name === "1.txt") throw Error("lost response");
        return attachment(file);
      },
      uploaded: (f) => accepted.push(f.id),
    }),
    /lost response/,
  );
  assert.equal(calls, 4);
  assert.deepEqual(accepted.sort(), ["0.txt", "2.txt", "3.txt"]);
});
test("cancelling active uploads prevents queued files from being submitted", async () => {
  const controller = new AbortController();
  let calls = 0;
  const states: UploadProgress[] = [];
  const transport: FileUpload = async (_file, _s, _w, signal) => {
    calls++;
    return new Promise((_resolve, reject) =>
      signal.addEventListener("abort", () => reject(signal.reason), {
        once: true,
      }),
    );
  };
  const pending = uploadAttachmentBatch(files(), {
    session: "s",
    workspace: "w",
    signal: controller.signal,
    transport,
    changed: (index, row) => (states[index] = row),
    uploaded: () => assert.fail("cancelled upload bound"),
  });
  const rejected = assert.rejects(pending, { name: "AbortError" });
  controller.abort();
  await rejected;
  assert.equal(calls, 2);
  assert(states.every((row) => row.state === "cancelled"));
});

test("XHR reports byte progress, keeps multipart boundaries native, and never repeats an uncertain upload", async (t) => {
  const { uploadFile } = await import("../src/attachment-upload.ts");
  const { ApiError } = await import("../src/api.ts");
  const previous = globalThis.XMLHttpRequest;
  const instances: any[] = [];
  class XHR {
    upload: any = {};
    headers: Record<string, string> = {};
    status = 201;
    responseText = '{"id":"accepted"}';
    body?: FormData;
    onload?: () => void;
    onerror?: () => void;
    onabort?: () => void;
    constructor() {
      instances.push(this);
    }
    open(method: string, endpoint: string) {
      assert.equal(method, "POST");
      assert.equal(endpoint, "/api/upload-file");
    }
    setRequestHeader(key: string, value: string) {
      this.headers[key] = value;
    }
    send(body: FormData) {
      this.body = body;
    }
    abort() {
      this.onabort?.();
    }
  }
  globalThis.XMLHttpRequest = XHR as any;
  t.after(() => {
    globalThis.XMLHttpRequest = previous;
  });
  const bytes: number[] = [];
  const first = uploadFile(
    files()[0],
    "s",
    "w",
    new AbortController().signal,
    (loaded) => bytes.push(loaded),
  );
  const xhr = instances[0];
  assert.equal(xhr.body.get("chat_session_id"), "s");
  assert.equal(xhr.headers["X-Workspace-ID"], "w");
  assert.equal(xhr.headers["Content-Type"], undefined);
  xhr.upload.onprogress({ lengthComputable: true, loaded: 50, total: 100 });
  xhr.onload();
  assert.equal((await first).id, "accepted");
  assert.deepEqual(bytes, [50]);
  const second = uploadFile(
    files()[1],
    "s",
    "w",
    new AbortController().signal,
    () => {},
  );
  const rejected = assert.rejects(
    second,
    (error) => error instanceof ApiError && error.uncertain,
  );
  instances[1].onerror();
  await rejected;
  assert.equal(instances.length, 2);
});

test("a late upload 401 cannot expire a newer login and queued uploads never use its credentials", async (t) => {
  const { uploadFile } = await import("../src/attachment-upload.ts");
  const { ApiError } = await import("../src/api.ts");
  const previous = globalThis.XMLHttpRequest;
  const instances: any[] = [];
  class XHR {
    upload = {};
    headers: Record<string, string> = {};
    status = 401;
    responseText = '{"error":"old login expired"}';
    onload?: () => void;
    constructor() {
      instances.push(this);
    }
    open() {}
    setRequestHeader(key: string, value: string) {
      this.headers[key] = value;
    }
    send() {}
    abort() {}
  }
  globalThis.XMLHttpRequest = XHR as any;
  t.after(() => {
    globalThis.XMLHttpRequest = previous;
  });
  const first = {
    connectionId: "original",
    principalId: "user",
    generation: "old",
  };
  installSession(first);
  const active = uploadFile(
    files()[0],
    "session",
    "scope",
    new AbortController().signal,
    () => {},
  );
  assert.equal(instances[0].headers["X-App-Session"], "old");
  installSession({ ...first, generation: "new" });
  const rejected = assert.rejects(
    active,
    (e) => e instanceof ApiError && e.status === 409 && e.uncertain,
  );
  instances[0].onload();
  await rejected;
  // There is no window global here: an old auth-expired dispatch would fail.
  const releases: (() => void)[] = [];
  const occupied = Array.from({ length: 6 }, () =>
    networkRequests.run(
      () => new Promise<void>((resolve) => releases.push(resolve)),
    ),
  );
  const queued = uploadFile(
    files()[1],
    "session",
    "scope",
    new AbortController().signal,
    () => {},
  );
  const refused = assert.rejects(
    queued,
    (e) => e instanceof ApiError && e.status === 409 && !e.uncertain,
  );
  installSession({ ...first, generation: "newer" });
  releases.forEach((release) => release());
  await Promise.all(occupied);
  await refused;
  assert.equal(instances.length, 1);
});
