import { t as translate } from "./i18n.ts";
export type QuerySnapshot = {
  version: 1;
  id: string;
  kind: "tokens" | "quota";
  at: string;
  params: Record<string, string>;
  numbers: Record<string, number | null>;
  detail: unknown;
};
export const queryHistoryKey = (user: string, workspace: string) =>
  `acs-query-history:v1:${user}:${workspace}`;
export function parseQueryHistory(raw: string | null): QuerySnapshot[] {
  try {
    const value = JSON.parse(raw || "[]");
    return Array.isArray(value)
      ? value
          .filter(
            (r) =>
              r?.version === 1 &&
              ["tokens", "quota"].includes(r.kind) &&
              typeof r.id === "string" &&
              Number.isFinite(Date.parse(r.at)) &&
              r.params &&
              Object.values(r.params).every((v) => typeof v === "string") &&
              r.numbers &&
              Object.values(r.numbers).every(
                (v) =>
                  v === null || (typeof v === "number" && Number.isFinite(v)),
              ),
          )
          .slice(0, 100)
      : [];
  } catch {
    return [];
  }
}
export function appendQuerySnapshot(
  rows: QuerySnapshot[],
  snapshot: QuerySnapshot,
  maxBytes = 2 * 1024 * 1024,
) {
  let next = [snapshot, ...rows.filter((r) => r.id !== snapshot.id)].slice(
    0,
    100,
  );
  while (
    next.length &&
    new TextEncoder().encode(JSON.stringify(next)).length > maxBytes
  )
    next.pop();
  if (!next.some((r) => r.id === snapshot.id))
    throw Error(translate("本次查询记录超过保存上限，请导出核验。"));
  return next;
}
export function compareQuerySnapshots(a: QuerySnapshot, b: QuerySnapshot) {
  if (
    a.kind !== b.kind ||
    JSON.stringify(Object.entries(a.params).sort()) !==
      JSON.stringify(Object.entries(b.params).sort())
  )
    return null;
  return Object.fromEntries(
    [...new Set([...Object.keys(a.numbers), ...Object.keys(b.numbers)])].map(
      (k) => [
        k,
        typeof a.numbers[k] === "number" && typeof b.numbers[k] === "number"
          ? a.numbers[k]! - b.numbers[k]!
          : null,
      ],
    ),
  );
}
