// Queries: GET /.well-known/zu-recs (specs/query.md).

import { Cid, compareRecent, decode, type Header, type Held, isDid, isKey, isType, resolvePath, type ValueMap } from "@pol/zu";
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

function afterCursor(from: string): (r: Held) => boolean {
  const dot = from.indexOf(".");
  if (dot < 0) throw new BadRequest("from is not a cursor of this host");
  let at: bigint;
  let cid: Cid;
  try {
    at = BigInt(from.slice(0, dot));
    cid = Cid.parse(from.slice(dot + 1));
  } catch {
    throw new BadRequest("from is not a cursor of this host");
  }
  const mark: Held = { cid, header: { at } as Header };
  return (r) => compareRecent(mark, r) < 0; // r comes after the mark in the answer's order
}

export interface QueryOptions {
  /** The most records in one answer. Default 100. */
  maxN?: number;
}

export function query(storage: Storage, q: Query, opts: QueryOptions = {}): Answer {
  // "A query that gives neither by nor type is one a host may refuse."
  if (q.by === undefined && q.type === undefined) throw new BadRequest("give by or type");
  const stores = q.by !== undefined ? [storage.existing(q.by)].filter((s) => s !== undefined) : storage.stores();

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

  const limit = Math.min(q.n ?? opts.maxN ?? 100, opts.maxN ?? 100);
  const page = found.slice(0, limit);
  const answer: Answer = { recs: page.map((r) => r.header) };

  const blocks: ValueMap = {};
  for (const r of page) {
    if (r.header.body === null) continue;
    const bytes = storage.existing(r.header.by)?.getBody(r.header.body);
    if (bytes) blocks[r.header.body.toString()] = decode(bytes);
  }
  if (Object.keys(blocks).length > 0) answer.blocks = blocks;
  const last = page[page.length - 1];
  if (found.length > page.length && last) answer.next = cursorOf(last);
  return answer;
}
