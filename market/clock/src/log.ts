// The measurements 水钟's view takes (V0.2's clock records), kept on this
// device only with ctx.data: never signed, never sent. They are kept as one
// item, the whole list, as V0.2 kept them in its scratch area, so that
// clearing really forgets them. Each measurement is kept as its JSON text:
// a measurement carries fractions (a screen's pixel ratio, a link's speed),
// which a Zu value does not. The app reads no further than `kind` and `at`.

import { type AppContext, local, s } from "@pol/app-kit";
import { CLOCK_KEEP, type ClockEntry, type ClockLog } from "@pol/app-kit/views/clock";

type Ctx = AppContext<"data">;

/** The longest measurement kept, as JSON text. */
export const ENTRY_MAX = 20_000;

export const Log = local("clock/log", s.object({ entries: s.array(s.string(ENTRY_MAX), CLOCK_KEEP) }));
const KEY = "all";

/** The measurement in `value`, when it is one. */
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

export function logOf(ctx: Ctx): ClockLog {
  const listeners = new Set<() => void>();
  let texts: string[] = [];
  let list: readonly ClockEntry[] = [];
  // The openings counted in this run, kept after a clear: one page is counted once (V0.2's __sibianClockTaken).
  const counted = new Set<number>();

  const say = (): void => {
    for (const listener of [...listeners]) listener();
  };
  const set = (next: string[]): void => {
    texts = next.slice(-CLOCK_KEEP);
    list = texts.map(parse).filter((e): e is ClockEntry => e !== undefined);
    for (const e of list) if (e.kind === "boot") counted.add(e.at);
  };

  // One change at a time, each after the device's copy has been read.
  let queue: Promise<unknown> = (async () => {
    const kept = await Log.list(ctx.data);
    const found = kept.find((item) => item.key === KEY);
    set(found ? [...found.value.entries] : []);
    say();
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
    say();
  };

  ctx.effect(() => () => listeners.clear(), "clock.log");

  return {
    list: () => list,
    has: (at) => counted.has(at),
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    add: (given) =>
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
      }),
    clear: () => turn(() => save([])),
  };
}
