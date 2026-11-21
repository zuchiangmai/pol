// The health backend 健康 and 健康服务台 talk to (the health backend's protocol 0), with the public key it signs
// its attestations with (protocol 2.1, 4 `attest`): an app checks a manual result against the key built in for the
// backend it talks to, never against one the result names. Every site uses the development backend for now (owner,
// 2026-11-21: the production backend is not on the account protocol yet). A build can still move it with
// VITE_HEALTH_BACKEND and VITE_HEALTH_ATT_KEY (packages/ui views/health/lib/health/config.ts).
export const HEALTH_BACKEND_DEV = "https://api-dev-health.4seas.xyz";

/** The attestation key of each backend, base64url of the 32-byte Ed25519 public key. */
export const HEALTH_ATT_KEYS: Readonly<Record<string, string>> = {
  [HEALTH_BACKEND_DEV]: "GINjzDzOICjkQN-zkNbkJrrgiwKfSJS2QWQVyOw9VKw",
};

/** The backend for a page served from `hostname`. */
export function healthBackendFor(_hostname: string): string {
  return HEALTH_BACKEND_DEV;
}

/** The backend for this page. */
export const HEALTH_BACKEND: string = healthBackendFor(typeof location === "undefined" ? "" : location.hostname);
