export type FileEntry = {
  name: string;
  path: string;
  kind: "directory" | "file" | "link" | "special" | "unavailable";
  size: number;
};
export type DirectoryPage = {
  entries: FileEntry[];
  next_offset: number | null;
  version: string;
  total: number;
};
export type FilePreview = {
  path: string;
  filename: string;
  kind: "markdown" | "text";
  text?: string;
  unsupported?: string;
  version: string;
  size: number;
};

// Relative Markdown navigation is still resolved by the authorized Files API.
// Schemes, absolute paths, and paths escaping the selected root never navigate.
export function markdownFilePath(current: string, href: string): string | null {
  if (!href || /^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith("/"))
    return null;
  let value;
  try {
    value = decodeURIComponent(href.split(/[?#]/)[0]);
  } catch {
    return null;
  }
  if (!value || /[\\:\x00-\x1f\x7f]/.test(value) || value.startsWith("/"))
    return null;
  const parts = current.split("/").slice(0, -1);
  for (const part of value.split("/")) {
    if (part === "..") {
      if (!parts.length) return null;
      parts.pop();
    } else if (part && part !== ".") parts.push(part);
  }
  return parts.length ? parts.join("/") : null;
}
