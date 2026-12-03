import { useCallback, useSyncExternalStore } from "react";
import { metricEvents, EMPTY_METRICS } from "./metrics-events";

export function useTaskMetrics(user: string, workspace: string, task?: string) {
  const subscribe = useCallback(
    (listener: () => void) =>
      task ? metricEvents.subscribe(user, workspace, task, listener) : () => {},
    [user, workspace, task],
  );
  const snapshot = useCallback(
    () => (task ? metricEvents.get(user, workspace, task) : EMPTY_METRICS),
    [user, workspace, task],
  );
  return useSyncExternalStore(subscribe, snapshot, () => EMPTY_METRICS);
}
