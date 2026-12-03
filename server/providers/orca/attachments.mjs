import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import { OrcaError } from "./transport.mjs";

const MAX_SIZE = 50 * 1024 * 1024;
const MAX_CHUNK = 384 * 1024;
const MAX_FILES = 20;
const MAX_PREVIEW = 6 * 1024 * 1024;
const UPLOAD_TTL = 60 * 60 * 1000;
const imageExtension = /\.(png|jpe?g|gif|webp|bmp|avif|ico)$/i;
const imageType =
  /^image\/(png|jpeg|gif|webp|bmp|avif|x-icon|vnd\.microsoft\.icon)$/;
const token = /^[a-f0-9-]{36}$/i;
const nativeToken = /^native-[a-f0-9]{32}$/;
const base64 = /^[A-Za-z0-9+/]*={0,2}$/;

const invalid = () =>
  new OrcaError("附件参数无效。", 400, "orca_attachment_invalid");
const gone = () =>
  new OrcaError("附件已失效，请重新添加。", 404, "orca_attachment_gone");
const unavailable = () =>
  new OrcaError(
    "该 Orca 会话暂不支持附件。",
    409,
    "orca_attachment_unavailable",
  );

export const attachmentRoutes = [
  "attach-start",
  "attach-append",
  "attach-commit",
  "attach-abort",
  "attach-preview",
];

export function withFileReferences(text, files) {
  const references = files
    .filter((file) => !file.image)
    .map((file) => '@"' + file.path + '"');
  return references.length
    ? [text.trimEnd(), ...references].filter(Boolean).join("\n")
    : text;
}

export function createAttachmentTable(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS orca_chat_attachments (
    id TEXT PRIMARY KEY, scope TEXT NOT NULL, room TEXT NOT NULL, runtime TEXT NOT NULL,
    upload TEXT NOT NULL, name TEXT NOT NULL, size INTEGER NOT NULL, touched INTEGER NOT NULL,
    path TEXT
  );
  CREATE INDEX IF NOT EXISTS orca_chat_attachment_room ON orca_chat_attachments(scope,room);
  CREATE INDEX IF NOT EXISTS orca_chat_attachment_path ON orca_chat_attachments(scope,room,path);
  CREATE TABLE IF NOT EXISTS orca_chat_native_images (
    id TEXT PRIMARY KEY, scope TEXT NOT NULL, room TEXT NOT NULL, path TEXT NOT NULL
  );`);
}

function publicFile(row) {
  return { id: row.id, name: row.name, image: imageExtension.test(row.name) };
}

export function filesForText(text, lookup) {
  const files = [];
  // Orca stores attached file paths as @ references in a group post.
  const updated = text.replace(
    /(?:^|\s)@(?:"([^"\n]+)"|(\/[^\s]+))/g,
    (match, quoted, bare) => {
      const file = lookup(quoted || bare);
      if (!file) return match;
      if (!files.some((entry) => entry.id === file.id)) files.push(file);
      return match.startsWith("@") ? "" : match[0];
    },
  );
  return { text: files.length ? updated.trimEnd() : text, files };
}

function previewImage(image) {
  if (
    !image?.isImage ||
    !imageType.test(image.mimeType) ||
    typeof image.content !== "string" ||
    !image.content ||
    image.content.length > Math.ceil(MAX_PREVIEW / 3) * 4 ||
    !base64.test(image.content)
  )
    throw gone();
  return { mimeType: image.mimeType, base64: image.content };
}

export function historyImageFiles(body, lookup, existing = []) {
  const files = new Map(existing.map((file) => [file.id, file]));
  for (const block of body.blocks || []) {
    if (block.type !== "image-ref") continue;
    const file = lookup(block.path, true);
    if (file) files.set(file.id, file);
  }
  return [...files.values()];
}

export class OrcaAttachments {
  constructor(paired, state) {
    this.paired = paired;
    this.state = state;
  }

  lookup(scope, room, canReadNative = true) {
    const statement = this.state().prepare(
      "SELECT id,name FROM orca_chat_attachments WHERE scope=? AND room=? AND path=? LIMIT 1",
    );
    const remember = this.state().prepare(
      "INSERT OR IGNORE INTO orca_chat_native_images (id,scope,room,path) VALUES (?,?,?,?)",
    );
    return (nativePath, nativeImage = false) => {
      if (typeof nativePath !== "string") return;
      const row = statement.get(scope, room, nativePath);
      if (row) return publicFile(row);
      if (
        !nativeImage ||
        !canReadNative ||
        nativePath.length > 4096 ||
        !path.isAbsolute(nativePath)
      )
        return;
      const name = path.basename(nativePath);
      const folder = path.dirname(nativePath);
      // Index only structured references to a committed native upload. Orca validates
      // the store root and the resolved file again when reading it.
      if (
        !imageExtension.test(name) ||
        !token.test(path.basename(folder)) ||
        path.basename(path.dirname(folder)) !== "agent-session-attachments"
      )
        return;
      const id =
        "native-" +
        createHash("sha256")
          .update(JSON.stringify([scope, room, nativePath]))
          .digest("hex")
          .slice(0, 32);
      remember.run(id, scope, room, nativePath);
      return { id, name, image: true };
    };
  }

  resolve(scope, room, ids = []) {
    if (
      !Array.isArray(ids) ||
      ids.length > MAX_FILES ||
      ids.some((id) => typeof id !== "string" || !token.test(id)) ||
      new Set(ids).size !== ids.length
    )
      throw invalid();
    const get = this.state().prepare(
      "SELECT path,name FROM orca_chat_attachments WHERE id=? AND scope=? AND room=? AND path IS NOT NULL",
    );
    return ids.map((id) => {
      const row = get.get(id, scope, room);
      if (!row) throw gone();
      return { path: row.path, image: imageExtension.test(row.name) };
    });
  }

  async handle(scope, room, target, action, input, assertCurrent) {
    if (!this.paired || !target.supported || !target.nativeId)
      throw unavailable();
    const { runtimeId } = target;
    const db = this.state();
    const call = (method, params) => {
      assertCurrent();
      return this.paired.call(
        "agentSessionAttachment." + method,
        params,
        runtimeId,
        {
          mutation: method !== "read",
          timeout: 25000,
        },
      );
    };
    if (action === "attach-start") {
      if (
        typeof input.name !== "string" ||
        !input.name.trim() ||
        input.name.length > 200 ||
        /[\u0000-\u001f\u007f/\\]/.test(input.name) ||
        !Number.isSafeInteger(input.size) ||
        input.size < 0 ||
        input.size > MAX_SIZE
      )
        throw invalid();
      const now = Date.now();
      db.prepare(
        "DELETE FROM orca_chat_attachments WHERE path IS NULL AND touched<?",
      ).run(now - UPLOAD_TTL);
      const { n } = db
        .prepare(
          "SELECT count(*) AS n FROM orca_chat_attachments WHERE scope=? AND path IS NULL",
        )
        .get(scope);
      if (n >= MAX_FILES)
        throw new OrcaError(
          "同时上传的附件过多。",
          429,
          "orca_attachment_limit",
        );
      const result = await call("uploadStart", {
        sessionId: target.nativeId,
        name: input.name.replaceAll('"', "_"),
        byteLength: input.size,
      });
      if (typeof result?.uploadId !== "string" || !token.test(result.uploadId))
        throw unavailable();
      const id = randomUUID();
      db.prepare(
        `INSERT INTO orca_chat_attachments (id,scope,room,runtime,upload,name,size,touched)
        VALUES (?,?,?,?,?,?,?,?)`,
      ).run(
        id,
        scope,
        room,
        runtimeId,
        result.uploadId,
        input.name,
        input.size,
        now,
      );
      return { id };
    }
    if (
      action === "attach-preview" &&
      typeof input.id === "string" &&
      nativeToken.test(input.id)
    ) {
      const image = db
        .prepare(
          "SELECT path FROM orca_chat_native_images WHERE id=? AND scope=? AND room=?",
        )
        .get(input.id, scope, room);
      if (!image) throw gone();
      return previewImage(await call("read", { path: image.path }));
    }
    if (typeof input.id !== "string" || !token.test(input.id)) throw invalid();
    const row = db
      .prepare(
        "SELECT * FROM orca_chat_attachments WHERE id=? AND scope=? AND room=?",
      )
      .get(input.id, scope, room);
    if (action === "attach-abort" && (!row || row.path))
      return { accepted: true };
    if (!row) throw gone();
    if (action === "attach-preview") {
      if (!row.path || !imageExtension.test(row.name) || row.size > MAX_PREVIEW)
        throw gone();
      return previewImage(await call("read", { path: row.path }));
    }
    if (action === "attach-commit" && row.path) return publicFile(row);
    if (row.path || row.runtime !== runtimeId) throw gone();
    const params = { uploadId: row.upload };
    if (action === "attach-append") {
      if (
        !Number.isSafeInteger(input.offset) ||
        input.offset < 0 ||
        typeof input.content !== "string" ||
        input.content.length > (MAX_CHUNK / 3) * 4 ||
        input.content.length % 4 !== 0 ||
        !base64.test(input.content) ||
        input.offset + Buffer.byteLength(input.content, "base64") > row.size
      )
        throw invalid();
      await call("uploadAppend", {
        ...params,
        offset: input.offset,
        contentBase64: input.content,
      });
      db.prepare("UPDATE orca_chat_attachments SET touched=? WHERE id=?").run(
        Date.now(),
        row.id,
      );
      return { accepted: true };
    }
    if (action === "attach-abort") {
      await call("uploadAbort", params).catch(() => {});
      db.prepare(
        "DELETE FROM orca_chat_attachments WHERE id=? AND path IS NULL",
      ).run(row.id);
      return { accepted: true };
    }
    const result = await call("uploadCommit", params);
    if (
      typeof result?.path !== "string" ||
      !path.isAbsolute(result.path) ||
      result.path.length > 4096 ||
      result.byteLength !== row.size
    )
      throw unavailable();
    db.prepare(
      "UPDATE orca_chat_attachments SET path=?,touched=? WHERE id=?",
    ).run(result.path, Date.now(), row.id);
    return publicFile(row);
  }
}
