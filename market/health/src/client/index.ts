import { cell, type Source } from "@pol/app-kit";
import type { Context } from "cordis";
import type { ChatRun } from "./chat/chat-run.ts";
import type { DbStatus } from "./db/client.ts";
import type { TakeState } from "./db/handoff.ts";
import { envOf, isFramed } from "./env.ts";
import type { HealthFace, Wiring } from "./face.ts";
import { appPageOf, sentToApp, staysOnWeb } from "./get-app.ts";
import type { InboxState } from "./lib/health/inbox.ts";
import type { Live as LanLive } from "./lib/health/sync/lan.ts";
import { HealthSlotPage } from "./opening.tsx";
import type { ScanAsk } from "./scan-sheet.tsx";
import type { AppleState } from "./sources/apple-state.ts";
import type { Wired } from "./wire.ts";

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
const isStandaloneDisplay = (): boolean =>
  (typeof matchMedia === "function" && matchMedia("(display-mode: standalone)").matches) ||
  (typeof navigator !== "undefined" && (navigator as { standalone?: boolean }).standalone === true);

const canPrewarmHealth = (): boolean => {
  if (typeof location === "undefined" || !isHealthPath(location.pathname)) return false;
  const ua = typeof navigator === "undefined" ? "" : navigator.userAgent;
  return envOf(ua, { standalone: isStandaloneDisplay(), search: location.search, framed: isFramed() }).kind === "ok";
};

function prewarmHealthModules(): void {
  if (typeof location === "undefined" || !isHealthPath(location.pathname)) return;
  const sub = location.pathname.replace(/^\/health\/?/, "");
  if (typeof navigator !== "undefined" && sentToApp(sub, location.search, navigator.userAgent, staysOnWeb())) return;
  const publicSub = /^(?:app|room\/[^/]+)\/?$/.test(sub);
  if (!publicSub && !canPrewarmHealth()) return;
  void loadHealthPage().catch(() => undefined);
  if (publicSub) return;
  void import("./wire.ts").catch(() => undefined);
}

prewarmHealthModules();

export function apply(ctx: Context): void {
  const model = ctx.get("model.health");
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
  const lan = cell<LanLive>({ clock_off: false, peers: [] });
  const chat = cell<ChatRun | null>(null);
  const rooms = cell<number>(0);
  let wired: Wired | undefined;
  let round = 0;

  const unwire = (): void => {
    round++;
    wired?.stop();
    wired = undefined;
  };
  const wire = (): void => {
    if (wiring.getSnapshot().k !== "idle" && wiring.getSnapshot().k !== "failed") return;
    const mine = ++round;
    wiring.set({ k: "opening" });
    import("./wire.ts")
      .then((m) => m.wire({ ...(model ? { model } : {}), shell, sinks: { db, inbox, scan, take, apple, lan, chat, rooms } }))
      .then(
        (w) => {
          if (mine !== round) return w.stop();
          wired = w;
          wiring.set({ k: "ready", deps: w.deps });
          if (canPrewarmHealth() && !isStaticHealthPath(location.pathname)) {
            void w.deps.db.open().catch(() => undefined);
          }
        },
        (err: unknown) => {
          if (mine !== round) return;
          ctx.logger("health").warn(err);
          wiring.set({ k: "failed" });
        },
      );
  };
  ctx.effect(() => unwire, "health.wiring");

  if (typeof location !== "undefined" && isHealthPath(location.pathname)) {
    const sub = location.pathname.replace(/^\/health\/?/, "");
    const toApp = sentToApp(sub, location.search, navigator.userAgent, staysOnWeb());
    const publicSub = /^(?:app|room\/[^/]+)\/?$/.test(sub);
    if (toApp) location.replace(appPageOf(location.pathname, toApp));
    else if (publicSub) void loadHealthPage().catch(() => undefined);
    else if (canPrewarmHealth()) {
      void loadHealthPage().catch(() => undefined);
      wire();
    }
  }

  const face: HealthFace = {
    hooks: { wiring: starting(wiring, wire), db, inbox, scan, take, apple, lan, chat, rooms },
    rewire: () => {
      unwire();
      wiring.set({ k: "idle" });
      wire();
    },
    take: () => void wired?.take(),
    standalone: standaloneProfile,
  };
  ctx.slots.inject("main", () => ctx.slots.register({ name: "main", key: "health", locale: "health", inject: () => face }, HealthSlotPage));
}
