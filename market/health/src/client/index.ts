// 健康's interface plugin, as DeepSeek Harness writes one: it injects the slot registry, the shell's layout and the
// model the door provides for the app, and registers the page under the app's name in `main`. What touches the
// browser is made here, in `apply` (wire.ts, loaded the first time the page is drawn so that a page that never opens
// 健康 loads none of it): the encrypted database and its worker, the health backend, the inbox, the camera's scan
// sheet, asking another tab to let the database go. The page is given them as sources and actions, and draws.

import { cell, type Source } from "@pol/app-kit";
import type { NameService } from "@pol/names";
import type { Context } from "cordis";
import { createElement, lazy, type ReactNode, Suspense } from "react";
import type { AppleState } from "./apple-state.ts";
import { EMPTY_BOARD, EMPTY_REVIEW, EMPTY_SOURCES } from "./controller.ts";
import type { DbStatus } from "./db/client.ts";
import type { TakeState } from "./db/handoff.ts";
import { envOf } from "./env.ts";
import type { BoardSnap, HealthFace, HealthProps, ProfileSnap, ReviewSnap, SourcesSnap, SyncSnap, Wiring } from "./face.ts";
import { writeClip } from "./lib/clip.ts";
import type { InboxState } from "./lib/health/inbox.ts";
import type { Live as LanLive } from "./lib/health/sync/lan.ts";
import type { WhoopStatus } from "./lib/health/whoop/sync.ts";
import type { Listed } from "./link-log.ts";
import type { ScanAsk } from "./scan-sheet.tsx";
import type { Wired } from "./wire.ts";

export const inject = ["slots", "layout", "model.health"];

const HealthPage = lazy(async () => ({ default: (await import("./page.tsx")).HealthPage }));
/** The page, loaded when it is first drawn. */
function Page(p: HealthProps): ReactNode {
  return createElement(Suspense, { fallback: null }, createElement(HealthPage, p));
}

const standalone = (): boolean =>
  (typeof matchMedia === "function" && matchMedia("(display-mode: standalone)").matches) ||
  (typeof navigator !== "undefined" && (navigator as { standalone?: boolean }).standalone === true);

/** A source whose first listener starts `start`. */
function starting<T>(c: Source<T>, start: () => void): Source<T> {
  return {
    getSnapshot: c.getSnapshot,
    subscribe(listener) {
      start();
      return c.subscribe(listener);
    },
  };
}

/** A 15-second clock source that ticks only while at least one component subscribes. */
function clockSource(now: () => number): Source<number> {
  const c = cell<number>(now());
  let subs = 0;
  let timer: ReturnType<typeof setInterval> | null = null;
  return {
    getSnapshot: c.getSnapshot,
    subscribe(listener) {
      if (subs++ === 0) {
        c.set(now());
        timer = setInterval(() => c.set(now()), 15_000);
      }
      const off = c.subscribe(listener);
      return () => {
        off();
        if (--subs === 0 && timer) {
          clearInterval(timer);
          timer = null;
        }
      };
    },
  };
}

export function apply(ctx: Context): void {
  const model = ctx["model.health"];
  const layout = ctx.layout;
  const nameOf = (did: string): string => (ctx.get("names", false) as NameService | undefined)?.of(did) ?? "";
  const shell = {
    me: () => {
      const id = model.sources.me.getSnapshot() ?? "";
      return { id, name: id ? nameOf(id) : "" };
    },
    toast: (text: string, bad?: boolean) => layout.toast(text, bad),
    // An address nothing answers to is an app that is not installed, and leads to the workshop (ctx.layout addressOf).
    go: (path: string) => layout.go(layout.addressOf(path)),
  };

  const wiring = cell<Wiring>({ k: "idle" });
  const db = cell<DbStatus>({ state: "idle" });
  const inbox = cell<InboxState>({ phase: "idle", index: 0, total: 0 });
  const scan = cell<ScanAsk | null>(null);
  const take = cell<TakeState>("idle");
  const apple = cell<AppleState>({ s: "idle" });
  const lan = cell<LanLive>({ clock_off: false, peers: [] });
  const board = cell<BoardSnap>(EMPTY_BOARD);
  const sources = cell<SourcesSnap>(EMPTY_SOURCES);
  const profile = cell<ProfileSnap | null>(null);
  const whoop = cell<WhoopStatus | null>(null);
  const sync = cell<SyncSnap | null>(null);
  const links = cell<Listed | null>(null);
  const review = cell<ReviewSnap>(EMPTY_REVIEW);
  const drops = cell<number>(0);
  const clock = cell<number>(Date.now());
  const tickingClock = clockSource(() => Date.now());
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
      .then((m) =>
        m.wire({
          model,
          shell,
          sinks: { db, inbox, scan, take, apple, lan, board, sources, profile, whoop, sync, links, review, drops, clock },
        }),
      )
      .then(
        (w) => {
          if (mine !== round) return w.stop();
          wired = w;
          wiring.set({ k: "ready", actions: w.actions });
        },
        (err: unknown) => {
          if (mine !== round) return;
          ctx.logger("health").warn(err);
          wiring.set({ k: "failed" });
        },
      );
  };
  // Another person on the device: their own database and account, so the wiring is made again.
  let who = model.sources.me.getSnapshot();
  const offMe = model.sources.me.subscribe(() => {
    const now = model.sources.me.getSnapshot();
    if (now === who) return;
    who = now;
    if (wiring.getSnapshot().k === "idle") return;
    unwire();
    wiring.set({ k: "idle" });
    wire();
  });
  ctx.effect(
    () => () => {
      offMe();
      unwire();
    },
    "health.wiring",
  );

  const env = envOf(typeof navigator === "undefined" ? "" : navigator.userAgent, {
    standalone: standalone(),
    search: typeof location === "undefined" ? "" : location.search,
  });
  /* 从我们自己的跳转链接进来的：把 via=escape 从地址栏拿掉，免得被复制到别处后跳过检查 */
  if (env.kind !== "inapp" && typeof location !== "undefined" && typeof history !== "undefined") {
    if (new URLSearchParams(location.search).has("via")) {
      const u = new URL(location.href);
      u.searchParams.delete("via");
      history.replaceState(history.state, "", u.pathname + u.search + u.hash);
    }
  }

  const face: HealthFace = {
    hooks: {
      wiring: starting(wiring, wire),
      db,
      inbox,
      scan,
      take,
      apple,
      lan,
      board,
      sources,
      profile,
      whoop,
      sync,
      links,
      review,
      drops,
      clock: tickingClock,
    },
    env,
    href: () => (typeof location === "undefined" ? "" : location.href),
    leave: (url) => {
      if (typeof location !== "undefined") location.assign(url);
    },
    reload: () => {
      if (typeof location !== "undefined") location.reload();
    },
    copy: writeClip,
    rewire: () => {
      unwire();
      wiring.set({ k: "idle" });
      wire();
    },
  };
  ctx.slots.inject("main", () => ctx.slots.register({ name: "main", key: "health", locale: "health", inject: () => face }, Page));
}
