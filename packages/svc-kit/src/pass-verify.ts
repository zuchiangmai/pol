import {
  CAP_GRANT_TYPE,
  type Cid,
  DRISL,
  decode,
  ed25519DidKeyToMultikey,
  type Header,
  isHeldBack,
  type PassGrant,
  parsePassGrant,
  type Value,
} from "@pol/zu";

export interface StoredPassStoreView {
  current(type: string, key: string): { readonly cid: Cid } | undefined;
  isGone(cid: Cid): boolean;
  getBody(body: Cid): Uint8Array | undefined;
}

export interface PassStorageReader {
  releaseHeldBack(nowMs: number): void;
  find(cid: Cid): { readonly store: StoredPassStoreView; readonly header: Header } | undefined;
  readonly catalog: {
    anyBody(body: Cid): Uint8Array | undefined;
  };
}

export type StoredPassCheck =
  | { readonly ok: true; readonly giver: string; readonly grant: PassGrant }
  | { readonly ok: false; readonly reason: string };

export function verifyStoredPass(
  storage: PassStorageReader | undefined,
  city: string,
  holderDid: string,
  capCid: Cid | undefined,
  nowMs: number,
): StoredPassCheck {
  if (!storage) return { ok: false, reason: "storage unavailable" };
  if (capCid === undefined) return { ok: false, reason: "missing cap CID" };
  const nowInt = Math.trunc(nowMs);
  storage.releaseHeldBack(nowInt);
  const found = storage.find(capCid);
  if (!found) return { ok: false, reason: "cap/grant record not found" };
  const { store, header } = found;
  if (isHeldBack(header.at, nowInt)) return { ok: false, reason: "cap/grant record held back" };
  if (header.type !== CAP_GRANT_TYPE || header.body === null) return { ok: false, reason: "cap/grant removed" };
  if (ed25519DidKeyToMultikey(header.by) !== undefined) return { ok: false, reason: "cap/grant issuer invalid" };
  if (header.to !== city) return { ok: false, reason: "cap/grant issuer or city mismatch" };
  const active = store.current(CAP_GRANT_TYPE, header.key);
  if (!active?.cid.equals(capCid) || store.isGone(capCid)) {
    return { ok: false, reason: "cap/grant superseded or revoked" };
  }
  const bodyBytes = store.getBody(header.body) ?? storage.catalog.anyBody(header.body);
  if (!bodyBytes || header.body.codec !== DRISL || !header.body.matches(bodyBytes)) {
    return { ok: false, reason: "cap/grant body missing" };
  }
  let decoded: Value;
  try {
    decoded = decode(bodyBytes);
  } catch {
    return { ok: false, reason: "cap/grant body malformed" };
  }
  const parsed = parsePassGrant(decoded);
  if (typeof parsed === "string") return { ok: false, reason: parsed };
  if (parsed.who !== holderDid) return { ok: false, reason: "cap/grant holder mismatch" };
  if (parsed.end !== undefined && BigInt(parsed.end) <= BigInt(nowInt)) {
    return { ok: false, reason: "cap/grant expired" };
  }
  return { ok: true, giver: header.by, grant: parsed };
}
