// The signed record of specs/record.md: a small signed header, and a body tied
// to it by its CID.
//
// What this module cannot decide by itself is handed in by the caller:
// whether `pub` is a Zu signing key of `by` needs the DID document (Auth lane),
// and the `at` of the records listed in `prev` needs the records one holds.

import { Cid, DRISL } from "./cid.ts";
import { DecodeError, decode, encode, type Value, type ValueMap } from "./drisl.ts";
import type { Signer } from "./ed25519.ts";
import { isAcceptedDid, isKey, isType } from "./path.ts";
import { checkSignature, signMap } from "./signed.ts";

export interface Header extends ValueMap {
  $type: "record";
  v: 1;
  by: string;
  to?: string;
  type: string;
  key: string;
  /** Milliseconds since 1970, as reported by the signer. A bigint only beyond 2^53. */
  at: number | bigint;
  prev: Cid[];
  body: Cid | null;
  pub: string;
  sig: Uint8Array;
}

/** What the writer of a record chooses; the rest of the header follows from it. */
export interface RecordInput {
  by: string;
  to?: string;
  type: string;
  key: string;
  at: number;
  prev?: Cid[];
  /** The CID of the body, or null to remove the record at this path. */
  body: Cid | null;
}

/** `prev` as the header holds it: no duplicates, sorted by the binary CIDs. */
export function sortPrev(prev: readonly Cid[]): Cid[] {
  const sorted = prev.map((c) => Cid.fromBytes(c.bytes)).sort((a, b) => a.compare(b));
  return sorted.filter((cid, i) => i === 0 || !cid.equals(sorted[i - 1] as Cid));
}

export async function signRecord(input: RecordInput, signer: Signer): Promise<Header> {
  const unsigned: ValueMap = {
    $type: "record",
    v: 1,
    by: input.by,
    type: input.type,
    key: input.key,
    at: input.at,
    prev: sortPrev(input.prev ?? []),
    body: input.body,
    pub: signer.pub,
  };
  if (input.to !== undefined) unsigned.to = input.to;
  const header = await signMap(unsigned, signer);
  const problem = shapeProblem(header);
  if (problem) throw new Error(`cannot sign this record: ${problem}`);
  return header as Header;
}

/** The CID of a record: its whole header, `sig` included, in DRISL. */
export function recordCid(header: Header): Cid {
  return Cid.of(DRISL, encode(header));
}

/** The CID of a body, which is a map. */
export function bodyCid(body: ValueMap): Cid {
  return Cid.of(DRISL, encode(body));
}

/** Whether `bytes` are a DRISL map whose CID is the header's `body`. */
export function bodyMatches(header: Header, bytes: Uint8Array): boolean {
  if (!Cid.isCid(header.body)) return false;
  const body = Cid.fromBytes(header.body.bytes);
  if (body.codec !== DRISL || !body.matches(bytes)) return false;
  try {
    const value = decode(bytes);
    return typeof value === "object" && value !== null && !Array.isArray(value) && !(value instanceof Uint8Array) && !Cid.isCid(value);
  } catch (err) {
    if (err instanceof DecodeError) return false;
    throw err;
  }
}

// ------------------------------------------------------------ verifying

export type Invalid =
  | "shape" // not a header with every required field of the right type
  | "did" // `by` or `to` is not a DID of an accepted method
  | "path" // `type` or `key` is not valid
  | "prev" // `prev` has duplicates or is not sorted
  | "sig" // the signature does not verify under `pub`
  | "pub" // `pub` is not a Zu signing key of `by`
  | "at"; // `at` is not greater than the `at` of a record in `prev`

export type Verdict = { ok: true; cid: Cid } | { ok: false; invalid: Invalid; detail: string };

export interface VerifyContext {
  /** Whether `pub` is a Zu signing key of `by` for a record signed at `at` (specs/record.md "Keys and the DID Document"). */
  isKeyOf(by: string, pub: string, at: number | bigint): boolean | Promise<boolean>;
  /** The `at` of a record one holds, by its CID; undefined when not held. */
  atOf?(cid: Cid): number | bigint | undefined;
  /** Accept `did:web:localhost`, for tests and development. */
  dev?: boolean;
}

function isMap(v: Value | undefined): v is ValueMap {
  return typeof v === "object" && v !== null && !Array.isArray(v) && !(v instanceof Uint8Array) && !Cid.isCid(v);
}

function isInteger(v: Value | undefined): v is number | bigint {
  return typeof v === "bigint" || (typeof v === "number" && Number.isSafeInteger(v));
}

/** Why `value` is not a header shape, or undefined when it is one. */
function shapeProblem(value: Value): string | undefined {
  if (!isMap(value)) return "not a map";
  if (value.$type !== "record") return "$type is not record";
  if (value.v !== 1) return "v is not 1";
  for (const field of ["by", "type", "key", "pub"] as const) {
    if (typeof value[field] !== "string") return `${field} is not a string`;
  }
  if ("to" in value && typeof value.to !== "string") return "to is not a string";
  if (!isInteger(value.at)) return "at is not an integer";
  if (!Array.isArray(value.prev) || !value.prev.every(Cid.isCid)) return "prev is not a list of links";
  if (value.body !== null && !Cid.isCid(value.body)) return "body is neither a link nor null";
  if (!(value.sig instanceof Uint8Array)) return "sig is not bytes";
  return undefined;
}

/** Narrows a decoded value to a header, or says why it is not one. */
export function asHeader(value: Value): Header | string {
  return shapeProblem(value) ?? (value as Header);
}

/** Reads a header from its DRISL bytes; the CID of the record is the hash of exactly these bytes. */
export function decodeHeader(bytes: Uint8Array): Header | string {
  try {
    return asHeader(decode(bytes));
  } catch (err) {
    if (err instanceof DecodeError) return `not DRISL: ${err.message}`;
    throw err;
  }
}

/** The checks of specs/record.md "Verifying a Record", in its order. */
export async function verifyRecord(value: Value, ctx: VerifyContext): Promise<Verdict> {
  const fail = (invalid: Invalid, detail: string): Verdict => ({ ok: false, invalid, detail });
  const shape = shapeProblem(value);
  if (shape) return fail("shape", shape);
  const h = value as Header;
  const didOptions = ctx.dev ? { dev: true } : {};
  if (!isAcceptedDid(h.by, didOptions)) return fail("did", `by: ${h.by}`);
  if (h.to !== undefined && !isAcceptedDid(h.to, didOptions)) return fail("did", `to: ${h.to}`);
  if (!isType(h.type)) return fail("path", `type: ${h.type}`);
  if (!isKey(h.key)) return fail("path", `key: ${h.key}`);
  for (let i = 1; i < h.prev.length; i++) {
    if (Cid.fromBytes((h.prev[i - 1] as Cid).bytes).compare(Cid.fromBytes((h.prev[i] as Cid).bytes)) >= 0) {
      return fail("prev", "prev has duplicates or is not sorted");
    }
  }
  if (!checkSignature(h, h.pub)) return fail("sig", "signature does not verify under pub");
  if (!(await ctx.isKeyOf(h.by, h.pub, h.at))) return fail("pub", `${h.pub} is not a Zu signing key of ${h.by}`);
  for (const cid of h.prev) {
    const earlier = ctx.atOf?.(cid);
    if (earlier !== undefined && BigInt(h.at) <= BigInt(earlier)) {
      return fail("at", `at ${h.at} is not after ${earlier} of ${cid}`);
    }
  }
  return { ok: true, cid: recordCid(h) };
}

// ------------------------------------------------------------------ time

export const HOLD_BACK_MS = 5 * 60 * 1000;

/**
 * The `at` for a record about to be signed (specs/record.md "Time"): not below
 * the clock, after every record in `prev`, after every record this key signed before.
 */
export function nextAt(now: number, prevAts: readonly (number | bigint)[], lastSigned?: number | bigint): number {
  let at = BigInt(now);
  for (const p of prevAts) if (BigInt(p) + 1n > at) at = BigInt(p) + 1n;
  if (lastSigned !== undefined && BigInt(lastSigned) + 1n > at) at = BigInt(lastSigned) + 1n;
  if (at > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error("at beyond 2^53");
  return Number(at);
}

/** A record more than 5 minutes ahead of the clock is kept, but not acted on yet. */
export function isHeldBack(at: number | bigint, now: number): boolean {
  return BigInt(at) > BigInt(now) + BigInt(HOLD_BACK_MS);
}

// ----------------------------------------------- which record a path refers to

export interface Held {
  cid: Cid;
  header: Header;
}

export interface PathState {
  /** The records at the path that no other record at the path follows, most recent first. */
  current: Held[];
  /** The record the path refers to, or null when there is none or it was removed. */
  refersTo: Held | null;
}

/** The header of a held record, of any path and any individual, by the string form of its CID. */
export type Lookup = (cid: string) => Header | undefined;

/** The CIDs (as strings) of every record `from` follows, through `prev`, as far as `lookup` knows the records. */
export function followedBy(from: Header, lookup: Lookup): Set<string> {
  const seen = new Set<string>();
  const stack = [...from.prev];
  while (stack.length > 0) {
    const id = (stack.pop() as Cid).toString();
    if (seen.has(id)) continue;
    seen.add(id);
    const rec = lookup(id);
    if (rec) stack.push(...rec.prev);
  }
  return seen;
}

/** Most recent first: greater `at`, then greater CID. The order of query answers and of choosing between concurrent records. */
export function compareRecent(a: Held, b: Held): number {
  const byAt = BigInt(b.header.at) - BigInt(a.header.at);
  return byAt !== 0n ? (byAt > 0n ? 1 : -1) : b.cid.compare(a.cid);
}

/**
 * specs/record.md "Which Record a Path Refers To". `atPath` is every valid
 * record held at one path; `lookup` finds held records of any path, so that
 * "follows" can go through records at other paths.
 */
export function resolvePath(atPath: readonly Held[], lookup: Lookup): PathState {
  const replaced = atPath.length > 1 ? replacedAt(atPath, lookup) : undefined;
  const current = replaced ? atPath.filter((r) => !replaced.has(r.cid.toString())).sort(compareRecent) : [...atPath];
  const top = current[0];
  return { current, refersTo: top && top.header.body !== null ? top : null };
}

/**
 * The CIDs (as strings) of the records of `atPath` that another record of
 * `atPath` follows, as far as `lookup` knows the records between. A CID is
 * the hash of a header that lists the CIDs in `prev`, so no record follows
 * itself, and at least one record of a path is current. One walk from what
 * the records list answers for all of them: it does not go on past a record
 * of the path, whose own `prev` it walks from anyway, and it ends once every
 * record but one is replaced.
 */
function replacedAt(atPath: readonly Held[], lookup: Lookup): Set<string> {
  const here = new Set(atPath.map((r) => r.cid.toString()));
  const replaced = new Set<string>();
  const seen = new Set<string>();
  const walk: string[] = [];
  const reach = (prev: readonly Cid[]): void => {
    for (const cid of prev) {
      const id = cid.toString();
      if (seen.has(id)) continue;
      seen.add(id);
      if (here.has(id)) replaced.add(id);
      else walk.push(id);
    }
  };
  // What the records list themselves first: a path written one version after another ends here.
  for (const r of atPath) reach(r.header.prev);
  while (walk.length > 0 && replaced.size < here.size - 1) {
    const rec = lookup(walk.pop() as string);
    if (rec) reach(rec.prev);
  }
  return replaced;
}
