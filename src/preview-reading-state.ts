// Only view preferences/coordinates live here, never bytes, credentials or URLs.
export type ReadingPosition = { x: number; y: number };
export type ReadingState = {
  version: string;
  source: boolean;
  originalSize: boolean;
  positions: Partial<Record<"preview" | "source" | "image", ReadingPosition>>;
};
const limit = 200;
const coordinate = (n: unknown) =>
  typeof n === "number" && Number.isFinite(n) && n >= 0
    ? Math.min(n, 100_000_000)
    : 0;
export const readingPosition = (value: unknown): ReadingPosition => {
  const p = value as Partial<ReadingPosition> | null;
  return { x: coordinate(p?.x), y: coordinate(p?.y) };
};
export const emptyReadingState = (version: string): ReadingState => ({
  version,
  source: false,
  originalSize: false,
  positions: {},
});
function clean(value: unknown): ReadingState | null {
  if (!value || typeof value !== "object") return null;
  const v = value as ReadingState;
  if (typeof v.version !== "string" || v.version.length > 4096) return null;
  const result = emptyReadingState(v.version);
  result.source = v.source === true;
  result.originalSize = v.originalSize === true;
  for (const mode of ["preview", "source", "image"] as const)
    if (v.positions?.[mode])
      result.positions[mode] = readingPosition(v.positions[mode]);
  return result;
}
export function createReadingStore(
  storage: Pick<Storage, "getItem" | "setItem"> | undefined,
  key: string,
) {
  let memory = new Map<string, ReadingState>();
  const load = () => {
    try {
      const raw = storage?.getItem(key);
      if (!raw || raw.length > 512 * 1024) return;
      const data = JSON.parse(raw);
      if (data.schema !== 1 || !Array.isArray(data.entries)) return;
      const next = new Map<string, ReadingState>();
      for (const row of data.entries.slice(-limit)) {
        if (
          !Array.isArray(row) ||
          typeof row[0] !== "string" ||
          row[0].length > 4096
        )
          continue;
        const state = clean(row[1]);
        if (state) next.set(row[0], state);
      }
      memory = next;
    } catch {
      /* Blocked/full storage keeps a bounded memory fallback. */
    }
  };
  load();
  return {
    read(id: string, version: string): ReadingState {
      load();
      const previous = memory.get(id);
      return structuredClone(
        previous?.version === version ? previous : emptyReadingState(version),
      );
    },
    write(id: string, value: ReadingState) {
      const state = clean(value);
      if (!state || id.length > 4096) return;
      load(); // Preserve other files updated by another tab before this write.
      memory.delete(id);
      memory.set(id, state);
      while (memory.size > limit) memory.delete(memory.keys().next().value!);
      let encoded = JSON.stringify({ schema: 1, entries: [...memory] });
      while (encoded.length > 512 * 1024 && memory.size) {
        memory.delete(memory.keys().next().value!);
        encoded = JSON.stringify({ schema: 1, entries: [...memory] });
      }
      try {
        storage?.setItem(key, encoded);
      } catch {}
    },
  };
}
