import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import type { Nodes } from "mdast";

const parser = unified().use(remarkParse).use(remarkGfm);

// Summarise only the visible prose. Keep code blocks, tables, mentions and
// delivery links out of the preview, but leave the original Markdown intact.
function prose(node: Nodes): string {
  switch (node.type) {
    case "text":
    case "inlineCode":
      return node.value;
    case "break":
      return " ";
    case "link":
      if (
        /^(?:mention:|attachment:|(?:https?:\/\/[^/]+)?\/api\/attachments\/)/i.test(
          node.url,
        )
      )
        return "";
      return node.children.map(prose).join("");
    case "linkReference":
    case "strong":
    case "emphasis":
    case "paragraph":
    case "heading":
      return node.children.map(prose).join("");
    default:
      return "";
  }
}

export function resultSummary(markdown: string, title?: string) {
  if (!markdown.trim()) return "";
  const paragraphs: string[] = [];
  let heading = "";
  function visit(node: Nodes) {
    if (node.type === "paragraph" || node.type === "heading") {
      const text = prose(node).replace(/\s+/g, " ").trim();
      if (!text || text === title) return;
      if (node.type === "heading") heading ||= text;
      else paragraphs.push(text);
    } else if (
      node.type === "root" ||
      node.type === "list" ||
      node.type === "listItem"
    ) {
      node.children.forEach(visit);
    }
  }
  visit(parser.parse(markdown.slice(0, 8192)));
  const summary =
    paragraphs.find((line) =>
      /^(?:结论|摘要|结果|阻塞原因|summary|result)\s*[:：]/i.test(line),
    ) ||
    paragraphs.slice(0, 3).join(" · ") ||
    heading;
  const chars = Array.from(summary);
  return chars.length > 180 ? chars.slice(0, 179).join("") + "…" : summary;
}
