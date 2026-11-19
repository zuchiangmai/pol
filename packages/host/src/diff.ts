// POST /.well-known/zu-diff: comparing a set of records (specs/sync.md "The Request").
// One Negentropy message per request, answered with one message. The host keeps
// nothing between requests: each is answered from the records held at that
// moment that match the filter.

import { Negentropy, NegentropyError, type NegentropyItem, NegentropyStorage } from "@pol/zu";
import { BadRequest } from "./deliver.ts";
import type { Filter } from "./person.ts";
import { parseQuery } from "./query.ts";
import { CORS, type Endpoint, type HandlerOptions, readLimited } from "./respond.ts";
import type { Storage } from "./storage.ts";

export interface DiffOptions {
  /**
   * The largest answer, in bytes: Negentropy's frameSizeLimit, 0 for none or at least 4096.
   * Past it the rest of the set is answered with one fingerprint and compared in later rounds. Default 512 KiB.
   */
  diffFrameSizeLimit?: number;
}

// Parameters of a query that narrow a set but are not among those that name a set to compare
// (specs/sync.md "The Set": by, to and type). A host that ignored them would compare a larger set
// than the one asked for, so it declines instead.
const NOT_A_SET = ["key", "since", "until"];

/** The filter of a comparison: `by`, `to` and `type`, written and checked as in a query (specs/query.md). */
export function parseDiffFilter(params: URLSearchParams): Filter {
  for (const name of NOT_A_SET) if (params.has(name)) throw new BadRequest(`${name} does not name a set to compare`);
  const named = new URLSearchParams();
  for (const [name, value] of params) if (name === "by" || name === "to" || name === "type") named.append(name, value);
  const { by, to, type } = parseQuery(named);
  // A set may be declined as a query may (specs/sync.md "The Set"); this host declines the same
  // filters it declines as queries, those with neither by nor type (specs/query.md "What a Host Does").
  if (by === undefined && type === undefined) throw new BadRequest("give by or type");
  return { ...(by !== undefined ? { by } : {}), ...(to !== undefined ? { to } : {}), ...(type !== undefined ? { type } : {}) };
}

/**
 * The host's side of a comparison: every record it holds that matches, including those replaced or
 * removed and those held back because their `at` is ahead of its clock (specs/sync.md "The Set").
 */
export function diffSet(storage: Storage, filter: Filter): NegentropyStorage {
  // One person's set is in their own store; a set of a city's public data is one range of the city's
  // log; any other set across people is one range of the city-wide catalog.
  if (filter.by === undefined) {
    const log = storage.logFor(filter);
    return NegentropyStorage.of(log ? log.items(filter) : storage.catalog.items(filter));
  }
  const items: NegentropyItem[] = [];
  for (const item of storage.existing(filter.by)?.items(filter) ?? []) items.push(item);
  return NegentropyStorage.of(items);
}

export const diff: Endpoint<Pick<HandlerOptions, "storage" | "maxRequestBytes" | "diffFrameSizeLimit">> = {
  path: "zu-diff",
  methods: ["POST"],
  async handle(req, _rest, opts) {
    const filter = parseDiffFilter(new URL(req.url).searchParams);
    const message = await readLimited(req, opts.maxRequestBytes ?? 8 * 1024 * 1024);
    const set = diffSet(opts.storage, filter);
    let answer: Uint8Array<ArrayBuffer>;
    try {
      answer = new Negentropy(set, opts.diffFrameSizeLimit ?? 512 * 1024).respond(message);
    } catch (err) {
      if (err instanceof NegentropyError) throw new BadRequest(err.message);
      throw err;
    }
    return new Response(answer, { status: 200, headers: { "content-type": "application/octet-stream", ...CORS } });
  },
};
