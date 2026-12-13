import { cell, derive } from "@pol/app-kit/source";
import type { AppsService } from "@pol/apps";
import { field, fields } from "@pol/boot/config";
import type { KeyService } from "@pol/device";
import { domain } from "@pol/locale/words";
import type {} from "@pol/ui-layout";
import type {} from "@pol/ui-theme";
import type { Context } from "cordis";
import { HOME_APPS, looksOf, widgetsOf } from "../desk.ts";
import { type DeskModel, deskLinks } from "../model.ts";
import type { DeskFace, Say } from "./face.ts";
import type { NowFeed } from "./now-rules.ts";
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

export interface DeskConfig {
  readonly now: boolean;
}

export const Config = fields<DeskConfig>({ now: field.boolean(false) });

export function apply(ctx: Context, config: DeskConfig = { now: false }): void {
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

  const now = cell<NowFeed>({ ready: false, at: 0, happenings: [], blocks: [], notices: [] });
  const warn = (err: unknown): void => ctx.logger("ui-desk").warn(err);
  const model: DeskModel = {
    hooks: { looks: looksOf(ctx), widgets: widgets.source, canLogin, navigation: derive([layout.navigation], deskLinks) },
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
  ctx.provide("model.desk", model);
  const face: DeskFace = {
    ...model,
    hooks: { ...model.hooks, now },
    words: {
      os: ctx.locale.bind("os") as Say,
      passport: ctx.locale.bind("passport") as Say,
      hall: ctx.locale.bind("hall") as Say,
      kernel: ctx.locale.bind("kernel") as Say,
    },
  };
  const nowStore = deskStore();
  const nowEnabled = (): boolean => config.now || ctx.theme.developerMode();
  const homeOf = (id: string): (() => () => void) | undefined => {
    if (id === THEMES.classic) {
      return () =>
        later(
          import("./classic.tsx"),
          ({ ClassicPage }) => ctx.slots.register({ name: "main", key: DESK, locale: "pol-shell", inject: () => face }, ClassicPage),
          warn,
        );
    }
    if (id === THEMES.now && nowEnabled()) {
      return () =>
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
        );
    }
    return undefined;
  };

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

  ctx.effect(() => layout.page({ key: DESK, exact: ["/"], title: () => undefined }), "ui-desk.address");
  let drawn = "";
  let undraw = (): void => {};
  const draw = (): void => {
    const chosen = ctx.theme.chosen();
    const home = homeOf(chosen);
    const next = home ? chosen : "";
    if (next === drawn) return;
    undraw();
    drawn = next;
    if (!home) {
      undraw = () => {};
      return;
    }
    undraw = ctx.slots.inject("main", home);
  };
  let dropNow: (() => void) | undefined;
  const syncNow = (): void => {
    const on = nowEnabled();
    if (on && !dropNow) {
      dropNow = ctx.theme.offer({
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
      });
    } else if (!on && dropNow) {
      dropNow();
      dropNow = undefined;
    }
    draw();
  };
  ctx.effect(() => {
    syncNow();
    return () => {
      dropNow?.();
      dropNow = undefined;
    };
  }, "ui-desk.theme-now");
  ctx.effect(() => {
    draw();
    return () => {
      undraw();
      undraw = () => {};
      drawn = "";
    };
  }, "ui-desk.home");
  ctx.on("theme/chosen", draw);
  ctx.on("theme/dev-mode", syncNow);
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
