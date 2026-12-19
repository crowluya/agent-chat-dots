export type ChatInputHistory = {
  scope: string;
  read: () => readonly string[];
};

type Browsing = {
  scope: string;
  draft: string;
  entries: readonly string[];
  index: number;
};

export function recallableText(text: string) {
  return text
    .replace(/!?\[[^\]\n]*\]\(attachment:\/\/[a-f0-9-]{36}\)/gi, "")
    .replace(/\[(@[^\]\n]+)\]\(mention:\/\/agent\/[a-f0-9-]{36}\)/gi, "$1");
}

export function stepChatInputHistory(
  current: Browsing | null,
  source: ChatInputHistory,
  key: "ArrowUp" | "ArrowDown",
  value: string,
): { next: Browsing | null; text: string } | undefined {
  const browsing =
    current?.scope === source.scope && current.entries[current.index] === value
      ? current
      : null;
  if (!browsing) {
    if (key !== "ArrowUp") return;
    const entries = source
      .read()
      .map(recallableText)
      .filter((text) => text.trim());
    if (!entries.length) return;
    const index = entries.length - 1;
    return {
      next: { scope: source.scope, draft: value, entries, index },
      text: entries[index],
    };
  }
  const index = Math.max(0, browsing.index + (key === "ArrowUp" ? -1 : 1));
  if (index === browsing.entries.length)
    return { next: null, text: browsing.draft };
  return { next: { ...browsing, index }, text: browsing.entries[index] };
}
