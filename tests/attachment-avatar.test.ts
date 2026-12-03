import test from "node:test";
import assert from "node:assert/strict";
import { avatarSource } from "../src/avatar-model.ts";
import {
  previewKind,
  previewError,
  safeHTMLPreview,
} from "../src/attachment-model.ts";

test("native emoji, inline SVG and uploaded avatars preserve their source and reject executable schemes", () => {
  assert.deepEqual(avatarSource("emoji:🐯"), { kind: "emoji", value: "🐯" });
  const inline = "data:image/svg+xml,%3Csvg%3E%3C/svg%3E";
  assert.equal(avatarSource(inline).value, inline);
  assert.equal(
    avatarSource("/uploads/avatars/one.png").value,
    "/app/avatar?path=%2Fuploads%2Favatars%2Fone.png",
  );
  for (const bad of [
    null,
    "",
    "javascript:alert(1)",
    "data:text/html,evil",
    "//evil.example/a.png",
  ])
    assert.equal(avatarSource(bad).kind, "default");
});
test("attachment dispatcher recognizes Markdown/HTML from filenames when upstream reports generic text", () => {
  assert.equal(
    previewKind({ filename: "REPORT.MD", content_type: "text/plain" }),
    "markdown",
  );
  assert.equal(
    previewKind({
      filename: "report.HTML",
      content_type: "application/octet-stream",
    }),
    "html",
  );
  assert.equal(
    previewKind({ filename: "chart", content_type: "image/png" }),
    "image",
  );
  assert.match(previewError(413), /大小限制/);
  assert.match(previewError(403), /权限/);
  assert.match(safeHTMLPreview("<h1>hello</h1>"), /script-src 'none'/);
});
