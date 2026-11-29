import { type AppContext, cell, local, s } from "@pol/app-kit";
import { CLOCK_KEEP, type ClockEntry, type ClockModel } from "./model.ts";

type Ctx = AppContext<"data">;

const ENTRY_MAX = 20_000;

const Log = local("clock/log", s.object({ entries: s.array(s.string(ENTRY_MAX), CLOCK_KEEP) }));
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

export function logOf(ctx: Ctx): ClockModel {
  const log = cell<readonly ClockEntry[]>([]);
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

  return {
    sources: { log },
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
