// V0.2's signed records, read and verified by V0.2's own rules (sibian-os
// ARCHITECTURE.md "System shape"), so that a record V0.2 accepted is accepted here and
// a record V0.2 refused is refused here. test/fixtures/v02-vectors.json is
// V0.2's test/vectors.json, copied as it is.
//
//   a record   { e, s }       version 2: s is Ed25519 over JCS(e), base64url
//              { e, proof }   version 3: W3C Data Integrity, eddsa-jcs-2022
//   e          { v, type, by, key, deps, links, body, at }
//   its id     SHA-256 of JCS(e), 64 lowercase hex digits
//
// An identity number is the id of the identity's inception record, which has
// one canonical form, so it follows from the key alone.

import {
  base58Decode,
  base58Encode,
  base64urlDecode,
  base64urlEncode,
  concat,
  fromMultikey,
  type Signer,
  sha256,
  toHex,
  utf8,
  verify,
} from "@pol/zu";

/** The entry of a V0.2 record: what is signed. */
export interface Entry {
  readonly v: number;
  readonly type: string;
  readonly by: string | null;
  readonly key: string;
  readonly deps: readonly string[];
  readonly links: readonly string[];
  readonly body: unknown;
  readonly at: number;
}

export interface Proof {
  readonly type?: unknown;
  readonly cryptosuite?: unknown;
  readonly verificationMethod?: unknown;
  readonly created?: unknown;
  readonly proofPurpose?: unknown;
  readonly proofValue?: unknown;
}

/** A V0.2 record as parsed from JSON. */
export interface Rec {
  readonly e: Entry;
  readonly s?: string;
  readonly proof?: readonly Proof[];
}

/** V0.2's verdicts (src/lib/record.js `intrinsic`), and "unparseable" for text that is not JSON. */
export type Verdict = "ok" | "malformed" | "badkey" | "signature" | "unparseable";

export const INCEPTION = "id/inception";
export const PRESENT = "id/present";
/** Nesting V0.2 allows in one record (src/lib/record.js RECORD_DEPTH). */
export const RECORD_DEPTH = 399;
const MAX_DEPTH = 400;
const B58_MAX = 128;
const HEX64 = /^[0-9a-f]{64}$/;
const SIG = /^[A-Za-z0-9_-]{85}[AQgw]$/;
const PROOF_VALUE = /^z[1-9A-HJ-NP-Za-km-z]{80,90}$/;
const DI_TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{1,3})?Z$/;
const ED25519_PREFIX = "did:key:z";

export const isId = (text: unknown): text is string => typeof text === "string" && HEX64.test(text);

// ------------------------------------------------------------------- JCS

/**
 * RFC 8785 as V0.2 writes it (src/lib/sign.js `jcs`): keys in UTF-16 code
 * unit order, which is what sort() does; numbers and strings as
 * JSON.stringify writes them; undefined members left out.
 */
export function jcs(value: unknown): string {
  const canon = (v: unknown, depth: number): string => {
    if (depth > MAX_DEPTH) throw new RangeError(`jcs: nested deeper than ${MAX_DEPTH}`);
    if (Array.isArray(v)) return `[${v.map((x) => canon(x, depth + 1)).join(",")}]`;
    if (v !== null && typeof v === "object") {
      const o = v as Record<string, unknown>;
      return `{${Object.keys(o)
        .filter((k) => o[k] !== undefined)
        .sort()
        .map((k) => `${JSON.stringify(k)}:${canon(o[k], depth + 1)}`)
        .join(",")}}`;
    }
    return JSON.stringify(v) as string;
  };
  return canon(value, 0);
}

/** The id of a V0.2 entry: SHA-256 of its JCS bytes, as hex. */
export function fingerprint(entry: unknown): string {
  return toHex(sha256(utf8(jcs(entry))));
}

/** The identity number that `key` (a did:key) has in V0.2: the id of its canonical inception record. */
export function identityOf(key: string): string {
  return fingerprint({ v: 2, type: INCEPTION, by: null, key, deps: [], links: [], body: {}, at: 0 });
}

// ------------------------------------------------------------------ keys

/** The 32 bytes of an Ed25519 did:key, or undefined when it is not one (src/lib/did.js `keyBytes`). */
export function keyBytes(key: unknown): Uint8Array | undefined {
  if (typeof key !== "string" || !key.startsWith(ED25519_PREFIX) || key.length - ED25519_PREFIX.length > B58_MAX) return undefined;
  try {
    return fromMultikey(key.slice("did:key:".length));
  } catch {
    return undefined;
  }
}

export const didKeyOf = (publicKey: Uint8Array): string => `did:key:z${base58Encode(concat(Uint8Array.of(0xed, 0x01), publicKey))}`;

// --------------------------------------------------------------- reading

/** Nested deeper than `max` (arrays and objects count; the outermost is 1)? Walks no further than max + 1. */
function deeper(value: unknown, max: number): boolean {
  const todo: [unknown, number][] = [[value, 1]];
  while (todo.length > 0) {
    const [x, d] = todo.pop() as [unknown, number];
    if (x === null || typeof x !== "object") continue;
    if (d > max) return true;
    for (const y of Object.values(x)) if (y !== null && typeof y === "object") todo.push([y, d + 1]);
  }
  return false;
}

/** Parses one line of text; undefined when it is not JSON. */
export function parse(text: string): unknown {
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed;
  } catch {
    return undefined;
  }
}

const strs = (x: unknown): x is string[] => Array.isArray(x) && x.every((s) => typeof s === "string" && s.length <= 128);

/** Version 3: the author's Data Integrity proof, whose verificationMethod ends in the entry's key (src/lib/sign.js `authorProof`). */
export function authorProof(rec: Rec): Proof | undefined {
  const { e, proof } = rec;
  if (e?.v !== 3 || !Array.isArray(proof) || typeof e.key !== "string" || !e.key.startsWith("did:key:")) return undefined;
  const mk = e.key.slice("did:key:".length);
  for (const p of proof.slice(0, 8)) {
    const vm = typeof p?.verificationMethod === "string" ? p.verificationMethod : "";
    if (!vm.endsWith(`#${mk}`)) continue;
    const did = vm.slice(0, -mk.length - 1);
    if (did === `did:key:${mk}` || (did.startsWith("did:webvh:") && typeof e.by === "string" && did.endsWith(`:u:${e.by.slice(0, 16)}`)))
      return p;
  }
  return undefined;
}

/** The bytes a version 3 proof signs: SHA-256 of the proof's configuration, then of the entry, both in JCS. */
function diBytes(config: unknown, entry: unknown): Uint8Array {
  return concat(sha256(utf8(jcs(config))), sha256(utf8(jcs(entry))));
}

/** Whether the signature verifies under the entry's key (src/lib/sign.js `opened`). */
function opened(rec: Rec): boolean {
  const pub = keyBytes(rec.e.key);
  if (!pub) return false;
  try {
    if (rec.e.v === 3) {
      const p = authorProof(rec);
      if (!p || typeof p.proofValue !== "string" || !p.proofValue.startsWith("z")) return false;
      const { proofValue, ...config } = p;
      const text = proofValue.slice(1);
      if (text.length > B58_MAX) return false;
      return verify(pub, diBytes(config, rec.e), base58Decode(text));
    }
    return typeof rec.s === "string" && verify(pub, utf8(jcs(rec.e)), base64urlDecode(rec.s));
  } catch {
    return false;
  }
}

/** V0.2's checks of one record by itself: its shape, its key and its signature (src/lib/record.js `intrinsic`). */
export function intrinsic(value: unknown): Verdict {
  if (value === null || typeof value !== "object" || deeper(value, RECORD_DEPTH)) return "malformed";
  const rec = value as Rec;
  const e = rec.e as Partial<Entry> | undefined;
  if (e === null || typeof e !== "object") return "malformed";
  let signedShape: boolean;
  if (e.v === 3) {
    const p = authorProof(rec);
    signedShape =
      p !== undefined &&
      p.type === "DataIntegrityProof" &&
      p.cryptosuite === "eddsa-jcs-2022" &&
      p.proofPurpose === "assertionMethod" &&
      typeof p.created === "string" &&
      DI_TIME.test(p.created) &&
      typeof p.proofValue === "string" &&
      PROOF_VALUE.test(p.proofValue) &&
      e.type !== INCEPTION &&
      e.type !== PRESENT &&
      !("s" in rec);
  } else {
    signedShape = e.v === 2 && typeof rec.s === "string" && SIG.test(rec.s);
  }
  if (
    !signedShape ||
    typeof e.type !== "string" ||
    e.type === "" ||
    e.type.length > 64 ||
    (e.by !== null && typeof e.by !== "string") ||
    typeof e.key !== "string" ||
    !strs(e.deps) ||
    !strs(e.links) ||
    e.deps.length > 64 ||
    e.links.length > 64 ||
    typeof e.at !== "number" ||
    !Number.isFinite(e.at) ||
    e.body === undefined
  )
    return "malformed";
  if (!keyBytes(e.key)) return "badkey";
  if (!opened(rec)) return "signature";
  return "ok";
}

/** The canonical inception: time 0, no deps, no links, an empty body (src/lib/record.js `canonicalInception`). */
export function canonicalInception(e: Entry): boolean {
  return (
    e.type === INCEPTION &&
    e.by === null &&
    e.at === 0 &&
    e.deps.length === 0 &&
    e.links.length === 0 &&
    e.body !== null &&
    typeof e.body === "object" &&
    !Array.isArray(e.body) &&
    Object.keys(e.body).length === 0
  );
}

/** One verified V0.2 record, with the text it was read from. */
export interface Signed {
  /** The id: SHA-256 of JCS(e). */
  readonly id: string;
  /** The record as it was kept, without the line break. */
  readonly raw: string;
  readonly rec: Rec;
  /** The author's identity number: `by`, or for an inception the record's own id. */
  readonly author: string | null;
  /** True when the signing key is the one the author's identity number comes from. */
  readonly ownKey: boolean;
}

/** Reads and verifies one kept line; a verdict when it does not hold. */
export function read(raw: string): Signed | Exclude<Verdict, "ok"> {
  const value = parse(raw);
  if (value === undefined) return "unparseable";
  const verdict = intrinsic(value);
  if (verdict !== "ok") return verdict;
  const rec = value as Rec;
  const id = fingerprint(rec.e);
  const author = rec.e.type === INCEPTION ? (canonicalInception(rec.e) ? id : null) : rec.e.by;
  return { id, raw, rec, author, ownKey: author !== null && identityOf(rec.e.key) === author };
}

// --------------------------------------------------------------- signing

/** Signs a version 2 record, as V0.2 signs an inception or a statement made in person (src/lib/record.js `make2`). */
export async function signV2(signer: Signer, entry: Entry): Promise<Rec> {
  const s = base64urlEncode(await signer.sign(utf8(jcs(entry))));
  return { e: entry, s };
}

/** Signs a version 3 record with a did:key verification method (src/lib/sign.js `diSeal`); for fixtures and tests. */
export async function signV3(signer: Signer, entry: Entry): Promise<Rec> {
  const mk = signer.pub;
  const config = {
    type: "DataIntegrityProof",
    cryptosuite: "eddsa-jcs-2022",
    verificationMethod: `did:key:${mk}#${mk}`,
    created: new Date(entry.at).toISOString(),
    proofPurpose: "assertionMethod",
  };
  const proofValue = `z${base58Encode(await signer.sign(diBytes(config, entry)))}`;
  return { e: entry, proof: [{ ...config, proofValue }] };
}
