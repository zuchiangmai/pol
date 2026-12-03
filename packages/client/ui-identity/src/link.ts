import { type Cell, cell, type Source } from "@pol/app-kit/source";
import { keyMessage, type LoginCode, readKeyMessage, readLoginCode, sealKey, unsealKey } from "@pol/zu";
import { checkNumber, epkOf, spaced } from "./link-check.ts";
import type { Giving, Receiving } from "./model.ts";

/** How long a code lasts: the relay forgets a room 5 minutes after the first request for it (login.md "The Relay"). */
export const CODE_MS = 5 * 60_000;

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

interface ReceiveEnv {
  readonly newCode: () => Promise<LoginCode>;
  readonly wait: (roomUrl: string, signal: AbortSignal) => Promise<Uint8Array | undefined>;
  readonly accept: (bytes: Uint8Array) => Promise<boolean>;
  readonly current: () => Promise<string | undefined>;
  readonly now?: () => number;
}

export interface Receiver {
  readonly receiving: Source<Receiving>;
  /** What went wrong, said under the page; empty while nothing did. */
  readonly said: Source<string>;
  /** Begins a visit with a new code; what it returns ends it. */
  start(): () => void;
  /** A new code, after the last one expired or was refused. */
  again(): void;
  /** 一致: takes the key. True once taken; false when what arrived does not check out (the page says so). */
  yes(): Promise<boolean>;
  /** 不一致: nothing is taken. */
  no(): void;
}

export function receiver(env: ReceiveEnv): Receiver {
  const now = env.now ?? Date.now;
  const receiving: Cell<Receiving> = cell<Receiving>({ step: "starting" });
  const said = cell("");
  let ctrl = new AbortController();
  let opened: Uint8Array | undefined;

  const drop = (): void => {
    opened?.fill(0);
    opened = undefined;
  };

  const begin = async (): Promise<void> => {
    ctrl.abort();
    drop();
    const mine = new AbortController();
    ctrl = mine;
    said.set("");
    try {
      const code = await env.newCode();
      if (mine.signal.aborted) return;
      receiving.set({ step: "code", url: code.url, until: now() + CODE_MS });
      const sealed = await env.wait(code.roomUrl, mine.signal).catch(() => undefined);
      if (mine.signal.aborted) return;
      if (!sealed) return receiving.set({ step: "expired" });
      const bytes = await unsealKey(code, sealed);
      const epk = epkOf(sealed);
      const msg = bytes && readKeyMessage(bytes);
      if (mine.signal.aborted) {
        bytes?.fill(0);
        return;
      }
      if (!bytes || !epk || !msg) return receiving.set({ step: "unreadable" });
      opened = bytes;
      const here = await env.current().catch(() => undefined);
      if (mine.signal.aborted) return drop();
      receiving.set({
        step: "compare",
        number: spaced(checkNumber(code.publicKey, epk)),
        did: msg.did,
        replaces: here !== undefined && here !== msg.did,
        taking: false,
        refused: false,
      });
    } catch (err) {
      if (!mine.signal.aborted) said.set(messageOf(err));
    }
  };

  return {
    receiving,
    said,
    start() {
      receiving.set({ step: "starting" });
      void begin();
      return () => {
        ctrl.abort();
        drop();
      };
    },
    again: () => void begin(),
    async yes() {
      const at = receiving.getSnapshot();
      const bytes = opened;
      if (at.step !== "compare" || at.taking || !bytes) return false;
      receiving.set({ ...at, taking: true });
      try {
        const taken = await env.accept(bytes);
        if (!taken) receiving.set({ ...at, taking: true, refused: true });
        return taken;
      } catch (err) {
        receiving.set({ ...at, taking: false });
        said.set(messageOf(err));
        return false;
      }
    },
    no() {
      drop();
      receiving.set({ step: "cancelled" });
    },
  };
}

export interface GiveEnv {
  /** The identity to hand over (with optional `homeCity` and `vault`); undefined when this browser holds none. */
  readonly held: () => Promise<
    { readonly did: string; readonly secret: Uint8Array; readonly homeCity?: string; readonly vault?: Uint8Array } | undefined
  >;
  readonly post: (roomUrl: string, sealed: Uint8Array) => Promise<void>;
  /** Synchronous local snapshot of the person's name when already in memory. */
  readonly cachedName?: () => string | undefined;
  /** Synchronous local snapshot of the city's name for `origin` when already in memory. */
  readonly cachedCityOf?: (origin: string) => string | undefined;
  /** The person's name in the city, when it can be read. */
  readonly name: () => Promise<string | undefined>;
  /** The name of the city a site belongs to, said with the site the key goes to (did.md "Login"). */
  readonly cityOf: (origin: string) => Promise<string | undefined>;
}

export interface Giver {
  readonly giving: Source<Giving>;
  /** What went wrong after the viewfinder read a code, said under it; empty while nothing did. */
  readonly said: Source<string>;
  /** Begins a visit: at /give with the viewfinder (no code), at /link with the code a phone's camera read. */
  start(code?: string): () => void;
  /** A code the viewfinder read: true once one is taken (the viewfinder closes); false for what is not a code. */
  take(code: string): boolean;
  /** 允许: the sealed key goes to the new device's room. */
  allow(): Promise<void>;
  /** 取消, or the person left: the sealed key is dropped. */
  cancel(): void;
}

/**
 * Normalises a scanned or pasted login code: either the raw `/.well-known/zu-relay/<room>#<pk>` URL, or the
 * `/link?room=<room>#<pk>` page URL a browser redirected to when opened by a phone camera.
 */
export function normalizeLoginCode(input: string): string | undefined {
  const trimmed = input.trim();
  try {
    readLoginCode(trimmed);
    return trimmed;
  } catch {}
  try {
    const u = new URL(trimmed);
    if (!/^\/link\/?$/.test(u.pathname)) return undefined;
    const room = u.searchParams.get("room") ?? "";
    const candidate = `${u.origin}/.well-known/zu-relay/${room}${u.hash}`;
    readLoginCode(candidate);
    return candidate;
  } catch {
    return undefined;
  }
}

const RELAY_BACKOFF_MS: readonly number[] = [600, 1400, 2800];
const MAX_RETRY_AFTER_MS = 4000;

function parseRetryAfterMs(header: string | null): number | undefined {
  if (!header) return undefined;
  const secs = Number(header.trim());
  if (Number.isFinite(secs) && secs >= 0) {
    return Math.min(MAX_RETRY_AFTER_MS, Math.max(200, Math.round(secs * 1000)));
  }
  return undefined;
}

/**
 * Posts a sealed login envelope to `roomUrl`, automatically retrying transient 408/429/5xx
 * relay rate-limit or network blips with bounded backoff before failing.
 */
export async function postSealedWithRetry(
  roomUrl: string,
  sealed: Uint8Array,
  options: {
    readonly fetch?: typeof fetch;
    readonly sleep?: (ms: number) => Promise<void>;
  } = {},
): Promise<void> {
  const f = options.fetch ?? fetch;
  const wait = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  for (let attempt = 0; ; attempt++) {
    let res: Response;
    try {
      res = await f(roomUrl, {
        method: "POST",
        headers: { "content-type": "application/octet-stream" },
        body: sealed.slice(),
      });
    } catch (err) {
      const delay = RELAY_BACKOFF_MS[attempt];
      if (delay === undefined) throw err;
      await wait(delay);
      continue;
    }
    if (res.ok) return;
    if (res.status === 409) throw new Error("this code was used already");
    const retryable = res.status === 408 || res.status === 429 || res.status >= 500;
    const delay = RELAY_BACKOFF_MS[attempt];
    if (!retryable || delay === undefined) throw new Error(`the relay answered ${res.status}`);
    const retryAfter = parseRetryAfterMs(res.headers.get("retry-after"));
    await wait(retryAfter ?? delay);
  }
}

export function giver(env: GiveEnv): Giver {
  const giving: Cell<Giving> = cell<Giving>({ step: "scan" });
  const said = cell("");
  let visit = 0;
  let pending: { readonly roomUrl: string; readonly sealed: Uint8Array; readonly number: string } | undefined;

  const drop = (): void => {
    pending?.sealed.fill(0);
    pending = undefined;
  };

  async function confirm(code: string, mine: number): Promise<void> {
    const held = await env.held();
    if (mine !== visit) return;
    if (!held) return giving.set({ step: "none" });
    const { origin, publicKey } = readLoginCode(code);
    const site = new URL(origin).host;
    let name = env.cachedName?.();
    let city = env.cachedCityOf?.(origin);
    const { roomUrl, sealed } = await sealKey(code, keyMessage(held.did, held.secret, held.homeCity, held.vault));
    const epk = epkOf(sealed);
    if (!epk) throw new Error("sealing gave no public key");
    if (mine !== visit) {
      sealed.fill(0);
      return;
    }
    pending = { roomUrl, sealed, number: spaced(checkNumber(publicKey, epk)) };
    giving.set({ step: "confirm", name, city, site, sending: false });

    const backfill = (): void => {
      if (mine !== visit) return;
      const cur = giving.getSnapshot();
      if (cur.step !== "confirm") return;
      if (cur.name === name && cur.city === city) return;
      giving.set({ ...cur, name, city });
    };

    void env
      .name()
      .then((resolved) => {
        if (resolved !== undefined && resolved !== "") {
          name = resolved;
          backfill();
        }
      })
      .catch(() => undefined);

    void env
      .cityOf(origin)
      .then((resolved) => {
        if (resolved !== undefined && resolved !== "") {
          city = resolved;
          backfill();
        }
      })
      .catch(() => undefined);
  }

  return {
    giving,
    said,
    start(code) {
      const mine = ++visit;
      drop();
      said.set("");
      if (code === undefined) giving.set({ step: "scan" });
      else {
        const normalized = normalizeLoginCode(code);
        if (!normalized) giving.set({ step: "cut" });
        else {
          giving.set({ step: "reading" });
          void confirm(normalized, mine).catch((err: unknown) => {
            if (mine === visit) giving.set({ step: "failed", why: messageOf(err), answered: false });
          });
        }
      }
      return () => {
        if (visit === mine) visit++;
        drop();
      };
    },
    take(code) {
      const normalized = normalizeLoginCode(code);
      if (giving.getSnapshot().step !== "scan" || !normalized) return false;
      said.set("");
      const mine = visit;
      giving.set({ step: "reading" });
      void confirm(normalized, mine).catch((err: unknown) => {
        if (mine === visit) {
          giving.set({ step: "scan" });
          said.set(messageOf(err));
        }
      });
      return true;
    },
    async allow() {
      const at = giving.getSnapshot();
      const out = pending;
      const canSend = (at.step === "confirm" && !at.sending) || (at.step === "failed" && at.answered && at.retrying !== true);
      if (!canSend || !out) return;
      if (at.step === "confirm") giving.set({ ...at, sending: true });
      else giving.set({ step: "failed", why: at.why, answered: true, retrying: true });
      try {
        await env.post(out.roomUrl, out.sealed);
        if (pending === out) drop();
        giving.set({ step: "sent", number: out.number });
      } catch (err) {
        const why = messageOf(err);
        if (/409|used already/.test(why)) {
          if (pending === out) drop();
          giving.set({ step: "used" });
        } else {
          giving.set({ step: "failed", why, answered: true });
        }
      }
    },
    cancel: drop,
  };
}
