// 健康's wiring, made in the interface plugin's apply (index.ts) the first time the page is drawn: the page's deps
// (deps.ts: the encrypted database's client, the health account, the inbox, the backend), asking another tab to let
// the database go (db/handoff.ts), and the sources the page draws from kept in step with them. Loaded only then, so
// a page that never opens 健康 loads none of this.

import type { Cell } from "@pol/app-kit";
import type { HealthModel } from "../model.ts";
import type { AppleState } from "./apple-state.ts";
import type { DbStatus } from "./db/client.ts";
import { createHandoff, type TakeState } from "./db/handoff.ts";
import { createDeps, type Deps, type HealthShell } from "./deps.ts";
import type { InboxState } from "./lib/health/inbox.ts";
import type { Live as LanLive } from "./lib/health/sync/lan.ts";
import { createPageStore, idbKv, mapKv, type PageStore, pageLocks } from "./page-store.ts";
import type { ScanAsk } from "./scan-sheet.tsx";

export interface Sinks {
  readonly db: Cell<DbStatus>;
  readonly inbox: Cell<InboxState>;
  readonly scan: Cell<ScanAsk | null>;
  readonly take: Cell<TakeState>;
  readonly apple: Cell<AppleState>;
  /** pol: LAN sync's live rows (lib/health/sync/lan.ts) */
  readonly lan: Cell<LanLive>;
}

export interface Wired {
  readonly deps: Deps;
  /** Asks another tab to let the database go. */
  take(): void;
  /** Stops listening, closes the database and forgets the sheet that was open. */
  stop(): void;
}

/** pol: what the old storage left in OPFS (health/<did>, health/device): databases whose keys were kept in pol's
    data spaces, which this page no longer reads. Cleared once, when the page's own store is new (owner, 2026-11-25:
    no real users yet, no history to keep). A directory still held by an old tab is left; its key is gone either way. */
async function clearOldDatabases(): Promise<void> {
  const getDir = typeof navigator !== "undefined" ? navigator.storage?.getDirectory : undefined;
  if (typeof getDir !== "function") return;
  try {
    const root = await getDir.call(navigator.storage);
    const health = await root.getDirectoryHandle("health").catch(() => null);
    if (!health) return;
    const names: string[] = [];
    for await (const name of health.keys()) names.push(name);
    for (const name of names) await health.removeEntry(name, { recursive: true }).catch(() => {});
  } catch {
    /* no OPFS: nothing was kept there */
  }
}

export async function wire(o: {
  readonly model: HealthModel;
  readonly shell: Pick<HealthShell, "go" | "toast">;
  readonly sinks: Sinks;
  /** Health's own store (page-store.ts); the page's IndexedDB by default, tests give one over a map */
  readonly store?: PageStore;
  /** Clears the old storage's databases; tests give a stand-in */
  readonly clearOld?: () => Promise<void>;
}): Promise<Wired> {
  const { sinks } = o;
  /* the secret and scratch come from the page's own store, not the app's model (pol's data space follows sign-in) */
  const store = o.store ?? createPageStore({ kv: typeof indexedDB === "undefined" ? mapKv() : idbKv(), locks: pageLocks() });
  if (await store.fresh()) await (o.clearOld ?? clearOldDatabases)();
  const deps = createDeps(o.shell, store, { scan: sinks.scan, apple: sinks.apple });
  const offs: (() => void)[] = [];
  const mirror = <T>(read: () => T, subscribe: (fn: () => void) => () => void, into: Cell<T>): void => {
    into.set(read());
    offs.push(subscribe(() => into.set(read())));
  };
  mirror(deps.db.status, deps.db.subscribe, sinks.db);
  mirror(deps.inbox.state, deps.inbox.subscribe, sinks.inbox);
  const handoff = createHandoff({ db: deps.db, channel: deps.channel() });
  mirror(handoff.state, handoff.subscribe, sinks.take);
  mirror(deps.lan.live, deps.lan.subscribe, sinks.lan);
  offs.push(deps.runLan());
  return {
    deps,
    take: () => void handoff.take(),
    stop() {
      for (const off of offs.splice(0)) off();
      handoff.stop();
      deps.db.close();
      sinks.scan.set(null);
      sinks.apple.set({ s: "idle" });
    },
  };
}
