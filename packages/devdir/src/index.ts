// A did:zu directory held in memory, answering the endpoints of did:plc that
// pol uses: POST /<did>, GET /<did>, GET /<did>/log/audit, GET /<did>/log/last
// (the latest valid operation, which DID resolvers compare), and GET /export,
// which the city index reads (zumind 0153). It checks what the
// real directory checks for the plain cases: a genesis makes its DID and is
// signed by one of its own rotation keys; an update follows the latest valid
// operation and is signed by a rotation key of it. Recovery (forks within the
// 72-hour window) is not supported: an operation that does not follow the
// latest is refused.

import {
  type AuditEntry,
  didOfGenesis,
  encode,
  MAX_OPERATION_BYTES,
  normalizeOperation,
  operationCid,
  type PlcOperation,
  renderDocument,
  type ValueMap,
  verifyOperation,
} from "@pol/zu";

const CORS = { "access-control-allow-origin": "*" };

function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json", ...CORS } });
}

/** The most operations one page of /export holds, as the did:plc directory caps it. */
export const EXPORT_MAX = 1000;

/** An operation as /export gives it with a numeric `after`: numbered in the order the directory took it. */
export interface SequencedOp {
  readonly did: string;
  readonly cid: string;
  readonly seq: number;
  readonly createdAt: string;
  readonly operation: ValueMap;
  readonly type: "sequenced_op";
}

export class MemoryDirectory {
  private readonly logs = new Map<string, AuditEntry[]>();
  /** Every operation taken, in the order taken: an operation's number is its place here, from 1. */
  private readonly taken: AuditEntry[] = [];
  private readonly now: () => number;
  private readonly onAccept: ((entry: AuditEntry) => void) | undefined;

  /** `onAccept` sees each operation the directory takes, for keeping the log elsewhere. */
  constructor(now: () => number = Date.now, onAccept?: (entry: AuditEntry) => void) {
    this.now = now;
    this.onAccept = onAccept;
  }

  log(did: string): AuditEntry[] {
    return [...(this.logs.get(did) ?? [])];
  }

  /** Accepts a signed operation, or says why not. */
  submit(did: string, op: ValueMap): string | undefined {
    const problem = this.check(did, op);
    if (problem !== undefined) return problem;
    const entry: AuditEntry = {
      did,
      operation: op,
      cid: operationCid(op),
      nullified: false,
      createdAt: new Date(this.now()).toISOString(),
    };
    this.append(entry);
    this.onAccept?.(entry);
    return undefined;
  }

  /** Takes back an entry kept earlier, checked as when it was first sent; keeps its time. */
  replay(entry: AuditEntry): string | undefined {
    const problem = this.check(entry.did, entry.operation as ValueMap);
    if (problem === undefined) this.append(entry);
    return problem;
  }

  private append(entry: AuditEntry): void {
    const log = this.logs.get(entry.did) ?? [];
    log.push(entry);
    this.logs.set(entry.did, log);
    this.taken.push(entry);
  }

  /** Up to `count` operations numbered after `after`, in order, as the did:plc directory's /export gives them. */
  exportAfter(after: number, count: number): SequencedOp[] {
    return this.taken.slice(after, after + count).map((entry, i) => ({
      did: entry.did,
      cid: entry.cid,
      seq: after + i + 1,
      createdAt: entry.createdAt,
      operation: entry.operation as ValueMap,
      type: "sequenced_op",
    }));
  }

  /**
   * GET /export: JSON lines. A numeric `after` is a sequence number (the form the city index reads); any other
   * `after` is a time, and the lines are the older form, without numbers. `count` is 1 to 1000, 1000 when absent.
   */
  private exportResponse(url: URL): Response {
    const countParam = url.searchParams.get("count");
    const count = countParam === null ? EXPORT_MAX : Number.parseInt(countParam, 10);
    if (Number.isNaN(count) || count < 1) return json({ message: "Invalid count parameter" }, 400);
    const n = Math.min(count, EXPORT_MAX);
    const afterParam = url.searchParams.get("after");
    let lines: unknown[];
    if (afterParam !== null && /^\d+$/.test(afterParam)) lines = this.exportAfter(Number.parseInt(afterParam, 10), n);
    else {
      const since = afterParam === null ? undefined : new Date(afterParam);
      if (since !== undefined && Number.isNaN(since.getTime())) return json({ message: "Invalid after parameter" }, 400);
      lines = this.taken
        .filter((entry) => since === undefined || new Date(entry.createdAt) > since)
        .slice(0, n)
        .map(({ did, operation, cid, nullified, createdAt }) => ({ did, operation, cid, nullified, createdAt }));
    }
    return new Response(lines.map((line) => JSON.stringify(line)).join("\n"), {
      status: 200,
      headers: { "content-type": "application/jsonlines", ...CORS },
    });
  }

  private check(did: string, op: ValueMap): string | undefined {
    if (encode(op).length > MAX_OPERATION_BYTES) return "operation too large";
    const log = this.logs.get(did) ?? [];
    if (log.length === 0) {
      if (op.prev !== null) return "the first operation must be a genesis";
      if (didOfGenesis(op) !== did) return "the genesis does not make this DID";
      const own = normalizeOperation(op);
      if (own.type !== "plc_operation" || !verifyOperation(op, own.rotationKeys))
        return "the genesis is not signed by one of its rotation keys";
    } else {
      const latest = log[log.length - 1] as AuditEntry;
      if (op.prev !== latest.cid) return "the operation does not follow the latest one (recovery is not supported here)";
      const prev = normalizeOperation(latest.operation as ValueMap);
      if (prev.type !== "plc_operation") return "the DID is deactivated";
      if (!verifyOperation(op, (prev as PlcOperation).rotationKeys)) return "not signed by a rotation key of the latest operation";
    }
    return undefined;
  }

  /** The directory's endpoints as a fetch-style handler. */
  readonly handler = async (req: Request): Promise<Response> => {
    const url = new URL(req.url);
    const path = url.pathname.split("/").filter(Boolean);
    const did = path[0];
    if (req.method === "GET" && path.length === 1 && did === "export") return this.exportResponse(url);
    if (!did?.startsWith("did:zu:")) return json({ message: "not found" }, 404);
    if (req.method === "OPTIONS")
      return new Response(null, { status: 204, headers: { ...CORS, "access-control-allow-headers": "content-type" } });
    if (req.method === "POST" && path.length === 1) {
      let op: unknown;
      try {
        op = await req.json();
      } catch {
        return json({ message: "not JSON" }, 400);
      }
      if (typeof op !== "object" || op === null || Array.isArray(op)) return json({ message: "an operation is an object" }, 400);
      const why = this.submit(did, op as ValueMap);
      return why ? json({ message: why }, 400) : json({});
    }
    const log = this.logs.get(did);
    if (!log) return json({ message: `DID not registered: ${did}` }, 404);
    if (req.method === "GET" && path.length === 3 && path[1] === "log" && path[2] === "audit") return json(log);
    if (req.method === "GET" && path.length === 3 && path[1] === "log" && path[2] === "last") {
      const valid = log.filter((entry) => !entry.nullified);
      return json((valid[valid.length - 1] as AuditEntry).operation);
    }
    if (req.method === "GET" && path.length === 1) {
      const latest = (log[log.length - 1] as AuditEntry).operation as ValueMap;
      if (latest.type !== "plc_operation") return json({ message: `DID not available: ${did}` }, 410);
      return json(renderDocument(did, latest as PlcOperation));
    }
    return json({ message: "not found" }, 404);
  };
}
