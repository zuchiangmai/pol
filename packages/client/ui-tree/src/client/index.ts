// @pol/ui-tree/client: the page of an installed app that has no page of its
// own in `main`, as DeepSeek Harness writes an interface plugin (its ui-slots
// README): a plain Cordis plugin that injects the slot registry, the layout
// and the door (ctx.views). An app published by someone else, or one with no
// interface of its own, puts a data tree into the door's app.page; this draws
// it under the shell's bar, at the app's address (its short name, or
// /app/<ID>: ctx.layout's), with where in itself the app is (`path`) and a
// way to move within itself (`go`). An app that did not come up, one whose
// interface waits for a newer package, and one with no page say so. When this
// row unloads, the page and its address go with it.

import { cell, type Source } from "@pol/app-kit/source";
import type { AppStatus, AppsService } from "@pol/apps";
import { APP_PAGE, decodedRest } from "@pol/contract/routes";
import { type View, v } from "@pol/contract/view";
import type { ServiceTable } from "@pol/device";
import { domain, appTitle as titleOf } from "@pol/locale/words";
import type { PanelInfo } from "@pol/ui-layout";
import type { ViewService } from "@pol/views";
import type { Context } from "cordis";
import { type TreeFace, TreePage, type TreeState } from "./page.tsx";

export const inject = ["slots", "layout", "views"];

/** The slot an app draws its page into, as a data tree. */
const SLOT = "app.page";

export function apply(ctx: Context): void {
  const layout = ctx.layout;
  const views = ctx.views as ViewService;
  const apps = (): AppsService | undefined => ctx.get("apps") as AppsService | undefined;
  const go = (address: string): void => layout.go(address);
  // In the words the shell said them in before (V0.2's, pol-shell's, pol-workshop's), so their translations apply.
  const tShell = domain("pol-shell");
  const tHall = domain("hall");
  const tOs = domain("os");
  const tWorkshop = domain("pol-workshop");

  // The trees are drawn again when an app registers or asks (views.watch), and after each of their callbacks.
  const asked = new Set<() => void>();
  const redraw = (): void => {
    for (const read of [...asked]) read();
  };
  views.watch(redraw);
  // An app's version, its error or a version that waits for the person: an app's page says so (appTree).
  ctx.on("apps/changed", redraw);
  const after = (): void => {
    redraw();
    void (ctx.get("services") as ServiceTable | undefined)?.settled().then(redraw);
  };
  // New words: the bar above is drawn again, and the trees, which an app may draw in the person's words.
  const words = cell(0);
  ctx.on("locale/change", (revision) => {
    words.set(revision);
    redraw();
  });

  /** The installed app whose own page the address is. */
  const installedAt = (at: PanelInfo): AppStatus | undefined =>
    at.app === null
      ? undefined
      : apps()
          ?.list()
          .find((a) => a.id === at.app);

  /**
   * An app whose interface came with pol while this device runs an older package of it, which hands no model in the
   * new shape (packages/device views.ts show), so its interface waits. While the roster takes the newer package by
   * itself, draw a quiet skeleton (the interface's page then takes this one's place); when the newer version asks for
   * more and waits for the person, show the way to its card in the workshop, where it is agreed to (同意并更新).
   */
  const awaited = (installed: AppStatus): TreeState => {
    const more = installed.waiting;
    if (more === undefined) return { kind: "loading" };
    return {
      kind: "trees",
      views: [
        v(
          "p",
          { class: "muted" },
          v("span", { class: "tag orange" }, tWorkshop("新版本")),
          " ",
          tWorkshop("{version} 多要了授权，等你同意", { version: more.version }),
        ),
        v(
          "div",
          { class: "acts" },
          v("button", { class: "btn primary", onClick: () => go(`/workshop/app/${installed.id}`) }, tOs("前往工坊")),
        ),
      ],
    };
  };

  /** What an installed app's page draws: what that one app put into app.page, else why there is nothing. */
  const appTree = (info: PanelInfo): TreeState => {
    const installed = installedAt(info);
    const base = installed ? layout.appBase(installed) : "";
    const props = {
      path: (installed ? info.rest : "").split("/").map(decodedRest).slice(1).join("/"),
      go: (path: string): void => go(`${base}${path ? `/${path.split("/").map(encodeURIComponent).join("/")}` : ""}`),
    };
    const view = installed ? views.drawOne(SLOT, installed.name, props) : undefined;
    if (view !== undefined) return { kind: "trees", views: [view] };
    if (installed?.error !== undefined) return { kind: "trees", views: [tOs("无法打开：{why}", { why: installed.error })] };
    if (installed?.client) return awaited(installed);
    return { kind: "trees", views: [installed ? tShell("这个应用没有页面。") : tShell("没有装这个应用。")] };
  };

  /**
   * The trees at the address, as a source: drawn while the address is an installed app's or this page's, again when
   * the address or an app's trees change. Drawn here and not in the component: an app's drawing may say its trees
   * changed (views.watch), which must not reach a component while React draws another. A change said while drawing
   * draws once more after.
   */
  const trees = ((): Source<TreeState> => {
    const drawn = cell<TreeState>({ kind: "trees", views: [] });
    const shown = (info: PanelInfo): boolean => info.app !== null || info.activePanelId === APP_PAGE;
    let drawing = false;
    let again = false;
    const read = (): void => {
      if (drawing) {
        again = true;
        return;
      }
      drawing = true;
      try {
        // Once more at most: a drawing that says it changed each time it is drawn is drawn twice, not forever.
        for (let pass = 0; pass < 2; pass++) {
          again = false;
          const at = layout.panelInfo.getSnapshot();
          if (shown(at)) drawn.set(appTree(at));
          if (!again) break;
        }
      } finally {
        drawing = false;
      }
    };
    ctx.effect(() => {
      asked.add(read);
      const off = layout.panelInfo.subscribe(read);
      return () => {
        asked.delete(read);
        off();
      };
    }, "ui-tree.trees");
    read();
    return drawn;
  })();

  const face: TreeFace = {
    hooks: { trees, words },
    head: (info) => {
      const installed = installedAt(info);
      // The bar's picture is the app's own mark, as on its tile.
      const title = installed ? titleOf(installed.name, installed.title) : tHall("应用");
      const subRoute = info.rest !== "" && info.rest !== "/";
      return { title, picture: { app: installed }, named: false, ...(subRoute ? { goBack: true } : {}) };
    },
    report: (err) => ctx.logger(SLOT).warn(err),
    after,
  };
  ctx.slots.inject("main", () => ctx.slots.register({ name: "main", key: APP_PAGE, inject: () => face }, TreePage));
  // /app/<ID>: an installed app's own page by its ID (ctx.layout answers the app's short name itself).
  layout.page({ key: APP_PAGE, prefixes: ["/app/"], title: () => tHall("应用"), wide: true });
}
