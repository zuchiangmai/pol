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
  };
  readonly inspect: { readonly id: string };
  readonly verify: Readonly<Record<string, never>>;
  readonly export: { readonly kind?: LogExportKind };
  readonly import: { readonly text: string };
  readonly transfer: { readonly direction: "give" | "take" };
}

interface Ret {
  readonly query: { readonly total: number; readonly stats: LogStats; readonly records: readonly ReturnType<typeof serializeRecord>[] };
  readonly inspect: { readonly id: string; readonly json: string };
  readonly verify: LogCheck;
  readonly export: { readonly kind: LogExportKind; readonly text: string };
  readonly import: LogImport;
  readonly transfer: { readonly done: boolean };
}

const { object: obj, optional: opt, string: str, oneOf: one } = s;

export function logCommands(ops: LogCommandOps) {
  return defineCommands<Args, Ret>(
    {
      query: {
        doc: "Query local signed records.",
        effect: "read",
        args: obj({ type: opt(str(128)), by: opt(str(128)), to: opt(str(128)), pendingOnly: opt(s.boolean()), limit: opt(s.int()) }),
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
          if (args.limit !== undefined) list = list.slice(0, Math.max(0, Math.trunc(args.limit)));
          return { ok: true as const, data: { total, stats: book.stats, records: list.map(serializeRecord) } };
        },
      },
      inspect: {
        doc: "Inspect record JSON by CID.",
        effect: "read",
        args: obj({ id: s.text(256) }),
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
        async run() {
          return { ok: true as const, data: await ops.check() };
        },
      },
      export: {
        doc: "Export pol/records JSON.",
        effect: "read",
        args: obj({ kind: opt(one("all", "mine")) }),
        async run({ kind }) {
          const chosen: LogExportKind = kind ?? "all";
          return { ok: true as const, data: { kind: chosen, text: await ops.exportText(chosen) } };
        },
      },
      import: {
        doc: "Import pol/records JSON.",
        effect: "write",
        args: obj({ text: str(50_000_000) }),
        nextStep: "Pass valid JSON.",
        async run({ text }) {
          return { ok: true as const, data: await ops.importText(text) };
        },
      },
      transfer: {
        doc: "In-person record transfer.",
        effect: "write",
        args: obj({ direction: one("give", "take") }),
        async run({ direction }) {
          try {
            if (direction === "give") await ops.give();
            else await ops.take();
            return { ok: true as const, data: { done: true } };
          } catch (err) {
            return {
              ok: false as const,
              error: { ...actionErrorOf(err), code: "unavailable" as const, retryable: false, nextStep: "Use log.export/import." },
            };
          }
        },
      },
    },
    { nextStep: "Retry." },
  );
}

export type LogCommands = ReturnType<typeof logCommands>;
