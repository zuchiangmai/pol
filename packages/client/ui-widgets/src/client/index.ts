import { type Cell, cell } from "@pol/app-kit/source";
import type { AppsService, HomeLayout } from "@pol/apps";
import { domain } from "@pol/locale/words";
import { loadSlotPart } from "@pol/ui/lazy";
import type {} from "@pol/ui-layout";
import type {} from "@pol/ui-theme";
import type { Context } from "cordis";
import { flushSync } from "react-dom";
import { choicesOf, offersOf, quicksOf } from "../offers.ts";
import { registerAboutCity } from "./about-city-widget.ts";
import type { EditFace } from "./edit.tsx";
import { type DeskFace, DeskPage, type Say, type Turn } from "./page.tsx";
import { deskStore } from "./store.ts";
import { CARDS } from "./themes.ts";

export const name = "ui-widgets";
export const inject = ["slots", "layout", "locale", "theme", "model.desk"];

const DESK = "shell.home";
const WIDE = "(min-width: 761px)";

const tShell = domain("pol-shell");

export function apply(ctx: Context): void {
  const layout = ctx.layout;
  const model = ctx["model.desk"];
  const onDesk = (): boolean => layout.panelInfo.getSnapshot().activePanelId === DESK;
  const warn = (err: unknown): void => ctx.logger("ui-widgets").warn(err);

  const wide = cell(false);
  ctx.effect(() => watchWide(wide), "ui-widgets.wide");
  const turns = cell<Turn>({ n: 0, by: 0 });
  const offers = offersOf(ctx, warn);
  const quicks = quicksOf(ctx);
  ctx.effect(() => registerAboutCity(ctx, tShell), "ui-widgets.about-city");

  const face: DeskFace = {
    ...model,
    hooks: { ...model.hooks, turns, offers, quicks, choices: choicesOf(ctx, offers), home: homeOf(ctx), appOrder: appOrderOf(ctx) },
    arrangeHome: (home, animate = true) => {
      const keep = (): void => (ctx.get("apps") as AppsService | undefined)?.arrangeHome(home);
      if (animate) moved(keep);
      else keep();
    },
    arrangeApps: (order, animate = false) => {
      const keep = (): void => (ctx.get("apps") as AppsService | undefined)?.arrange(order);
      if (animate) moved(keep);
      else keep();
    },
    words: { os: ctx.locale.bind("os") as Say },
  };
  const store = deskStore();
  const paged = {
    name: "main",
    key: DESK,
    locale: "pol-shell",
    children: {
      "desk.widget": { kind: "list", scope: "root" },
      "desk.quick": { kind: "list", scope: "root" },
      "desk.edit": { kind: "list", scope: "root" },
    },
    store,
    inject: () => face,
  } as const;
  const editFace: EditFace = { hooks: { looks: model.hooks.looks }, words: { os: face.words.os } };
  const withSheet = (home: () => () => void) => (): (() => void) => {
    const page = home();
    const sheet = loadSlotPart(
      ctx,
      import("./edit.tsx"),
      ({ WidgetSheet }) =>
        ctx.slots.inject("desk.edit", () =>
          ctx.slots.register({ name: "desk.edit", id: "widgets", locale: "pol-shell", inject: () => editFace }, WidgetSheet),
        ),
      warn,
    );
    return () => {
      sheet();
      page();
    };
  };
  const phone = withSheet(() => ctx.slots.register(paged, DeskPage));

  ctx.effect(
    () =>
      ctx.theme.offer({
        id: CARDS,
        order: 0,
        title: () => tShell("Cards"),
        sketch: {
          phone: [
            [3, 6, 24, 11],
            [3, 19, 11, 11],
            [16, 19, 11, 11],
            [3, 32, 24, 12, 4, 2],
            [13, 47, 4, 1.5],
          ],
          computer: [
            [8, 5, 23, 15],
            [33, 5, 23, 7],
            [33, 13, 23, 7, 2, 1],
            [29, 23, 6, 1.5],
            [14, 31, 36, 5, 8, 1],
          ],
        },
      }),
    "ui-widgets.theme",
  );

  let mainOpen = false;
  let drawn: "" | "phone" | "computer" = "";
  let pendingMode: "" | "computer" = "";
  let stop: (() => void) | undefined;
  let loading: (() => void) | undefined;
  const cancelLoad = (): void => {
    loading?.();
    loading = undefined;
    pendingMode = "";
  };
  const unmount = (): void => {
    cancelLoad();
    const dispose = stop;
    stop = undefined;
    drawn = "";
    dispose?.();
  };
  const mountMode = (mode: "phone" | "computer", create: () => () => void): void => {
    ctx.emit("theme/home-ready", CARDS);
    const prev = stop;
    stop = undefined;
    drawn = "";
    prev?.();
    stop = create();
    drawn = mode;
  };
  const draw = (): void => {
    if (!mainOpen || !ctx.fiber.isRunning) return;
    const chosen = ctx.theme.chosen();
    if (chosen !== CARDS || !onDesk()) {
      cancelLoad();
      if (chosen === "") unmount();
      return;
    }
    const want = wide.getSnapshot() ? "computer" : "phone";
    if (want === drawn) {
      cancelLoad();
      return;
    }
    if (want === "phone") {
      cancelLoad();
      mountMode("phone", phone);
      return;
    }
    if (pendingMode === "computer") return;
    pendingMode = "computer";
    const cancel = loadSlotPart(
      ctx,
      import("./wide.tsx"),
      ({ WideDeskPage, listTurns }) => {
        loading = undefined;
        pendingMode = "";
        if (!mainOpen || !ctx.fiber.isRunning || ctx.theme.chosen() !== CARDS || !wide.getSnapshot()) return () => {};
        mountMode(
          "computer",
          withSheet(() => {
            const page = ctx.slots.register(paged, WideDeskPage);
            const keys = listTurns(onDesk, turns);
            return () => {
              keys();
              page();
            };
          }),
        );
        return () => {};
      },
      (err) => {
        loading = undefined;
        pendingMode = "";
        warn(err);
      },
    );
    if (drawn !== "computer") loading = cancel;
  };
  ctx.on("theme/home-ready", (nextId) => {
    if (nextId !== CARDS) unmount();
  });
  ctx.on("theme/chosen", draw);
  ctx.effect(() => ctx.layout.panelInfo.subscribe(draw), "ui-widgets.home-route");
  ctx.effect(() => wide.subscribe(draw), "ui-widgets.wide-home");
  ctx.slots.inject("main", () => {
    mainOpen = true;
    draw();
    return () => {
      mainOpen = false;
      unmount();
    };
  });
}

function watchWide(wide: Cell<boolean>): () => void {
  if (typeof matchMedia !== "function") return () => {};
  const list = matchMedia(WIDE);
  const read = (): void => wide.set(list.matches);
  read();
  list.addEventListener("change", read);
  return () => list.removeEventListener("change", read);
}

interface Transitions {
  readonly startViewTransition?: (change: () => void) => unknown;
}

function moved(change: () => void): void {
  const page = document as Document & Transitions;
  if (page.startViewTransition === undefined || matchMedia("(prefers-reduced-motion: reduce)").matches) {
    change();
    return;
  }
  page.startViewTransition(() => flushSync(change));
}

function homeOf(ctx: Context): Cell<HomeLayout | undefined> {
  const home = cell<HomeLayout | undefined>(undefined);
  const read = (): void => {
    const now = (ctx.get("apps", false) as AppsService | undefined)?.arrangement()?.home;
    if (now !== home.getSnapshot()) home.set(now);
  };
  ctx.on("apps/changed", read);
  ctx.on("internal/service", (name) => {
    if (name === "apps") read();
  });
  read();
  return home;
}

const NO_APP_ORDER: readonly string[] = [];

function appOrderOf(ctx: Context): Cell<readonly string[]> {
  const order = cell<readonly string[]>(NO_APP_ORDER);
  const read = (): void => {
    const raw = (ctx.get("apps", false) as AppsService | undefined)?.arrangement()?.order;
    const now = raw && raw.length > 0 ? raw : NO_APP_ORDER;
    const prev = order.getSnapshot();
    if (now.length !== prev.length || now.some((id, idx) => id !== prev[idx])) order.set(now);
  };
  ctx.on("apps/changed", read);
  ctx.on("internal/service", (name) => {
    if (name === "apps") read();
  });
  read();
  return order;
}
