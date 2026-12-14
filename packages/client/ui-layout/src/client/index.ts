import { cell } from "@pol/app-kit/source";
import type { StandardSourceBinding } from "@pol/ui";
import type { Context } from "cordis";
import { type LayoutConfig, LayoutService, OPENING_PAGE } from "../index.ts";
import { Frame, type FrameFace } from "./frame.tsx";
import { Toast } from "./toast.tsx";

export const name = "ui-layout";
export const inject = ["slots"];
export const Config = LayoutService.Config;

function ready(): void {
  const root = document.documentElement;
  root.dataset.polBoot = "1";
  root.dataset.polReady = "1";
  try {
    if (performance.getEntriesByName("pol:desk").length === 0) performance.mark("pol:desk");
  } catch {}
}

function pathnameOf(href: string | undefined): string | undefined {
  if (!href) return undefined;
  try {
    return new URL(href, location.origin).pathname;
  } catch {
    return undefined;
  }
}

function siteOf(prefix: string, siteName?: string): FrameFace["site"] {
  const read = (selector: string): string | undefined => document.querySelector(selector)?.getAttribute("content")?.trim() || undefined;
  const fallback = siteName?.trim() || undefined;
  const author = read('meta[name="author"]');
  const headPath = pathnameOf(read('meta[property="og:url"]'));
  if (prefix === "" && location.pathname.startsWith("/@") && author && (headPath === undefined || headPath === location.pathname)) {
    return { name: fallback, tagline: undefined, author: { path: location.pathname, title: document.title } };
  }
  const name = prefix === "" ? ((author ? undefined : read('meta[property="og:site_name"]')) ?? fallback) : undefined;
  return { name, tagline: name === undefined ? undefined : (read('meta[name="pol:tagline"]') ?? "") };
}

function keysIn(ctx: Context): ReadonlySet<string> {
  return new Set(ctx.slots.entriesOfSlot("main").flatMap((entry) => (entry.options.key === undefined ? [] : [entry.options.key])));
}

const sameSet = (a: ReadonlySet<string>, b: ReadonlySet<string>): boolean => a.size === b.size && [...a].every((key) => b.has(key));
const APP_MOUNT_CAP_MS = 600;
const EMPTY_MOUNT_CAP_MS = 4000;

function hasRenderedMainContent(pageEl: HTMLElement | null): boolean {
  if (pageEl === null) return true;
  const slot = pageEl.querySelector("[data-slot='main']");
  return slot ? slot.firstElementChild !== null : pageEl.firstElementChild !== null;
}

function isEmbeddedWindow(win: { readonly self: unknown; readonly top: unknown } | undefined = globalThis.window): boolean {
  if (!win) return false;
  try {
    return win.self !== win.top;
  } catch {
    return true;
  }
}

function pageTitleOf(ctx: Context) {
  const { layout } = ctx;
  const title = cell<string | undefined>(undefined);
  const read = () => title.set(layout.titleOf(layout.panelInfo.getSnapshot()));
  ctx.effect(() => {
    let off: (() => void) | undefined;
    const follow = () => {
      off?.();
      const key = layout.panelInfo.getSnapshot().activePanelId;
      off = layout
        .pages()
        .find((page) => page.key === key)
        ?.titleSource?.subscribe(read);
      read();
    };
    follow();
    const stop = layout.panelInfo.subscribe(follow);
    return () => {
      stop();
      off?.();
    };
  }, "ui-layout.page-title");
  ctx.on("locale/change", read);
  ctx.on("apps/changed", read);
  return title;
}

function occupy(ctx: Context, config: LayoutConfig): void {
  const layout = ctx.layout;
  const pages = cell<ReadonlySet<string>>(new Set());
  let first = true;
  let waitingReady = false;
  let cancelReadyWait: (() => void) | undefined;
  let readyTimer: ReturnType<typeof setTimeout> | undefined;
  const markReady = (): void => {
    if (!first) return;
    first = false;
    ready();
  };
  ctx.effect(
    () => () => {
      clearTimeout(readyTimer);
      cancelReadyWait?.();
    },
    "ui-layout.ready-wait",
  );
  const embedded =
    config.standalone && isEmbeddedWindow()
      ? {
          href: () => globalThis.location?.href ?? "/",
          copy: async (text: string): Promise<boolean> => {
            try {
              if (!globalThis.navigator?.clipboard?.writeText) return false;
              await globalThis.navigator.clipboard.writeText(text);
              return true;
            } catch {
              return false;
            }
          },
        }
      : undefined;
  const face: FrameFace = {
    hooks: { pages, landing: layout.landing, pageTitle: pageTitleOf(ctx) },
    entriesAt: (info) => layout.entriesAt(info),
    wideAt: (info) => layout.wideAt(info),
    landed: () => layout.landed(),
    site: siteOf(config.prefix, config.siteName),
    named: (title) => {
      if (document.title !== title) document.title = title;
    },
    ...(embedded === undefined ? {} : { embedded }),
    arrived: (y, pageEl) => {
      window.scrollTo(0, y);
      if (!first || waitingReady) return;
      const snap = layout.panelInfo.getSnapshot();
      const waitingMissingApp = snap.missing?.kind === "app" && pages.getSnapshot().has(OPENING_PAGE);
      const waitingMountedApp =
        snap.missing === null && snap.app !== null && snap.activePanelId !== null && !pages.getSnapshot().has(snap.activePanelId);
      const waitingEmptySlot = config.standalone === true && embedded === undefined && !hasRenderedMainContent(pageEl);
      if (waitingMissingApp || waitingMountedApp || waitingEmptySlot) {
        waitingReady = true;
        const finish = (): void => {
          cancelReadyWait?.();
          cancelReadyWait = undefined;
          readyTimer = setTimeout(markReady, 0);
        };
        const checkDone = (): void => {
          const cur = layout.panelInfo.getSnapshot();
          const stillMissing = cur.missing?.kind === "app";
          const stillMounting =
            cur.missing === null && cur.app !== null && cur.activePanelId !== null && !pages.getSnapshot().has(cur.activePanelId);
          const stillEmpty = config.standalone === true && embedded === undefined && !hasRenderedMainContent(pageEl);
          if (!stillMissing && !stillMounting && !stillEmpty) finish();
        };
        const offAt = layout.panelInfo.subscribe(checkDone);
        const offPages = ctx.slots.subscribe("main", () => {
          read();
          checkDone();
        });
        const offSettled = layout.settled.subscribe(finish);
        let observer: MutationObserver | undefined;
        if (pageEl !== null && typeof MutationObserver !== "undefined") {
          observer = new MutationObserver(() => checkDone());
          observer.observe(pageEl, { childList: true, subtree: true });
        }
        const cap = setTimeout(finish, waitingEmptySlot ? EMPTY_MOUNT_CAP_MS : APP_MOUNT_CAP_MS);
        cancelReadyWait = () => {
          clearTimeout(cap);
          offAt();
          offPages();
          offSettled();
          observer?.disconnect();
        };
        return;
      }
      markReady();
    },
  };
  ctx.slots.register(
    {
      name: "root",
      locale: "pol-shell",
      children: { main: { kind: "keyed", scope: "root" }, "shell.overlay": { kind: "list", scope: "root" } },
      inject: () => face,
    },
    Frame,
  );
  const read = (): void => {
    const keys = keysIn(ctx);
    if (!sameSet(keys, pages.getSnapshot())) pages.set(keys);
  };
  read();
  ctx.effect(() => ctx.slots.subscribe("main", read), "ui-layout.pages");
  ctx.slots.inject("shell.overlay", () =>
    ctx.slots.register({ name: "shell.overlay", id: "toast", order: 1000, inject: () => ({ hooks: { said: layout.said } }) }, Toast),
  );
}

export async function apply(ctx: Context, config: LayoutConfig): Promise<void> {
  if (config.standalone) {
    const absent: StandardSourceBinding = { key: undefined, hooks: {}, keyedHooks: {}, props: { cityId: undefined } };
    const still = { getSnapshot: () => absent, subscribe: () => () => {} };
    ctx.slots.installScope("session", { current: still, bindingSource: () => still });
  }
  await ctx.use(LayoutService, config);
  ctx.inject(["layout"], (inner) => occupy(inner, config));
}
