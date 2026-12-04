import { type Cell, cell } from "@pol/app-kit/source";
import type { AppsService, HomeLayout } from "@pol/apps";
import type { KeyService } from "@pol/device";
import { domain } from "@pol/locale/words";
import type {} from "@pol/ui-layout";
import type {} from "@pol/ui-theme";
import type { Context } from "cordis";
import { flushSync } from "react-dom";
import { HOME_APPS, looksOf, offersOf, widgetsOf } from "../desk.ts";
import type { EditFace } from "./edit.tsx";
import type { NowFeed } from "./now-rules.ts";
import { type DeskFace, DeskPage, type Say, type Turn } from "./page.tsx";
import { deskStore } from "./store.ts";
import { THEMES } from "./themes.ts";

export const name = "ui-desk";
export const inject = ["slots", "layout", "views", "locale", "theme"];

const DESK = "shell.home";

const tShell = domain("pol-shell");

interface IdentityNow {
  openMe(): void;
  login(): void;
  signup?(): void;
}

export function apply(ctx: Context): void {
  const layout = ctx.layout;
  const did = (): string | undefined => (ctx.get("keys", false) as KeyService | undefined)?.did();
  const signedIn = (): boolean => did() !== undefined;
  const onDesk = (): boolean => layout.panelInfo.getSnapshot().activePanelId === DESK;

  const widgets = widgetsOf(
    ctx,
    () => onDesk() && signedIn(),
    () => document.baseURI,
  );
  ctx.effect(() => layout.panelInfo.subscribe(widgets.read), "ui-desk.widgets");
  ctx.on("keys/loaded", widgets.read);

  const canLogin = cell(false);
  ctx.inject(["uiIdentity"], (identity) => {
    identity.effect(() => {
      canLogin.set(true);
      return () => canLogin.set(false);
    }, "ui-desk.login");
  });

  const wide = cell(false);
  ctx.effect(() => watchWide(wide), "ui-desk.wide");
  const turns = cell<Turn>({ n: 0, by: 0 });
  const now = cell<NowFeed>({ ready: false, at: 0, happenings: [], blocks: [], notice: undefined });
  const warn = (err: unknown): void => ctx.logger("ui-desk").warn(err);
  const looks = looksOf(ctx);

  const face: DeskFace = {
    hooks: { looks, widgets: widgets.source, canLogin, turns, now, offers: offersOf(ctx, warn), home: homeOf(ctx) },
    arrangeHome: (home) => moved(() => (ctx.get("apps") as AppsService | undefined)?.arrangeHome(home)),
    words: {
      os: ctx.locale.bind("os") as Say,
      passport: ctx.locale.bind("passport") as Say,
      hall: ctx.locale.bind("hall") as Say,
      kernel: ctx.locale.bind("kernel") as Say,
    },
    openApp: (id) => {
      const apps = ctx.get("apps") as AppsService | undefined;
      const app = apps?.installed(id);
      if (app) {
        void apps?.activate?.(id);
        layout.go(layout.appBase(app));
      }
    },
    warmApp: (id) => (ctx.get("apps") as (AppsService & { warm?: (appId: string) => void }) | undefined)?.warm?.(id),
    activateApp: (id) => {
      const apps = ctx.get("apps") as AppsService | undefined;
      if (apps?.activate) void apps.activate(id);
      else apps?.warm?.(id);
    },
    openMe: () => (ctx.get("uiIdentity") as IdentityNow | undefined)?.openMe(),
    login: () => (ctx.get("uiIdentity") as IdentityNow | undefined)?.login(),
    signup: () => {
      const id = ctx.get("uiIdentity") as IdentityNow | undefined;
      if (id?.signup) id.signup();
      else layout.go("/new");
    },
    report: (err) => ctx.logger(HOME_APPS).warn(err),
    after: widgets.after,
  };
  const store = deskStore();
  const nowStore = deskStore();
  const paged = {
    name: "main",
    key: DESK,
    locale: "pol-shell",
    children: { "desk.widget": { kind: "list", scope: "root" }, "desk.edit": { kind: "list", scope: "root" } },
    store,
    inject: () => face,
  } as const;
  const editFace: EditFace = { hooks: { looks }, words: { os: face.words.os } };
  const withSheet = (home: () => () => void) => (): (() => void) => {
    const page = home();
    const sheet = later(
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
  const homes: Readonly<Record<string, () => () => void>> = {
    [THEMES.pages]: withSheet(() => ctx.slots.register(paged, DeskPage)),
    [WIDE_HOME]: withSheet(() =>
      later(
        import("./wide.tsx"),
        ({ WideDeskPage, listTurns }) => {
          const page = ctx.slots.register(paged, WideDeskPage);
          const keys = listTurns(onDesk, turns);
          const tick = (): void => now.set({ ...now.getSnapshot(), at: Date.now() });
          tick();
          const minute = setInterval(tick, 60_000);
          return () => {
            clearInterval(minute);
            keys();
            page();
          };
        },
        warn,
      ),
    ),
    [THEMES.classic]: () =>
      later(
        import("./classic.tsx"),
        ({ ClassicPage }) => ctx.slots.register({ name: "main", key: DESK, locale: "pol-shell", inject: () => face }, ClassicPage),
        warn,
      ),
    [THEMES.now]: () =>
      later(
        import("./now.tsx"),
        ({ NowPage, feedNow }) => {
          const feed = feedNow(ctx, now);
          const page = ctx.slots.register({ name: "main", key: DESK, locale: "pol-shell", store: nowStore, inject: () => face }, NowPage);
          return () => {
            page();
            feed();
          };
        },
        warn,
      ),
  };

  ctx.effect(
    () =>
      ctx.theme.offer({
        id: THEMES.pages,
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
    "ui-desk.theme-pages",
  );
  ctx.effect(
    () =>
      ctx.theme.offer({
        id: THEMES.classic,
        order: 10,
        title: () => tShell("Classic"),
        sketch: { phone: [[3, 6, 24, 36, 4, 6]], computer: [[6, 5, 52, 30, 9, 5]] },
      }),
    "ui-desk.theme-classic",
  );
  ctx.effect(
    () =>
      ctx.theme.offer({
        id: THEMES.now,
        order: 20,
        title: () => tShell("Now"),
        sketch: {
          phone: [
            [3, 6, 24, 12],
            [3, 20, 11, 9],
            [16, 20, 11, 9],
            [3, 31, 24, 4],
            [3, 37, 24, 4],
            [3, 44, 24, 5, 4, 1],
          ],
          computer: [
            [6, 5, 24, 14],
            [32, 5, 12, 6],
            [32, 13, 12, 6],
            [6, 21, 11, 9],
            [19, 21, 11, 9],
            [32, 21, 12, 9],
            [6, 32, 11, 4],
            [19, 32, 11, 4],
            [47, 5, 11, 12, 3, 3],
          ],
        },
      }),
    "ui-desk.theme-now",
  );

  let drawn = "";
  let undraw = (): void => {};
  const draw = (): void => {
    const chosen = ctx.theme.chosen() === THEMES.pages && wide.getSnapshot() ? WIDE_HOME : ctx.theme.chosen();
    const home = homes[chosen];
    const next = home ? chosen : "";
    if (next === drawn) return;
    undraw();
    drawn = next;
    if (!home) {
      undraw = () => {};
      return;
    }
    const unroute = layout.page({ key: DESK, exact: ["/"], title: () => undefined });
    const unslot = ctx.slots.inject("main", home);
    undraw = () => {
      unslot();
      unroute();
    };
  };
  ctx.effect(() => {
    draw();
    return () => {
      undraw();
      undraw = () => {};
      drawn = "";
    };
  }, "ui-desk.home");
  ctx.on("theme/chosen", draw);
  ctx.effect(() => wide.subscribe(draw), "ui-desk.wide-home");
}

const WIDE = "(min-width: 761px)";
const WIDE_HOME = "pages:wide";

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

function later<T>(loading: Promise<T>, start: (loaded: T) => () => void, warn: (err: unknown) => void): () => void {
  let gone = false;
  let stop = (): void => {};
  void loading.then((loaded) => {
    if (!gone) stop = start(loaded);
  }, warn);
  return () => {
    gone = true;
    stop();
  };
}
