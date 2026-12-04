import { cell } from "@pol/app-kit/source";
import type { AppsService } from "@pol/apps";
import type { KeyService } from "@pol/device";
import { domain } from "@pol/locale/words";
import type {} from "@pol/ui-layout";
import type {} from "@pol/ui-theme";
import type { Context } from "cordis";
import { HOME_APPS, looksOf, widgetsOf } from "../desk.ts";
import { type DeskFace, DeskPage, type Say } from "./page.tsx";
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

  const face: DeskFace = {
    hooks: { looks: looksOf(ctx), widgets: widgets.source, canLogin },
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
  const homes: Readonly<Record<string, () => () => void>> = {
    [THEMES.pages]: () =>
      ctx.slots.register(
        {
          name: "main",
          key: DESK,
          locale: "pol-shell",
          children: { "desk.card": { kind: "keyed", scope: "root" } },
          store,
          inject: () => face,
        },
        DeskPage,
      ),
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
        about: () => tShell("Apps and cards on pages: swipe between them on a phone, see them all at once on a computer."),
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
    const chosen = ctx.theme.chosen();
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
}
