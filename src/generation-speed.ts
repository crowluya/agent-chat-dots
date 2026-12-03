import { t as translate } from "./i18n.ts";
import type { TaskLog } from "./api";

/** One producer-owned model attempt snapshot. decode_ms runs from first
 * generated token to generation completion; task/tool wall time is excluded. */
export interface GenerationMetric {
  version: 1;
  step_id: string;
  attempt_id: string;
  output_tokens: number;
  decode_ms: number;
}

export function generationSpeed(
  rows: TaskLog[],
  includeStreaming = false,
): number | null {
  const samples = new Map<string, GenerationMetric | null | undefined>();
  const ordered = [
    ...new Map(
      rows.map((row) => [JSON.stringify([row.task_id, row.seq]), row]),
    ).values(),
  ].sort((a, b) => a.seq - b.seq);
  for (const row of ordered) {
    if (row.type !== "generation_metrics") continue;
    if (row.input?.version !== 1) return null;
    const value = row.input;
    if (
      value.phase !== undefined &&
      !["generating", "complete"].includes(String(value.phase))
    )
      return null;
    if (
      typeof value.step_id !== "string" ||
      !value.step_id ||
      typeof value.attempt_id !== "string" ||
      !value.attempt_id
    )
      return null;
    const key = JSON.stringify([row.task_id, value.step_id, value.attempt_id]);
    if (value.measurement === "unavailable") {
      if (
        (value.output_tokens === null ||
          (Number.isSafeInteger(value.output_tokens) &&
            Number(value.output_tokens) >= 0)) &&
        (value.decode_ms === null ||
          (Number.isSafeInteger(value.decode_ms) &&
            Number(value.decode_ms) >= 0)) &&
        (value.output_tokens === null || value.decode_ms === null)
      ) {
        // DSH counts only steps carrying BOTH provider usage and timing.
        // An unavailable replacement must remove a previously timed snapshot.
        samples.set(key, undefined);
        continue;
      }
      return null;
    }
    if (value.measurement !== undefined && value.measurement !== "observed")
      return null;
    if (value.phase === "generating" && !includeStreaming) {
      samples.set(key, undefined);
      continue;
    }
    // New snapshots replace old ones, including invalidation by a bad sample.
    samples.set(
      key,
      Number.isSafeInteger(value.output_tokens) &&
        Number(value.output_tokens) >= 0 &&
        Number.isSafeInteger(value.decode_ms) &&
        Number(value.decode_ms) >= 0
        ? (value as unknown as GenerationMetric)
        : null,
    );
  }
  if (!samples.size || [...samples.values()].some((sample) => sample === null))
    return null;
  let output = 0,
    duration = 0;
  for (const sample of samples.values()) {
    if (sample === undefined) continue;
    output += sample!.output_tokens;
    duration += sample!.decode_ms;
    if (!Number.isSafeInteger(output) || !Number.isSafeInteger(duration))
      return null;
  }
  return duration > 0 ? output / (duration / 1000) : null;
}

export function formatGenerationSpeed(speed: number | null): string {
  if (speed === null || !Number.isFinite(speed) || speed < 0) return "—";
  return String(speed >= 10 ? Math.round(speed) : Math.round(speed * 10) / 10);
}

// Waiting for a new provider usage sample keeps the confirmed phase average.
// It never labels that completed measurement as a live sample.
export function generationPresentation(rows: TaskLog[], active: boolean) {
  const streaming = rows.filter(
    (row) =>
      row.type === "generation_metrics" && row.input?.phase === "generating",
  );
  if (active && streaming.length) {
    const speed = generationSpeed(streaming, true);
    if (speed !== null) return { speed, label: translate("实时") };
    // A new attempt's explicit pending sample does not invalidate other,
    // completed attempts. Recompute from this snapshot rather than retaining a
    // displayed value, so removals, revoked access and invalid data still clear.
    const confirmed = streaming.every(
      (row) => row.input?.measurement === "unavailable",
    )
      ? generationSpeed(rows)
      : null;
    return {
      speed: confirmed,
      label: confirmed === null ? translate("待用量") : translate("阶段均速"),
    };
  }
  const speed = generationSpeed(rows);
  return {
    speed,
    label: active
      ? speed === null
        ? translate("待用量")
        : translate("阶段均速")
      : translate("均速"),
  };
}
