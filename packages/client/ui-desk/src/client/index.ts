import { cell } from "@pol/app-kit/source";
import type { AppsService } from "@pol/apps";
import type { KeyService } from "@pol/device";
import type {} from "@pol/ui-layout";
import type { Context } from "cordis";
import { HOME_APPS, looksOf, widgetsOf } from "../desk.ts";
import { type DeskFace, DeskPage, type Say } from "./page.tsx";
import { deskStore } from "./store.ts";

export const name = "ui-desk";
export const inject = ["slots", "layout", "views", "locale"];

const DESK = "shell.home";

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
  layout.page({ key: DESK, exact: ["/"], title: () => undefined });
  const store = deskStore();
  ctx.slots.inject("main", () =>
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
  );
}
