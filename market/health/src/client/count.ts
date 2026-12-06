import type { Net } from "./lib/health/proto/request.ts";

export const COUNT_ON_BY_DEFAULT = true;

export const COUNT_HOSTS: readonly string[] = ["zuchiangmai.com", "www.zuchiangmai.com", "polis.exe.xyz"];

export const COUNT_LIVE = true;

type Platform = "ios-pwa" | "ios-web" | "android-pwa" | "android-web" | "desktop";
type Age = "0" | "1-7" | "8-30" | "31-90" | "91+";

interface CountItem {
  date: string;
  new: 0 | 1;
  month: 0 | 1;
  age: Age;
  platform: Platform;
  v: string;
}

export interface CountState {
  enabled: boolean | null;
  first: string | null;
  month: string | null;
  reported: string[];
  pending: string[];
  last: string | null;
}

export const emptyCount = (): CountState => ({ enabled: null, first: null, month: null, reported: [], pending: [], last: null });

const DAY_MS = 86_400_000;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const KEEP_REPORTED = 31;
const KEEP_PENDING = 30;

const pad = (n: number): string => String(n).padStart(2, "0");

export const dayOf = (ms: number): string => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

export const daysBetween = (a: string, b: string): number =>
  Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY_MS);

export const ageOf = (first: string, date: string): Age => {
  const n = daysBetween(first, date);
  return n <= 0 ? "0" : n <= 7 ? "1-7" : n <= 30 ? "8-30" : n <= 90 ? "31-90" : "91+";
};

export const platformOf = (ua: string, standalone: boolean, touchPoints = 0): Platform => {
  const ios = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && touchPoints > 1);
  if (ios) return standalone ? "ios-pwa" : "ios-web";
  if (/Android/.test(ua)) return standalone ? "android-pwa" : "android-web";
  return "desktop";
};

export const countOn = (s: CountState, gpc: boolean): boolean => s.enabled ?? (COUNT_ON_BY_DEFAULT && !gpc);

export const readCount = (x: unknown): CountState => {
  const o = x && typeof x === "object" ? (x as Record<string, unknown>) : {};
  const dates = (v: unknown): string[] => (Array.isArray(v) ? v.filter((d): d is string => typeof d === "string" && DATE.test(d)) : []);
  return {
    enabled: typeof o.enabled === "boolean" ? o.enabled : null,
    first: typeof o.first === "string" && DATE.test(o.first) ? o.first : null,
    month: typeof o.month === "string" && /^\d{4}-\d{2}$/.test(o.month) ? o.month : null,
    reported: dates(o.reported),
    pending: dates(o.pending),
    last: typeof o.last === "string" ? o.last : null,
  };
};

interface CountPlan {
  items: CountItem[];
  waiting: CountState;
  sent: CountState;
}

export function planCount(s: CountState, today: string, platform: Platform, v: string): CountPlan {
  const fresh = (d: string) => daysBetween(d, today) <= KEEP_PENDING && daysBetween(d, today) >= 0;
  const dates = [...new Set([...s.pending, today])].filter((d) => fresh(d) && !s.reported.includes(d)).sort();
  const waiting: CountState = { ...s, pending: dates };
  const first = s.first ?? dates[0] ?? null;
  let month = s.month;
  const items: CountItem[] = [];
  for (const date of dates) {
    const m = date.slice(0, 7);
    items.push({
      date,
      new: date === first && s.first === null ? 1 : 0,
      month: m !== month ? 1 : 0,
      age: ageOf(first ?? date, date),
      platform,
      v,
    });
    month = m;
  }
  const reported = [...s.reported, ...dates].filter((d) => daysBetween(d, today) < KEEP_REPORTED).sort();
  const sent: CountState = { ...s, first, month, reported, pending: [], last: items.length ? JSON.stringify({ items }) : s.last };
  return { items, waiting, sent };
}

interface Kept {
  get(k: string): Promise<unknown>;
  set(k: string, v: unknown): Promise<unknown>;
}

interface Locks {
  request<T>(name: string, fn: () => Promise<T>): Promise<T>;
}

export interface Counter {
  checkIn(): Promise<void>;
  state(): Promise<CountState>;
  setEnabled(on: boolean): Promise<void>;
}

const KEY = "count";
const LOCK = "physimind:count";
const SEND_MS = 10_000;

export interface CounterDeps {
  kept: Kept;
  net: Pick<Net, "base" | "fetch">;
  live: boolean;
  locks?: Locks | undefined;
  now(): number;
  gpc: boolean;
  platform: Platform;
  version: string;
  jitter?: () => Promise<void>;
}

export function createCounter(d: CounterDeps): Counter {
  const serially = <T>(fn: () => Promise<T>): Promise<T> => (d.locks ? d.locks.request(LOCK, fn) : fn());
  const state = async (): Promise<CountState> => readCount(await d.kept.get(KEY).catch(() => undefined));
  const send = async (items: CountItem[]): Promise<boolean> => {
    const stop = new AbortController();
    const timer = setTimeout(() => stop.abort(), SEND_MS);
    try {
      const r = await d.net.fetch(`${d.net.base}/h/1/count`, {
        method: "POST",
        headers: { "Content-Type": "text/plain;charset=UTF-8" },
        body: JSON.stringify({ items }),
        credentials: "omit",
        keepalive: true,
        signal: stop.signal,
      });
      return r.ok;
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
    }
  };
  return {
    state,
    async setEnabled(on) {
      await serially(async () => {
        const s = await state();
        await d.kept.set(KEY, { ...s, enabled: on, pending: on ? s.pending : [] });
      });
    },
    async checkIn() {
      if (!d.live || !d.net.base) return;
      try {
        const today = dayOf(d.now());
        const before = await state();
        if (!countOn(before, d.gpc)) return;
        if (before.reported.includes(today) && before.pending.length === 0) return;
        if (before.pending.some((p) => p !== today)) await d.jitter?.();
        await serially(async () => {
          const s = await state();
          if (!countOn(s, d.gpc)) return void (s.pending.length && (await d.kept.set(KEY, { ...s, pending: [] })));
          const plan = planCount(s, dayOf(d.now()), d.platform, d.version);
          if (!plan.items.length) return;
          await d.kept.set(KEY, plan.waiting);
          if (await send(plan.items)) await d.kept.set(KEY, plan.sent);
        });
      } catch {}
    },
  };
}
