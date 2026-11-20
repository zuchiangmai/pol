// 签名信封: a statement an app signs as the person for a service outside the
// city, and never writes. It is a record header the person's key signs on the
// spot (ctx.keys.sign) and its body, each in DRISL and base64url, in JSON:
//
//   { "format": "zu-record", "record": "<header>", "body": "<body>" }
//
// The header links no body (body: null); its key is the SHA-256 of the body's
// DRISL bytes, 64 lower-case hex digits, which binds the body to it. An app
// runs in its compartment with its own copy of the Zu code, and the kernel
// does not take that copy's CIDs for its own, so nothing the app hands to
// ctx.keys.sign or ctx.store.verify carries a CID. The service checks the key
// is the body's hash, the signature holds under `pub`, and `pub` is one of
// the signer's keys in their DID document. 健康 signs its requests to the health
// backend this way (health/key, health/self, health/seca), and 健康服务台 its
// desk operations and the results staff enter (health/desk, health/result).
// Signing asks nothing in a dialog unless the device marks the type sensitive.

import {
  base64urlDecode,
  base64urlEncode,
  Cid,
  checkSignature,
  decode,
  decodeHeader,
  encode,
  type Header,
  sha256,
  toHex,
  type Value,
  type ValueMap,
} from "@pol/zu";
import type { Sign } from "./ticket.ts";
import type { Envelope } from "./views/envelope.ts";

export type { Envelope };

/** What a body may hold: JSON's values, numbers as safe integers (DRISL has no lossless float for these bodies). */
export type Json = string | number | boolean | null | readonly Json[] | { readonly [k: string]: Json };

/** The body as DRISL takes it; throws on what a body may not hold. */
function toValue(x: unknown, at: string): Value {
  if (x === null || typeof x === "string" || typeof x === "boolean") return x;
  if (typeof x === "number") {
    if (!Number.isSafeInteger(x)) throw new TypeError(`${at}: ${x} is not a safe integer`);
    return x;
  }
  if (Array.isArray(x)) return x.map((v, i) => toValue(v, `${at}[${i}]`));
  if (typeof x === "object" && Object.getPrototypeOf(x) === Object.prototype) {
    const out: ValueMap = {};
    for (const [k, v] of Object.entries(x)) if (v !== undefined) out[k] = toValue(v, `${at}.${k}`);
    return out;
  }
  throw new TypeError(`${at}: not a value a body may hold`);
}

/** The key an envelope's header carries for `bytes`, its body in DRISL. */
export const bodyKey = (bytes: Uint8Array): string => toHex(sha256(bytes));

/** Signs `body` as `by` under `type`, now. */
export async function signEnvelope(
  sign: Sign,
  by: string,
  type: string,
  at: number,
  body: { readonly [k: string]: unknown },
): Promise<Envelope> {
  const bytes = encode(toValue(body, "body") as ValueMap);
  // No body link and no prev: the header holds no CID, so the kernel's copy of the Zu code signs it as it is, and
  // this bundle's encodes what comes back (its prev, an empty array either copy writes the same).
  const header = await sign({ by, type, key: bodyKey(bytes), at, body: null });
  return { format: "zu-record", record: base64urlEncode(encode({ ...header, prev: [] })), body: base64urlEncode(bytes) };
}

/** What an opened envelope says: who signed it, when, and the body as JSON. */
export interface Opened {
  readonly by: string;
  readonly at: number;
  readonly body: { readonly [k: string]: Json };
}

function toJson(v: Value): Json | undefined {
  if (v === null || typeof v === "string" || typeof v === "boolean") return v;
  if (typeof v === "number") return Number.isFinite(v) ? v : undefined;
  if (typeof v === "bigint" || v instanceof Uint8Array || v instanceof Cid) return undefined;
  if (Array.isArray(v)) {
    const out: Json[] = [];
    for (const x of v) {
      const j = toJson(x);
      if (j === undefined) return undefined;
      out.push(j);
    }
    return out;
  }
  const out: { [k: string]: Json } = {};
  for (const [k, x] of Object.entries(v as ValueMap)) {
    const j = toJson(x as Value);
    if (j === undefined) return undefined;
    out[k] = j;
  }
  return out;
}

/**
 * Reads an envelope of `type` and checks its signature with `verify` (ctx.store.verify: against the signer's DID
 * document). "bad": not one, or not of this type, or its body is not the one signed; "unverified": the signature
 * does not hold against the signer's keys, or those keys could not be read just now.
 */
export async function openEnvelope(
  raw: unknown,
  type: string,
  verify: (header: Header) => Promise<boolean>,
): Promise<({ ok: true } & Opened) | { ok: false; why: "bad" | "unverified" }> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, why: "bad" };
  const env = raw as Record<string, unknown>;
  if (env.format !== "zu-record" || typeof env.record !== "string" || typeof env.body !== "string") return { ok: false, why: "bad" };
  let headerBytes: Uint8Array;
  let bodyBytes: Uint8Array;
  try {
    headerBytes = base64urlDecode(env.record);
    bodyBytes = base64urlDecode(env.body);
  } catch {
    return { ok: false, why: "bad" };
  }
  const header = decodeHeader(headerBytes);
  if (typeof header === "string" || header.type !== type || header.prev.length || header.to !== undefined) return { ok: false, why: "bad" };
  if (typeof header.at !== "number" || header.body !== null || header.key !== bodyKey(bodyBytes)) return { ok: false, why: "bad" };
  let body: Json | undefined;
  try {
    body = toJson(decode(bodyBytes));
  } catch {
    return { ok: false, why: "bad" };
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) return { ok: false, why: "bad" };
  // The signature is checked here first, under the key the header names: one that does not hold is never going to
  // (dropped, "bad"). Only whether that key is the signer's waits on their DID document ("unverified": try later).
  if (!checkSignature(header, header.pub)) return { ok: false, why: "bad" };
  if (!(await verify(header))) return { ok: false, why: "unverified" };
  return { ok: true, by: header.by, at: header.at, body: body as { readonly [k: string]: Json } };
}
