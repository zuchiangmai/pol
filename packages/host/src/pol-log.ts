// GET /.well-known/pol-log: a city's log as a stream (pol's own endpoint,
// zumind 0110 and 0148). A device remembers the number of the last record it
// read and next time asks only for what came after it:
//
//   GET /.well-known/pol-log?to=<city DID>&after=<seq>&n=<1..1000>[&type=<type or class/*>]
//
// The answer is a DRISL map: `recs`, the headers in the order the host
// received them; `blocks`, the bodies the log keeps, under the string form of
// their CID; `head`, the highest number in the log; `classes`, the city's
// public classes; and `next`, the number of the last record returned, when
// more remain. Numbers are strings. Every header and body is the original
// its writer signed; software checks each as it would any other.

import { decodeHeader, type Header, type ValueMap } from "@pol/zu";
import { BadRequest } from "./deliver.ts";
import { logBlocks, parseQuery } from "./query.ts";
import { drisl, type Endpoint, type HandlerOptions } from "./respond.ts";

export interface LogOptions {
  /**
   * About the most bytes of headers and bodies in one answer: past it the answer
   * stops early, with `next`. At least one record is always returned. Default 8 MiB.
   */
  maxLogBytes?: number;
}

const DEFAULT_N = 100n;
const MAX_N = 1000n;
const INTEGER = /^(0|[1-9][0-9]*)$/;

function count(name: string, text: string): bigint {
  if (!INTEGER.test(text)) throw new BadRequest(`${name} is not a whole number`);
  const n = BigInt(text);
  if (n > 2n ** 63n - 1n) throw new BadRequest(`${name} is outside signed 64 bits`);
  return n;
}

export const polLog: Endpoint<Pick<HandlerOptions, "storage" | "maxLogBytes">> = {
  path: "pol-log",
  methods: ["GET"],
  async handle(req, _rest, opts) {
    const params = new URL(req.url).searchParams;
    for (const name of ["after", "n"]) if (params.getAll(name).length > 1) throw new BadRequest(`${name} given more than once`);
    // `to` and `type` are written and checked as in a query.
    const named = new URLSearchParams();
    for (const [name, value] of params) if (name === "to" || name === "type") named.append(name, value);
    const { to, type } = parseQuery(named);
    if (to === undefined) throw new BadRequest("give to, a city");
    const log = opts.storage.cityLog(to);
    if (!log) throw new BadRequest("this host keeps no log of that city");
    if (type !== undefined && !log.covers(type)) throw new BadRequest(`${type} is not among the city's public classes`);
    const afterText = params.get("after");
    const nText = params.get("n");
    const after = afterText === null ? 0n : count("after", afterText);
    let n = nText === null ? DEFAULT_N : count("n", nText);
    if (n < 1n) throw new BadRequest("n is at least 1");
    if (n > MAX_N) n = MAX_N;

    const head = log.head();
    const rows = log.after(after, Number(n) + 1, type);
    const budget = opts.maxLogBytes ?? 8 * 1024 * 1024;
    const page: typeof rows = [];
    let bytes = 0;
    for (const row of rows.slice(0, Number(n))) {
      if (page.length > 0 && bytes >= budget) break;
      page.push(row);
      bytes += row.header.length + (log.body(row)?.length ?? 0);
    }
    const recs: Header[] = page.map((row) => {
      const h = decodeHeader(row.header);
      if (typeof h === "string") throw new Error(`stored header no longer decodes: ${h}`);
      return h;
    });
    const answer: ValueMap = {
      recs,
      blocks: logBlocks(log, page),
      // Beside each record: its number in the city's log, and when the host received it (ms; null when not known).
      seqs: page.map((row) => String(row.seq)),
      got: page.map((row) => row.got),
      head: String(head),
      classes: [...log.classes],
    };
    const last = page[page.length - 1];
    if (rows.length > page.length && last) answer.next = String(last.seq);
    return drisl(answer);
  },
};
