import { actionErrorOf, defineCommands, refused, s } from "@pol/app-kit";
import type { LogBook, LogCheck, LogExportKind, LogImport, LogRecord, LogStats } from "./model.ts";

interface LogCommandOps {
  readBook(): Promise<LogBook>;
  json(id: string): Promise<unknown>;
  check(): Promise<LogCheck>;
  exportText(kind: LogExportKind): Promise<string>;
  importText(text: string): Promise<LogImport>;
  give(): Promise<void>;
  take(): Promise<void>;
}

const serializeRecord = (r: LogRecord) => ({
  id: r.id,
  type: r.type,
  key: r.key,
  by: r.by,
  ...(r.to !== undefined ? { to: r.to } : {}),
  at: r.at,
  prev: r.prev,
  removal: r.removal,
  pending: r.pending,
  ...(r.refused !== undefined ? { refused: r.refused } : {}),
});

interface Args {
  readonly query: {
    readonly type?: string;
    readonly by?: string;
    readonly to?: string;
    readonly pendingOnly?: boolean;
    readonly limit?: number;
    readonly cursor?: string;
  };
  readonly inspect: { readonly id: string };
  readonly verify: { readonly limit?: number; readonly cursor?: string };
  readonly export: { readonly kind?: LogExportKind };
  readonly import: { readonly text: string };
  readonly transfer: { readonly direction: "give" | "take" };
}

interface Ret {
  readonly query: {
    readonly total: number;
    readonly stats: LogStats;
    readonly records: readonly ReturnType<typeof serializeRecord>[];
    readonly nextCursor?: string;
  };
  readonly inspect: { readonly id: string; readonly json: string };
  readonly verify: LogCheck & { readonly nextCursor?: string };
  readonly export: { readonly kind: LogExportKind; readonly text: string };
  readonly import: LogImport;
  readonly transfer: { readonly done: boolean };
}

const MAX = Number.MAX_SAFE_INTEGER;
const { object: obj, optional: opt, string: str, oneOf: one } = s;

const statsSchema = obj({
  authors: s.int(),
  mine: s.int(),
  pending: s.int(),
  refused: s.int(),
});

const recordSchema = obj({
  id: str(),
  type: str(),
  key: str(),
  by: str(),
  to: opt(str()),
  at: s.int(),
  prev: s.array(str(), MAX),
  removal: s.boolean(),
  pending: s.boolean(),
  refused: opt(str(MAX)),
});

const failureSchema = obj({
  id: str(),
  type: str(),
  why: str(MAX),
});

const refusalSchema = obj({
  index: s.int(),
  id: str(),
  why: str(MAX),
});

function paginate<T>(
  all: readonly T[],
  args: { readonly limit?: number; readonly cursor?: string },
  keyOf: (item: T) => string,
): { readonly items: readonly T[]; readonly nextCursor?: string } {
  const raw = args.cursor?.trim() ?? "";
  if (args.limit === undefined && raw === "") return { items: all };
  let start = 0;
  if (raw !== "") {
    const idx = all.findIndex((item) => keyOf(item) === raw);
    if (idx >= 0) {
      start = idx + 1;
    } else {
      const m = /^(?:offset:)?(\d+)$/.exec(raw);
      start = m ? Math.min(all.length, Number.parseInt(m[1] ?? "0", 10)) : all.length;
    }
  }
  const cap = args.limit !== undefined ? Math.max(1, Math.trunc(args.limit)) : undefined;
  const items = cap !== undefined ? all.slice(start, start + cap) : all.slice(start);
  if (start + items.length >= all.length) return { items };
  const last = items.at(-1);
  const key = last !== undefined ? keyOf(last) : "";
  const nextCursor = key !== "" && all.filter((item) => keyOf(item) === key).length === 1 ? key : String(start + items.length);
  return { items, nextCursor };
}

export function logCommands(ops: LogCommandOps) {
  return defineCommands<Args, Ret>(
    {
      query: {
        doc: "Query local signed records.",
        effect: "read",
        args: obj({
          type: opt(s.doc(str(128), "Exact record type to include")),
          by: opt(s.doc(str(128), "DID of the record author")),
          to: opt(s.doc(str(128), "Destination DID of the records to include")),
          pendingOnly: opt(s.doc(s.boolean(), "Only show records waiting for delivery")),
          limit: opt(s.doc(s.int(), "Maximum number of items to return")),
          cursor: opt(s.doc(str(256), "Pagination cursor from a previous call")),
        }),
        ret: obj({
          total: s.int(),
          stats: statsSchema,
          records: s.array(recordSchema, MAX),
          nextCursor: opt(str()),
        }),
        async run(args) {
          const book = await ops.readBook();
          let list = book.records;
          const type = args.type?.trim();
          const by = args.by?.trim();
          const to = args.to?.trim();
          if (type) list = list.filter((r) => r.type === type);
          if (by) list = list.filter((r) => r.by === by);
          if (to) list = list.filter((r) => r.to === to);
          if (args.pendingOnly) list = list.filter((r) => r.pending);
          const total = list.length;
          const page = paginate(list, args, (r) => r.id);
          return {
            ok: true as const,
            data: {
              total,
              stats: book.stats,
              records: page.items.map(serializeRecord),
              ...(page.nextCursor !== undefined ? { nextCursor: page.nextCursor } : {}),
            },
          };
        },
      },
      inspect: {
        doc: "Inspect record JSON by CID.",
        effect: "read",
        args: obj({ id: s.doc(s.text(256), "Record CID from log.query") }),
        ret: obj({ id: str(), json: str(MAX) }),
        nextStep: "Run log.query.",
        async run({ id }) {
          const clean = id.trim();
          const value = await ops.json(clean);
          return value === undefined
            ? refused("not_found", "Record Not Found", "id", "Run log.query.")
            : { ok: true as const, data: { id: clean, json: JSON.stringify(value) } };
        },
      },
      verify: {
        doc: "Verify all local records.",
        effect: "read",
        args: obj({
          limit: opt(s.doc(s.int(), "Maximum number of items to return")),
          cursor: opt(s.doc(str(256), "Pagination cursor from a previous call")),
        }),
        ret: obj({
          passed: s.int(),
          failed: s.array(failureSchema, MAX),
          unchecked: s.int(),
          nextCursor: opt(str()),
        }),
        async run(args) {
          const checked = await ops.check();
          const page = paginate(checked.failed, args, (f) => f.id);
          return {
            ok: true as const,
            data: {
              passed: checked.passed,
              failed: page.items,
              unchecked: checked.unchecked,
              ...(page.nextCursor !== undefined ? { nextCursor: page.nextCursor } : {}),
            },
          };
        },
      },
      export: {
        doc: "Export pol/records JSON.",
        effect: "read",
        args: obj({ kind: opt(s.doc(one("all", "mine"), "Export all local records or only those you signed (default all)")) }),
        ret: obj({ kind: one("all", "mine"), text: str(MAX) }),
        async run({ kind }) {
          const chosen: LogExportKind = kind ?? "all";
          return { ok: true as const, data: { kind: chosen, text: await ops.exportText(chosen) } };
        },
      },
      import: {
        doc: "Import pol/records JSON.",
        effect: "write",
        args: obj({ text: s.doc(str(50_000_000), "The pol/records JSON text returned by log.export") }),
        ret: obj({
          kept: s.int(),
          held: s.int(),
          refused: s.array(refusalSchema, MAX),
        }),
        nextStep: "Pass valid JSON.",
        async run({ text }) {
          return { ok: true as const, data: await ops.importText(text) };
        },
      },
      transfer: {
        doc: "In-person record transfer.",
        effect: "write",
        args: obj({ direction: s.doc(one("give", "take"), "Send records to another device or receive them from it") }),
        ret: obj({ done: s.boolean() }),
        async run({ direction }) {
          try {
            if (direction === "give") await ops.give();
            else await ops.take();
            return { ok: true as const, data: { done: true } };
          } catch (err) {
            return {
              ok: false as const,
              error: {
                ...actionErrorOf(err),
                code: "unavailable" as const,
                retryable: false,
                nextStep:
                  direction === "give" ? "Use log.export to copy the records as JSON." : "Use log.import to load records from JSON.",
              },
            };
          }
        },
      },
    },
    { nextStep: "Retry." },
  );
}

export type LogCommands = ReturnType<typeof logCommands>;
