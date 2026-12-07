import { type ActionOutcome, actionErrorOf, defineCommands, s } from "@pol/app-kit";
import type { LogBook, LogCheck, LogExportKind, LogImport, LogModel, LogRecord, LogStats } from "./model.ts";

interface LogCommandOps {
  readBook(): Promise<LogBook>;
  readonly json: LogModel["json"];
  readonly check: LogModel["check"];
  readonly exportText: LogModel["exportText"];
  readonly importText: LogModel["importText"];
  readonly give: LogModel["give"];
  readonly take: LogModel["take"];
}

interface LogRecordOutput {
  readonly id: string;
  readonly type: string;
  readonly key: string;
  readonly by: string;
  readonly to?: string;
  readonly at: number;
  readonly prev: readonly string[];
  readonly removal: boolean;
  readonly pending: boolean;
  readonly refused?: string;
}

interface LogCommandArgs {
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

interface LogCommandRet {
  readonly query: { readonly total: number; readonly stats: LogStats; readonly records: readonly LogRecordOutput[] };
  readonly inspect: { readonly id: string; readonly json: string };
  readonly verify: LogCheck;
  readonly export: { readonly kind: LogExportKind; readonly text: string };
  readonly import: LogImport;
  readonly transfer: { readonly done: boolean };
}

const serializeRecord = (r: LogRecord): LogRecordOutput => ({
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

const wrap = async <T>(fn: () => Promise<T>, nextStep: string): Promise<ActionOutcome<T>> => {
  try {
    return { ok: true, data: await fn() };
  } catch (err) {
    const base = actionErrorOf(err);
    return { ok: false, error: { ...base, nextStep: base.nextStep ?? nextStep } };
  }
};

const { object: obj, optional: opt, string: str, oneOf: one } = s;

export function logCommands(ops: LogCommandOps) {
  return defineCommands<LogCommandArgs, LogCommandRet>({
    query: {
      doc: "Query local signed records.",
      effect: "read",
      args: obj({ type: opt(str(128)), by: opt(str(128)), to: opt(str(128)), pendingOnly: opt(s.boolean()), limit: opt(s.int()) }),
      run: (args) =>
        wrap(async () => {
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
          return { total, stats: book.stats, records: list.map(serializeRecord) };
        }, "Retry."),
    },
    inspect: {
      doc: "Inspect record JSON by CID.",
      effect: "read",
      args: obj({ id: s.text(256) }),
      async run({ id }): Promise<ActionOutcome<LogCommandRet["inspect"]>> {
        try {
          const clean = id.trim();
          const value = await ops.json(clean);
          return value === undefined
            ? {
                ok: false,
                error: { code: "not_found", field: "id", retryable: false, messageKey: "Record Not Found", nextStep: "Run log.query." },
              }
            : { ok: true, data: { id: clean, json: JSON.stringify(value) } };
        } catch (err) {
          const base = actionErrorOf(err);
          return { ok: false, error: { ...base, nextStep: base.nextStep ?? "Run log.query." } };
        }
      },
    },
    verify: {
      doc: "Verify all local records.",
      effect: "read",
      run: () => wrap(() => ops.check(), "Retry."),
    },
    export: {
      doc: "Export pol/records JSON.",
      effect: "read",
      args: obj({ kind: opt(one("all", "mine")) }),
      run: ({ kind }) => {
        const chosen: LogExportKind = kind ?? "all";
        return wrap(async () => ({ kind: chosen, text: await ops.exportText(chosen) }), "Retry.");
      },
    },
    import: {
      doc: "Import pol/records JSON.",
      effect: "write",
      args: obj({ text: str(50_000_000) }),
      run: ({ text }) => wrap(() => ops.importText(text), "Pass valid JSON."),
    },
    transfer: {
      doc: "In-person record transfer.",
      effect: "write",
      args: obj({ direction: one("give", "take") }),
      async run({ direction }): Promise<ActionOutcome<LogCommandRet["transfer"]>> {
        try {
          if (direction === "give") await ops.give();
          else await ops.take();
          return { ok: true, data: { done: true } };
        } catch (err) {
          return {
            ok: false,
            error: { ...actionErrorOf(err), code: "unavailable", retryable: false, nextStep: "Use log.export/import." },
          };
        }
      },
    },
  });
}

export type LogCommands = ReturnType<typeof logCommands>;
