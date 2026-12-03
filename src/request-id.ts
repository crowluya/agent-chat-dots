// Tailscale IPs served over HTTP are not secure contexts. getRandomValues is
// available there while crypto.randomUUID is restricted to secure contexts.
export function newRequestID(
  source: Pick<Crypto, "getRandomValues"> = globalThis.crypto,
) {
  const value = source.getRandomValues(new Uint8Array(16));
  value[6] = (value[6] & 15) | 64;
  value[8] = (value[8] & 63) | 128;
  const hex = [...value].map((n) => n.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
