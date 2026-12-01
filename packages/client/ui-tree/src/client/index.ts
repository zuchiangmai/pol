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

const SLOT = "app.page";

export function apply(ctx: Context): void {
  const layout = ctx.layout;
  const views = ctx.views as ViewService;
  const apps = (): AppsService | undefined => ctx.get("apps") as AppsService | undefined;
  const go = (address: string): void => layout.go(address);
  const tShell = domain("pol-shell");
  const tHall = domain("hall");
  const tOs = domain("os");
  const tWorkshop = domain("pol-workshop");

  const asked = new Set<() => void>();
  const redraw = (): void => {
    for (const read of [...asked]) read();
  };
  views.watch(redraw);
  ctx.on("apps/changed", redraw);
  const after = (): void => {
    redraw();
    void (ctx.get("services") as ServiceTable | undefined)?.settled().then(redraw);
  };
  const words = cell(0);
  ctx.on("locale/change", (revision) => {
    words.set(revision);
    redraw();
  });

  const installedAt = (at: PanelInfo): AppStatus | undefined =>
    at.app === null
      ? undefined
      : apps()
          ?.list()
          .find((a) => a.id === at.app);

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
      const title = installed ? titleOf(installed.name, installed.title) : tHall("应用");
      const subRoute = info.rest !== "" && info.rest !== "/";
      const base = installed ? layout.appBase(installed) : "";
      const subBack: true | (() => void) = info.from !== undefined ? true : () => go(base || "/");
      return { title, picture: { app: installed }, named: false, ...(subRoute ? { goBack: subBack } : {}) };
    },
    report: (err) => ctx.logger(SLOT).warn(err),
    after,
  };
  ctx.slots.inject("main", () => ctx.slots.register({ name: "main", key: APP_PAGE, inject: () => face }, TreePage));
  layout.page({ key: APP_PAGE, prefixes: ["/app/"], title: () => tHall("应用"), wide: true });
}
