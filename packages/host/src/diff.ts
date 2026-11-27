// POST /.well-known/zu-diff: comparing a set of records (specs/sync.md "The Request").
// One Negentropy message per request, answered with one message. Each is
// answered from the records held at that moment that match the filter: read
// for the request, or, with `diffSets`, from a set kept sorted and brought up
// to that moment (sets.ts).

import { Negentropy, NegentropyError, type NegentropyItem, NegentropyStorage, type NegentropyView } from "@pol/zu";
import { BadRequest } from "./deliver.ts";
import type { Filter } from "./person.ts";
import { parseQuery } from "./query.ts";
import { CORS, type Endpoint, type HandlerOptions, readLimited } from "./respond.ts";
import type { DiffSets } from "./sets.ts";
import type { Storage } from "./storage.ts";

export interface DiffOptions {
  /**
   * The largest answer, in bytes: Negentropy's frameSizeLimit, 0 for none or at least 4096.
   * Past it the rest of the set is answered with one fingerprint and compared in later rounds. Default 512 KiB.
   */
  diffFrameSizeLimit?: number;
  /** The sets kept between comparisons; without them each request reads its set from SQLite. */
  diffSets?: DiffSets;
}

// Parameters of a query that narrow or paginate an answer rather than naming a set to compare.
// Time bounds `since` and `until` name a contiguous `[since, until)` sub-range of the `(at, cid)` B-tree
// (Willow-style windowed set reconciliation), whereas `key`, `from`, and `n` are declined.
const NOT_A_SET = ["key", "from", "n"];

/** The filter of a comparison: `by`, `to`, `type`, and optional `[since, until)`, checked as in a query (specs/query.md). */
export function parseDiffFilter(params: URLSearchParams): Filter {
  for (const name of NOT_A_SET) if (params.has(name)) throw new BadRequest(`${name} does not name a set to compare`);
  const named = new URLSearchParams();
  for (const [name, value] of params) {
    if (name === "by" || name === "to" || name === "type" || name === "since" || name === "until") named.append(name, value);
  }
  const { by, to, type, since, until } = parseQuery(named);
  // A set may be declined as a query may (specs/sync.md "The Set"); this host declines the same
  // filters it declines as queries, those with neither by nor type (specs/query.md "What a Host Does").
  if (by === undefined && type === undefined) throw new BadRequest("give by or type");
  if (since !== undefined && since < 0n) throw new BadRequest("since must be non-negative");
  if (until !== undefined && until < 0n) throw new BadRequest("until must be non-negative");
  if (since !== undefined && until !== undefined && since >= until) throw new BadRequest("since must be below until");
  return {
    ...(by !== undefined ? { by } : {}),
    ...(to !== undefined ? { to } : {}),
    ...(type !== undefined ? { type } : {}),
    ...(since !== undefined ? { since } : {}),
    ...(until !== undefined ? { until } : {}),
  };
}

/**
 * The host's side of a comparison: every record it holds that matches, including those replaced or
 * removed and those held back because their `at` is ahead of its clock (specs/sync.md "The Set").
 */
export function diffSet(storage: Storage, filter: Filter): NegentropyStorage {
  // One person's set, a city's own included, is in their own store; a set across people, such as a
  // city's public data (zumind 0158), is one range of the city-wide catalog.
  if (filter.by === undefined) return NegentropyStorage.of(storage.catalog.items(filter));
  const items: NegentropyItem[] = [];
  for (const item of storage.existing(filter.by)?.items(filter) ?? []) items.push(item);
  return NegentropyStorage.of(items);
}

export const diff: Endpoint<Pick<HandlerOptions, "storage" | "maxRequestBytes" | "diffFrameSizeLimit" | "diffSets">> = {
  path: "zu-diff",
  methods: ["POST"],
  async handle(req, _rest, opts) {
    const filter = parseDiffFilter(new URL(req.url).searchParams);
    const message = await readLimited(req, opts.maxRequestBytes ?? 8 * 1024 * 1024);
    const set: NegentropyView = opts.diffSets?.view(filter) ?? diffSet(opts.storage, filter);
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
