// Queueing and uncertain delivery are not evidence of an Agent working.
export function chatWorking(states: (string | undefined)[]) {
  return states.some((state) =>
    [
      "running",
      "in_progress",
      "dispatched",
      "sending",
      "prepared",
      "saving",
    ].includes(state || ""),
  );
}
