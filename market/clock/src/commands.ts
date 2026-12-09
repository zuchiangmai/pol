import { type ActionOutcome, type CommandData, type CommandDefinition, defineCommands, refused, type Schema, s } from "@pol/app-kit";
import type { ClockEntry } from "./model.ts";
import { type Boot, csvOf, type Probe, spread, stampOf } from "./perf.ts";

interface ClockStatusCity {
  readonly id: string;
  readonly name: string;
  readonly loaded: boolean;
}

export interface ClockProbeOutput {
  readonly at: number;
  readonly rtt: number;
  readonly rate?: number;
  readonly rounds: number;
  readonly boardMs: number;
  readonly boardBytes: number;
  readonly noticeCount: number;
  readonly cityDid: string;
}

interface ClockCommandOps {
  readLog(): Promise<readonly ClockEntry[]>;
  isProbing(): boolean;
  now(): number;
  city(): ClockStatusCity | undefined;
  recordEntry(entry: ClockEntry): Promise<{ readonly recorded: boolean; readonly total: number }>;
  runProbe(rounds: number): Promise<ClockProbeOutput>;
  clearLog(): Promise<number>;
}

const isBootEntry = (e: ClockEntry): e is ClockEntry & Partial<Boot> => e.kind === "boot";
const isProbeEntry = (e: ClockEntry): e is ClockEntry & Partial<Probe> => e.kind === "probe";

function finiteInt(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? Math.round(value) : undefined;
}

function summarizeEntry(entry: ClockEntry) {
  if (isBootEntry(entry)) {
    const deskMs = finiteInt(entry.t?.desk);
    const paintMs = finiteInt(entry.t?.paint);
    return {
      kind: "boot" as const,
      at: entry.at,
      ...(typeof entry.cold === "boolean" ? { cold: entry.cold } : {}),
      ...(deskMs !== undefined ? { deskMs } : {}),
      ...(paintMs !== undefined ? { paintMs } : {}),
    };
  }
  const probe = entry as ClockEntry & Partial<Probe>;
  const rttMs = finiteInt(probe.rtt);
  const rateKbps = finiteInt(probe.rate);
  return {
    kind: "probe" as const,
    at: entry.at,
    ...(rttMs !== undefined ? { rttMs } : {}),
    ...(rateKbps !== undefined ? { rateKbps } : {}),
  };
}

const citySchema = s.object({
  id: s.doc(s.string(), "City DID"),
  name: s.doc(s.string(), "City display name"),
  loaded: s.doc(s.boolean(), "Whether the city governance chain is loaded locally"),
});

const entrySchema = s.object({
  kind: s.doc(s.oneOf("boot", "probe"), "Measurement kind"),
  at: s.doc(s.int(), "Timestamp in milliseconds"),
  cold: s.optional(s.doc(s.boolean(), "True when boot loaded mostly from network")),
  deskMs: s.optional(s.doc(s.int(), "Time to home desk in milliseconds")),
  paintMs: s.optional(s.doc(s.int(), "First paint time in milliseconds")),
  rttMs: s.optional(s.doc(s.int(), "Round-trip latency in milliseconds")),
  rateKbps: s.optional(s.doc(s.int(), "Measured transfer rate in KB/s")),
});

function cmd<Args = Readonly<Record<never, never>>, Ret = unknown>(
  def: Omit<CommandDefinition<Args, Ret>, "run"> & { readonly run: (args: NoInfer<Args>) => Promise<ActionOutcome<Ret>> },
) {
  return def;
}

type ArgsOf<D> = {
  readonly [K in keyof D]: D[K] extends { readonly args?: Schema<infer A> | undefined } ? A : Readonly<Record<never, never>>;
};
type RetOf<D> = {
  readonly [K in keyof D]: D[K] extends { readonly run: (...args: never[]) => Promise<ActionOutcome<infer R>> } ? R : never;
};

export function clockCommands(ops: ClockCommandOps) {
  const defs = {
    status: cmd({
      doc: "Return local startup, network probe, and city watermark summary offline.",
      effect: "read",
      args: s.object({}),
      ret: s.object({
        city: s.optional(citySchema),
        total: s.int(),
        boots: s.int(),
        probes: s.int(),
        probing: s.boolean(),
        latestBootAt: s.optional(s.int()),
        latestBootDeskMs: s.optional(s.int()),
        latestBootCold: s.optional(s.boolean()),
        warmP50Ms: s.optional(s.int()),
        coldP50Ms: s.optional(s.int()),
        latestProbeAt: s.optional(s.int()),
        latestProbeRttMs: s.optional(s.int()),
        latestProbeRateKbps: s.optional(s.int()),
      }),
      async run() {
        const list = await ops.readLog();
        const boots = list.filter(isBootEntry);
        const probes = list.filter(isProbeEntry);
        const latestBoot = boots.at(-1);
        const latestProbe = probes.at(-1);
        const warm = spread(boots.filter((r) => r.cold === false).map((r) => r.t?.desk));
        const cold = spread(boots.filter((r) => r.cold === true).map((r) => r.t?.desk));
        const city = ops.city();
        const latestBootDeskMs = finiteInt(latestBoot?.t?.desk);
        const latestProbeRttMs = finiteInt(latestProbe?.rtt);
        const latestProbeRateKbps = finiteInt(latestProbe?.rate);
        return {
          ok: true,
          data: {
            ...(city ? { city } : {}),
            total: list.length,
            boots: boots.length,
            probes: probes.length,
            probing: ops.isProbing(),
            ...(latestBoot ? { latestBootAt: latestBoot.at } : {}),
            ...(latestBootDeskMs !== undefined ? { latestBootDeskMs } : {}),
            ...(typeof latestBoot?.cold === "boolean" ? { latestBootCold: latestBoot.cold } : {}),
            ...(warm ? { warmP50Ms: Math.round(warm.p50) } : {}),
            ...(cold ? { coldP50Ms: Math.round(cold.p50) } : {}),
            ...(latestProbe ? { latestProbeAt: latestProbe.at } : {}),
            ...(latestProbeRttMs !== undefined ? { latestProbeRttMs } : {}),
            ...(latestProbeRateKbps !== undefined ? { latestProbeRateKbps } : {}),
          },
        };
      },
    }),
    list: cmd({
      doc: "List locally recorded startup and network probe measurements.",
      effect: "read",
      args: s.object({
        kind: s.optional(s.doc(s.oneOf("boot", "probe"), "Filter by measurement kind")),
        limit: s.optional(s.doc(s.int(), "Maximum number of newest entries to return")),
        cursor: s.optional(s.doc(s.string(256), "Pagination cursor from a previous call")),
      }),
      ret: s.object({
        total: s.int(),
        entries: s.array(entrySchema),
        nextCursor: s.optional(s.string()),
      }),
      async run(args) {
        const all = await ops.readLog();
        const filtered = args.kind ? all.filter((e) => e.kind === args.kind) : all;
        const total = filtered.length;
        const trimmed = args.cursor?.trim() ?? "";
        if (args.limit === undefined && trimmed === "") {
          return { ok: true, data: { total, entries: filtered.map(summarizeEntry) } };
        }
        const offsetMatch = trimmed === "" ? undefined : /^(?:offset:)?(\d+)$/.exec(trimmed);
        const offset = trimmed === "" ? 0 : offsetMatch ? Math.min(total, Number.parseInt(offsetMatch[1] ?? "0", 10)) : total;
        const end = Math.max(0, total - offset);
        const cap = args.limit !== undefined ? Math.max(0, Math.trunc(args.limit)) : end;
        const start = cap === 0 ? end : Math.max(0, end - cap);
        const slice = cap === 0 ? [] : filtered.slice(start, end);
        const hasMore = cap > 0 && start > 0;
        return {
          ok: true,
          data: {
            total,
            entries: slice.map(summarizeEntry),
            ...(hasMore ? { nextCursor: String(offset + slice.length) } : {}),
          },
        };
      },
    }),
    probe: cmd({
      doc: "Measure city host sync latency and board watermark via device services and record the probe.",
      effect: "write",
      args: s.object({
        rounds: s.optional(s.doc(s.int(), "Number of city sync rounds (1-5, default 3)")),
      }),
      ret: s.object({
        at: s.int(),
        rtt: s.int(),
        rate: s.optional(s.int()),
        rounds: s.int(),
        boardMs: s.int(),
        boardBytes: s.int(),
        noticeCount: s.int(),
        cityDid: s.string(),
      }),
      errs: {
        conflict: "A network probe is already running.",
        offline: "City host sync failed while running the probe.",
      },
      nextStep: "Verify city connectivity and retry clock.probe.",
      async run(args) {
        if (ops.isProbing()) {
          return {
            ok: false,
            error: {
              code: "conflict",
              retryable: true,
              messageKey: "A network probe is already running.",
              nextStep: "Wait for the active probe to finish and retry clock.probe.",
            },
          };
        }
        const rounds = args.rounds === undefined ? 3 : Math.max(1, Math.min(5, Math.trunc(args.rounds)));
        return { ok: true, data: await ops.runProbe(rounds) };
      },
    }),
    record: cmd({
      doc: "Persist a boot or probe measurement entry in local device storage.",
      effect: "write",
      args: s.object({
        kind: s.doc(s.oneOf("boot", "probe"), "Measurement kind"),
        at: s.optional(s.doc(s.int(), "Timestamp in milliseconds (defaults to current clock)")),
        payloadJson: s.optional(s.doc(s.string(20_000), "Serialized JSON measurement payload")),
        rtt: s.optional(s.doc(s.int(), "Probe round-trip time in milliseconds")),
        rate: s.optional(s.doc(s.int(), "Probe rate in KB/s")),
      }),
      ret: s.object({
        recorded: s.boolean(),
        kind: s.oneOf("boot", "probe"),
        at: s.int(),
        total: s.int(),
      }),
      errs: {
        invalid: "Measurement entry is malformed or exceeds size limit.",
      },
      async run(args) {
        const at = args.at ?? ops.now();
        let entry: ClockEntry;
        if (args.payloadJson !== undefined && args.payloadJson !== "") {
          let parsed: unknown;
          try {
            parsed = JSON.parse(args.payloadJson);
          } catch {
            return refused(
              "invalid",
              "Measurement payload must be valid JSON.",
              "payloadJson",
              "Pass a valid JSON object for --payloadJson.",
            );
          }
          if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
            return refused("invalid", "Measurement payload must be a JSON object.", "payloadJson", "Pass a JSON object for --payloadJson.");
          }
          entry = { ...(parsed as Record<string, unknown>), kind: args.kind, at };
        } else {
          entry = {
            kind: args.kind,
            at,
            ...(args.rtt !== undefined ? { rtt: args.rtt } : {}),
            ...(args.rate !== undefined ? { rate: args.rate } : {}),
          };
        }
        const saved = await ops.recordEntry(entry);
        return { ok: true, data: { recorded: saved.recorded, kind: args.kind, at, total: saved.total } };
      },
    }),
    export: cmd({
      doc: "Export locally recorded clock measurements as JSON or CSV text offline.",
      effect: "read",
      args: s.object({
        format: s.optional(s.doc(s.oneOf("json", "csv"), "Export format (json or csv, default json)")),
      }),
      ret: s.object({
        format: s.oneOf("json", "csv"),
        filename: s.string(),
        mime: s.string(),
        content: s.string(),
        count: s.int(),
      }),
      async run(args) {
        const format: "json" | "csv" = args.format ?? "json";
        const list = await ops.readLog();
        const stamp = stampOf(ops.now());
        return {
          ok: true,
          data: {
            format,
            filename: `sibian-clock-${stamp}.${format}`,
            mime: format === "csv" ? "text/csv;charset=utf-8" : "application/json",
            content: format === "csv" ? csvOf(list) : `${JSON.stringify(list, null, 2)}\n`,
            count: list.length,
          },
        };
      },
    }),
    clear: cmd({
      doc: "Clear all locally recorded startup and network probe measurements on this device.",
      effect: "write",
      args: s.object({}),
      ret: s.object({
        cleared: s.boolean(),
        previousCount: s.int(),
      }),
      async run() {
        const previousCount = await ops.clearLog();
        return { ok: true, data: { cleared: true, previousCount } };
      },
    }),
  };
  return defineCommands<ArgsOf<typeof defs>, RetOf<typeof defs>>(defs);
}

export type ClockCommands = ReturnType<typeof clockCommands>;
export type ClockClearOutput = CommandData<ClockCommands["clear"]>;
