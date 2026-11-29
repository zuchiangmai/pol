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
