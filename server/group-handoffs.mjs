import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";

// An explicit transfer line is a request. Ordinary mentions, thanks, quoted
// examples and code are discussion and never invoke another Agent.
export function handoffMentions(content) {
  const text = String(content || "")
    .replace(
      /(^|\n)\s*(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:\n\s*\2[^\n]*(?=\n|$)|$)/g,
      "\n",
    )
    .replace(/^\s*>.*$/gm, "")
    .replace(/`[^`\n]*`/g, "");
  return [
    ...new Set(
      [
        ...text.matchAll(
          /(?:^|\n)[ \t]*(?:转交|handoff)[ \t]*[:：][ \t]*\[@[^\]\n]+\]\(mention:\/\/agent\/([a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})\)[ \t]+([^\n]*\S[^\n]*)/gi,
        ),
      ]
        .filter((match) => match[2].trim())
        .map((match) => match[1].toLowerCase()),
    ),
  ];
}

const markdown = unified().use(remarkParse).use(remarkGfm);
const agentLink =
  /^mention:\/\/(agent|orca-bot)\/([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/i;
const quoted =
  /<quoted_room_history>[\s\S]*?(?:<\/quoted_room_history>|$)|"[^"\n]*"|“[^”\n]*”|「[^」\n]*」|『[^』\n]*』/gu;
const ignored = new Set([
  "blockquote",
  "code",
  "inlineCode",
  "html",
  "linkReference",
  "imageReference",
  "image",
  "definition",
]);

export function replyHandoffMentions(content, members) {
  const source = String(content || "");
  if (!source.includes("@")) return [];
  const prose = source.replace(quoted, (text) => text.replace(/[^\n]/g, " "));
  const names = members
    .filter((member) => member.name?.trim())
    .map((member) => ({
      id: member.id,
      name: member.name.trim().toLowerCase(),
    }))
    .sort((a, b) => b.name.length - a.name.length);
  const targets = new Set();
  const pending = [markdown.parse(source)];
  while (pending.length) {
    const node = pending.pop();
    if (ignored.has(node.type)) continue;
    const raw = prose.slice(
      node.position.start.offset,
      node.position.end.offset,
    );
    if (node.type === "link") {
      const link = agentLink.exec(node.url);
      if (link && raw.startsWith("[@"))
        targets.add(
          (link[1].toLowerCase() === "orca-bot" ? "orca:bot:" : "") +
            link[2].toLowerCase(),
        );
      continue;
    }
    if (node.type === "text") {
      for (const match of raw.matchAll(/(^|[^\p{L}\p{N}_./@\\])@/gu)) {
        const after = raw.slice(match.index + match[0].length).toLowerCase();
        if (/^everyone(?![\p{L}\p{N}_])/u.test(after)) continue;
        const found = names.filter(
          ({ name }) =>
            after.startsWith(name) &&
            /^(?![\p{L}\p{N}_])/u.test(after.slice(name.length)),
        );
        if (found.length && found[0].name.length !== found[1]?.name.length)
          targets.add(found[0].id);
      }
      continue;
    }
    if (node.children) {
      for (let index = node.children.length - 1; index >= 0; index--)
        pending.push(node.children[index]);
    }
  }
  return [...targets];
}
