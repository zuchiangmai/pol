import { lockInTime } from "../lib/limits.ts";
import type { FailCode, Wire } from "./rpc.ts";

export interface TabChannel {
  postMessage(m: unknown): void;
  onmessage: ((e: { data: unknown }) => void) | null;
  close(): void;
}

export interface TabLocks {
  request(
    name: string,
    options: { ifAvailable?: boolean; signal?: AbortSignal },
    cb: (lock: unknown) => Promise<void> | void,
  ): Promise<unknown>;
}

export interface TabEnv {
  id: string;
  locks: TabLocks;
  channel(name: string): TabChannel;
  visible(): boolean;
  onVisible(fn: (shown: boolean) => void): () => void;
  freezes: boolean;
  now(): number;
}

export type TabMsg =
  | { t: "hello"; tab: string; v?: string; shown?: true }
  | { t: "leader"; tab: string; v?: string }
  | { t: "starting"; tab: string; v?: string }
  | { t: "failed"; code: FailCode; detail?: string }
  | { t: "changed"; by: string; op?: string }
  | { t: "kept" }
  | { t: "claim"; tab: string; claimId: string; at: number; soft?: true }
  | { t: "unclaim"; claimId: string }
  | { t: "req"; tab: string; m: Wire }
  | { t: "got"; id: number }
  | { t: "res"; id: number; ok: true; value: unknown }
  | { t: "res"; id: number; ok: false; code: string; detail?: string };

const KINDS = new Set(["hello", "leader", "starting", "failed", "changed", "kept", "claim", "unclaim", "req", "got", "res"]);
const isTabMsg = (x: unknown): x is TabMsg => !!x && typeof x === "object" && KINDS.has(String((x as { t?: unknown }).t));

const BUS = "health:db:bus";
const LEADER = "health:db:leader";
const TAB = (id: string) => `health:db:tab:${id}`;

export interface Peer {
  post(m: TabMsg): void;
  to(tab: string, m: TabMsg): void;
  serve(on: boolean): void;
  close(): void;
}

export function tabBus(env: TabEnv, on: (m: TabMsg) => void): Peer {
  const hear = (c: TabChannel) => {
    c.onmessage = ({ data }) => {
      if (isTabMsg(data)) on(data);
    };
    return c;
  };
  const bus = hear(env.channel(BUS));
  const mine = hear(env.channel(TAB(env.id)));
  let leader: TabChannel | null = null;
  const once = (name: string, m: TabMsg) => {
    const c = env.channel(name);
    try {
      c.postMessage(m);
    } finally {
      c.close();
    }
  };
  return {
    post(m) {
      if (m.t === "req") once(LEADER, m);
      else bus.postMessage(m);
    },
    to: (tab, m) => once(TAB(tab), m),
    serve(yes) {
      if (yes && !leader) leader = hear(env.channel(LEADER));
      if (!yes && leader) {
        leader.onmessage = null;
        leader.close();
        leader = null;
      }
    },
    close() {
      for (const c of [bus, mine, leader]) {
        if (!c) continue;
        c.onmessage = null;
        c.close();
      }
      leader = null;
    },
  };
}

type Lock = <T>(name: string, fn: () => Promise<T>, waitMs?: number) => Promise<T>;

export function browserLock(): Lock {
  const locks = typeof navigator === "undefined" ? undefined : navigator.locks;
  if (!locks) return (_, fn) => fn();
  return (name, fn, waitMs) => lockInTime(locks, name, fn, waitMs);
}

export function browserTabs(): TabEnv | null {
  if (typeof navigator === "undefined" || !navigator.locks || typeof BroadcastChannel === "undefined" || typeof document === "undefined")
    return null;
  const locks = navigator.locks;
  return {
    id: crypto.randomUUID(),
    locks: { request: (name, options, cb) => locks.request(name, options, cb) },
    channel(name) {
      const c = new BroadcastChannel(name);
      let fn: ((e: { data: unknown }) => void) | null = null;
      return {
        postMessage: (m) => c.postMessage(m),
        close: () => c.close(),
        get onmessage() {
          return fn;
        },
        set onmessage(f) {
          fn = f;
          c.onmessage = f ? (ev) => f({ data: ev.data }) : null;
        },
      };
    },
    visible: () => document.visibilityState !== "hidden",
    onVisible(fn) {
      const h = () => fn(document.visibilityState !== "hidden");
      document.addEventListener("visibilitychange", h);
      return () => document.removeEventListener("visibilitychange", h);
    },
    freezes: "onfreeze" in document,
    now: () => Date.now(),
  };
}
