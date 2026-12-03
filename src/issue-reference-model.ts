// UUIDs and human-readable keys are aliases only after the API establishes
// their identity. Titles are never identity: separate issues may share one.
export type IssueAliases = Readonly<Record<string, string>>;
const referenceKey = (id: string) => id.toLowerCase();

export function resolveIssueReference(
  aliases: IssueAliases,
  reference: string,
  issue: { id: string; identifier?: string },
): IssueAliases {
  const canonical = referenceKey(issue.id);
  const keys = [reference, issue.id, issue.identifier]
    .filter((id): id is string => !!id)
    .map(referenceKey);
  if (keys.every((key) => aliases[key] === canonical)) return aliases;
  return {
    ...aliases,
    ...Object.fromEntries(keys.map((key) => [key, canonical])),
  };
}

export function uniqueIssueReferences(
  ids: string[],
  aliases: IssueAliases = {},
) {
  const seen = new Set<string>();
  return ids.filter((id) => {
    const key = referenceKey(id);
    const canonical = aliases[key] || key;
    if (seen.has(canonical)) return false;
    seen.add(canonical);
    return true;
  });
}
