// Queries: GET /.well-known/zu-recs (specs/query.md).
//
// Both history queries (`all`) and live-state queries (without `all`) execute
// as single contiguous B-tree range scans on `catalog.sqlite`:
// - With `all`: scans shadow table `heads` (`catalog.recent`).
// - Without `all`: scans winning main table `current` (`catalog.recentCurrent`),
//   which holds at most one current winning record per `(by, type, key)` path
//   and zero tombstones, avoiding per-person store fan-out or full-set sorting.

import { Cid, decode, decodeHeader, type Header, isDid, isKey, isType, type ValueMap } from "@pol/zu";
import { BadRequest } from "./deliver.ts";
import type { Filter } from "./person.ts";
import type { Storage } from "./storage.ts";

export interface Query extends Filter {
  n?: number;
  from?: string;
  all?: boolean;
}

export interface Answer extends ValueMap {
  recs: Header[];
}

const CLASS_STAR = /^[a-z][a-z0-9-]{0,31}\/\*$/;
const INTEGER = /^-?(0|[1-9][0-9]*)$/;

function int(name: string, text: string): bigint {
  if (!INTEGER.test(text)) throw new BadRequest(`${name} is not an integer`);
  const n = BigInt(text);
  if (n > 2n ** 63n - 1n || n < -(2n ** 63n)) throw new BadRequest(`${name} is outside signed 64 bits`);
  return n;
}

export function parseQuery(params: URLSearchParams): Query {
  const q: Query = {};
  const one = (name: string): string | undefined => {
    const all = params.getAll(name);
    if (all.length > 1) throw new BadRequest(`${name} given more than once`);
    return all[0];
  };
  const by = one("by");
  const to = one("to");
  const type = one("type");
  const key = one("key");
  const since = one("since");
  const until = one("until");
  const n = one("n");
  const from = one("from");
  if (by !== undefined) {
    if (!isDid(by)) throw new BadRequest("by is not a DID");
    q.by = by;
  }
  if (to !== undefined) {
    if (!isDid(to)) throw new BadRequest("to is not a DID");
    q.to = to;
  }
  if (type !== undefined) {
    if (!isType(type) && !CLASS_STAR.test(type)) throw new BadRequest("type is neither a type nor a class with a star");
    q.type = type;
  }
  if (key !== undefined) {
    if (!isKey(key)) throw new BadRequest("key is not a key");
    q.key = key;
  }
  if (since !== undefined) q.since = int("since", since);
  if (until !== undefined) q.until = int("until", until);
  if (n !== undefined) {
    const v = int("n", n);
    if (v < 1n) throw new BadRequest("n is at least 1");
    q.n = Number(v > 10_000n ? 10_000n : v);
  }
  if (from !== undefined) q.from = from;
  if (params.has("all")) q.all = true;
  return q;
}

function parseCursor(from: string): { at: bigint; cid: Cid } {
  const dot = from.indexOf(".");
  if (dot < 0) throw new BadRequest("from is not a cursor of this host");
  try {
    return { at: BigInt(from.slice(0, dot)), cid: Cid.parse(from.slice(dot + 1)) };
  } catch {
    throw new BadRequest("from is not a cursor of this host");
  }
}

export interface QueryOptions {
  /** The most records in one answer. Default 100. */
  maxN?: number;
}

/** Bodies of the records of a page, from their writers' stores. */
function blocksOf(storage: Storage, page: Header[]): ValueMap {
  const blocks: ValueMap = {};
  for (const h of page) {
    if (h.body === null) continue;
    const bytes = storage.existing(h.by)?.getBody(h.body);
    if (bytes) blocks[h.body.toString()] = decode(bytes);
  }
  return blocks;
}

/** Contiguous range scan against `catalog.heads` (`all: true`) or `catalog.current` (`all` omitted). */
function fromCatalog(storage: Storage, q: Query, limit: number): Answer {
  const from = q.from === undefined ? undefined : parseCursor(q.from);
  const cursor = from && { at: from.at, cid: from.cid.bytes };
  const rows = q.all ? storage.catalog.recent(q, limit + 1, cursor, storage.now()) : storage.catalog.recentCurrent(q, limit + 1, cursor);
  const page = rows.slice(0, limit).map((r) => {
    const h = decodeHeader(r.header);
    if (typeof h === "string") throw new Error(`stored header no longer decodes: ${h}`);
    return h;
  });
  const answer: Answer = { recs: page };
  const blocks = blocksOf(storage, page);
  if (Object.keys(blocks).length > 0) answer.blocks = blocks;
  const last = rows[limit - 1];
  if (rows.length > limit && last) answer.next = `${last.at}.${Cid.fromBytes(last.cid)}`;
  return answer;
}

export function query(storage: Storage, q: Query, opts: QueryOptions = {}): Answer {
  // "A query that gives neither by nor type is one a host may refuse."
  if (q.by === undefined && q.type === undefined) throw new BadRequest("give by or type");
  storage.releaseHeldBack();
  const limit = Math.min(q.n ?? opts.maxN ?? 100, opts.maxN ?? 100);
  return fromCatalog(storage, q, limit);
}
