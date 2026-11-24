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
import type { DbStatus } from "./db/client.ts";
import type { TakeState } from "./db/handoff.ts";
import { envOf } from "./env.ts";
import type { HealthFace, HealthProps, Wiring } from "./face.ts";
import { writeClip } from "./lib/clip.ts";
import type { InboxState } from "./lib/health/inbox.ts";
import type { Live as LanLive } from "./lib/health/sync/lan.ts";
import type { ScanAsk } from "./scan-sheet.tsx";
import type { Wired } from "./wire.ts";

const standalone = (): boolean =>
  (typeof matchMedia === "function" && matchMedia("(display-mode: standalone)").matches) ||
  (typeof navigator !== "undefined" && (navigator as { standalone?: boolean }).standalone === true);

export const inject = ["slots", "layout", "model.health"];

const HealthPage = lazy(async () => ({ default: (await import("./page.tsx")).HealthPage }));
/** The page, loaded when it is first drawn. */
function Page(p: HealthProps): ReactNode {
  return createElement(Suspense, { fallback: null }, createElement(HealthPage, p));
}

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
      .then((m) => m.wire({ model, shell, sinks: { db, inbox, scan, take, apple, lan } }))
      .then(
        (w) => {
          if (mine !== round) return w.stop();
          wired = w;
          wiring.set({ k: "ready", deps: w.deps });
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
    hooks: { wiring: starting(wiring, wire), db, inbox, scan, take, apple, lan },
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
    take: () => void wired?.take(),
  };
  ctx.slots.inject("main", () => ctx.slots.register({ name: "main", key: "health", locale: "health", inject: () => face }, Page));
}
