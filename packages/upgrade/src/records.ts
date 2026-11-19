// The record types the upgrade adds (pol's own, zumind 0110; README.md):
//
//   v02/record   by the city, to the city; key: the V0.2 id. A V0.2 record
//                kept as it was, byte for byte, which the city vouches for.
//   v02/roster   by the city, to the city; key: the V0.2 city's id. Who was
//                a resident, with which roles, on the day of the cut-over.
//   v02/from     by a person's did:zu, to the city; key: their V0.2 identity
//                number. The person's two-way link: their old key's statement
//                naming the new DID, inside a record the new DID signs.
//
// Each comes with the function that reads it back and says what holds, so a
// view can tell an archived record (the city's word) from one its author
// signed again (the author's word).

import { Cid, fromUtf8, type Header, RAW, type Signer, utf8, type ValueMap } from "@pol/zu";
import type { Kept } from "./corpus.ts";
import { type Entry, identityOf, isId, read, type Signed, signV2 } from "./v02.ts";

export const ARCHIVE_TYPE = "v02/record";
export const ROSTER_TYPE = "v02/roster";
export const FROM_TYPE = "v02/from";
/** The V0.2 type of the statement an old key signs, naming the new DID. */
export const SUCCESSOR = "id/successor";
/** Above this many bytes, the original text goes to a blob rather than into the body (a body is at most 1 MiB). */
export const INLINE_MAX = 900_000;

/** How the author of an archived record is known to be its author. */
export type Check =
  | "inception" // the signing key is the one the author's identity number comes from
  | "host" // V0.2's host kept it, and it checked the key against the author's DID on the way in
  | "none"; // no author: an inception that is not canonical

/** A file V0.2 kept: its SHA-256 as hex, which is also the digest of its blob CID. */
export interface KeptFile {
  readonly hash: string;
  readonly size: number;
  readonly mime: string;
}

const MIME = /^[a-z]+\/[A-Za-z0-9.+-]+$/;

/** The CID a file's bytes have as a blob, from V0.2's name for them (the SHA-256). */
export function blobCidOf(hash: string): Cid {
  const bytes = new Uint8Array(36);
  bytes.set([1, RAW, 0x12, 0x20]);
  for (let i = 0; i < 32; i++) bytes[4 + i] = Number.parseInt(hash.slice(2 * i, 2 * i + 2), 16);
  return Cid.fromBytes(bytes);
}

export const blobRefOf = (file: KeptFile): ValueMap => ({ $type: "blob", ref: blobCidOf(file.hash), mime: file.mime, size: file.size });

/**
 * The files a body names: each 64-hex string that `has` knows as a file V0.2
 * kept. The media type comes from a `mime` or `type` next to it, when there is one.
 */
export function filesIn(body: unknown, has: (hash: string) => number | undefined): KeptFile[] {
  const found = new Map<string, KeptFile>();
  const visit = (value: unknown, around: Record<string, unknown> | undefined): void => {
    if (typeof value === "string") {
      if (!isId(value) || found.has(value)) return;
      const size = has(value);
      if (size === undefined) return;
      const stated = [around?.mime, around?.type].find((m): m is string => typeof m === "string" && MIME.test(m));
      found.set(value, { hash: value, size, mime: stated ?? "application/octet-stream" });
    } else if (Array.isArray(value)) {
      for (const x of value) visit(x, undefined);
    } else if (value !== null && typeof value === "object") {
      const map = value as Record<string, unknown>;
      for (const x of Object.values(map)) visit(x, map);
    }
  };
  visit(body, undefined);
  return [...found.values()].sort((a, b) => (a.hash < b.hash ? -1 : 1));
}

// --------------------------------------------------------------- archive

export function checkOf(r: Signed): Check {
  return r.ownKey ? "inception" : r.author !== null ? "host" : "none";
}

/**
 * The body of a record's archive entry. Without `rawFile` the text goes in
 * the body; with it, in that blob (for a text above INLINE_MAX bytes).
 * No time of the import is in it, so the same record gives the same body.
 */
export function archiveBody(r: Kept, files: readonly KeptFile[], rawFile?: KeptFile): ValueMap {
  const { e } = r.rec;
  const body: ValueMap = { type: e.type, tags: [...r.tags], check: checkOf(r) };
  if (rawFile) body.rawFile = blobRefOf(rawFile);
  else body.raw = utf8(r.raw);
  if (r.author !== null) body.author = r.author;
  if (Number.isSafeInteger(e.at)) body.at = e.at;
  if (files.length > 0) body.files = files.map(blobRefOf);
  return body;
}

/** What an archive entry holds, once its original text verifies by V0.2's rules and is the record its key names. */
export interface Archived {
  readonly record: Signed;
  readonly check: Check;
  readonly tags: readonly string[];
}

/**
 * Reads an archive entry. `rawOf` gives the bytes of a blob when the text is
 * in one. A string says why the entry does not hold: whatever it claims, the
 * record inside must verify and be the one its key names.
 */
export function readArchive(header: Header, body: ValueMap, rawOf?: (cid: Cid) => Uint8Array | undefined): Archived | string {
  if (header.type !== ARCHIVE_TYPE) return "not an archive entry";
  if (header.to !== header.by) return "an archive entry is the city's, to itself";
  let bytes: Uint8Array | undefined;
  if (body.raw instanceof Uint8Array) bytes = body.raw;
  else {
    const file = body.rawFile as ValueMap | undefined;
    if (file && file.ref instanceof Cid) bytes = rawOf?.(file.ref);
  }
  if (!bytes) return "the original text is not here";
  const got = read(fromUtf8(bytes));
  if (typeof got === "string") return `the original does not verify: ${got}`;
  if (got.id !== header.key) return "the original is not the record the key names";
  const tags = Array.isArray(body.tags) ? body.tags.filter((t): t is string => typeof t === "string") : [];
  return { record: got, check: checkOf(got), tags };
}

// ---------------------------------------------------------------- roster

export type Role = "coordinator" | "curator" | "inviter";
const ROLES: readonly Role[] = ["coordinator", "curator", "inviter"];

export interface Member {
  readonly id: string;
  readonly roles: readonly Role[];
}

/** The roster V0.2's own code exports on the day of the cut-over (README.md "名册快照"). */
export interface Roster {
  readonly city: string;
  readonly at: number;
  readonly members: readonly Member[];
}

/** Reads a roster snapshot; throws on anything but the documented shape. Members come out sorted, each once. */
export function parseRoster(value: unknown): Roster {
  const fail = (why: string): never => {
    throw new Error(`not a V0.2 roster: ${why}`);
  };
  if (value === null || typeof value !== "object") return fail("not an object");
  const v = value as Record<string, unknown>;
  if (v.type !== "sibian-os/roster" || v.v !== 1) return fail('type is not "sibian-os/roster" v1');
  if (!isId(v.city)) return fail("city is not a V0.2 city id");
  if (typeof v.at !== "number" || !Number.isSafeInteger(v.at)) return fail("at is not whole milliseconds");
  if (!Array.isArray(v.members)) return fail("members is not a list");
  const members = new Map<string, Set<Role>>();
  for (const m of v.members as unknown[]) {
    const x = (m ?? {}) as Record<string, unknown>;
    if (!isId(x.id)) return fail("a member's id is not a V0.2 identity number");
    if (!Array.isArray(x.roles) || !x.roles.every((r) => ROLES.includes(r as Role))) return fail(`roles of ${x.id} are not known roles`);
    const held = members.get(x.id) ?? new Set<Role>();
    for (const r of x.roles as Role[]) held.add(r);
    members.set(x.id, held);
  }
  return {
    city: v.city,
    at: v.at,
    members: [...members.keys()].sort().map((id) => ({ id, roles: ROLES.filter((r) => members.get(id)?.has(r)) })),
  };
}

export function rosterBody(roster: Roster): ValueMap {
  return { city: roster.city, at: roster.at, members: roster.members.map((m) => ({ id: m.id, roles: [...m.roles] })) };
}

/** A roster as the city signed it; undefined when the body does not read as one. */
export function readRoster(body: ValueMap): Roster | undefined {
  try {
    return parseRoster({ type: "sibian-os/roster", v: 1, ...body });
  } catch {
    return undefined;
  }
}

// ------------------------------------------------------- the two-way link

/**
 * The statement an old key signs: a version 2 V0.2 record of type
 * id/successor, by the old identity, naming the new DID. Returned as the text
 * that goes into the v02/from body.
 */
export async function successorStatement(oldKey: Signer, oldId: string, did: string, at: number): Promise<string> {
  if (!isId(oldId)) throw new Error("not a V0.2 identity number");
  const entry: Entry = { v: 2, type: SUCCESSOR, by: oldId, key: `did:key:${oldKey.pub}`, deps: [], links: [], body: { did }, at };
  return JSON.stringify(await signV2(oldKey, entry));
}

export function fromBody(oldId: string, statement: string): ValueMap {
  return { id: oldId, statement: utf8(statement) };
}

/** How far a two-way link holds. */
export type Link =
  | { readonly ok: true; readonly id: string; readonly did: string; readonly check: Exclude<Check, "none"> }
  | { readonly ok: false; readonly why: string };

/**
 * Reads a v02/from record. The new DID's side is its signature on the header
 * (checked where records are verified); the old side is the statement: it
 * verifies by V0.2's rules, it is by the identity the key names, and it names
 * this record's `by`. Its key is the old identity's when the identity number
 * comes from it, or when `keyKnown` says V0.2's host took records of that
 * identity signed with it (a keyring of version 2 keeps only the signing key).
 */
export function readFrom(header: Header, body: ValueMap, keyKnown: (oldId: string, key: string) => boolean = () => false): Link {
  const no = (why: string): Link => ({ ok: false, why });
  if (header.type !== FROM_TYPE) return no("not a v02/from record");
  if (body.id !== header.key || !isId(header.key)) return no("the key is not the old identity number");
  if (!(body.statement instanceof Uint8Array)) return no("no statement");
  const got = read(fromUtf8(body.statement));
  if (typeof got === "string") return no(`the statement does not verify: ${got}`);
  const e = got.rec.e;
  if (e.type !== SUCCESSOR || e.by !== header.key) return no("the statement is not the old identity's");
  const named = e.body !== null && typeof e.body === "object" ? (e.body as { did?: unknown }).did : undefined;
  if (named !== header.by) return no("the statement names another DID");
  if (identityOf(e.key) === header.key) return { ok: true, id: header.key, did: header.by, check: "inception" };
  if (keyKnown(header.key, e.key)) return { ok: true, id: header.key, did: header.by, check: "host" };
  return no("the statement's key is not known to be the old identity's");
}
