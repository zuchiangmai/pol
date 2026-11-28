// The record types the upgrade adds (pol's own, zumind 0110; README.md):
//
//   v02/record   by the city, to the city; key: the V0.2 id. A V0.2 record
//                kept as it was, byte for byte, which the city vouches for.
//   v02/roster   by the city, to the city; key: the V0.2 city's id. Who was
//                a resident, with which roles, on the day of the cut-over.
//   v02/from     by a person's did:zu, to the city; key: their V0.2 identity
//                number. The person's two-way link: their old key's statement
//                naming the new DID, inside a record the new DID signs.
//   v02/link     by the city, to the city; key: a V0.2 identity number; body
//                { id, did }. The city's word that this DID continues the old
//                identity: the v02/from that holds (the earliest, when two
//                do). Apps cannot verify a v02/from themselves, so they read
//                this (packages/app-kit kinds/v02.ts).
//   <class>/<kind>, the record's own type (zumind 0165)
//                by the city, to the city; key: asKey(author, type, key). The
//                city's reading of one V0.2 record in V0.3's shape: the record
//                its author would sign on upgrading, of that record's own type
//                (ev/event for an event), with people named by stand-ins
//                (did:v02:<V0.2 id>), until the author signs their own. Its
//                body is that record's body, whose `v02` says where it came
//                from: { id, at, cut?, by, key, from, listed? }: the V0.2
//                record's id and time, the author's V0.2 identity id, the key
//                the author's record has, the V0.2 records it came from, and
//                for an event whether V0.2's calendar showed it (asBody). That
//                `by` is what marks a reading: no record its author signs has
//                it.
//   v02-<class>/<kind>, v02/as
//                what readings were typed as before (zumind 0159; before that
//                every reading was v02/as). A city imported then holds them;
//                the next run signs each reading under its own type and
//                removes the old record (host.ts).
//
// Each comes with the function that reads it back and says what holds, so a
// view can tell an archived record (the city's word) from one its author
// signed again (the author's word).

import { base32Encode, Cid, fromUtf8, type Header, RAW, type Signer, sha256, toHex, utf8, type ValueMap } from "@pol/zu";
import type { Conversion } from "./convert.ts";
import type { Corpus, Kept } from "./corpus.ts";
import { type Entry, identityOf, isId, read, type Signed, signV2 } from "./v02.ts";
import { type Candidate, type DidRefusal, didKey, LOG_MAX, mergeWitness } from "./webvh.ts";

export const ARCHIVE_TYPE = "v02/record";
export const ROSTER_TYPE = "v02/roster";
export const FROM_TYPE = "v02/from";
/** The type every reading had before zumind 0159: only read to move what a city imported then (host.ts). */
export const AS_BEFORE = "v02/as";
export const LINK_TYPE = "v02/link";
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

/** How V0.2 shows an archive item (src/lib/arc.js `archive`): its state, as only the marks V0.2's `markable` allows set it, and whether it is private. */
export interface ItemVerdict {
  readonly state: "open" | "hide" | "drop";
  readonly private: boolean;
}

/** The roster V0.2's own code exports on the day of the cut-over (README.md "名册快照"). */
export interface Roster {
  readonly city: string;
  readonly at: number;
  readonly members: readonly Member[];
  /**
   * Each archive item's verdict, by V0.2 id, as V0.2's own arc.js gave it at
   * the cut-over (scripts/export-roster.mjs). Undefined for a snapshot made
   * without it: then a mark by anyone but an item's author is undecided.
   */
  readonly items?: ReadonlyMap<string, ItemVerdict>;
  /**
   * The city's events V0.2 had deleted (polis/trash, as V0.2's own ev.js
   * `events` judged it: the latest by someone who could review then), by
   * V0.2 id. Undefined for a snapshot made without it.
   */
  readonly trashed?: ReadonlySet<string>;
  /**
   * The city's events V0.2's calendar showed at the cut-over (ev.js `events`
   * and `inCity`: public, not cancelled), by V0.2 id. Undefined for a
   * snapshot made without it.
   */
  readonly listed?: ReadonlySet<string>;
  /**
   * The apps V0.2 installed without a record, by V0.2 app id: `builtin`, its
   * own default apps (catalog.js DEFAULTS), and `city`, the city's default
   * installs (polis.js c.defaults). Undefined for a snapshot made without it.
   */
  readonly defaults?: { readonly builtin: readonly string[]; readonly city: readonly string[] };
  /**
   * The city's Social Layer records V0.2 counted at the cut-over (src/lib/sola.js, solaauto.js, solahosts.ts: the
   * newest of each by someone who could manage or review then, every skip by a reviewer then), by V0.2 id.
   * Undefined for a snapshot made without it.
   */
  readonly sola?: ReadonlySet<string>;
}

const STATES = ["open", "hide", "drop"] as const;

/** Reads the `trashed` of a roster snapshot; throws on anything but a list of V0.2 ids. */
export function parseTrashed(value: unknown): Set<string> {
  if (!Array.isArray(value) || !value.every(isId)) throw new Error("not a V0.2 roster: trashed is not a list of V0.2 ids");
  return new Set(value as string[]);
}

/** V0.2's app ids: a built-in app's name, or a workshop app's x and 12 hex digits (src/lib/polis.js BUILTIN_ID, APP_ID). */
const V02_APP = /^(?:[a-z][a-z0-9-]{1,31}|x[0-9a-f]{12})$/;

/** Reads the `listed` of a roster snapshot; throws on anything but a list of V0.2 ids. */
export function parseListed(value: unknown): Set<string> {
  if (!Array.isArray(value) || !value.every(isId)) throw new Error("not a V0.2 roster: listed is not a list of V0.2 ids");
  return new Set(value as string[]);
}

/** Reads the `sola` of a roster snapshot; throws on anything but a list of V0.2 ids. */
export function parseSola(value: unknown): Set<string> {
  if (!Array.isArray(value) || !value.every(isId)) throw new Error("not a V0.2 roster: sola is not a list of V0.2 ids");
  return new Set(value as string[]);
}

/** Reads the `defaults` of a roster snapshot; throws on anything but { builtin, city }, each a list of V0.2 app ids. */
export function parseDefaults(value: unknown): { builtin: string[]; city: string[] } {
  const v = (value ?? {}) as Record<string, unknown>;
  const ids = (x: unknown): x is string[] => Array.isArray(x) && x.every((a) => typeof a === "string" && V02_APP.test(a));
  if (!ids(v.builtin) || !ids(v.city)) throw new Error("not a V0.2 roster: defaults is not { builtin, city } of V0.2 app ids");
  return { builtin: [...v.builtin], city: [...v.city] };
}

/** Reads the `items` of a roster snapshot; throws on anything but a list of { id, state, private }. */
export function parseItems(value: unknown): Map<string, ItemVerdict> {
  if (!Array.isArray(value)) throw new Error("not a V0.2 roster: items is not a list");
  const out = new Map<string, ItemVerdict>();
  const items: readonly unknown[] = value;
  for (const x of items) {
    const i = (x ?? {}) as Record<string, unknown>;
    if (!isId(i.id) || !STATES.includes(i.state as ItemVerdict["state"]) || typeof i.private !== "boolean")
      throw new Error("not a V0.2 roster: an item is not { id, state, private }");
    out.set(i.id, { state: i.state as ItemVerdict["state"], private: i.private });
  }
  return out;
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
  const memberList: readonly unknown[] = v.members;
  for (const m of memberList) {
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
    ...(v.items === undefined ? {} : { items: parseItems(v.items) }),
    ...(v.trashed === undefined ? {} : { trashed: parseTrashed(v.trashed) }),
    ...(v.listed === undefined ? {} : { listed: parseListed(v.listed) }),
    ...(v.defaults === undefined ? {} : { defaults: parseDefaults(v.defaults) }),
    ...(v.sola === undefined ? {} : { sola: parseSola(v.sola) }),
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

// --------------------------------------------------- the city's reading

/** The type a reading of a record of `type` had under zumind 0159 (`v02-ev/event` for `ev/event`): only read to move them (host.ts). */
export const asTypeBefore = (type: string): string => `v02-${type}`;
/** Whether a type is one readings had before zumind 0165: `v02-<class>/<kind>`. */
export const isAsTypeBefore = (type: string): boolean => type.startsWith("v02-");
/** The type a type of zumind 0159 stood for: `ev/event` for `v02-ev/event`; undefined for any other. */
export const standsForBefore = (type: string): string | undefined => (isAsTypeBefore(type) ? type.slice(4) : undefined);

/** Whether a body the city signed is a reading's (zumind 0165): its v02 names the author's V0.2 identity. */
export function isReadingBody(body: ValueMap | undefined): boolean {
  const v02 = body?.v02;
  return v02 !== null && typeof v02 === "object" && !Array.isArray(v02) && typeof (v02 as ValueMap).by === "string";
}

/** How a person is named in a reading: their V0.2 id, whether or not they have upgraded, so entries do not change. */
export const standIn = (oldId: string): string => `did:v02:${oldId}`;

/** The key of a reading: one per author, V0.3 type and V0.3 key. Readers do not parse it. */
export const asKey = (author: string, type: string, key: string): string => toHex(sha256(utf8(`${author}\n${type}\n${key}`)));

/**
 * The body of a reading for a conversion made with stand-ins (zumind 0165): the body its author would sign, whose
 * `v02` (the V0.2 id and time, and `cut` when there is one) also says the author's V0.2 identity id (`by`), the key
 * the author's record has (`key`), the V0.2 records it comes from (`from`), and for an event whether V0.2's calendar
 * showed it (`listed`; false when that is not known).
 */
export function asBody(c: Conversion, listed?: ReadonlySet<string>): ValueMap {
  const was = (c.body.v02 as ValueMap | undefined) ?? {};
  const v02: ValueMap = { ...was, by: c.author, key: c.key, from: [...c.from] };
  if (c.type === "ev/event") v02.listed = listed?.has(c.from[0] as string) ?? false;
  return { ...c.body, v02 };
}

/**
 * A reading of zumind 0159 (type v02-<class>/<kind>, body { type, key, author, at, body, from, listed? }) as the
 * reading of zumind 0165 has it: undefined when it does not read as one.
 */
export function asBodyFromBefore(body: ValueMap | undefined): { type: string; body: ValueMap } | undefined {
  if (!body || typeof body.type !== "string" || typeof body.key !== "string" || typeof body.author !== "string") return undefined;
  const inner = body.body;
  if (inner === null || typeof inner !== "object" || Array.isArray(inner) || inner instanceof Uint8Array) return undefined;
  const was = (inner as ValueMap).v02;
  if (was === null || typeof was !== "object" || Array.isArray(was) || was instanceof Uint8Array) return undefined;
  const v02: ValueMap = { ...(was as ValueMap), by: body.author, key: body.key, from: Array.isArray(body.from) ? body.from : [] };
  if (typeof body.listed === "boolean") v02.listed = body.listed;
  return { type: body.type, body: { ...(inner as ValueMap), v02 } };
}

// ---------------------------------------------------------- default apps

/** V0.2's apps that came over with pol (market/<name>, the same names), by V0.2 id. */
export const POL_APPS: readonly string[] = [
  "archive",
  "bulletin",
  "clock",
  "curate",
  "echo",
  "embassy",
  "events",
  "garden",
  "health",
  "health-desk",
  "live",
  "local",
  "plaza",
  "poap",
  "podcast",
  "podcast-r2",
  "post",
  "sola",
  "spaces",
  "tape",
  "zutalk",
];

/** The publisher of the apps that come with pol (packages/app-workshop POL). */
export const POL = "pol";

/** An app's ID as the workshop computes it (packages/device market.ts appId; a test holds the two together). */
export const appIdOf = (publisher: string, name: string): string => base32Encode(sha256(utf8(`${publisher}\u0000${name}`))).slice(0, 26);

/** V0.2's default apps that pol ships, in order: its own defaults, then the city's; and those with no V0.3 app. */
export function defaultApps(defaults: { readonly builtin: readonly string[]; readonly city: readonly string[] }): {
  names: string[];
  none: string[];
} {
  const all = [...new Set([...defaults.builtin, ...defaults.city])];
  return { names: all.filter((a) => POL_APPS.includes(a)), none: all.filter((a) => !POL_APPS.includes(a)) };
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

// ------------------------------------------------- whose key is whose

/** The type of V0.2's record that carries a person's did:webvh log and its witness proofs. */
export const DID_TYPE = "id/did";

/** What V0.2's server kept beside the tag files for did:webvh (KEEP/did/<scid>.witness.json and .log.jsonl). */
export interface DidFiles {
  /** SCID → the witness proofs file. */
  readonly witness: ReadonlyMap<string, unknown>;
  /** Logs a watcher fetched (no record carries them). */
  readonly logs: readonly unknown[];
}

const scidOf = (log: unknown): string | undefined => {
  const first = Array.isArray(log) ? (log[0] as { parameters?: { scid?: unknown } } | undefined) : undefined;
  return typeof first?.parameters?.scid === "string" ? first.parameters.scid : undefined;
};

/**
 * The did:webvh logs V0.2 kept for each identity: those its id/did records
 * carry (by that identity, signed: who signed is checked against the log in
 * `keyCheckOf`), and the logs V0.2's server stored on their own, each with every
 * witness proof kept for its SCID.
 */
export function didLogs(corpus: Corpus, files: DidFiles = { witness: new Map(), logs: [] }): Map<string, Candidate[]> {
  const out = new Map<string, Candidate[]>();
  const add = (id: string, c: Candidate): void => {
    out.set(id, [...(out.get(id) ?? []), c]);
  };
  for (const r of corpus.records.values()) {
    if (r.rec.e.type !== DID_TYPE || r.author === null || r.author !== r.rec.e.by) continue;
    const body = r.rec.e.body as { log?: unknown; witness?: unknown } | null;
    if (body === null || typeof body !== "object" || !Array.isArray(body.log) || body.log.length > LOG_MAX) continue;
    const scid = scidOf(body.log);
    add(r.author, {
      log: body.log,
      witness: mergeWitness(body.witness, scid ? files.witness.get(scid) : undefined),
      signedBy: r.rec.e.key,
    });
  }
  for (const log of files.logs) {
    const id = (Array.isArray(log) ? (log[0] as { state?: { id?: unknown } }) : undefined)?.state?.id;
    const acct = typeof id === "string" ? id.split(":").at(-1) : undefined;
    // A stored log names only the first 16 digits; the identity is the one the corpus knows by them.
    const owner = acct ? [...out.keys(), ...authorsOf(corpus)].find((x) => x.startsWith(acct)) : undefined;
    const scid = scidOf(log);
    if (owner) add(owner, { log, witness: scid ? files.witness.get(scid) : undefined });
  }
  return out;
}

const authorsOf = (corpus: Corpus): string[] => [...new Set([...corpus.records.values()].flatMap((r) => (r.author ? [r.author] : [])))];

/** Whether a key is an identity's: the key its number comes from, or a key its did:webvh counts now. */
export type KeyVerdict = { readonly ok: true; readonly check: "inception" | "did" } | { readonly ok: false; readonly code: DidRefusal };
export type KeyCheck = (oldId: string, key: string) => KeyVerdict;

/**
 * The key check V0.2 makes (server/state.py key_ok), from V0.2's own evidence:
 * the inception key, or a key in the current assertionMethod of the
 * identity's canonical did:webvh log, verified here entry by entry.
 */
export function keyCheckOf(logs: ReadonlyMap<string, readonly Candidate[]>, now?: number): KeyCheck {
  const cache = new Map<string, KeyVerdict>();
  return (oldId, key) => {
    if (identityOf(key) === oldId) return { ok: true, check: "inception" };
    const k = `${oldId} ${key}`;
    const hit = cache.get(k);
    if (hit) return hit;
    const got = didKey(logs.get(oldId) ?? [], oldId, key, now);
    const verdict: KeyVerdict = typeof got === "string" ? { ok: false, code: got } : { ok: true, check: "did" };
    cache.set(k, verdict);
    return verdict;
  };
}

/**
 * Why a two-way link does not hold, as a code a page can show (README.md
 * 「升级的回答」), besides the did:webvh ones (DidRefusal):
 *   not-a-link            the record is not a v02/from, or its key is not the old identity number
 *   statement-unverified  the old key's statement is missing or does not verify by V0.2's rules
 *   statement-not-theirs  the statement is not the old identity's id/successor
 *   statement-other-did   the statement names another DID than the one that signed the link
 */
export type LinkRefusal = "not-a-link" | "statement-unverified" | "statement-not-theirs" | "statement-other-did" | DidRefusal;

/** How far a two-way link holds. */
export type Link =
  | { readonly ok: true; readonly id: string; readonly did: string; readonly check: "inception" | "did" }
  | { readonly ok: false; readonly code: LinkRefusal; readonly why: string };

/** The operator's words for each refusal (a page shows its own words for the code). */
export const LINK_WHY: Readonly<Record<LinkRefusal, string>> = {
  "not-a-link": "not a v02/from record of an old identity number",
  "statement-unverified": "the statement does not verify",
  "statement-not-theirs": "the statement is not the old identity's",
  "statement-other-did": "the statement names another DID",
  "no-did-log": "the statement's key is not the inception key, and V0.2's data holds no did:webvh log for this identity",
  "did-log-invalid": "no did:webvh log V0.2 kept for this identity verifies",
  "did-log-forked": "V0.2 kept two different did:webvh logs for this identity",
  "did-deactivated": "the identity's did:webvh is deactivated",
  "key-not-current": "the statement's key is not in the identity's did:webvh now",
};

/**
 * Reads a v02/from record. The new DID's side is its signature on the header
 * (checked where records are verified); the old side is the statement: it
 * verifies by V0.2's rules, it is by the identity the key names, and it names
 * this record's `by`. Its key is the old identity's when the identity number
 * comes from it (a keyring of version 1), or when `keyCheck` finds it in the
 * identity's did:webvh as V0.2 kept it (version 2 keeps only the signing key).
 */
export function readFrom(header: Header, body: ValueMap, keyCheck?: KeyCheck): Link {
  const no = (code: LinkRefusal, detail = ""): Link => ({ ok: false, code, why: `${LINK_WHY[code]}${detail}` });
  if (header.type !== FROM_TYPE) return no("not-a-link");
  if (body.id !== header.key || !isId(header.key)) return no("not-a-link");
  if (!(body.statement instanceof Uint8Array)) return no("statement-unverified");
  const got = read(fromUtf8(body.statement));
  if (typeof got === "string") return no("statement-unverified", `: ${got}`);
  const e = got.rec.e;
  if (e.type !== SUCCESSOR || e.by !== header.key) return no("statement-not-theirs");
  const named = e.body !== null && typeof e.body === "object" ? (e.body as { did?: unknown }).did : undefined;
  if (named !== header.by) return no("statement-other-did");
  if (identityOf(e.key) === header.key) return { ok: true, id: header.key, did: header.by, check: "inception" };
  const verdict = keyCheck?.(header.key, e.key) ?? { ok: false, code: "no-did-log" as const };
  if (verdict.ok) return { ok: true, id: header.key, did: header.by, check: verdict.check };
  return no(verdict.code);
}
