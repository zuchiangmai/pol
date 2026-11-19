// The short number both devices show when an identity is handed from one to
// the other (V0.2: 请核对两台设备上的数字是否一致). specs/login.md leaves what
// the person compares open; pol's way: six digits from the SHA-256 of the
// public key in the code and the sealing page's own public key (`epk`). The
// giving device knows both once it has sealed; the receiving device once the
// sealed message arrives. Someone who photographed the code and sent first
// sealed with another key, so the new device shows another number, and the
// person does not take that identity.

import { concat, decode, sha256, utf8 } from "@pol/zu";

const LABEL = utf8("pol-login-check-1");

/** The six digits for a code's public key and the sealer's. */
export function checkNumber(codeKey: Uint8Array, epk: Uint8Array): string {
  const h = sha256(concat(LABEL, codeKey, epk));
  const n = (((h[0] ?? 0) << 24) | ((h[1] ?? 0) << 16) | ((h[2] ?? 0) << 8) | (h[3] ?? 0)) >>> 0;
  return String(n % 1_000_000).padStart(6, "0");
}

/** As the page shows it: two groups of three. */
export const spaced = (digits: string): string => `${digits.slice(0, 3)} ${digits.slice(3)}`;

/** The sealer's public key in a sealed message (specs/login.md "Sealing the Key"); undefined when it is not one. */
export function epkOf(sealed: Uint8Array): Uint8Array | undefined {
  try {
    const v: unknown = decode(sealed);
    if (typeof v !== "object" || v === null || Array.isArray(v) || v instanceof Uint8Array) return undefined;
    const { $type, epk } = v as Record<string, unknown>;
    return $type === "sealed" && epk instanceof Uint8Array && epk.length === 65 ? epk : undefined;
  } catch {
    return undefined;
  }
}
