// What the city's services (ai, stt, art, link, shot, geo, sola) share: who may
// call them, how much each asker may use, how a provider's API key is read
// and how its state is told, and how a provider's failure becomes one of
// svc.md's words. Not a row of its own; each service imports it.
//
// Keys. A provider's API key is read from the host's environment, under the
// variable the service's row names (`keyEnv`): the host's configuration is
// printed (`pol --dump`), its environment is not. A coordinator may set the
// city's own key in 大使馆 (the `key` call): the host keeps it in its data
// folder (svc-keys/<city>.json, readable only by the host) and uses it instead
// of the environment's; an empty key goes back to the environment's. The city
// signs that a coordinator changed it (pol/keys, key: the service), never the
// key. A key is never taken from a record, never logged and never returned; a
// call's answer says only whether the key works and where it came from.
//
// Key state. A service whose key is missing is still loaded, for coordinators
// only: they see it listed at zu-svc and its `state` call says the key is
// missing; everyone else sees no such service, so the device's service table
// shows it as not available (packages/app-services). Its other calls fail
// with `busy` and a sentence that says no key is configured.
//
// One shape for every keyed service (STATE_CALL, KeyReport): the key's
// standing in one word, where the key comes from, the balance when the
// provider tells one, when the host last asked and when it last failed. It
// carries no key, no prefix and no fingerprint: the state is kept beside the
// key in use and starts over whenever the key changes, so nothing has to say
// which key it belongs to.
//
// Probing. Each keyed service supplies a Prober, how to ask its provider about
// a key with a request that costs nothing. KeyProbe here asks on load, when
// the city's key changes, when a coordinator asks for a check, and every
// `probeMs` (with a tenth either way of jitter); a probe has a deadline, runs
// apart from residents' calls and stops with the plugin.

import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ConfigIssue, field } from "@pol/boot/config";
import { type CityState, hasRole, type Role, type ValueMap } from "@pol/zu";
import type { Context } from "cordis";
import { type CallWard, SvcFailure, ward } from "./provider.ts";
import type { UsageBook } from "./usage.ts";

/** Narrow host face needed by `isWho` and `operatedCity` without importing `@pol/host`. */
export interface CityHostFace {
  readonly cities: {
    city(): string | undefined;
    state(did: string): CityState;
  };
}

/** Who may call a service: anyone, a resident of the city, or one who holds a role in it. */
export type Who = "anyone" | "resident" | Role;

export const WHO: readonly Who[] = ["anyone", "resident", "coordinator", "curator", "inviter"];

/** A row's `who` field. */
export function whoField(fallback: Who): (value: unknown) => Who {
  const read = field.string(fallback);
  return (value) => {
    const v = read(value);
    if (!(WHO as readonly string[]).includes(v)) throw new ConfigIssue(`must be one of ${WHO.join(", ")}`);
    return v as Who;
  };
}

/** Whether `asker` is `who` in `city`, from the city's records as the host keeps them. */
export function isWho(ctx: CityHostFace, city: string, asker: string | undefined, who: Who): boolean {
  if (who === "anyone") return true;
  if (asker === undefined) return false;
  const state = ctx.cities.state(city);
  if (who === "resident") return state.residents.has(asker);
  return hasRole(state, asker, who);
}

/** The city this host operates; a service has no city to serve without one. */
export function operatedCity(ctx: CityHostFace, service: string): string {
  const city = ctx.cities.city();
  if (city === undefined) throw new Error(`${service}: this host operates no city (the cities row has no keyFile)`);
  return city;
}

/** The key in the environment variable `name`; undefined when it is not set or empty. */
export function readKey(name: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  const value = env[name]?.trim();
  return value ? value : undefined;
}

/**
 * A key's standing: ok (the provider took it), missing (none is configured), invalid (refused: 401 or 403),
 * empty (the account has no balance: 402, or the provider says so), unknown (not asked yet), unreachable (the
 * provider could not be reached when last asked; a key known to be invalid or empty stays so).
 */
export type KeyWord = "ok" | "missing" | "invalid" | "empty" | "unknown" | "unreachable";

export const KEY_WORDS: readonly KeyWord[] = ["ok", "missing", "invalid", "empty", "unknown", "unreachable"];

/** The last failure of a call or a probe: svc.md's word the call failed with, and the provider's status (0: not reached). */
export interface KeyFailure {
  word: string;
  status: number;
  at: number;
}

/** What every keyed service says about its key (STATE_CALL's output, without provider and model). Never the key. */
export interface KeyReport {
  key: KeyWord;
  /** When the provider last said what `key` says, in milliseconds; 0 when it has not. */
  at: number;
  from: "city" | "host" | "";
  /** When the host last asked the provider about the key on its own; 0 when it has not. */
  probed: number;
  /** What is left on the account as the provider tells it, a decimal number in a string. */
  balance?: string;
  /** ISO 4217 code of the balance's currency. */
  currency?: string;
  failed?: KeyFailure;
}

/** What a provider says when asked about a key: whether the account can pay, and its balance when it tells one. */
export interface ProbeAnswer {
  /** The provider says the account has nothing left to spend. */
  readonly empty?: boolean;
  /** A decimal number, such as "110.00" (balanceOf). */
  readonly balance?: string;
  readonly currency?: string;
}

/** How one provider is asked about a key, with a request that costs nothing. Throws ProviderError when it says no. */
export interface Prober {
  readonly provider: string;
  probe(key: string, ms: number): Promise<ProbeAnswer>;
}

/**
 * A provider's balance as a decimal string, or undefined when it is not a number. Kept as a string because the
 * data model has no floats (svc.md "Field Descriptions"), and a provider's own decimal ("110.00") is kept as it
 * said it; a JSON number is written with at most six decimals.
 */
export function balanceOf(v: unknown): string | undefined {
  if (typeof v === "number") {
    if (!Number.isFinite(v)) return undefined;
    const s = v.toFixed(6).replace(/\.?0+$/, "");
    return s === "-0" ? "0" : s;
  }
  if (typeof v === "string" && /^-?\d{1,18}(\.\d{1,12})?$/.test(v.trim())) return v.trim();
  return undefined;
}

/** A currency code as ISO 4217 writes it, or undefined. */
export function currencyOf(v: unknown): string | undefined {
  return typeof v === "string" && /^[A-Za-z]{3}$/.test(v) ? v.toUpperCase() : undefined;
}

/** What a service knows about its key: set or not, and what the provider said about it last. */
export class KeyState {
  /** The key in the host's environment. */
  private readonly env: string | undefined;
  /** The key a coordinator set for the city, which is used instead. */
  private own: string | undefined;
  private readonly now: () => number;
  private word: KeyWord;
  private at = 0;
  private probedAt = 0;
  private balance: { balance: string; currency?: string } | undefined;
  private failure: KeyFailure | undefined;

  constructor(key: string | undefined, now: () => number = Date.now) {
    this.env = key;
    this.now = now;
    this.word = key === undefined ? "missing" : "unknown";
  }

  /** The key in use: the city's own, else the environment's. */
  get key(): string | undefined {
    return this.own ?? this.env;
  }

  /** Where the key in use came from: set by a coordinator ("city"), the host's environment ("host"), or none (""). */
  get from(): "city" | "host" | "" {
    return this.own !== undefined ? "city" : this.env !== undefined ? "host" : "";
  }

  /** Uses the city's own key from now on; undefined goes back to the environment's. Nothing is known about it yet. */
  setOwn(key: string | undefined): void {
    this.own = key;
    this.word = this.key === undefined ? "missing" : "unknown";
    this.at = 0;
    this.probedAt = 0;
    this.balance = undefined;
    this.failure = undefined;
  }

  /** The key, or a `busy` failure that says none is configured. */
  need(provider: string): string {
    if (this.key === undefined) throw new SvcFailure("busy", `no ${provider} key is configured for this city`);
    return this.key;
  }

  /** The provider took the key. */
  worked(): void {
    this.set("ok");
  }

  /**
   * A call or a probe failed at the provider with `status` (0: not reached), and the caller heard `word`. A refused
   * key (401, 403) is invalid, an account with no balance (402) empty; a provider not reached makes an ok or
   * unknown key unreachable; any other status leaves the standing as it was.
   */
  failed(status: number, word = "busy"): void {
    this.failure = { word, status, at: this.now() };
    if (status === 401 || status === 403) this.set("invalid");
    else if (status === 402) this.set("empty");
    else if (status === 0 && (this.word === "ok" || this.word === "unknown" || this.word === "unreachable")) this.set("unreachable");
  }

  /** The host is asking the provider about the key now. */
  probing(): void {
    this.probedAt = this.now();
  }

  /** The provider answered a probe: the key works, and the account can pay or not. */
  told(answer: ProbeAnswer): void {
    const balance = balanceOf(answer.balance);
    const currency = currencyOf(answer.currency);
    this.balance = balance === undefined ? undefined : { balance, ...(currency ? { currency } : {}) };
    this.set(answer.empty === true ? "empty" : "ok");
  }

  get(): KeyReport {
    return {
      key: this.word,
      at: this.at,
      from: this.from,
      probed: this.probedAt,
      ...(this.balance ?? {}),
      ...(this.failure ? { failed: { ...this.failure } } : {}),
    };
  }

  private set(word: KeyWord): void {
    this.word = word;
    this.at = this.now();
  }
}

/** Where the keys coordinators set are kept. */
export interface KeyStore {
  read(service: string): string | undefined;
  write(service: string, key: string | undefined): void;
}

/** The city's own keys in `<dir>/<city>.json`, mode 0600. */
export function fileKeys(dir: string, city: string): KeyStore {
  const file = join(dir, `${city.replace(/[^A-Za-z0-9._-]/g, "_")}.json`);
  const all = (): Record<string, string> => {
    try {
      const v: unknown = JSON.parse(readFileSync(file, "utf8"));
      return v !== null && typeof v === "object" ? (v as Record<string, string>) : {};
    } catch {
      return {};
    }
  };
  return {
    read: (service) => {
      const k = all()[service];
      return typeof k === "string" && k !== "" ? k : undefined;
    },
    write: (service, key) => {
      const next = { ...all() };
      if (key === undefined) delete next[service];
      else next[service] = key;
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      writeFileSync(file, `${JSON.stringify(next)}\n`, { mode: 0o600 });
      chmodSync(file, 0o600);
    },
  };
}

/**
 * The city's own keys as the host keeps them: `<root>/svc-keys/<city>.json`, `root` being the records row's data
 * folder. One object, each service's key under the service's name; names no service reads are kept as they are.
 */
export function cityKeys(root: string, city: string): KeyStore {
  return fileKeys(join(root, "svc-keys"), city);
}

declare module "cordis" {
  interface Events {
    /** A run event: something other than the service changed the city's own key for `service` in cityKeys. Never carries the key. */
    "svc/key"(service: string): void;
  }
}

/**
 * Follows the city's key for `service` when another plugin changes it in `store` (the "svc/key" event), and calls
 * `changed` after.
 */
export function followKey(ctx: Context, service: string, keys: KeyState, store: KeyStore, changed?: () => void): void {
  ctx.on("svc/key", (name) => {
    if (name !== service) return;
    keys.setOwn(store.read(service));
    changed?.();
  });
}

/** A key as a coordinator pastes it: no spaces inside, at most 500 characters; undefined for an empty one. */
export function keyOf(input: ValueMap): string | undefined {
  const key = typeof input.key === "string" ? input.key.trim() : undefined;
  if (key === undefined) throw new SvcFailure("bad", "give a key, or an empty one to go back to the host's");
  if (key === "") return undefined;
  if (key.length > 500 || /\s/.test(key)) throw new SvcFailure("bad", "a key has no spaces and at most 500 characters");
  return key;
}

/** How long one probe may take. */
export const PROBE_TIMEOUT_MS = 15_000;

/** A row's `probeMs` field: 0 (no probing on its own), or at least a minute; an hour by default. */
export function probeMsField(fallback = 3_600_000): (value: unknown) => number {
  const read = field.integer(0, 7 * 86_400_000, fallback);
  return (value) => {
    const v = read(value);
    if (v !== 0 && v < 60_000) throw new ConfigIssue("must be 0 (off) or at least 60000 (a minute)");
    return v;
  };
}

/**
 * Asks a provider about the key in use and keeps what it said in the key's state. One probe at a time: asking
 * while one runs waits for that one. An answer about a key that was changed meanwhile is dropped.
 */
export class KeyProbe {
  private readonly keys: KeyState;
  private readonly prober: Prober;
  private readonly probeMs: number;
  private readonly timeoutMs: number;
  private readonly random: () => number;
  private readonly log: (line: string) => void;
  private running: Promise<void> | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private stopped = true;

  constructor(
    keys: KeyState,
    prober: Prober,
    opts: { probeMs: number; timeoutMs?: number; random?: () => number; log?: (line: string) => void },
  ) {
    this.keys = keys;
    this.prober = prober;
    this.probeMs = opts.probeMs;
    this.timeoutMs = opts.timeoutMs ?? PROBE_TIMEOUT_MS;
    this.random = opts.random ?? Math.random;
    this.log = opts.log ?? (() => {});
  }

  /** Asks now, or waits for the probe already running. Never throws. */
  now(): Promise<void> {
    this.running ??= this.once().finally(() => {
      this.running = undefined;
    });
    return this.running;
  }

  /** Asks now and then every probeMs, a tenth either way; the answer stops it. probeMs 0 never starts. */
  start(): () => void {
    if (this.probeMs > 0) {
      this.stopped = false;
      this.schedule(0);
    }
    return () => {
      this.stopped = true;
      if (this.timer !== undefined) clearTimeout(this.timer);
      this.timer = undefined;
    };
  }

  /** Asks soon after the key changed, when it runs on its own. */
  changed(): void {
    if (!this.stopped) this.schedule(0);
  }

  private schedule(ms: number): void {
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.now().finally(() => {
        if (!this.stopped && this.timer === undefined) this.schedule(Math.round(this.probeMs * (0.9 + 0.2 * this.random())));
      });
    }, ms);
    this.timer.unref?.();
  }

  private async once(): Promise<void> {
    const key = this.keys.key;
    if (key === undefined) return;
    this.keys.probing();
    try {
      const answer = await this.prober.probe(key, this.timeoutMs);
      if (this.keys.key !== key) return;
      this.keys.told(answer);
    } catch (err) {
      if (this.keys.key !== key) return;
      const status = err instanceof ProviderError ? err.status : 502;
      this.keys.failed(status, asFailure(err).word);
      this.log(`${this.prober.provider} ${status === 0 ? "could not be reached" : `answered ${status}`} when asked about the key`);
    }
  }
}

/** The pieces of a keyed service's row that look after its key: the state, where the city's key is kept, the probe. */
export interface KeyWatch {
  readonly keys: KeyState;
  readonly store: KeyStore;
  readonly probe: KeyProbe;
}

/**
 * Looks after the key of `service` for the row in `ctx`: the environment's key and the city's own (kept under
 * `keyName`, the service's name by default), followed when another plugin changes it, and asked about on load, on
 * a change and every probeMs while the row is loaded.
 */
export function watchKey(
  ctx: Context,
  service: string,
  o: { keyEnv: string; probeMs: number; prober: Prober; root: string; city: string; keyName?: string },
): KeyWatch {
  const keyName = o.keyName ?? service;
  const keys = new KeyState(readKey(o.keyEnv));
  const store = cityKeys(o.root, o.city);
  keys.setOwn(store.read(keyName));
  const log = ctx.logger(service);
  const probe = new KeyProbe(keys, o.prober, { probeMs: o.probeMs, log: (line) => log.warn(line) });
  followKey(ctx, keyName, keys, store, () => probe.changed());
  ctx.effect(() => probe.start(), `${service} key probe`);
  if (keys.key === undefined) log.warn("no key in %s: only coordinators see the service, to read its state", o.keyEnv);
  return { keys, store, probe };
}

/** What a keyed service needs to answer a `key` call. */
export interface KeyCall {
  readonly service: string;
  readonly keys: KeyState;
  readonly store: KeyStore | undefined;
  /** Asks the provider about the key in use (KeyProbe); none leaves its state unknown. */
  readonly probe?: () => Promise<void>;
  /** Says who changed the city's key, and whether one is set now, for the city's log. */
  readonly noted?: (by: string, on: boolean) => void;
}

/** Answers a `key` call: for a coordinator, keeps or clears the city's own key, tries it, and answers its state. */
export async function setKey(k: KeyCall, input: ValueMap, asker: string | undefined, coordinator: boolean): Promise<KeyReport> {
  if (!coordinator || asker === undefined) throw new SvcFailure("deny", "only coordinators set the city's keys");
  if (!k.store) throw new SvcFailure("busy", "this host keeps no keys for the city");
  const key = keyOf(input);
  k.store.write(k.service, key);
  k.keys.setOwn(key);
  k.noted?.(asker, key !== undefined);
  await k.probe?.();
  return k.keys.get();
}

/** Declarative per-call wards for the `state` and `key` calls of any keyed host service. */
export function keyWards(is: (asker: string | undefined, who: Who) => boolean): {
  readonly state: CallWard;
  readonly key: CallWard;
} {
  return {
    state: ward(is, ["coordinator"], "only coordinators see a service's key state"),
    key: ward(is, ["coordinator"], "only coordinators set the city's keys"),
  };
}

/** The `state` and `key` calls of a keyed service, answered alike by every one of them. */
export function keyCalls(
  k: KeyCall & { readonly provider: string; readonly model: string; is(asker: string | undefined, who: Who): boolean },
): {
  state(input: ValueMap, ctx: { asker?: string }): Promise<KeyReport & { provider: string; model: string }>;
  key(input: ValueMap, ctx: { asker?: string }): Promise<KeyReport & { provider: string; model: string }>;
} {
  const about = { provider: k.provider, model: k.model };
  return {
    async state(input, ctx) {
      if (!k.is(ctx.asker, "coordinator")) throw new SvcFailure("deny", "only coordinators see a service's key state");
      if (input.check === true) await k.probe?.();
      return { ...k.keys.get(), ...about };
    },
    async key(input, ctx) {
      return { ...(await setKey(k, input, ctx.asker, k.is(ctx.asker, "coordinator"))), ...about };
    },
  };
}

/** A prober that asks `url` with the key as a bearer token, and reads the answer with `read`; a 2xx with no reading is ok. */
export function bearerProber(
  provider: string,
  url: string,
  fetcher: typeof fetch,
  read: (answer: unknown) => ProbeAnswer = () => ({}),
): Prober {
  return {
    provider,
    async probe(key, ms) {
      const res = await timedFetch(provider, fetcher, url, { headers: { authorization: `Bearer ${key}` } }, ms);
      return read(await providerJson(provider, res));
    },
  };
}

/**
 * Counts uses per asker and per city in windows of a fixed length (a day, a minute). In memory, as V0.2 did; with a
 * usage book (usage.ts) also on disk, so that a restart does not give everyone their allowance again. `name` tells
 * one allowance of a service from another in its book.
 */
export class Allowance {
  private used = new Map<string, number>();
  private readonly windowMs: number;
  private readonly now: () => number;
  private readonly book: { readonly book: UsageBook; readonly name: string } | undefined;
  private window = -1;

  constructor(windowMs: number, now: () => number = Date.now, book?: { readonly book: UsageBook; readonly name: string }) {
    this.windowMs = windowMs;
    this.now = now;
    this.book = book;
  }

  /** Takes one use for each of `takers`, each against its limit; `full` when any is used up, and then none is taken. */
  take(...takers: readonly (readonly [who: string, max: number])[]): void {
    this.takeMany(1, ...takers);
  }

  /** `full` when any of `takers` has fewer than `n` uses left; takes nothing. */
  check(n: number, ...takers: readonly (readonly [who: string, max: number])[]): void {
    this.turn();
    for (const [who, max] of takers) {
      if ((this.used.get(who) ?? 0) + n > max) throw new SvcFailure("full", "the allowance for this period is used up; try again later");
    }
  }

  /** Takes `n` uses for each of `takers` at once; `full` when any has fewer than `n` left, and then none is taken. */
  takeMany(n: number, ...takers: readonly (readonly [who: string, max: number])[]): void {
    this.check(n, ...takers);
    const counts = takers.map(([who]) => [who, (this.used.get(who) ?? 0) + n] as const);
    this.book?.book.write(this.book.name, this.window, counts);
    for (const [who, count] of counts) this.used.set(who, count);
  }

  private turn(): void {
    const window = Math.floor(this.now() / this.windowMs);
    if (window === this.window) return;
    const first = this.window === -1;
    this.window = window;
    if (!this.book) {
      this.used.clear();
      return;
    }
    this.book.book.begin(this.book.name, window);
    this.used = first ? this.book.book.load(this.book.name, window) : new Map();
  }

  /** Refunds `n` unused uses within the current window when a reserved call fails before completing. */
  giveBack(n: number, ...takers: readonly (readonly [who: string, max: number])[]): void {
    if (n <= 0) return;
    const window = Math.floor(this.now() / this.windowMs);
    if (window !== this.window) return;
    const counts = takers.map(([who]) => [who, Math.max(0, (this.used.get(who) ?? 0) - n)] as const);
    this.book?.book.write(this.book.name, this.window, counts);
    for (const [who, count] of counts) {
      if (count > 0) this.used.set(who, count);
      else this.used.delete(who);
    }
  }
}

/** Work running now, per asker and in all: one at a time for each asker, a few in all. */
export class Running {
  private readonly askers = new Set<string>();
  private readonly max: number;
  private total = 0;

  constructor(max: number) {
    this.max = max;
  }

  /** Runs `work` when the asker has nothing running and the host has room; `busy` otherwise. */
  async run<T>(asker: string, work: () => Promise<T>): Promise<T> {
    if (this.askers.has(asker)) throw new SvcFailure("busy", "your last request is still running; wait for it");
    if (this.total >= this.max) throw new SvcFailure("busy", "this service is busy; try again shortly");
    this.askers.add(asker);
    this.total++;
    try {
      return await work();
    } finally {
      this.askers.delete(asker);
      this.total--;
    }
  }

  has(asker: string): boolean {
    return this.askers.has(asker);
  }

  get size(): number {
    return this.total;
  }
}

/** A provider's answer that was not a success: its status (0 when it could not be reached) and what it said. */
export class ProviderError extends Error {
  override name = "ProviderError";
  readonly provider: string;
  readonly status: number;
  readonly said: string;
  constructor(provider: string, status: number, said = "") {
    super(`${provider}: ${status === 0 ? "unreachable" : status} ${said}`.trim());
    this.provider = provider;
    this.status = status;
    this.said = said;
  }
}

/** A provider's failure as the caller hears it: `busy`, with a sentence and never the key. */
export function asFailure(err: unknown, keys?: KeyState): SvcFailure {
  if (err instanceof SvcFailure) return err;
  if (!(err instanceof ProviderError)) return new SvcFailure("busy", "the provider failed");
  const failure = providerFailure(err);
  keys?.failed(err.status, failure.word);
  return failure;
}

function providerFailure(err: ProviderError): SvcFailure {
  const p = err.provider;
  switch (err.status) {
    case 0:
      return new SvcFailure("busy", `cannot reach ${p}`);
    case 401:
    case 403:
      return new SvcFailure("busy", `${p} refused this city's key (${err.status})`);
    case 402:
      return new SvcFailure("busy", `this city's ${p} account has no balance (402)`);
    case 429:
      return new SvcFailure("busy", `${p} is busy (429); try again later`);
    default:
      return new SvcFailure("busy", `${p} failed (${err.status})`);
  }
}

/**
 * fetch with a deadline: a timeout or a network failure is a ProviderError with
 * status 0. `fetcher` is the global fetch, or a test's fake.
 */
export async function timedFetch(provider: string, fetcher: typeof fetch, url: string, init: RequestInit, ms: number): Promise<Response> {
  try {
    return await fetcher(url, { ...init, signal: AbortSignal.timeout(ms) });
  } catch {
    throw new ProviderError(provider, 0);
  }
}

/** A provider's JSON answer; a status other than 2xx is a ProviderError with the first message it gave. */
export async function providerJson(provider: string, res: Response): Promise<unknown> {
  const text = await res.text().catch(() => "");
  if (!res.ok) throw new ProviderError(provider, res.status, said(text));
  try {
    return text === "" ? {} : JSON.parse(text);
  } catch {
    throw new ProviderError(provider, 502, "the answer is not JSON");
  }
}

/** The first message in a provider's error answer, at most 200 characters. */
function said(text: string): string {
  try {
    const j = JSON.parse(text) as Record<string, unknown>;
    for (const k of ["error", "message", "err", "errors", "detail"]) {
      const v = j[k];
      if (typeof v === "string") return v.slice(0, 200);
      if (v && typeof v === "object" && typeof (v as { message?: unknown }).message === "string")
        return String((v as { message: string }).message).slice(0, 200);
    }
  } catch {
    // not JSON
  }
  return text.slice(0, 200);
}

/** A record of a plain object, or undefined. */
export function asObject(v: unknown): Record<string, unknown> | undefined {
  return v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
}

/** An array, or undefined. */
export function asArray(v: unknown): unknown[] | undefined {
  return Array.isArray(v) ? v : undefined;
}

/** A non-negative integer number for a DRISL output. */
export function int(v: unknown): number {
  const n = typeof v === "number" ? Math.round(v) : Number(v);
  return Number.isFinite(n) && n >= 0 ? n : 0;
}
