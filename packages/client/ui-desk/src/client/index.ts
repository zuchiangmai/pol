import { cell, derive } from "@pol/app-kit/source";
import type { AppsService } from "@pol/apps";
import { field, fields } from "@pol/boot/config";
import type { KeyService } from "@pol/device";
import type {} from "@pol/ui-layout";
import type {} from "@pol/ui-theme";
import type { Context } from "cordis";
import { HOME_APPS, looksOf, widgetsOf } from "../desk.ts";
import { type DeskModel, deskLinks } from "../model.ts";
import * as agentHome from "./agent-home.ts";
import * as classicHome from "./classic-home.ts";
import { DESK } from "./home.ts";
import * as nowHome from "./now-home.ts";

export const name = "ui-desk";
export const inject = ["slots", "layout", "views", "locale", "theme"];

interface IdentityNow {
  openMe(): void;
  login(): void;
  signup?(): void;
}

export interface DeskConfig {
  readonly now: boolean;
}

export const Config = fields<DeskConfig>({ now: field.boolean(false) });

export async function apply(ctx: Context, config: DeskConfig = { now: false }): Promise<void> {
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
  ctx.effect(() => layout.page({ key: DESK, exact: ["/"], title: () => undefined }), "ui-desk.address");
  await Promise.all([ctx.use(classicHome), ctx.use(nowHome, config), ctx.use(agentHome)]);
}
