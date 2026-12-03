import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import {
  createAttachmentTable,
  filesForText,
  historyImageFiles,
  OrcaAttachments,
  withFileReferences,
} from "../server/providers/orca/attachments.mjs";

test("Orca attachment uploads are room scoped and never accept or disclose arbitrary host paths", async (t) => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  createAttachmentTable(db);
  const nativeId = "24f83bc7-cf60-4b9f-a8e4-2d3eca7bf5f1";
  const nativePath =
    "/fixture/agent-session-attachments/" + nativeId + "/meeting notes.txt";
  const calls = [];
  const module = new OrcaAttachments(
    {
      async call(method, params, runtime) {
        calls.push({ method, params, runtime });
        if (method.endsWith("uploadStart")) return { uploadId: nativeId };
        if (method.endsWith("uploadCommit"))
          return { byteLength: 3, path: nativePath };
        return {};
      },
    },
    () => db,
  );
  const target = { runtimeId: "one", nativeId: "native-chat", supported: true };
  const action = (
    name,
    input,
    scope = "user",
    room = "bot/own",
    host = target,
  ) => module.handle(scope, room, host, name, input, () => {});
  await assert.rejects(
    action("attach-start", { name: "../open.txt", size: 3 }),
    { status: 400 },
  );
  const { id } = await action("attach-start", {
    name: "meeting notes.txt",
    size: 3,
  });
  await assert.rejects(
    action("attach-append", { id, offset: 0, content: "YWJj" }, "other"),
    { status: 404 },
  );
  await assert.rejects(action("attach-commit", { id }, "user", "bot/another"), {
    status: 404,
  });
  await assert.rejects(
    action(
      "attach-append",
      { id, offset: 0, content: "YWJj" },
      "user",
      "bot/own",
      { ...target, runtimeId: "two" },
    ),
    { status: 404 },
  );
  await assert.rejects(
    action("attach-append", { id, offset: 1, content: "YWJj" }),
    { status: 400 },
  );
  await action("attach-append", { id, offset: 0, content: "YWJj" });
  assert.equal(calls.at(-1).params.uploadId, nativeId);
  const committed = await action("attach-commit", { id, path: "/ignored" });
  assert.deepEqual(committed, { id, name: "meeting notes.txt", image: false });
  assert.deepEqual(await action("attach-commit", { id }), committed);
  await assert.rejects(action("attach-preview", { id }), { status: 404 });
  assert.throws(() => module.resolve("user", "bot/another", [id]), {
    status: 404,
  });
  assert.throws(() => module.resolve("user", "bot/own", [nativePath]), {
    status: 400,
  });
  const wire = withFileReferences(
    "review this",
    module.resolve("user", "bot/own", [id]),
  );
  assert.match(wire, /@"\/fixture\//);
  assert.deepEqual(filesForText(wire, module.lookup("user", "bot/own")), {
    text: "review this",
    files: [committed],
  });
});

test("Orca native image history exposes scoped preview IDs from structured image blocks only", async (t) => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  createAttachmentTable(db);
  const nativePath =
    "/fixture/agent-session-attachments/24f83bc7-cf60-4b9f-a8e4-2d3eca7bf5f1/review.png";
  let calls = 0;
  let image = { isImage: true, mimeType: "image/png", content: "YWJj" };
  const attachments = new OrcaAttachments(
    {
      async call(method, params, runtime) {
        calls++;
        assert.equal(method, "agentSessionAttachment.read");
        assert.equal(params.path, nativePath);
        assert.equal(runtime, "paired");
        return image;
      },
    },
    () => db,
  );
  const room = "bot/review";
  const lookup = attachments.lookup("owner", room);
  assert.deepEqual(filesForText('@"' + nativePath + '"', lookup).files, []);
  const block = { type: "image-ref", path: nativePath };
  const [file, extra] = historyImageFiles(
    {
      blocks: [
        block,
        block,
        { ...block, path: "/outside/review.png" },
        { ...block, path: nativePath.replace(".png", ".svg") },
        { ...block, path: nativePath.slice(1) },
        { type: "text", path: nativePath, text: nativePath },
      ],
    },
    lookup,
  );
  assert.equal(extra, undefined);
  assert.deepEqual(
    historyImageFiles(
      { blocks: [block] },
      attachments.lookup("owner", room, false),
    ),
    [],
  );
  assert.match(file.id, /^native-[a-f0-9]{32}$/);
  assert.deepEqual(file, { id: file.id, name: "review.png", image: true });
  assert.equal(lookup(nativePath), undefined);
  const target = {
    runtimeId: "paired",
    nativeId: "native-chat",
    supported: true,
  };
  const preview = (scope, key = room, id = file.id) =>
    attachments.handle(
      scope,
      key,
      target,
      "attach-preview",
      { id, path: "/forged/file.png" },
      () => {},
    );
  await assert.rejects(preview("other"), { status: 404 });
  await assert.rejects(preview("owner", "bot/other"), { status: 404 });
  await assert.rejects(preview("owner", room, nativePath), { status: 400 });
  assert.throws(() => attachments.resolve("owner", room, [file.id]), {
    status: 400,
  });
  assert.equal(calls, 0);
  assert.deepEqual(await preview("owner"), {
    mimeType: "image/png",
    base64: "YWJj",
  });
  image = { ...image, mimeType: "image/svg+xml" };
  await assert.rejects(preview("owner"), { status: 404 });
});
