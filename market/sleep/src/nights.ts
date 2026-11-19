// What 睡眠 hands to the view that came with pol (V0.2's sleep page): the
// nights read from a health export and kept sealed on this device, and the
// residents' shares in the city with the comments on them. Everything is read
// into memory and answered from there, so the view never waits. The app's
// compartment has no clock, no timer and no network; the time is ctx.clock's.
//
// The nights never leave the device (ctx.data). What leaves is a share: a
// sleep/share record to the city under the night's date (or `week-<date>`),
// holding the index and the few numbers V0.2 shared, and nothing else.
// Comments are sleep/say records pointing at a share. Taking either back
// removes the record. Anyone can sign such a record, so only residents' are
// shown: judged here, where they are read.

import { type AppContext, type Item, type Local, newKey, type RecordType } from "@pol/app-kit";
import {
  SAY_MAX,
  type SleepApi,
  type SleepMeta,
  type SleepNight,
  type SleepSay,
  type SleepShare,
  type SleepShareBody,
  type SleepSpan,
} from "@pol/app-kit/views/sleep";
import { isDay, shareBody } from "./score.ts";

type Ctx = AppContext<"slots" | "store" | "city" | "clock" | "data">;

/** A share as the record holds it: pol's index (0 to 100), and V0.2's numbers beside it; hours are kept as minutes, Zu has no fractions. */
export interface ShareRecord {
  readonly index: number;
  readonly span?: string;
  readonly day?: string;
  readonly minutes?: number;
  readonly regular?: number;
  readonly nights?: number;
}

export interface SayRecord {
  /** The share commented on, as the view knows it: `<signer>~<key>`. */
  readonly on: string;
  readonly text: string;
}

/** A night as kept on the device: continuity in thousandths (absent when unknown), Zu has no fractions. */
export interface KeptNight {
  readonly day: string;
  readonly s: number;
  readonly e: number;
  readonly off: number;
  readonly src: string;
  readonly asleep: number;
  readonly awake: number;
  readonly light: number;
  readonly deep: number;
  readonly rem: number;
  readonly eff?: number;
  readonly mid: number;
  readonly segs: readonly (readonly number[])[];
}

/** Everything imported, kept as one sealed item, as V0.2 kept one sealed box. */
export interface Imported {
  readonly at?: number;
  readonly kind?: string;
  readonly n?: number;
  readonly nights: readonly KeptNight[];
}

export interface Kinds {
  readonly Shares: RecordType<ShareRecord>;
  readonly Says: RecordType<SayRecord>;
  readonly Imports: Local<Imported>;
}

/** The one key the imported nights are kept under. */
export const IMPORTED = "all";

const keyOf = (span: SleepSpan, day: string): string => (span === "night" ? day : `week-${day}`);

const toKept = (n: SleepNight): KeptNight => ({
  day: n.day,
  s: Math.round(n.s),
  e: Math.round(n.e),
  off: Math.round(n.off),
  src: n.src,
  asleep: Math.round(n.asleep),
  awake: Math.round(n.awake),
  light: Math.round(n.light),
  deep: Math.round(n.deep),
  rem: Math.round(n.rem),
  ...(n.eff === null ? {} : { eff: Math.round(n.eff * 1000) }),
  mid: Math.round(n.mid),
  segs: n.segs.map((seg) => seg.map((x) => Math.round(x))),
});

const fromKept = (n: KeptNight): SleepNight => ({ ...n, eff: n.eff === undefined ? null : n.eff / 1000 });

/** What a share record says, in V0.2's words; undefined when it does not say a night or a week the way V0.2 did. */
export function bodyOf(item: Item<ShareRecord>): SleepShareBody | undefined {
  const { index, span, day, minutes, regular, nights } = item.body;
  const int = (v: unknown, lo: number, hi: number): boolean => Number.isInteger(v) && (v as number) >= lo && (v as number) <= hi;
  if (span !== "night" && span !== "week") return undefined;
  if (day === undefined || !isDay(day) || item.key !== keyOf(span, day)) return undefined;
  if (!int(index, 0, 100) || minutes === undefined || !int(minutes, 0, 1440) || minutes % 30 !== 0) return undefined;
  if (regular !== undefined && !int(regular, 0, 100)) return undefined;
  if (nights !== undefined && (span !== "week" || !int(nights, 1, 7))) return undefined;
  return {
    span,
    day,
    score: index,
    hours: minutes / 60,
    ...(regular === undefined ? {} : { regular }),
    ...(nights === undefined ? {} : { nights }),
  };
}

interface Read {
  readonly city: string;
  readonly shares: readonly SleepShare[];
  /** The record key of each share and comment shown, by the id the view knows it by. */
  readonly keys: ReadonlyMap<string, { readonly kind: "share" | "say"; readonly key: string; readonly by: string }>;
}

export function sleepOf(ctx: Ctx, { Shares, Says, Imports }: Kinds): SleepApi {
  const listeners = new Set<() => void>();
  let nights: ReadonlyMap<string, SleepNight> = new Map();
  let meta: SleepMeta | null = null;
  let loaded = false;
  let broken = false;
  let read: Read | undefined;
  let reading = false;
  let again = false;

  const say = (): void => {
    for (const listener of [...listeners]) listener();
  };

  // What is kept on this device is read once; after that only this app changes it.
  const open = async (): Promise<void> => {
    try {
      const kept = (await Imports.list(ctx.data)).find((item) => item.key === IMPORTED)?.value;
      if (kept) {
        nights = new Map(kept.nights.filter((n) => isDay(n.day)).map((n) => [n.day, fromKept(n)]));
        meta =
          kept.at !== undefined && (kept.kind === "apple" || kept.kind === "hc")
            ? { at: kept.at, kind: kept.kind, n: kept.n ?? kept.nights.length }
            : null;
      }
    } catch {
      // Could not be opened: as if nothing were kept; the next import writes over it.
      broken = true;
    }
    loaded = true;
    say();
  };

  const load = async (): Promise<void> => {
    // One reading at a time; a change that comes meanwhile is read once more after it.
    if (reading) {
      again = true;
      return;
    }
    reading = true;
    try {
      const view = await ctx.city.refresh();
      const [shares, says] = await Promise.all([Shares.list(ctx.store, { to: view.did }), Says.list(ctx.store, { to: view.did })]);
      const residents = new Set(view.residents);
      const keys = new Map<string, { kind: "share" | "say"; key: string; by: string }>();
      const comments = new Map<string, SleepSay[]>();
      for (const x of says) {
        const text = x.body.text.trim();
        if (!residents.has(x.by) || text === "") continue;
        const id = `${x.by}~${x.key}`;
        keys.set(id, { kind: "say", key: x.key, by: x.by });
        comments.set(x.body.on, [...(comments.get(x.body.on) ?? []), { id, by: x.by, at: x.at, body: { text }, pending: x.pending }]);
      }
      const shown: SleepShare[] = [];
      for (const x of shares) {
        const body = bodyOf(x);
        if (!residents.has(x.by) || body === undefined) continue;
        const id = `${x.by}~${x.key}`;
        keys.set(id, { kind: "share", key: x.key, by: x.by });
        const on = [...(comments.get(id) ?? [])].sort((a, b) => a.at - b.at);
        shown.push({ id, by: x.by, at: x.at, body, says: on, pending: x.pending });
      }
      shown.sort((a, b) => b.at - a.at);
      read = { city: view.did, shares: shown, keys };
    } finally {
      reading = false;
    }
    say();
    if (again) {
      again = false;
      await load();
    }
  };
  const reload = (): void => void load().catch(() => undefined);

  void open();
  reload();
  // Records change behind the view: read again.
  const stop = ctx.store.watch({}, reload);
  ctx.effect(() => stop, "sleep.view");

  const me = (): string => ctx.city.now().me ?? "";
  /** The city the person lives in, or an error in V0.2's words. */
  const here = (): string => {
    const city = ctx.city.now();
    if (!city.resident || city.me === undefined) throw new Error("仅本城居民可分享");
    return city.did;
  };

  const keepAll = async (next: ReadonlyMap<string, SleepNight>, about: SleepMeta | null): Promise<void> => {
    const value: Imported = { ...(about ?? {}), nights: [...next.values()].map(toKept) };
    await Imports.put(ctx.data, IMPORTED, value);
    nights = next;
    meta = about;
    broken = false;
    say();
  };

  return {
    get me() {
      return me();
    },
    nights: () => nights,
    loaded: () => loaded,
    broken: () => broken,
    meta: () => meta,
    watch(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    feed: (city) => (read !== undefined && read.city === city ? read.shares : []),
    async keep(kind, got) {
      const next = new Map(nights);
      let added = 0;
      for (const n of got) {
        if (!isDay(n.day)) continue;
        if (!next.has(n.day)) added++;
        next.set(n.day, n);
      }
      await keepAll(next, { at: ctx.clock.now(), kind, n: got.length });
      return added;
    },
    async wipe() {
      await keepAll(new Map(), null);
    },
    async share(span, day) {
      const city = here();
      const body = shareBody(span, nights, day);
      if (!body) throw new Error("所选日期的数据不足");
      await Shares.put(ctx.store, {
        key: keyOf(span, day),
        to: city,
        body: {
          index: body.score,
          span: body.span,
          day: body.day,
          minutes: Math.round(body.hours * 60),
          ...(body.regular === undefined ? {} : { regular: body.regular }),
          ...(body.nights === undefined ? {} : { nights: body.nights }),
        },
      });
      await load();
      return true;
    },
    async say(share, text) {
      const city = here();
      const said = [...text.trim()].slice(0, SAY_MAX).join("");
      if (said === "") return false;
      await Says.put(ctx.store, { key: newKey(ctx.clock.now(), said), to: city, body: { on: share, text: said } });
      await load();
      return true;
    },
    async off(item) {
      const city = here();
      const found = read?.keys.get(item.id);
      if (found === undefined || found.by !== me()) return false;
      await (found.kind === "share" ? Shares : Says).remove(ctx.store, { key: found.key, to: city });
      await load();
      return true;
    },
  };
}
