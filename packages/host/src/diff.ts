import { Negentropy, NegentropyError, NegentropyStorage, type NegentropyView } from "@pol/zu";
import { gatePrivateRead } from "./auth.ts";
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

const NOT_A_SET = ["key", "from", "n"];

/** The filter of a comparison: `by`, `to`, `type`, and optional `[since, until)`, checked as in a query (specs/query.md). */
export function parseDiffFilter(params: URLSearchParams): Filter {
  for (const name of NOT_A_SET) if (params.has(name)) throw new BadRequest(`${name} does not name a set to compare`);
  const modes = params.getAll("mode");
  if (modes.length > 1) throw new BadRequest("mode given more than once");
  const mode = modes[0];
  if (mode !== undefined && mode !== "frontier" && mode !== "all") throw new BadRequest("mode must be frontier or all");
  const named = new URLSearchParams();
  for (const [name, value] of params) {
    if (name === "by" || name === "to" || name === "type" || name === "since" || name === "until") named.append(name, value);
  }
  const { by, to, type, since, until } = parseQuery(named);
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
    ...(mode === "frontier" ? { frontier: true } : {}),
  };
}

/**
 * The host's side of a comparison: every record it holds that matches (or causal frontier items when `filter.frontier`
 * is set), including held-back arrivals (specs/sync.md "The Set").
 */
export function diffSet(storage: Storage, filter: Filter): NegentropyStorage {
  return NegentropyStorage.of(filter.frontier ? storage.catalog.frontierItems(filter) : storage.catalog.items(filter));
}

export const diff: Endpoint<
  Pick<HandlerOptions, "storage" | "maxRequestBytes" | "diffFrameSizeLimit" | "diffSets" | "keys" | "nonces" | "origins" | "dev">
> = {
  path: "zu-diff",
  methods: ["POST"],
  async handle(req, _rest, opts) {
    const rawFilter = parseDiffFilter(new URL(req.url).searchParams);
    const includePrivate = await gatePrivateRead(req, rawFilter, opts);
    const filter = includePrivate ? { ...rawFilter, includePrivate: true } : rawFilter;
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
