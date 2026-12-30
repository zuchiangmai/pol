import type { Cell } from "@pol/app-kit";
import type { ChatRun } from "./chat/chat-run.ts";
import type { DbStatus } from "./db/client.ts";
import { createHandoff, type TakeState } from "./db/handoff.ts";
import { createDeps, type Deps, type HealthShell } from "./deps.ts";
import type { InboxState } from "./lib/health/inbox.ts";
import type { Live as LanLive } from "./lib/health/sync/lan.ts";
import type { CanteenView } from "./meals/canteen.ts";
import { createPageStore, idbKv, mapKv, type PageStore, pageLocks } from "./page-store.ts";
import type { ScanAsk } from "./scan-sheet.tsx";
import type { AppleState } from "./sources/apple-state.ts";
import { clearOpfsHealth } from "./wipe.ts";

export interface Sinks {
  readonly db: Cell<DbStatus>;
  readonly inbox: Cell<InboxState>;
  readonly scan: Cell<ScanAsk | null>;
  readonly take: Cell<TakeState>;
  readonly apple: Cell<AppleState>;
  readonly lan: Cell<LanLive>;
  readonly chat: Cell<ChatRun | null>;
  readonly rooms: Cell<number>;
  readonly canteen: Cell<CanteenView>;
}

export interface Wired {
  readonly deps: Deps;
  take(): void;
  stop(): void;
}

const clearOldDatabases = async (): Promise<void> => void (await clearOpfsHealth().catch(() => false));

const WIPE_WAIT_MS = 20_000;

export async function wire(o: {
  readonly shell: Pick<HealthShell, "go" | "toast">;
  readonly sinks: Sinks;
  readonly store?: PageStore;
  readonly clearOld?: () => Promise<void>;
  readonly reload?: () => void;
}): Promise<Wired> {
  const { sinks } = o;
  const store = o.store ?? createPageStore({ kv: typeof indexedDB === "undefined" ? mapKv() : idbKv(), locks: pageLocks() });
  if (await store.fresh()) await (o.clearOld ?? clearOldDatabases)();
  const deps = createDeps(
    o.shell,
    store,
    { scan: sinks.scan, apple: sinks.apple, chat: sinks.chat },
    undefined,
    !o.store && typeof indexedDB !== "undefined",
  );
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
  if (deps.canteen) mirror(deps.canteen.view, deps.canteen.subscribe, sinks.canteen);
  offs.push(deps.room.subscribe(() => sinks.rooms.set(sinks.rooms.getSnapshot() + 1)));
  offs.push(deps.calm.after(() => deps.runLan()));
  offs.push(deps.calm.after(() => deps.runCount()));
  offs.push(deps.calm.after(() => deps.library.run()));
  const stop = () => {
    deps.chat.close();
    deps.ai.client.close();
    for (const off of offs.splice(0)) off();
    handoff.stop();
    deps.db.close();
    sinks.scan.set(null);
    sinks.apple.set({ s: "idle" });
    sinks.chat.set(null);
  };
  let wiping: ReturnType<typeof setTimeout> | undefined;
  const offWipe = deps.onWipe((m) => {
    if (m.t === "wipe" && wiping === undefined) {
      stop();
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
