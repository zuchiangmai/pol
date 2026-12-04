import { type Cell, cell } from "@pol/app-kit/source";
import type { AppsService } from "@pol/apps";
import type { KeyService } from "@pol/device";
import { domain } from "@pol/locale/words";
import type {} from "@pol/ui-layout";
import type {} from "@pol/ui-theme";
import type { Context } from "cordis";
import { HOME_APPS, looksOf, widgetsOf } from "../desk.ts";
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
  ctx.effect(() => listTurns(() => onDesk() && wide.getSnapshot(), turns), "ui-desk.turns");

  const face: DeskFace = {
    hooks: { looks: looksOf(ctx), widgets: widgets.source, canLogin, turns },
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
  const paged = {
    name: "main",
    key: DESK,
    locale: "pol-shell",
    children: { "desk.card": { kind: "keyed", scope: "root" } },
    store,
    inject: () => face,
  } as const;
  const homes: Readonly<Record<string, () => () => void>> = {
    [THEMES.pages]: () => ctx.slots.register(paged, DeskPage),
    [WIDE_HOME]: () => {
      let gone = false;
      let unregister = (): void => {};
      void import("./wide.tsx").then(
        ({ WideDeskPage }) => {
          if (gone) return;
          unregister = ctx.slots.register(paged, WideDeskPage);
        },
        (err: unknown) => ctx.logger("ui-desk").warn(err),
      );
      return () => {
        gone = true;
        unregister();
      };
    },
    [THEMES.classic]: () => {
      let gone = false;
      let unregister = (): void => {};
      void import("./classic.tsx").then(
        ({ ClassicPage }) => {
          if (gone) return;
          unregister = ctx.slots.register({ name: "main", key: DESK, locale: "pol-shell", inject: () => face }, ClassicPage);
        },
        (err: unknown) => ctx.logger("ui-desk").warn(err),
      );
      return () => {
        gone = true;
        unregister();
      };
    },
  };

  ctx.effect(
    () =>
      ctx.theme.offer({
        id: THEMES.pages,
        order: 0,
        title: () => tShell("Pages and cards"),
        about: () =>
          tShell(
            "Apps and cards on pages: on a phone they share each page; on a computer the cards have pages of their own and the apps wait in a Dock.",
          ),
      }),
    "ui-desk.theme-pages",
  );
  ctx.effect(
    () =>
      ctx.theme.offer({
        id: THEMES.classic,
        order: 10,
        title: () => tShell("Classic"),
        about: () => tShell("Every app on one screen, as pol first drew it."),
      }),
    "ui-desk.theme-classic",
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

function listTurns(here: () => boolean, turns: Cell<Turn>): () => void {
  if (typeof document === "undefined") return () => {};
  const on = (e: KeyboardEvent): void => {
    if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || !here()) return;
    const target = e.target instanceof HTMLElement ? e.target : undefined;
    if (target?.isContentEditable || target?.closest("input, textarea, select, [role=dialog]")) return;
    const by = e.key === "ArrowLeft" ? -1 : e.key === "ArrowRight" ? 1 : 0;
    if (by === 0) return;
    e.preventDefault();
    turns.set({ n: turns.getSnapshot().n + 1, by });
  };
  document.addEventListener("keydown", on);
  return () => document.removeEventListener("keydown", on);
}
