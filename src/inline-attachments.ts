import type { Attachment } from "./api";

// Attachment references contain IDs only; never interpret pasted HTML or URLs.
export const inlineImagePattern = () =>
  /!\[[^\]\n]*\]\(attachment:\/\/([a-f0-9-]{36})\)/gi;
export function imageReference(file: Attachment) {
  return `![${file.filename.replace(/[\[\]\\\r\n]/g, "_")}](attachment://${file.id})`;
}
export function inlineImageIDs(text: string) {
  return new Set(Array.from(text.matchAll(inlineImagePattern()), (m) => m[1]));
}
export function removeImageReference(text: string, id: string) {
  return text.replace(inlineImagePattern(), (all, found) =>
    found === id ? "" : all,
  );
}
export function imageParts(text: string, files: Attachment[]) {
  const parts: ({ text: string } | { file: Attachment })[] = [];
  let at = 0;
  for (const m of text.matchAll(inlineImagePattern())) {
    const file = files.find(
      (f) => f.id === m[1] && f.content_type.startsWith("image/"),
    );
    if (!file) continue;
    if (m.index! > at) parts.push({ text: text.slice(at, m.index) });
    parts.push({ file });
    at = m.index! + m[0].length;
  }
  if (at < text.length) parts.push({ text: text.slice(at) });
  return parts;
}
