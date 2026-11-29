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
import { clearOpfsHealth } from "./wipe.ts";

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
const clearOldDatabases = async (): Promise<void> => void (await clearOpfsHealth().catch(() => false));

/** How long a tab waits for another tab clearing the data to say it's done, before it loads again anyway */
const WIPE_WAIT_MS = 20_000;

export async function wire(o: {
  readonly model?: HealthModel | undefined;
  readonly shell: Pick<HealthShell, "go" | "toast">;
  readonly sinks: Sinks;
  /** Health's own store (page-store.ts); the page's IndexedDB by default, tests give one over a map */
  readonly store?: PageStore;
  /** Clears the old storage's databases; tests give a stand-in */
  readonly clearOld?: () => Promise<void>;
  /** Loads the page again; tests give a stand-in */
  readonly reload?: () => void;
}): Promise<Wired> {
  const { sinks } = o;
  /* the secret and scratch come from the page's own store, not the app's model (pol's data space follows sign-in) */
  const store = o.store ?? createPageStore({ kv: typeof indexedDB === "undefined" ? mapKv() : idbKv(), locks: pageLocks() });
  if (await store.fresh()) await (o.clearOld ?? clearOldDatabases)();
  const deps = createDeps(o.shell, store, { scan: sinks.scan, apple: sinks.apple });
  if (o.reload) deps.reload = o.reload;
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
  const stop = () => {
    for (const off of offs.splice(0)) off();
    handoff.stop();
    deps.db.close();
    sinks.scan.set(null);
    sinks.apple.set({ s: "idle" });
  };
  /* another tab is clearing this device's data (wipe.ts): let go of the database now, load again when it's done */
  let wiping: ReturnType<typeof setTimeout> | undefined;
  const offWipe = deps.onWipe((m) => {
    if (m.t === "wipe" && wiping === undefined) {
      stop();
      /* that tab may be closed before it says it's done */
      wiping = setTimeout(() => deps.reload(), WIPE_WAIT_MS);
    } else if (m.t === "wiped" && wiping !== undefined) {
      clearTimeout(wiping);
      deps.reload();
    }
  });
  return {
    deps,
    take: () => void handoff.take(),
    stop() {
      offWipe();
      clearTimeout(wiping);
      stop();
    },
  };
}
