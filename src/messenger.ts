import type { OrcaQuote } from "./orca-chat-model.ts";

export function showMessageTime(current?: string, previous?: string) {
  if (!current || !Number.isFinite(Date.parse(current))) return false;
  return (
    !previous ||
    Date.parse(current) - Date.parse(previous) >= 300000 ||
    new Date(current).toDateString() !== new Date(previous).toDateString()
  );
}

// Only count appends. Loading an older page or replacing a temporary ID isn't an arrival.
export function appendedMessages(ids: string[], tail?: string) {
  if (!tail || tail === ids.at(-1)) return 0;
  const i = ids.lastIndexOf(tail);
  return i < 0 ? 0 : ids.length - i - 1;
}

export function swipeStep(dx: number, dy: number) {
  return Math.abs(dx) < 50 || Math.abs(dx) <= Math.abs(dy) * 1.5
    ? 0
    : dx < 0
      ? 1
      : -1;
}

export function portableText(text: string) {
  return text
    .replace(
      /!?\[[^\]\n]*\]\(attachment:\/\/[^)]*\)|attachment:\/\/[^\s)]+/gi,
      "",
    )
    .trim();
}
export function quoteText(text: string, draft: string) {
  return (
    portableText(text)
      .split("\n")
      .map((line) => "> " + line)
      .join("\n") +
    "\n\n" +
    draft
  );
}

// Orca routes group replies by @name. Resolve the stable draft ID at send
// time so a rename cannot silently address the new owner of an old name.
export function orcaReplyText(
  draft: string,
  quote: OrcaQuote,
  members?: readonly { id: string; name: string }[],
) {
  const quoted = quoteText(quote.text, draft);
  if (!members || !quote.recipientId) return quoted;
  const recipient = members.find((member) => member.id === quote.recipientId);
  if (!recipient) return null;
  const name = recipient.name.toLowerCase();
  if (
    !name ||
    name === "everyone" ||
    members.some(
      (other) => other.id !== recipient.id && other.name.toLowerCase() === name,
    )
  )
    return null;
  return "@" + recipient.name + "\n" + quoted;
}
