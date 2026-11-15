// "Signing Data" in specs/cryptography.md: everything signed with a Zu
// signing key is a map with `$type` and `v`, encoded in DRISL without its
// `sig` field, signed as it is, with the 64 signature bytes put back as `sig`.

import { encode, type Value, type ValueMap } from "./drisl.ts";
import { fromMultikey, type Signer, verify } from "./ed25519.ts";

/** The kinds of signed data defined so far, with their version. */
export const SIGNED_KINDS = { record: 1, auth: 1 } as const;
export type SignedKind = keyof typeof SIGNED_KINDS;

export type Unsigned<T extends ValueMap> = Omit<T, "sig">;

/** The bytes that are signed: the map without `sig`, in DRISL. */
export function signingBytes(map: ValueMap): Uint8Array {
  const { sig: _sig, ...rest } = map;
  return encode(rest);
}

function assertKind(map: ValueMap): void {
  const kind = map.$type;
  if (typeof kind !== "string" || typeof map.v !== "number") {
    throw new Error("signed data states its $type and v");
  }
}

/** Signs `map`, which must state its `$type` and `v` and must not have `sig` yet. */
export async function signMap<T extends ValueMap>(map: T, signer: Signer): Promise<T & { sig: Uint8Array }> {
  assertKind(map);
  if ("sig" in map) throw new Error("map already has a sig");
  const sig = await signer.sign(encode(map));
  return { ...map, sig };
}

/** Whether `map.sig` is a valid signature over the rest of `map` under the multikey `pub`. */
export function checkSignature(map: ValueMap, pub: string): boolean {
  const sig: Value | undefined = map.sig;
  if (!(sig instanceof Uint8Array)) return false;
  let key: Uint8Array;
  try {
    key = fromMultikey(pub);
  } catch {
    return false;
  }
  return verify(key, signingBytes(map), sig);
}
