export type Block =
  | { type: "code"; text: string; language: string }
  | { type: "heading"; level: number; text: string }
  | { type: "paragraph"; text: string }
  | { type: "rule" }
  | { type: "quote"; blocks: Block[] }
  | {
      type: "list";
      ordered: boolean;
      start: number;
      items: { blocks: Block[]; checked?: boolean }[];
    }
  | { type: "table"; head: string[]; rows: string[][] };
const cells = (s: string) =>
  s
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split(/(?<!\\)\|/)
    .map((s) => s.trim().replace(/\\\|/g, "|"));
const tableRule = (s: string) => {
  const c = cells(s);
  return c.length > 0 && c.every((v) => /^:?-{3,}:?$/.test(v));
};
const list = (s: string) => s.match(/^(\s*)([-+*]|\d+[.)])\s+(.+)$/);
const special = (s: string) =>
  /^\s*(```|~~~|#{1,6}\s|>|([-*_])(?:\s*\2){2,}\s*$)/.test(s) || !!list(s);
export function markdownBlocks(text: string, depth = 0): Block[] {
  const lines = text.replace(/\r\n?/g, "\n").split("\n"),
    out: Block[] = [];
  let i = 0;
  if (depth > 16) return [{ type: "paragraph", text }];
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }
    const fence = line.match(/^\s*(`{3,}|~{3,})(.*)$/);
    if (fence) {
      const chunk = [];
      i++;
      while (
        i < lines.length &&
        !new RegExp(
          "^\\s*" + fence[1][0] + "{" + fence[1].length + ",}\\s*$",
        ).test(lines[i])
      )
        chunk.push(lines[i++]);
      if (i < lines.length) i++;
      out.push({
        type: "code",
        language: fence[2].trim(),
        text: chunk.join("\n"),
      });
      continue;
    }
    const heading = line.match(/^\s*(#{1,6})\s+(.+?)\s*#*$/);
    if (heading) {
      out.push({ type: "heading", level: heading[1].length, text: heading[2] });
      i++;
      continue;
    }
    if (/^\s*([-*_])(?:\s*\1){2,}\s*$/.test(line)) {
      out.push({ type: "rule" });
      i++;
      continue;
    }
    if (/^\s*>/.test(line)) {
      const quote = [];
      while (i < lines.length && /^\s*>/.test(lines[i]))
        quote.push(lines[i++].replace(/^\s*> ?/, ""));
      out.push({
        type: "quote",
        blocks: markdownBlocks(quote.join("\n"), depth + 1),
      });
      continue;
    }
    if (i + 1 < lines.length && line.includes("|") && tableRule(lines[i + 1])) {
      const head = cells(line),
        rows = [];
      i += 2;
      while (i < lines.length && lines[i].trim() && lines[i].includes("|"))
        rows.push(cells(lines[i++]).slice(0, head.length));
      out.push({ type: "table", head, rows });
      continue;
    }
    const first = list(line);
    if (first) {
      const indent = first[1].length,
        ordered = /\d/.test(first[2]),
        items = [];
      while (i < lines.length) {
        const m = list(lines[i]);
        if (!m || m[1].length !== indent || /\d/.test(m[2]) !== ordered) break;
        const content = [m[3]];
        i++;
        while (i < lines.length) {
          if (!lines[i].trim()) {
            if (i + 1 < lines.length && /^\s/.test(lines[i + 1])) {
              content.push("");
              i++;
              continue;
            }
            break;
          }
          const next = list(lines[i]);
          if (next && next[1].length <= indent) break;
          if (lines[i].search(/\S/) <= indent) break;
          content.push(lines[i++].slice(indent + 2));
        }
        const task = content[0].match(/^\[([ xX])\]\s+(.*)$/);
        if (task) content[0] = task[2];
        items.push({
          blocks: markdownBlocks(content.join("\n"), depth + 1),
          ...(task ? { checked: task[1].toLowerCase() === "x" } : {}),
        });
      }
      out.push({
        type: "list",
        ordered,
        start: ordered ? parseInt(first[2]) : 1,
        items,
      });
      continue;
    }
    const paragraph = [line];
    i++;
    while (
      i < lines.length &&
      lines[i].trim() &&
      !special(lines[i]) &&
      !(
        i + 1 < lines.length &&
        lines[i].includes("|") &&
        tableRule(lines[i + 1])
      )
    )
      paragraph.push(lines[i++]);
    out.push({ type: "paragraph", text: paragraph.join("\n") });
  }
  return out;
}
