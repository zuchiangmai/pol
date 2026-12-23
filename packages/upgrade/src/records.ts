import { base32Encode, Cid, fromUtf8, type Header, RAW, type Signer, sha256, toHex, utf8, type ValueMap } from "@pol/zu";
import type { Conversion } from "./convert.ts";
import type { Corpus, Kept } from "./corpus.ts";
import { type Entry, identityOf, isId, read, type Signed, signV2 } from "./v02.ts";
import { type Candidate, type DidRefusal, didKey, LOG_MAX, mergeWitness } from "./webvh.ts";

export const ARCHIVE_TYPE = "v02/record";
export const ROSTER_TYPE = "v02/roster";
export const FROM_TYPE = "v02/from";
export const AS_BEFORE = "v02/as";
export const LINK_TYPE = "v02/link";
export const SUCCESSOR = "id/successor";
export const INLINE_MAX = 900_000;

export type Check = "inception" | "host" | "none";

export interface KeptFile {
  readonly hash: string;
  readonly size: number;
  readonly mime: string;
}

const MIME = /^[a-z]+\/[A-Za-z0-9.+-]+$/;

export function blobCidOf(hash: string): Cid {
  const bytes = new Uint8Array(36);
  bytes.set([1, RAW, 0x12, 0x20]);
  for (let i = 0; i < 32; i++) bytes[4 + i] = Number.parseInt(hash.slice(2 * i, 2 * i + 2), 16);
  return Cid.fromBytes(bytes);
}

export const blobRefOf = (file: KeptFile): ValueMap => ({ $type: "blob", ref: blobCidOf(file.hash), mime: file.mime, size: file.size });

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

export function checkOf(r: Signed): Check {
  return r.ownKey ? "inception" : r.author !== null ? "host" : "none";
}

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

export interface Archived {
  readonly record: Signed;
  readonly check: Check;
  readonly tags: readonly string[];
}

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

export type Role = "coordinator" | "curator" | "inviter";
const ROLES: readonly Role[] = ["coordinator", "curator", "inviter"];

export interface Member {
  readonly id: string;
  readonly roles: readonly Role[];
}

export interface ItemVerdict {
  readonly state: "open" | "hide" | "drop";
  readonly private: boolean;
}

export interface Roster {
  readonly city: string;
  readonly at: number;
  readonly members: readonly Member[];
  readonly items?: ReadonlyMap<string, ItemVerdict>;
  readonly trashed?: ReadonlySet<string>;
  readonly listed?: ReadonlySet<string>;
  readonly defaults?: { readonly builtin: readonly string[]; readonly city: readonly string[] };
  readonly sola?: ReadonlySet<string>;
}

const STATES = ["open", "hide", "drop"] as const;

export function parseTrashed(value: unknown): Set<string> {
  if (!Array.isArray(value) || !value.every(isId)) throw new Error("not a V0.2 roster: trashed is not a list of V0.2 ids");
  return new Set(value as string[]);
}

const V02_APP = /^(?:[a-z][a-z0-9-]{1,31}|x[0-9a-f]{12})$/;

export function parseListed(value: unknown): Set<string> {
  if (!Array.isArray(value) || !value.every(isId)) throw new Error("not a V0.2 roster: listed is not a list of V0.2 ids");
  return new Set(value as string[]);
}

export function parseSola(value: unknown): Set<string> {
  if (!Array.isArray(value) || !value.every(isId)) throw new Error("not a V0.2 roster: sola is not a list of V0.2 ids");
  return new Set(value as string[]);
}

export function parseDefaults(value: unknown): { builtin: string[]; city: string[] } {
  const v = (value ?? {}) as Record<string, unknown>;
  const ids = (x: unknown): x is string[] => Array.isArray(x) && x.every((a) => typeof a === "string" && V02_APP.test(a));
  if (!ids(v.builtin) || !ids(v.city)) throw new Error("not a V0.2 roster: defaults is not { builtin, city } of V0.2 app ids");
  return { builtin: [...v.builtin], city: [...v.city] };
}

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

export function readRoster(body: ValueMap): Roster | undefined {
  try {
    return parseRoster({ type: "sibian-os/roster", v: 1, ...body });
  } catch {
    return undefined;
  }
}

export const asTypeBefore = (type: string): string => `v02-${type}`;
export const isAsTypeBefore = (type: string): boolean => type.startsWith("v02-");
export const standsForBefore = (type: string): string | undefined => (isAsTypeBefore(type) ? type.slice(4) : undefined);

export function isReadingBody(body: ValueMap | undefined): boolean {
  const v02 = body?.v02;
  return v02 !== null && typeof v02 === "object" && !Array.isArray(v02) && typeof (v02 as ValueMap).by === "string";
}

export const standIn = (oldId: string): string => `did:v02:${oldId}`;

export const asKey = (author: string, type: string, key: string): string => toHex(sha256(utf8(`${author}\n${type}\n${key}`)));

export function asBody(c: Conversion, listed?: ReadonlySet<string>): ValueMap {
  const was = (c.body.v02 as ValueMap | undefined) ?? {};
  const v02: ValueMap = { ...was, by: c.author, key: c.key, from: [...c.from] };
  if (c.type === "ev/event") v02.listed = listed?.has(c.from[0] as string) ?? false;
  return { ...c.body, v02 };
}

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

export const POL_APPS: readonly string[] = [
  "archive",
  "board",
  "bulletin",
  "card",
  "clock",
  "curate",
  "demos",
  "echo",
  "embassy",
  "events",
  "feed",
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
  "role",
  "sola",
  "spaces",
  "who",
  "zutalk",
];

export const POL = "pol";

export const appIdOf = (publisher: string, name: string): string => base32Encode(sha256(utf8(`${publisher}\u0000${name}`))).slice(0, 26);

export function defaultApps(defaults: { readonly builtin: readonly string[]; readonly city: readonly string[] }): {
  names: string[];
  none: string[];
} {
  const all = [...new Set([...defaults.builtin, ...defaults.city])];
  return { names: all.filter((a) => POL_APPS.includes(a)), none: all.filter((a) => !POL_APPS.includes(a)) };
}

export async function successorStatement(oldKey: Signer, oldId: string, did: string, at: number): Promise<string> {
  if (!isId(oldId)) throw new Error("not a V0.2 identity number");
  const entry: Entry = { v: 2, type: SUCCESSOR, by: oldId, key: `did:key:${oldKey.pub}`, deps: [], links: [], body: { did }, at };
  return JSON.stringify(await signV2(oldKey, entry));
}

export function fromBody(oldId: string, statement: string): ValueMap {
  return { id: oldId, statement: utf8(statement) };
}

export const DID_TYPE = "id/did";

export interface DidFiles {
  readonly witness: ReadonlyMap<string, unknown>;
  readonly logs: readonly unknown[];
}

const scidOf = (log: unknown): string | undefined => {
  const first = Array.isArray(log) ? (log[0] as { parameters?: { scid?: unknown } } | undefined) : undefined;
  return typeof first?.parameters?.scid === "string" ? first.parameters.scid : undefined;
};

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
    const owner = acct ? [...out.keys(), ...authorsOf(corpus)].find((x) => x.startsWith(acct)) : undefined;
    const scid = scidOf(log);
    if (owner) add(owner, { log, witness: scid ? files.witness.get(scid) : undefined });
  }
  return out;
}

const authorsOf = (corpus: Corpus): string[] => [...new Set([...corpus.records.values()].flatMap((r) => (r.author ? [r.author] : [])))];

export type KeyVerdict = { readonly ok: true; readonly check: "inception" | "did" } | { readonly ok: false; readonly code: DidRefusal };
export type KeyCheck = (oldId: string, key: string) => KeyVerdict;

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

export type LinkRefusal = "not-a-link" | "statement-unverified" | "statement-not-theirs" | "statement-other-did" | DidRefusal;

export type Link =
  | { readonly ok: true; readonly id: string; readonly did: string; readonly check: "inception" | "did" }
  | { readonly ok: false; readonly code: LinkRefusal; readonly why: string };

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
