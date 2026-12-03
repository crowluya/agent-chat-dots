import test from "node:test";
import assert from "node:assert/strict";
import { chatWorking } from "../src/chat-working.ts";
import { previewKind, mediaPreviewURL } from "../src/attachment-model.ts";
test("working indication distinguishes execution/preparation from queueing, terminal and unknown states", () => {
  for (const state of [
    "running",
    "in_progress",
    "dispatched",
    "sending",
    "prepared",
    "saving",
  ])
    assert.equal(chatWorking([state]), true);
  for (const state of [
    "queued",
    "completed",
    "failed",
    "cancelled",
    "editing",
    "uncertain",
    "cancelling",
    undefined,
    "idle",
  ])
    assert.equal(chatWorking([state]), false);
  assert.equal(chatWorking(["completed", "running", "queued"]), true);
  assert.equal(chatWorking([]), false);
});
test("media detection accepts MIME or generic upload extensions without overriding explicit text/HTML", () => {
  for (const [filename, content_type, kind] of [
    ["clip", "video/mp4; codecs=avc1", "video"],
    ["song", "audio/mpeg", "audio"],
    ["CLIP.WEBM", "application/octet-stream", "video"],
    ["song.M4A", "application/octet-stream", "audio"],
    ["clip.mp4", "text/html", "html"],
    ["track.mp3", "text/plain", "text"],
    ["archive.zip", "application/zip", null],
  ])
    assert.equal(previewKind({ filename, content_type }), kind);
  const url = mediaPreviewURL(
    { id: "a/../../b?token=secret" },
    "workspace&extra=1",
  );
  assert.equal(
    new URL(url, "http://app.test").searchParams.get("workspace_id"),
    "workspace&extra=1",
  );
  assert(!url.includes("/../"));
  assert(!new URL(url, "http://app.test").searchParams.has("token"));
});
