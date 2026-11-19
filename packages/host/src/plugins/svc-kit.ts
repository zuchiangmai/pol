// What the city's services (ai, stt, link, geo, feed, sola) share: who may
// call them, how much each asker may use, how a provider's API key is read
// and how its state is told, and how a provider's failure becomes one of
// svc.md's words. Not a row of its own; each service imports it.
//
// Keys. A provider's API key is read from the host's environment, under the
// variable the service's row names (`keyEnv`): the host's configuration is
// printed (`pol --dump`), its environment is not. A key is never taken from a
// record, never logged and never returned; a call's answer says only whether
// the key works.
//
// Key state. A service whose key is missing is still loaded, for coordinators
// only: they see it listed at zu-svc and its `state` call says the key is
// missing; everyone else sees no such service, so the device's service table
// shows it as not available (packages/app-services). Its other calls fail
// with `busy` and a sentence that says no key is configured.

import { ConfigIssue, field } from "@pol/boot/config";
import { hasRole, type Role, type ValueMap } from "@pol/zu";
import type { Context } from "cordis";
import { SvcFailure } from "../svc.ts";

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
export function isWho(ctx: Context, city: string, asker: string | undefined, who: Who): boolean {
  if (who === "anyone") return true;
  if (asker === undefined) return false;
  const state = ctx.cities.state(city);
  if (who === "resident") return state.residents.has(asker);
  return hasRole(state, asker, who);
}

/** The city this host operates; a service has no city to serve without one. */
export function operatedCity(ctx: Context, service: string): string {
  const city = ctx.cities.city();
  if (city === undefined) throw new Error(`${service}: this host operates no city (the cities row has no keyFile)`);
  return city;
}

/** The key in the environment variable `name`; undefined when it is not set or empty. */
export function readKey(name: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  const value = env[name]?.trim();
  return value ? value : undefined;
}

export type KeyWord = "ok" | "missing" | "invalid" | "empty" | "unknown";

/** What a service knows about its key: set or not, and what the provider said about it last. */
export class KeyState {
  readonly key: string | undefined;
  private readonly now: () => number;
  private word: KeyWord;
  private at = 0;

  constructor(key: string | undefined, now: () => number = Date.now) {
    this.key = key;
    this.now = now;
    this.word = key === undefined ? "missing" : "unknown";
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

  /** The provider refused the key (401) or the account has no balance (402). */
  failed(status: number): void {
    if (status === 401 || status === 403) this.set("invalid");
    else if (status === 402) this.set("empty");
  }

  get(): { key: KeyWord; at: number } {
    return { key: this.word, at: this.at };
  }

  private set(word: KeyWord): void {
    this.word = word;
    this.at = this.now();
  }
}

/** The `state` call every keyed service has: for coordinators, never the key itself. */
export const STATE_CALL: ValueMap = {
  doc: "Says whether this service's provider key is set and works. For coordinators.",
  ret: {
    type: "map",
    req: ["key", "provider"],
    fields: {
      key: { type: "string", doc: "ok, missing, invalid (refused by the provider), empty (no balance) or unknown (not used yet)." },
      at: { type: "integer", doc: "When the provider last said so, in milliseconds; 0 when it has not." },
      provider: { type: "string" },
      model: { type: "string" },
    },
  },
};

/** Counts uses per asker and per city in windows of a fixed length (a day, a minute). Kept in memory, as V0.2 did. */
export class Allowance {
  private readonly used = new Map<string, number>();
  private readonly windowMs: number;
  private readonly now: () => number;
  private window = -1;

  constructor(windowMs: number, now: () => number = Date.now) {
    this.windowMs = windowMs;
    this.now = now;
  }

  /** Takes one use for each of `takers`, each against its limit; `full` when any is used up, and then none is taken. */
  take(...takers: readonly (readonly [who: string, max: number])[]): void {
    const window = Math.floor(this.now() / this.windowMs);
    if (window !== this.window) {
      this.window = window;
      this.used.clear();
    }
    for (const [who, max] of takers) {
      if ((this.used.get(who) ?? 0) >= max) throw new SvcFailure("full", "the allowance for this period is used up; try again later");
    }
    for (const [who] of takers) this.used.set(who, (this.used.get(who) ?? 0) + 1);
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
  keys?.failed(err.status);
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
    return text === "" ? {} : (JSON.parse(text) as unknown);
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

/** A non-negative integer number for a DRISL output. */
export function int(v: unknown): number {
  const n = typeof v === "number" ? Math.round(v) : Number(v);
  return Number.isFinite(n) && n >= 0 ? n : 0;
}
