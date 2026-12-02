import { Cid, DRISL, decode, decodeCell, isDid, isKey, isValueMap, type Value, verifyCell } from "@pol/zu";
import { askingAuth, Forbidden, Unauthorized } from "./auth.ts";
import { discardBlobs } from "./blobs.ts";
import { BadRequest, type HostOptions } from "./deliver.ts";
import { drisl, type Endpoint, type HandlerOptions, problem, readLimited } from "./respond.ts";

/** Largest DRISL-encoded `StateCell` accepted in one `zu-cells` delivery (1 MiB). */
export const DEFAULT_MAX_CELL_BYTES = 1024 * 1024;

/** Per-cell delivery status returned by `POST /.well-known/zu-cells`. */
export type CellStat = "ok" | "dominated" | "invalid" | "big" | "busy";

const NON_NEG_INTEGER = /^(0|[1-9][0-9]*)$/;

interface CellQuery {
  readonly by: string;
  readonly after: number;
  readonly slot?: string;
}

function parseCellQuery(params: URLSearchParams): CellQuery {
  for (const name of params.keys()) {
    if (name !== "by" && name !== "after" && name !== "slot") {
      throw new BadRequest(`zu-cells takes by, after and slot, not ${name}`);
    }
    if (params.getAll(name).length > 1) throw new BadRequest(`${name} given more than once`);
  }
  const by = params.get("by");
  if (by === null || !isDid(by)) throw new BadRequest("by must be a DID");
  const rawAfter = params.get("after");
  let after = 0;
  if (rawAfter !== null) {
    if (!NON_NEG_INTEGER.test(rawAfter)) throw new BadRequest("after must be a non-negative integer");
    const parsed = Number(rawAfter);
    if (!Number.isSafeInteger(parsed) || parsed < 0) throw new BadRequest("after is out of range");
    after = parsed;
  }
  const slot = params.get("slot");
  if (slot !== null && !isKey(slot)) throw new BadRequest("slot is not a valid key");
  return slot === null ? { by, after } : { by, after, slot };
}

/** Verifies and stores a batch of DRISL-encoded `StateCell`s using per-slot antichain replacement. */
export async function deliverCells(opts: HostOptions, request: Value): Promise<Record<string, CellStat>> {
  if (!isValueMap(request) || !Array.isArray(request.cells) || !request.cells.every((c) => c instanceof Uint8Array)) {
    throw new BadRequest("cells request must be a map with a list of cell bytes");
  }
  const stat: Record<string, CellStat> = {};
  const maxBytes = opts.maxBodyBytes ?? DEFAULT_MAX_CELL_BYTES;

  for (const raw of request.cells) {
    const cid = Cid.of(DRISL, raw);
    const id = cid.toString();
    if (raw.length > maxBytes) {
      stat[id] = "big";
      continue;
    }
    const parsed = decodeCell(raw);
    if (typeof parsed === "string") {
      stat[id] = "invalid";
      continue;
    }
    const verdict = await verifyCell(parsed, {
      isCurrentKey: (by, pub) => opts.keys.isCurrentKey(by, pub),
      ...(opts.dev ? { dev: true } : {}),
    });
    if (!verdict.ok) {
      stat[id] = "invalid";
      continue;
    }
    if (!opts.storage.admits(parsed.by)) {
      stat[id] = "busy";
      continue;
    }
    const outcome = opts.storage.write(() => {
      const put = opts.storage.catalog.putCell(parsed, verdict.cid, raw);
      if (put.replacedBlobs.length > 0) discardBlobs(opts.storage, put.replacedBlobs);
      return put;
    });
    stat[id] = outcome.status;
    if (outcome.kept && opts.live) {
      opts.live.publishCell(parsed.by, parsed.slot, outcome.seq);
    }
  }
  return stat;
}

/** `/.well-known/zu-cells` endpoint for authenticated delta reads and signed `StateCell` deliveries. */
export const cells: Endpoint<
  Pick<HandlerOptions, "storage" | "keys" | "nonces" | "origins" | "live" | "dev" | "maxBodyBytes" | "maxRequestBytes">
> = {
  path: "zu-cells",
  methods: ["GET", "POST"],
  async handle(req, _rest, opts) {
    if (req.method === "GET") {
      const q = parseCellQuery(new URL(req.url).searchParams);
      if (!opts.keys || !opts.nonces) {
        throw new Unauthorized("this request needs an authentication statement");
      }
      const caller = await askingAuth(req, {
        isCurrentKey: (by, pub) => opts.keys.isCurrentKey(by, pub),
        nonces: opts.nonces,
        ...(opts.origins ? { origins: opts.origins } : {}),
        ...(opts.dev ? { dev: true } : {}),
      });
      if (!caller) throw new Unauthorized("this request needs an authentication statement");
      if (caller.did !== q.by) throw new Forbidden("private state cells belong to their writer");
      return drisl(opts.storage.catalog.listCells(q.by, q.after, q.slot));
    }
    if (req.method === "POST") {
      const bytes = await readLimited(req, opts.maxRequestBytes ?? 8 * 1024 * 1024);
      return drisl({ stat: await deliverCells(opts, decode(bytes)) });
    }
    return problem(405, "method not allowed");
  },
};
