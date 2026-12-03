export type RequestPriority = "foreground" | "background";

// Keep capacity for opening a chat and sending/uploading even while many old
// cards become visible together. A slot covers the response body, not headers.
export function createRequestScheduler({ max = 6, background = 2 } = {}) {
  type Job = {
    priority: RequestPriority;
    signal?: AbortSignal;
    start: () => void;
    cancel: () => void;
  };
  const queue: Job[] = [];
  let running = 0,
    backgroundRunning = 0;
  const drain = () => {
    while (running < max) {
      let index = queue.findIndex((job) => job.priority === "foreground");
      if (index < 0 && backgroundRunning < background) index = 0;
      if (index < 0 || index >= queue.length) return;
      const [job] = queue.splice(index, 1);
      job.start();
    }
  };
  return {
    run<T>(
      operation: () => Promise<T>,
      {
        priority = "foreground",
        signal,
        onQueued,
      }: {
        priority?: RequestPriority;
        signal?: AbortSignal;
        onQueued?: (promote: () => void) => void;
      } = {},
    ): Promise<T> {
      if (signal?.aborted) return Promise.reject(signal.reason);
      return new Promise((resolve, reject) => {
        const job: Job = {
          priority,
          signal,
          cancel() {
            const index = queue.indexOf(job);
            if (index < 0) return;
            queue.splice(index, 1);
            signal?.removeEventListener("abort", job.cancel);
            reject(signal?.reason);
          },
          start() {
            signal?.removeEventListener("abort", job.cancel);
            if (signal?.aborted) {
              reject(signal.reason);
              return;
            }
            running++;
            const startedPriority = job.priority;
            if (startedPriority === "background") backgroundRunning++;
            // Invoke synchronously so signal ownership is established before
            // another consumer can cancel a shared request.
            let result: Promise<T>;
            try {
              result = operation();
            } catch (error) {
              result = Promise.reject(error);
            }
            result.then(resolve, reject).finally(() => {
              running--;
              if (startedPriority === "background") backgroundRunning--;
              drain();
            });
          },
        };
        queue.push(job);
        signal?.addEventListener("abort", job.cancel, { once: true });
        onQueued?.(() => {
          if (!queue.includes(job)) return;
          job.priority = "foreground";
          drain();
        });
        drain();
      });
    },
  };
}
export const networkRequests = createRequestScheduler();
