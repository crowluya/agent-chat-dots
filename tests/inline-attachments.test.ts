import { test } from "node:test";
import assert from "node:assert/strict";
import {
  imageReference,
  imageParts,
  inlineImageIDs,
  removeImageReference,
} from "../src/inline-attachments.ts";
const file = {
  id: "77777777-7777-4777-8777-000000000001",
  filename: "截图[1].png",
  content_type: "image/png",
  size_bytes: 20,
};
test("image references preserve ordered text around attached images without HTML or external URLs", () => {
  const reference = imageReference(file);
  const text = "前面**加粗**" + reference + "后面";
  assert.deepEqual(imageParts(text, [file]), [
    { text: "前面**加粗**" },
    { file },
    { text: "后面" },
  ]);
  assert.equal(inlineImageIDs(text).has(file.id), true);
  assert.equal(removeImageReference(text, file.id), "前面**加粗**后面");
  assert.equal(reference.includes("截图_1_.png"), true);
});
test("forged, detached, foreign and non-image references cannot create previews", () => {
  const text = imageReference(file);
  assert.deepEqual(imageParts(text, []), [{ text }]);
  assert.deepEqual(imageParts(text, [{ ...file, content_type: "text/html" }]), [
    { text },
  ]);
  assert.deepEqual(
    imageParts(
      "![x](https://example.invalid/private) <script>alert(1)</script>",
      [file],
    ),
    [
      {
        text: "![x](https://example.invalid/private) <script>alert(1)</script>",
      },
    ],
  );
});
test("image-only, adjacent images and arbitrary filenames round trip", () => {
  const second = {
    ...file,
    id: "77777777-7777-4777-8777-000000000002",
    filename: "line\n\\]x.png",
  };
  const text = imageReference(file) + imageReference(second);
  assert.deepEqual(imageParts(text, [file, second]), [
    { file },
    { file: second },
  ]);
  assert.equal(inlineImageIDs(text).size, 2);
  assert.equal(
    imageParts(removeImageReference(text, file.id), [second]).length,
    1,
  );
});
