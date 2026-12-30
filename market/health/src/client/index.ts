import { cell, type Source } from "@pol/app-kit";
import type { Context } from "cordis";
import type { ChatRun } from "./chat/chat-run.ts";
import type { DbStatus } from "./db/client.ts";
import type { TakeState } from "./db/handoff.ts";
import { envHere } from "./env.ts";
import type { HealthFace, Wiring } from "./face.ts";
import type { InboxState } from "./lib/health/inbox.ts";
import type { Live as LanLive } from "./lib/health/sync/lan.ts";
import { inTime, isLate } from "./lib/limits.ts";
import type { CanteenView } from "./meals/canteen.ts";
import { failureOf, filesMissing } from "./open-failure.ts";
import { HealthSlotPage } from "./opening.tsx";
import type { ScanAsk } from "./scan-sheet.tsx";
import type { AppleState } from "./sources/apple-state.ts";
import type { Wired } from "./wire.ts";

const WIRE_MS = 60_000;

export const inject = ["slots", "layout"];

const loadHealthPage = (): Promise<{ default: typeof import("./page.tsx").HealthPage }> =>
  import("./page.tsx").then((m) => ({ default: m.HealthPage }));

function starting<T>(c: Source<T>, start: () => void): Source<T> {
  return {
    getSnapshot: c.getSnapshot,
    subscribe(listener) {
      start();
      return c.subscribe(listener);
    },
  };
}

const isHealthPath = (pathname: string): boolean => /^\/health(?:\/|$)/.test(pathname);
const isStaticHealthPath = (pathname: string): boolean => /^\/health\/(?:licenses|privacy|references)(?:\/|$)/.test(pathname);
const isPublicSub = (sub: string): boolean => /^(?:app|room\/[^/]+)\/?$/.test(sub);
const subHere = (): string => location.pathname.replace(/^\/health\/?/, "");

const canPrewarmHealth = (): boolean => typeof location !== "undefined" && isHealthPath(location.pathname) && envHere().kind === "ok";

function prewarmHealthModules(): void {
  if (typeof location === "undefined" || !isHealthPath(location.pathname)) return;
  const publicSub = isPublicSub(subHere());
  if (!publicSub && !canPrewarmHealth()) return;
  void loadHealthPage().catch(() => undefined);
  if (publicSub) return;
  void import("./wire.ts").catch(() => undefined);
}

prewarmHealthModules();

export function apply(ctx: Context): void {
  const layout = ctx.layout;
  const standaloneProfile = ctx.get("apps") === undefined;
  if (standaloneProfile) {
    layout.page({
      key: "health",
      exact: ["/health"],
      prefixes: ["/health/"],
      wide: true,
      title: () => "PhysiMind",
    });
  }
  const shell = {
    toast: (text: string, bad?: boolean) => layout.toast(text, bad),
    go: (path: string) => layout.go(layout.addressOf(path)),
  };

  const wiring = cell<Wiring>({ k: "idle" });
  const db = cell<DbStatus>({ state: "idle" });
  const inbox = cell<InboxState>({ phase: "idle", index: 0, total: 0 });
  const scan = cell<ScanAsk | null>(null);
  const take = cell<TakeState>("idle");
  const apple = cell<AppleState>({ s: "idle" });
  const lan = cell<LanLive>({ idle: "starting", clock_off: false, peers: [] });
  const chat = cell<ChatRun | null>(null);
  const rooms = cell<number>(0);
  const canteen = cell<CanteenView>({ status: null, busy: false, fail: null });
  let wired: Wired | undefined;
  let round = 0;
  let hung = false;

  const unwire = (): void => {
    round++;
    wired?.stop();
    wired = undefined;
  };
  const wire = (): void => {
    if (wiring.getSnapshot().k !== "idle" && wiring.getSnapshot().k !== "failed") return;
    const mine = ++round;
    wiring.set({ k: "opening" });
    const work = import("./wire.ts")
      .catch(filesMissing)
      .then((m) => m.wire({ shell, sinks: { db, inbox, scan, take, apple, lan, chat, rooms, canteen } }));
    const failed = (err: unknown) => {
      if (mine !== round || wired) return;
      hung = isLate(err);
      ctx.logger("health").warn(err);
      wiring.set({ k: "failed", why: failureOf(err) });
    };
    void inTime(work, WIRE_MS).catch((err: unknown) => isLate(err) && failed(err));
    void work.then((w) => {
      if (mine !== round) return w.stop();
      hung = false;
      wired = w;
      wiring.set({ k: "ready", deps: w.deps });
      if (canPrewarmHealth() && !isStaticHealthPath(location.pathname)) {
        void w.deps.db.open().catch(() => undefined);
      }
    }, failed);
  };
  ctx.effect(() => unwire, "health.wiring");

  if (typeof location !== "undefined" && isHealthPath(location.pathname)) {
    const open = isPublicSub(subHere());
    const warm = !open && canPrewarmHealth();
    if (open || warm) void loadHealthPage().catch(() => undefined);
    if (warm) wire();
  }

  const face: HealthFace = {
    hooks: { wiring: starting(wiring, wire), db, inbox, scan, take, apple, lan, chat, rooms, canteen },
    rewire: () => {
      if (hung) {
        location.reload();
        return;
      }
      unwire();
      wiring.set({ k: "idle" });
      wire();
    },
    take: () => void wired?.take(),
    standalone: standaloneProfile,
  };
  ctx.slots.inject("main", () => ctx.slots.register({ name: "main", key: "health", locale: "health", inject: () => face }, HealthSlotPage));
}
