// Queries: GET /.well-known/zu-recs (specs/query.md).
//
// A query across people of a city's public data is answered from the city's
// log (city-log.ts, zumind 0148); other questions across people from the
// city-wide catalog and the stores it names; one person's records from their
// own store. Each way gives the same answer for the same records.

import {
  Cid,
  compareRecent,
  decode,
  decodeHeader,
  type Header,
  type Held,
  isDid,
  isKey,
  isType,
  resolvePath,
  type ValueMap,
} from "@pol/zu";
import type { CityLog, LogRow } from "./city-log.ts";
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

function matches(f: Filter, h: Header): boolean {
  if (f.by !== undefined && h.by !== f.by) return false;
  if (f.to !== undefined && h.to !== f.to) return false;
  if (f.type !== undefined) {
    if (f.type.endsWith("/*") ? !h.type.startsWith(f.type.slice(0, -1)) : h.type !== f.type) return false;
  }
  if (f.key !== undefined && h.key !== f.key) return false;
  if (f.since !== undefined && BigInt(h.at) < BigInt(f.since)) return false;
  if (f.until !== undefined && BigInt(h.at) >= BigInt(f.until)) return false;
  return true;
}

/** The cursor in `next` and `from`: the `at` and CID of the last record returned. Opaque to software. */
function cursorOf(r: Held): string {
  return `${r.header.at}.${r.cid}`;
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

function afterCursor(from: string): (r: Held) => boolean {
  const { at, cid } = parseCursor(from);
  const mark: Held = { cid, header: { at } as Header };
  return (r) => compareRecent(mark, r) < 0; // r comes after the mark in the answer's order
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

/** A query with `all` across people: one range of the city-wide catalog, read from the cursor on. */
function fromCatalog(storage: Storage, q: Query, limit: number): Answer {
  const from = q.from === undefined ? undefined : parseCursor(q.from);
  const rows = storage.catalog.recent(q, limit + 1, from && { at: from.at, cid: from.cid.bytes });
  const page = headersOf(rows.slice(0, limit));
  const answer: Answer = { recs: page };
  const blocks = blocksOf(storage, page);
  if (Object.keys(blocks).length > 0) answer.blocks = blocks;
  const last = rows[limit - 1];
  if (rows.length > limit && last) answer.next = `${last.at}.${Cid.fromBytes(last.cid)}`;
  return answer;
}

/** Decoded headers of rows the host stored. */
function headersOf(rows: readonly { header: Uint8Array }[]): Header[] {
  return rows.map((r) => {
    const h = decodeHeader(r.header);
    if (typeof h === "string") throw new Error(`stored header no longer decodes: ${h}`);
    return h;
  });
}

/** Bodies of the records of a page, from the city's log. */
export function logBlocks(log: CityLog, page: readonly LogRow[]): ValueMap {
  const blocks: ValueMap = {};
  for (const row of page) {
    const bytes = log.body(row);
    if (bytes && row.bodyCid) blocks[Cid.fromBytes(row.bodyCid).toString()] = decode(bytes);
  }
  return blocks;
}

function logAnswer(log: CityLog, rows: readonly LogRow[], limit: number): Answer {
  const page = rows.slice(0, limit);
  const answer: Answer = { recs: headersOf(page) };
  const blocks = logBlocks(log, page);
  if (Object.keys(blocks).length > 0) answer.blocks = blocks;
  const last = page[page.length - 1];
  if (rows.length > limit && last) answer.next = `${last.at}.${Cid.fromBytes(last.cid)}`;
  return answer;
}

/** A query of a city's public data with `all`: one range of the city's log, read from the cursor on. */
function allFromLog(log: CityLog, q: Query, limit: number): Answer {
  const from = q.from === undefined ? undefined : parseCursor(q.from);
  return logAnswer(log, log.recent(q, limit + 1, from && { at: from.at, cid: from.cid.bytes }), limit);
}

/**
 * A query of a city's public data without `all`: the log's records read in the
 * order of answers, each kept when it is the record its path refers to, until
 * the page is full. The path is worked out from the log's records at it, or
 * from the writer's store when a record at it is written somewhere else.
 */
function currentFromLog(storage: Storage, log: CityLog, q: Query, limit: number): Answer {
  const start = q.from === undefined ? undefined : parseCursor(q.from);
  let from = start && { at: start.at, cid: start.cid.bytes };
  const refersTo = new Map<string, string | undefined>();
  const found: LogRow[] = [];
  const chunk = Math.max(limit + 1, 64);
  for (;;) {
    const rows = log.recent(q, chunk, from);
    for (const row of rows) {
      const path = `${row.by}\u0000${row.type}\u0000${row.key}`;
      if (!refersTo.has(path)) {
        const held = log.isApart(row.by, row.type, row.key)
          ? (storage.existing(row.by)?.atPath(row.type, row.key) ?? [])
          : log.atPath(row.by, row.type, row.key);
        refersTo.set(path, resolvePath(held, storage.lookup).refersTo?.cid.toString());
      }
      if (refersTo.get(path) === Cid.fromBytes(row.cid).toString()) found.push(row);
      if (found.length > limit) return logAnswer(log, found, limit);
    }
    const last = rows[rows.length - 1];
    if (rows.length < chunk || !last) return logAnswer(log, found, limit);
    from = { at: last.at, cid: last.cid };
  }
}

export function query(storage: Storage, q: Query, opts: QueryOptions = {}): Answer {
  // "A query that gives neither by nor type is one a host may refuse."
  if (q.by === undefined && q.type === undefined) throw new BadRequest("give by or type");
  const limit = Math.min(q.n ?? opts.maxN ?? 100, opts.maxN ?? 100);
  const log = q.by === undefined ? storage.logFor(q) : undefined;
  if (log) return q.all ? allFromLog(log, q, limit) : currentFromLog(storage, log, q, limit);
  if (q.by === undefined && q.all) return fromCatalog(storage, q, limit);
  const stores = q.by !== undefined ? [storage.existing(q.by)].filter((s) => s !== undefined) : storage.holders(q);

  let found: Held[] = [];
  for (const store of stores) {
    const candidates = store.select(q);
    if (q.all) {
      // One by one: a spread passes each as an argument, and a call takes only so many.
      for (const c of candidates) found.push(c);
      continue;
    }
    // Without `all`: for each path, only the record the path refers to, and the filter applies to it.
    const paths = new Map<string, Header>();
    for (const c of candidates) paths.set(`${c.header.type}/${c.header.key}`, c.header);
    for (const h of paths.values()) {
      const { refersTo } = resolvePath(store.atPath(h.type, h.key), storage.lookup);
      if (refersTo && matches(q, refersTo.header)) found.push(refersTo);
    }
  }
  found.sort(compareRecent);
  if (q.from !== undefined) found = found.filter(afterCursor(q.from));

  const page = found.slice(0, limit);
  const answer: Answer = { recs: page.map((r) => r.header) };

  const blocks = blocksOf(storage, answer.recs);
  if (Object.keys(blocks).length > 0) answer.blocks = blocks;
  const last = page[page.length - 1];
  if (found.length > page.length && last) answer.next = cursorOf(last);
  return answer;
}
