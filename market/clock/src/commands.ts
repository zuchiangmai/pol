import { type ActionOutcome, actionErrorOf, defineCommands, s } from "@pol/app-kit";
import type { ClockEntry } from "./model.ts";
import { type Boot, csvOf, type Probe, spread, stampOf } from "./perf.ts";

interface ClockStatusCity {
  readonly id: string;
  readonly name: string;
  readonly loaded: boolean;
}

interface ClockStatusOutput {
  readonly city?: ClockStatusCity;
  readonly total: number;
  readonly boots: number;
  readonly probes: number;
  readonly probing: boolean;
  readonly latestBootAt?: number;
  readonly latestBootDeskMs?: number;
  readonly latestBootCold?: boolean;
  readonly warmP50Ms?: number;
  readonly coldP50Ms?: number;
  readonly latestProbeAt?: number;
  readonly latestProbeRttMs?: number;
  readonly latestProbeRateKbps?: number;
}

interface ClockEntrySummary {
  readonly kind: "boot" | "probe";
  readonly at: number;
  readonly cold?: boolean;
  readonly deskMs?: number;
  readonly paintMs?: number;
  readonly rttMs?: number;
  readonly rateKbps?: number;
}

interface ClockListOutput {
  readonly total: number;
  readonly entries: readonly ClockEntrySummary[];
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

interface ClockRecordOutput {
  readonly recorded: boolean;
  readonly kind: "boot" | "probe";
  readonly at: number;
  readonly total: number;
}

interface ClockExportOutput {
  readonly format: "json" | "csv";
  readonly filename: string;
  readonly mime: string;
  readonly content: string;
  readonly count: number;
}

export interface ClockClearOutput {
  readonly cleared: boolean;
  readonly previousCount: number;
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

function summarizeEntry(entry: ClockEntry): ClockEntrySummary {
  if (isBootEntry(entry)) {
    const deskMs = finiteInt(entry.t?.desk);
    const paintMs = finiteInt(entry.t?.paint);
    return {
      kind: "boot",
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
    kind: "probe",
    at: entry.at,
    ...(rttMs !== undefined ? { rttMs } : {}),
    ...(rateKbps !== undefined ? { rateKbps } : {}),
  };
}

interface ClockCommandArgs {
  readonly status: Readonly<Record<string, never>>;
  readonly list: {
    readonly kind?: "boot" | "probe";
    readonly limit?: number;
  };
  readonly probe: {
    readonly rounds?: number;
  };
  readonly record: {
    readonly kind: "boot" | "probe";
    readonly at?: number;
    readonly payloadJson?: string;
    readonly rtt?: number;
    readonly rate?: number;
  };
  readonly export: {
    readonly format?: "json" | "csv";
  };
  readonly clear: Readonly<Record<string, never>>;
}

interface ClockCommandRet {
  readonly status: ClockStatusOutput;
  readonly list: ClockListOutput;
  readonly probe: ClockProbeOutput;
  readonly record: ClockRecordOutput;
  readonly export: ClockExportOutput;
  readonly clear: ClockClearOutput;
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

export function clockCommands(ops: ClockCommandOps) {
  return defineCommands<ClockCommandArgs, ClockCommandRet>({
    status: {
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
      async run(): Promise<ActionOutcome<ClockStatusOutput>> {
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
    },
    list: {
      doc: "List locally recorded startup and network probe measurements.",
      effect: "read",
      args: s.object({
        kind: s.optional(s.doc(s.oneOf("boot", "probe"), "Filter by measurement kind")),
        limit: s.optional(s.doc(s.int(), "Maximum number of newest entries to return")),
      }),
      ret: s.object({
        total: s.int(),
        entries: s.array(entrySchema),
      }),
      async run(args): Promise<ActionOutcome<ClockListOutput>> {
        const all = await ops.readLog();
        let filtered = args.kind ? all.filter((e) => e.kind === args.kind) : all;
        const total = filtered.length;
        if (args.limit !== undefined) {
          const cap = Math.max(0, Math.trunc(args.limit));
          filtered = cap === 0 ? [] : filtered.slice(-cap);
        }
        return {
          ok: true,
          data: {
            total,
            entries: filtered.map(summarizeEntry),
          },
        };
      },
    },
    probe: {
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
      async run(args): Promise<ActionOutcome<ClockProbeOutput>> {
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
        try {
          const data = await ops.runProbe(rounds);
          return { ok: true, data };
        } catch (err) {
          const base = actionErrorOf(err);
          return {
            ok: false,
            error: {
              ...base,
              nextStep: base.nextStep ?? "Verify city connectivity and retry clock.probe.",
            },
          };
        }
      },
    },
    record: {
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
      async run(args): Promise<ActionOutcome<ClockRecordOutput>> {
        const at = args.at ?? ops.now();
        let entry: ClockEntry;
        if (args.payloadJson !== undefined && args.payloadJson !== "") {
          let parsed: unknown;
          try {
            parsed = JSON.parse(args.payloadJson);
          } catch {
            return {
              ok: false,
              error: {
                code: "invalid",
                field: "payloadJson",
                retryable: false,
                messageKey: "Measurement payload must be valid JSON.",
                nextStep: "Pass a valid JSON object for --payloadJson.",
              },
            };
          }
          if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
            return {
              ok: false,
              error: {
                code: "invalid",
                field: "payloadJson",
                retryable: false,
                messageKey: "Measurement payload must be a JSON object.",
                nextStep: "Pass a JSON object for --payloadJson.",
              },
            };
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
        return {
          ok: true,
          data: {
            recorded: saved.recorded,
            kind: args.kind,
            at,
            total: saved.total,
          },
        };
      },
    },
    export: {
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
      async run(args): Promise<ActionOutcome<ClockExportOutput>> {
        const format = args.format ?? "json";
        const list = await ops.readLog();
        const stamp = stampOf(ops.now());
        if (format === "csv") {
          return {
            ok: true,
            data: {
              format: "csv",
              filename: `sibian-clock-${stamp}.csv`,
              mime: "text/csv;charset=utf-8",
              content: csvOf(list),
              count: list.length,
            },
          };
        }
        return {
          ok: true,
          data: {
            format: "json",
            filename: `sibian-clock-${stamp}.json`,
            mime: "application/json",
            content: `${JSON.stringify(list, null, 2)}\n`,
            count: list.length,
          },
        };
      },
    },
    clear: {
      doc: "Clear all locally recorded startup and network probe measurements on this device.",
      effect: "write",
      args: s.object({}),
      ret: s.object({
        cleared: s.boolean(),
        previousCount: s.int(),
      }),
      async run(): Promise<ActionOutcome<ClockClearOutput>> {
        const previousCount = await ops.clearLog();
        return {
          ok: true,
          data: {
            cleared: true,
            previousCount,
          },
        };
      },
    },
  });
}

export type ClockCommands = ReturnType<typeof clockCommands>;
