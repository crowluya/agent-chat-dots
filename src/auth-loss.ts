import {
  sessionEpoch,
  sessionIdentity,
  sameSession,
} from "./browser-session.ts";

let pending: { epoch: number; promise: Promise<void> } | undefined;
// A resource/connector 401 is not proof that the application login expired.
// Confirm with the session endpoint, coalescing concurrent failures. Never
// replay the original request (especially a write), or log out on network/5xx.
export function reportUnauthorized(confirmed = false): Promise<void> {
  const epoch = sessionEpoch(),
    identity = sessionIdentity();
  const current = () =>
    epoch === sessionEpoch() && (!identity || sameSession(identity));
  if (confirmed) {
    if (current()) window.dispatchEvent(new Event("agent-chat:auth-expired"));
    return Promise.resolve();
  }
  if (pending?.epoch === epoch) return pending.promise;
  const promise = (async () => {
    await Promise.resolve();
    try {
      const response = await fetch("/app/session", {
        credentials: "same-origin",
        signal: AbortSignal.timeout(10000),
        headers: identity ? { "X-App-Session": identity.generation } : {},
      });
      if (!current()) return;
      if (response.status === 401) {
        window.dispatchEvent(new Event("agent-chat:auth-expired"));
      } else if (response.ok && identity) {
        const value = await response.json();
        if (
          current() &&
          value.identity &&
          (value.identity.generation !== identity.generation ||
            value.identity.connectionId !== identity.connectionId ||
            value.identity.principalId !== identity.principalId)
        )
          window.dispatchEvent(new Event("agent-chat:session-changed"));
      }
    } catch {
      /* Unreachable or malformed is not an authentication verdict. */
    } finally {
      if (pending?.epoch === epoch) pending = undefined;
    }
  })();
  pending = { epoch, promise };
  return promise;
}
