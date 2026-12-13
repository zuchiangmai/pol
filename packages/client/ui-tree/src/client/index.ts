import { cell, type Source } from "@pol/app-kit/source";
import type { AppStatus, AppsService } from "@pol/apps";
import { APP_PAGE, decodedRest } from "@pol/contract/routes";
import { checkView, v } from "@pol/contract/view";
import type { ServiceTable } from "@pol/device";
import { domain, appTitle as titleOf } from "@pol/locale/words";
import type { PanelInfo } from "@pol/ui-layout";
import type { ViewService } from "@pol/views";
import type { Context } from "cordis";
import { type CompanionFace, CompanionTreeSlot, type TreeFace, TreePage, type TreeState } from "./page.tsx";

export const inject = ["slots", "layout", "views"];

const SLOT = "app.page";
const HOME_SLOT = "home.apps";

function isCompanionListSlot(slot: string): slot is "shell.overlay" {
  return slot.length > 0 && slot !== "root" && slot !== "main" && slot !== SLOT && slot !== HOME_SLOT;
}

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
  const companionRevision = cell(0);
  const bridgedCompanions = new Map<string, () => void>();

  const baseOrigin = (): string => (typeof location !== "undefined" ? location.origin : "https://pol.local/");

  const syncCompanionBridges = (): void => {
    const active = new Set(views.slots().filter(isCompanionListSlot));
    for (const [slot, stop] of bridgedCompanions) {
      if (!isCompanionListSlot(slot) || !active.has(slot)) {
        bridgedCompanions.delete(slot);
        stop();
      }
    }
    for (const slot of active) {
      if (bridgedCompanions.has(slot)) continue;
      const companionFace: CompanionFace = {
        hooks: { revision: companionRevision, words },
        draw: (owner) =>
          views.draw(slot, owner).map(({ plugin, view }) => {
            try {
              checkView(view, baseOrigin());
              return view;
            } catch (err) {
              ctx.logger(slot).warn(err);
              return `${plugin}: ${err instanceof Error ? err.message : String(err)}`;
            }
          }),
        report: (err) => ctx.logger(slot).warn(err),
        after,
      };
      const stop = ctx.slots.inject(slot, () =>
        ctx.slots.register({ name: slot, id: `ui-tree:${slot}`, inject: () => companionFace }, CompanionTreeSlot),
      );
      bridgedCompanions.set(slot, stop);
    }
  };

  const redraw = (): void => {
    companionRevision.set(companionRevision.getSnapshot() + 1);
    syncCompanionBridges();
    for (const read of [...asked]) read();
  };

  const after = (): void => {
    redraw();
    void (ctx.get("services") as ServiceTable | undefined)?.settled().then(redraw);
  };
  const words = cell(0);
  ctx.on("locale/change", (revision) => {
    words.set(revision);
    redraw();
  });
  views.watch(redraw);
  ctx.on("apps/changed", redraw);
  ctx.effect(
    () => () => {
      for (const stop of bridgedCompanions.values()) stop();
      bridgedCompanions.clear();
    },
    "ui-tree.companions",
  );
  syncCompanionBridges();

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
          v("span", { class: "tag orange" }, tWorkshop("New version")),
          " ",
          tWorkshop("{version} asks for more access and needs your approval.", { version: more.version }),
        ),
        v(
          "div",
          { class: "acts" },
          v("button", { class: "btn primary", onClick: () => go(`/workshop/app/${installed.id}`) }, tOs("Go to Workshop")),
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
    const view = installed ? views.drawOne(SLOT, installed.name, props, installed.id) : undefined;
    if (view !== undefined) return { kind: "trees", views: [view] };
    if (installed?.error !== undefined) return { kind: "trees", views: [tOs("Couldn’t open: {why}", { why: installed.error })] };
    if (installed?.client) return awaited(installed);
    return { kind: "trees", views: [installed ? tShell("This app has no page.") : tShell("This app isn’t installed.")] };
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
      const title = installed ? titleOf(installed.name, installed.title) : tHall("Apps");
      const subRoute = info.rest !== "" && info.rest !== "/";
      const base = installed ? layout.appBase(installed) : "";
      return { title, picture: { app: installed }, ...(subRoute ? { goBack: base || "/" } : {}) };
    },
    report: (err) => ctx.logger(SLOT).warn(err),
    after,
  };
  ctx.slots.inject("main", () => ctx.slots.register({ name: "main", key: APP_PAGE, inject: () => face }, TreePage));
  layout.page({ key: APP_PAGE, prefixes: ["/app/"], title: () => tHall("Apps"), wide: true });
}
