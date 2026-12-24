import { base32 } from "@pol/health-kit/account";

export function encodeIdentity(uid: string, pk: Uint8Array): string {
  if (!/^[0-9a-f]{64}$/.test(uid)) throw new RangeError("uid");
  if (pk.length !== 32) throw new RangeError("pk");
  return `SBH1:${uid.toUpperCase()}:${base32(pk)}`;
}
