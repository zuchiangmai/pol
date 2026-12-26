import { hpkeOpen } from "../lib/health/proto/hpke.ts";
import type { Failure, Net } from "../lib/health/proto/request.ts";
import type { KeyStore } from "../lib/health/store/keys.ts";

const POLL_MS = 3_000;
const BACKOFF_MS = [3_000, 6_000, 12_000, 30_000] as const;
export const KEEP_MS = 7 * 86_400_000;
export const FEED = /^[A-Za-z0-9_-]{43}$/;

export const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
export const str = (v: unknown): string | null => (typeof v === "string" ? v : null);
export const int = (v: unknown): number | null => (typeof v === "number" && Number.isSafeInteger(v) ? v : null);
export const reading = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
export const oneOf = <T extends string>(all: readonly T[], v: unknown): T | null => all.find((x) => x === v) ?? null;

export interface StationDeps {
  scratch: { get(k: string): Promise<unknown>; set(k: string, v: unknown): Promise<unknown> };
  keys: Pick<KeyStore, "registeredPk" | "register" | "secret" | "post">;
  net: Pick<Net, "fetch" | "base">;
  ingest(doc: Record<string, unknown>): Promise<"saved" | "seen">;
  me(): string | Promise<string>;
  now(): number;
  lock?: <T>(name: string, fn: () => Promise<T>) => Promise<T>;
}

export interface CaughtUp {
  taken: number;
  following: boolean;
  failed: boolean;
}

export function keptIn<K>(d: Pick<StationDeps, "scratch" | "lock">, key: string, parse: (v: unknown) => K) {
  const read = async (): Promise<K> => parse(await d.scratch.get(key));
  let chain: Promise<unknown> = Promise.resolve();
  const update = <T>(fn: (k: K) => T): Promise<T> => {
    const once = async () => {
      const k = await read();
      const out = fn(k);
      await d.scratch.set(key, k);
      return out;
    };
    const run = chain.then(() => (d.lock ? d.lock(`health:station:${key}`, once) : once()));
    chain = run.catch(() => {});
    return run;
  };
  return { read, update };
}

export async function publicKey(keys: Pick<KeyStore, "registeredPk" | "register">): Promise<{ ok: true; pk: string } | Failure> {
  const pk = await keys.registeredPk();
  return pk ? { ok: true, pk } : keys.register();
}

function sealedBytes(ct: string): Uint8Array | null {
  const t = ct.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  if (!/^[A-Za-z0-9_-]+$/.test(t)) return null;
  try {
    const bin = atob(t.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (t.length % 4)) % 4));
    return Uint8Array.from(bin, (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}

interface SealedResult {
  id: string;
  at: number;
  tz: number;
  obs: unknown[];
  rest: Record<string, unknown>;
}

async function openSealed(d: StationDeps, info: Uint8Array, device: string, ct: string): Promise<SealedResult | "bad" | "later"> {
  const sk = await d.keys.secret();
  if (!sk) return "later";
  const bytes = sealedBytes(ct);
  if (!bytes || bytes.length <= 32) return "bad";
  let p: unknown;
  try {
    const plain = await hpkeOpen(sk, bytes.subarray(0, 32), bytes.subarray(32), { info });
    if (!plain) return "bad";
    p = JSON.parse(new TextDecoder().decode(plain));
  } catch {
    return "bad";
  }
  if (!isObj(p)) return "bad";
  const { id, obs, ...rest } = p;
  const at = int(p.at);
  const tz = int(p.tz);
  if (p.v !== 1 || p.device !== device || typeof id !== "string" || at === null || tz === null || !Array.isArray(obs)) return "bad";
  return { id, at, tz, obs, rest };
}

export async function takeSealed(
  d: StationDeps,
  info: Uint8Array,
  device: string,
  ct: string,
): Promise<{ got: "taken" | "seen"; id: string; at: number; rest: Record<string, unknown> } | { got: "bad" } | { got: "later" }> {
  const p = await openSealed(d, info, device, ct);
  if (p === "bad" || p === "later") return p === "bad" ? { got: "bad" } : { got: "later" };
  const { id, at, tz, obs, rest } = p;
  try {
    const out = await d.ingest({ v: 1, id, uid: await d.me(), src: `lab:${device}`, at, tz, obs });
    return { got: out === "seen" ? "seen" : "taken", id, at, rest };
  } catch (e) {
    return (e as { code?: string })?.code === "bad_result" ? { got: "bad" } : { got: "later" };
  }
}

export async function takePage(
  d: StationDeps,
  info: Uint8Array,
  device: string,
  cursor: number,
  items: unknown,
): Promise<{ next: number; ids: string[]; bad: number; stuck: boolean }> {
  const out = { next: cursor, ids: [] as string[], bad: 0, stuck: false };
  for (const it of Array.isArray(items) ? items : []) {
    if (!isObj(it)) continue;
    const seq = int(it.seq);
    const ct = str(it.ct);
    if (seq === null || seq <= out.next) continue;
    const r = ct ? await takeSealed(d, info, device, ct) : { got: "bad" as const };
    if (r.got === "later") return { ...out, stuck: true };
    if (r.got === "taken") out.ids.push(r.id);
    else if (r.got === "bad") out.bad++;
    out.next = seq;
  }
  return out;
}

export interface Watching {
  visible(): boolean;
  onVisible(fn: () => void): () => void;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (id: unknown) => void;
}

export function keepAsking<R>(ask: () => Promise<R>, then: (r: R) => "again" | "later" | "stop", o: Watching): () => void {
  const setTimer = o.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = o.clearTimer ?? ((id) => clearTimeout(id as ReturnType<typeof setTimeout>));
  let stopped = false;
  let running = false;
  let timer: unknown = null;
  let errors = 0;
  const tick = async () => {
    if (stopped || running || !o.visible()) return;
    running = true;
    const r = await ask();
    running = false;
    if (stopped) return;
    const next = then(r);
    if (stopped || next === "stop") return;
    const ms = next === "again" ? POLL_MS : (BACKOFF_MS[Math.min(errors, BACKOFF_MS.length - 1)] as number);
    errors = next === "again" ? 0 : errors + 1;
    timer = setTimer(() => {
      timer = null;
      void tick();
    }, ms);
  };
  const off = o.onVisible(() => {
    if (!stopped && timer === null && !running) void tick();
  });
  void tick();
  return () => {
    stopped = true;
    off();
    if (timer !== null) clearTimer(timer);
  };
}
