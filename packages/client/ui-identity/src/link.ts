// 连接新设备 over specs/login.md "Between Devices". The new device shows its
// code (`receiver`): the relay room's address with a one-time public key. A
// device that holds the identity reads it (`giver`), with the phone's own
// camera, which the host sends on to /link, or with the viewfinder at /give.
// Both ask the same question before anything is handed over: the new
// device's city and site (specs/did.md), and one button. Both devices then
// show the same six digits (link-check.ts); the new device takes the key only
// when the person says they match. Opening a page or reading a code hands
// nothing over.
//
// Each is one visit to its page: `start` begins it (the page is drawn), and
// what it returns ends it (the person left), stopping the countdown and the
// wait and zeroing what was not handed over.

import { type Cell, cell, type Source } from "@pol/app-kit/source";
import { keyMessage, type LoginCode, readKeyMessage, readLoginCode, sealKey, unsealKey } from "@pol/zu";
import { checkNumber, epkOf, spaced } from "./link-check.ts";
import type { Giving, Receiving } from "./model.ts";

/** How long a code lasts: the relay forgets a room 5 minutes after the first request for it (login.md "The Relay"). */
export const CODE_MS = 5 * 60_000;

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

// ---- the new device

export interface ReceiveEnv {
  readonly newCode: () => Promise<LoginCode>;
  readonly wait: (roomUrl: string, signal: AbortSignal) => Promise<Uint8Array | undefined>;
  /** Checks and keeps a key message (login.md "Receiving the Key"); false when it does not check. */
  readonly accept: (bytes: Uint8Array) => Promise<boolean>;
  /** The identity this device holds now, which taking the key replaces (login.md "Implementation Notes"). */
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
  /** The key that arrived, until it is taken or refused. */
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

// ---- the device that holds the identity

export interface GiveEnv {
  /** The identity to hand over (with its optional first-city sync anchor `homeCity`); undefined when this browser holds none. */
  readonly held: () => Promise<{ readonly did: string; readonly secret: Uint8Array; readonly homeCity?: string } | undefined>;
  readonly post: (roomUrl: string, sealed: Uint8Array) => Promise<void>;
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
  } catch {
    // Try redirected /link?room=<room>#<pk>
  }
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

export function giver(env: GiveEnv): Giver {
  const giving: Cell<Giving> = cell<Giving>({ step: "scan" });
  const said = cell("");
  let visit = 0;
  let pending: { readonly roomUrl: string; readonly sealed: Uint8Array; readonly number: string } | undefined;

  const drop = (): void => {
    pending?.sealed.fill(0);
    pending = undefined;
  };

  /** Asks before the key leaves: which city and site the new device logs in at. */
  async function confirm(code: string, mine: number): Promise<void> {
    const held = await env.held();
    if (mine !== visit) return;
    if (!held) return giving.set({ step: "none" });
    const { origin, publicKey } = readLoginCode(code);
    const [name, city] = await Promise.all([env.name().catch(() => undefined), env.cityOf(origin).catch(() => undefined)]);
    const { roomUrl, sealed } = await sealKey(code, keyMessage(held.did, held.secret, held.homeCity));
    const epk = epkOf(sealed);
    if (!epk) throw new Error("sealing gave no public key");
    if (mine !== visit) {
      sealed.fill(0);
      return;
    }
    pending = { roomUrl, sealed, number: spaced(checkNumber(publicKey, epk)) };
    giving.set({ step: "confirm", name, city, site: new URL(origin).host, sending: false });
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
      // The question takes the viewfinder's place once the key is sealed.
      void confirm(normalized, mine).catch((err: unknown) => {
        if (mine === visit) said.set(messageOf(err));
      });
      return true;
    },
    async allow() {
      const at = giving.getSnapshot();
      const out = pending;
      if (at.step !== "confirm" || at.sending || !out) return;
      giving.set({ ...at, sending: true });
      try {
        await env.post(out.roomUrl, out.sealed);
        giving.set({ step: "sent", number: out.number });
      } catch (err) {
        const why = messageOf(err);
        giving.set(/409|used already/.test(why) ? { step: "used" } : { step: "failed", why, answered: true });
      } finally {
        if (pending === out) drop();
      }
    },
    cancel: drop,
  };
}
