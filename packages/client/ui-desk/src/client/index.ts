// The row ui-desk, the desktop at "/", as DeepSeek Harness writes an
// interface plugin (its ui-slots README): a plain Cordis plugin that
// registers the desktop's address with the layout and its page under the
// shell's key in `main`. The page reads the standard kit and two sources made
// here (desk.ts): how each installed app looks on its tile, and what apps
// published by others draw into home.apps, drawn while the desktop is on the
// page with someone signed in. When the row unloads, both registrations go.
//
// What touches the browser is here, not in a component: the page's address,
// against which an app's tree is checked.

import { cell } from "@pol/app-kit/source";
import type { AppsService } from "@pol/apps";
import type { KeyService } from "@pol/device";
import type {} from "@pol/ui-layout";
import type { Context } from "cordis";
import { HOME_APPS, looksOf, widgetsOf } from "../desk.ts";
import { type DeskFace, DeskPage, type Say } from "./page.tsx";

export const name = "ui-desk";
export const inject = ["slots", "layout", "views", "locale"];

/** The desktop's key in `main`: a page of the shell's own. */
export const DESK = "shell.home";

/** What the row asks of ui-identity's service: the sheet about the person, and 登录 / 注册 for someone with no identity here. */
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
  // The desktop comes back, or someone signs in: what apps draw is drawn again.
  ctx.effect(() => layout.panelInfo.subscribe(widgets.read), "ui-desk.widgets");
  ctx.on("keys/loaded", widgets.read);

  // 登录 leads to ui-identity's page: the button is there while that row is, and goes with it.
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
  layout.page({ key: DESK, exact: ["/"], title: () => undefined });
  ctx.slots.inject("main", () =>
    ctx.slots.register(
      {
        name: "main",
        key: DESK,
        locale: "pol-shell",
        inject: () => face,
      },
      DeskPage,
    ),
  );
}
