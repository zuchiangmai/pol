// The row ui-layout, as dsh's ui-layout writes its browser half
// (dsh-client-ui-layout src/client/index.ts): it provides ctx.layout (the
// service, ../index.ts), and with one registration it occupies the built-in
// `root` slot with the frame (frame.tsx), declaring the places every page
// has: `main`, the page by key, and `shell.overlay`, what lies over it. The
// line said at the foot of the page is one entry in that overlay (toast.tsx).
// What touches the browser is here, not in the frame: the tab's title, the
// city's name the page's head came with, the scroll position, and telling the
// loading page (apps/web landing.ts, by data-pol-ready on <html>) that the
// first page is drawn.

import { cell } from "@pol/app-kit/source";
import type { Context } from "cordis";
import { type LayoutConfig, LayoutService, OPENING_PAGE } from "../index.ts";
import { Frame, type FrameFace } from "./frame.tsx";
import { Toast } from "./toast.tsx";

export const name = "ui-layout";
export const inject = ["slots"];
export const Config = LayoutService.Config;

/** The loading page lands and fades once the first page is drawn; 水钟 reads when that was (pol:desk). */
function ready(): void {
  const root = document.documentElement;
  root.dataset.polBoot = "1";
  root.dataset.polReady = "1";
  try {
    if (performance.getEntriesByName("pol:desk").length === 0) performance.mark("pol:desk");
  } catch {
    // A browser without marks: 水钟 shows a dash for this moment.
  }
}

/**
 * The city's name and tagline the page came with, when the page shows the site's own city (no prefix): the host
 * fills the page's head from the city's card, its name in og:site_name (@pol/city-head, zumind 0173) and, when it has
 * one, its tagline in <meta name="pol:tagline"> (zumind 0180), on every page. A head not filled, or a page showing
 * another city at its prefix, has neither; a filled head with no tagline says the city has none.
 */
function siteOf(prefix: string): { readonly name: string | undefined; readonly tagline: string | undefined } {
  const read = (selector: string): string | undefined => document.querySelector(selector)?.getAttribute("content")?.trim() || undefined;
  const name = prefix === "" ? read('meta[property="og:site_name"]') : undefined;
  return { name, tagline: name === undefined ? undefined : (read('meta[name="pol:tagline"]') ?? "") };
}

/** The keys of the entries in `main` now, in one set to compare. */
function keysIn(ctx: Context): ReadonlySet<string> {
  return new Set(ctx.slots.entriesOfSlot("main").flatMap((entry) => (entry.options.key === undefined ? [] : [entry.options.key])));
}

const sameSet = (a: ReadonlySet<string>, b: ReadonlySet<string>): boolean => a.size === b.size && [...a].every((key) => b.has(key));

/** Occupies `root` with the frame, for as long as `ctx`'s plugin stays loaded. */
function occupy(ctx: Context, config: LayoutConfig): void {
  const layout = ctx.layout;
  const pages = cell<ReadonlySet<string>>(new Set());
  let first = true;
  let waitingReady = false;
  const markReady = (): void => {
    if (!first) return;
    first = false;
    ready();
  };
  const face: FrameFace = {
    hooks: { pages, landing: layout.landing },
    entriesAt: (info) => layout.entriesAt(info),
    titleOf: (info) => layout.titleOf(info),
    wideAt: (info) => layout.wideAt(info),
    landed: () => layout.landed(),
    site: siteOf(config.prefix),
    named: (title) => {
      if (document.title !== title) document.title = title;
    },
    arrived: (y) => {
      window.scrollTo(0, y);
      if (!first || waitingReady) return;
      const snap = layout.panelInfo.getSnapshot();
      const waitingMissingApp = snap.missing?.kind === "app" && pages.getSnapshot().has(OPENING_PAGE);
      const waitingMountedApp =
        snap.missing === null && snap.app !== null && snap.activePanelId !== null && !pages.getSnapshot().has(snap.activePanelId);
      if (waitingMissingApp || waitingMountedApp) {
        waitingReady = true;
        const finish = (): void => {
          clearTimeout(cap);
          offAt();
          offPages();
          offSettled();
          setTimeout(markReady, 0);
        };
        const checkDone = (): void => {
          const cur = layout.panelInfo.getSnapshot();
          const stillMissing = cur.missing?.kind === "app";
          const stillMounting =
            cur.missing === null && cur.app !== null && cur.activePanelId !== null && !pages.getSnapshot().has(cur.activePanelId);
          if (!stillMissing && !stillMounting) finish();
        };
        const offAt = layout.panelInfo.subscribe(checkDone);
        const offPages = ctx.slots.subscribe("main", () => {
          read();
          checkDone();
        });
        const offSettled = layout.settled.subscribe(finish);
        const cap = setTimeout(finish, 600);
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
  await ctx.plugin(LayoutService, config);
  ctx.inject(["layout"], (inner) => occupy(inner, config));
}
