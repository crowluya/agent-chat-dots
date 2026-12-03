import test from "node:test";
import assert from "node:assert/strict";
import type { TaskLog } from "../src/api.ts";
import {
  generationSpeed,
  generationPresentation,
  formatGenerationSpeed,
} from "../src/generation-speed.ts";
const metric = (
  seq: number,
  output_tokens: number,
  decode_ms: number,
  step_id = "s1",
  attempt_id = "a1",
  task_id = "task",
): TaskLog => ({
  task_id,
  seq,
  type: "generation_metrics",
  input: { version: 1, step_id, attempt_id, output_tokens, decode_ms },
});
test("DSH speed is output divided by summed generation seconds, not mean step speed or task wall time", () => {
  assert.equal(
    generationSpeed([metric(1, 100, 1000), metric(2, 100, 3000, "s2")]),
    50,
  );
  assert.equal(generationSpeed([metric(1, 0, 1000)]), 0);
  assert.equal(generationSpeed([]), null);
  assert.equal(generationSpeed([metric(1, 100, 0)]), null);
});
test("snapshot replacement, replay, out of order delivery, and retry identity do not double count", () => {
  const rows = [
    metric(1, 50, 1000),
    metric(2, 100, 1000),
    metric(3, 50, 1000, "s1", "retry"),
  ];
  assert.equal(generationSpeed(rows), 75);
  assert.equal(generationSpeed([...rows].reverse()), 75);
  assert.equal(generationSpeed([...rows, ...rows]), 75);
  assert.equal(
    generationSpeed([
      metric(1, 100, 1000),
      metric(1, 50, 1000, "s1", "a1", "other-task"),
    ]),
    75,
  );
});
test("untrusted tool/text output never becomes telemetry, and malformed later measurements do not revive old speed", () => {
  for (const bad of [-1, Infinity, NaN, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal(
      generationSpeed([metric(1, 100, 1000), metric(2, bad, 1000)]),
      null,
    );
    assert.equal(
      generationSpeed([metric(1, 100, 1000), metric(2, 100, bad)]),
      null,
    );
  }
  const m = metric(1, 100, 1000);
  assert.equal(
    generationSpeed([{ ...m, type: "tool_result", output: "85 toks/s" }]),
    null,
  );
  assert.equal(
    generationSpeed([{ ...m, input: { ...m.input, version: 2 } }]),
    null,
  );
  assert.equal(
    generationSpeed([{ ...m, input: { ...m.input, decode_ms: "1000" } }]),
    null,
  );
  assert.equal(
    generationSpeed([
      metric(1, Number.MAX_SAFE_INTEGER, 1000),
      metric(2, 1, 1000, "other"),
    ]),
    null,
  );
});
test("speed uses DSH rounding with the exact toks/s unit added by the UI", () => {
  assert.equal(formatGenerationSpeed(85.3), "85");
  assert.equal(formatGenerationSpeed(9.14), "9.1");
  assert.equal(formatGenerationSpeed(0), "0");
  for (const v of [null, NaN, Infinity, -1])
    assert.equal(formatGenerationSpeed(v), "—");
});

test("explicitly unavailable steps are omitted like DSH, while corrupt data invalidates the badge", () => {
  const unavailable = {
    ...metric(2, 100, 1000, "s2"),
    input: {
      version: 1,
      step_id: "s2",
      attempt_id: "a1",
      output_tokens: 300,
      decode_ms: null,
      measurement: "unavailable",
    },
  };
  assert.equal(generationSpeed([metric(1, 850, 10000), unavailable]), 85);
  assert.equal(generationSpeed([unavailable]), null);
  assert.equal(
    generationSpeed([metric(1, 850, 10000, "s2"), unavailable]),
    null,
  );
  assert.equal(
    generationSpeed([
      metric(1, 850, 10000),
      { ...unavailable, input: { ...unavailable.input, output_tokens: -1 } },
    ]),
    null,
  );
});

test("live samples update speed; waiting shows confirmed phase average and partial usage never becomes final", () => {
  const completed = metric(1, 850, 10000);
  const partial = {
    ...metric(2, 100, 1000, "next"),
    input: { ...metric(2, 100, 1000, "next").input, phase: "generating" },
  };
  const waiting = {
    ...partial,
    input: {
      ...partial.input,
      output_tokens: null,
      decode_ms: null,
      measurement: "unavailable",
    },
  };
  assert.deepEqual(generationPresentation([completed], true), {
    speed: 85,
    label: "阶段均速",
  });
  assert.deepEqual(generationPresentation([completed, waiting], true), {
    speed: 85,
    label: "阶段均速",
  });
  assert.deepEqual(generationPresentation([completed, partial], true), {
    speed: 100,
    label: "实时",
  });
  assert.deepEqual(generationPresentation([completed, partial], false), {
    speed: 85,
    label: "均速",
  });
  assert.equal(generationSpeed([partial]), null);
  assert.equal(generationSpeed([partial], true), 100);
  const replaced = {
    ...partial,
    input: { ...partial.input, output_tokens: 240, decode_ms: 2000 },
  };
  assert.deepEqual(generationPresentation([completed, replaced], true), {
    speed: 120,
    label: "实时",
  });
});

test("repeated generation/tool cycles retain real completed averages while new usage is pending", () => {
  const completed = (seq: number, tokens: number, ms: number) => ({
    ...metric(seq, tokens, ms, `step-${seq}`),
    input: {
      ...metric(seq, tokens, ms, `step-${seq}`).input,
      phase: "complete",
      measurement: "observed",
    },
  });
  const pending = (seq: number): TaskLog => ({
    ...metric(seq, 0, 0, `step-${seq}`),
    input: {
      version: 1,
      step_id: `step-${seq}`,
      attempt_id: "a1",
      output_tokens: null,
      decode_ms: null,
      phase: "generating",
      measurement: "unavailable",
    },
  });
  assert.deepEqual(generationPresentation([pending(1)], true), {
    speed: null,
    label: "待用量",
  });
  const snapshots = [
    [completed(1, 100, 1000)],
    [completed(1, 100, 1000), pending(2)],
    [completed(1, 100, 1000), completed(2, 200, 3000)],
    [completed(1, 100, 1000), completed(2, 200, 3000), pending(3)],
    [completed(1, 100, 1000), completed(2, 200, 3000), completed(3, 500, 4000)],
  ];
  assert.deepEqual(
    snapshots.map((rows) => generationPresentation(rows, true).speed),
    [100, 100, 75, 75, 100],
  );
  // Losing or replacing the only confirmed sample cannot resurrect old data.
  assert.equal(generationPresentation([pending(1)], true).speed, null);
  assert.equal(generationPresentation([], true).speed, null);
  const invalidated = {
    ...pending(1),
    input: { ...pending(1).input, phase: "complete" },
  };
  assert.equal(
    generationPresentation([completed(1, 100, 1000), invalidated], true).speed,
    null,
  );
  for (const input of [
    { ...pending(2).input, output_tokens: -1 },
    { ...pending(2).input, version: 999 },
    { ...pending(2).input, measurement: "observed" },
  ])
    assert.equal(
      generationPresentation(
        [completed(1, 100, 1000), { ...pending(2), input }],
        true,
      ).speed,
      null,
    );
  assert.equal(
    generationPresentation([completed(1, 100, 1000), pending(2)], false).speed,
    100,
  );
});
