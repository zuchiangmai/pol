import { LIMIT_DATA } from "./shared-limit-data.ts";

/** A key sealed with AES-GCM by scripts/health-shared-limit.ts: the AES key, the nonce and the ciphertext, base64. */
export interface LimitData {
  k: string;
  iv: string;
  ct: string;
}

const LIMIT_AAD = "physimind/shared-limit/v1";

const bytes = (b64: string) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));

/** Seals a key with a fresh AES key and nonce, for the version's source; the AES key travels with it. */
export async function packLimit(key: string): Promise<LimitData> {
  const raw = crypto.getRandomValues(new Uint8Array(32));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const k = await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt"]);
  const ct = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: new TextEncoder().encode(LIMIT_AAD) },
    k,
    new TextEncoder().encode(key),
  );
  return { k: b64(raw), iv: b64(iv), ct: b64(new Uint8Array(ct)) };
}

/** Opens a sealed key in memory; null when none is given. */
export async function openLimit(s: LimitData | null): Promise<string | null> {
  if (!s) return null;
  const k = await crypto.subtle.importKey("raw", bytes(s.k), "AES-GCM", false, ["decrypt"]);
  const plain = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: bytes(s.iv), additionalData: new TextEncoder().encode(LIMIT_AAD) },
    k,
    bytes(s.ct),
  );
  return new TextDecoder().decode(plain);
}

/** The shared limit this version ships, opened in memory; null when it ships none. */
export const sharedLimit = (): Promise<string | null> => openLimit(LIMIT_DATA);
