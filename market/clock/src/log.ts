import { type AppContext, cell, local, s } from "@pol/app-kit";
import { type ClockProbeOutput, clockCommands } from "./commands.ts";
import { CLOCK_KEEP, type ClockEntry, type ClockModel } from "./model.ts";
import { type Probe, VERSION } from "./perf.ts";

type Ctx = AppContext<"data" | "clock" | "city" | "store">;

const ENTRY_MAX = 20_000;

const Log = local("clock/log", s.object({ entries: s.array(s.string(ENTRY_MAX), CLOCK_KEEP) }));
const KEY = "all";

export function entryOf(value: unknown): ClockEntry | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
  const { kind, at } = value as { kind?: unknown; at?: unknown };
  if (kind !== "boot" && kind !== "probe") return undefined;
  if (typeof at !== "number" || !Number.isSafeInteger(at) || at <= 0) return undefined;
  return value as ClockEntry;
}

const parse = (text: string): ClockEntry | undefined => {
  try {
    return entryOf(JSON.parse(text));
  } catch {
    return undefined;
  }
};

function byteLengthOf(value: unknown): number {
  try {
    return new TextEncoder().encode(JSON.stringify(value)).byteLength;
  } catch {
    return 0;
  }
}

export function logOf(ctx: Ctx): ClockModel {
  const log = cell<readonly ClockEntry[]>([]);
  const probing = cell(false);
  let texts: string[] = [];
  const counted = new Set<number>();

  const set = (next: string[]): void => {
    texts = next.slice(-CLOCK_KEEP);
    const list = texts.map(parse).filter((e): e is ClockEntry => e !== undefined);
    for (const e of list) if (e.kind === "boot") counted.add(e.at);
    log.set(list);
  };

  let queue: Promise<unknown> = (async () => {
    const kept = await Log.list(ctx.data);
    const found = kept.find((item) => item.key === KEY);
    if (found) set([...found.value.entries]);
  })().catch(() => undefined);

  const turn = <T>(work: () => Promise<T>): Promise<T> => {
    const next = queue.then(work);
    queue = next.catch(() => undefined);
    return next;
  };

  const save = async (next: string[]): Promise<void> => {
    const kept = next.slice(-CLOCK_KEEP);
    await Log.put(ctx.data, KEY, { entries: kept });
    set(kept);
  };

  const add = (given: ClockEntry): Promise<boolean> =>
    turn(async () => {
      const entry = entryOf(given);
      if (entry === undefined) return false;
      let text: string;
      try {
        text = JSON.stringify(entry);
      } catch {
        return false;
      }
      if (text.length > ENTRY_MAX) return false;
      if (entry.kind === "boot") {
        if (counted.has(entry.at)) return false;
        counted.add(entry.at);
      }
      await save([...texts, text]);
      return true;
    });

  const clearCount = (): Promise<number> =>
    turn(async () => {
      const prev = log.getSnapshot().length;
      await save([]);
      return prev;
    });

  const clear = (): Promise<void> => clearCount().then(() => undefined);

  const runProbe = async (rounds: number): Promise<ClockProbeOutput> => {
    probing.set(true);
    try {
      const rtts: number[] = [];
      const tStart = ctx.clock.now();
      for (let i = 0; i < rounds; i++) {
        const t0 = ctx.clock.now();
        await ctx.city.refresh({ force: true });
        rtts.push(Math.max(0, ctx.clock.now() - t0));
      }
      const waveMs = Math.max(0, ctx.clock.now() - tStart);
      const cityDid = ctx.city.now().did;
      const tBoard = ctx.clock.now();
      const notices = await ctx.store.query({ type: "notice/post", ...(cityDid ? { to: cityDid } : {}) });
      const boardMs = Math.max(0, ctx.clock.now() - tBoard);
      const boardBytes = byteLengthOf(notices.map((n) => n.body));
      const at = ctx.clock.now();
      const rtt = Math.round(Math.min(...rtts));
      const rate = waveMs > 0 && boardBytes > 0 ? Math.round(boardBytes / 1024 / (waveMs / 1000)) : null;
      const entry: Probe = {
        v: VERSION,
        kind: "probe",
        at,
        rtt,
        html: { ms: Math.round(rtts[0] ?? 0), bytes: 0 },
        wave: { ms: Math.round(waveMs), bytes: boardBytes, n: rounds, groups: { api: boardBytes } },
        board: { ms: Math.round(boardMs), bytes: boardBytes },
        rate,
      };
      await add({ ...entry });
      return {
        at,
        rtt,
        ...(rate !== null ? { rate } : {}),
        rounds,
        boardMs: Math.round(boardMs),
        boardBytes,
        noticeCount: notices.length,
        cityDid,
      };
    } finally {
      probing.set(false);
    }
  };

  const commands = clockCommands({
    async readLog() {
      await queue;
      return log.getSnapshot();
    },
    isProbing: () => probing.getSnapshot(),
    now: () => ctx.clock.now(),
    city: () => {
      const view = ctx.city.now();
      if (!view.did) return undefined;
      return { id: view.did, name: view.label, loaded: view.loaded };
    },
    async recordEntry(entry) {
      const recorded = await add(entry);
      return { recorded, total: log.getSnapshot().length };
    },
    runProbe,
    clearLog: clearCount,
  });

  return {
    sources: { log, probing },
    commands,
    add,
    clear,
  };
}
