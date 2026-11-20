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

import type { AppsService, KeyService } from "@pol/device";
import type {} from "@pol/ui-layout";
import type { Context } from "cordis";
import { HOME_APPS, looksOf, widgetsOf } from "../desk.ts";
import { type DeskFace, DeskPage, type Say } from "./page.tsx";

export const name = "ui-desk";
export const inject = ["slots", "layout", "views", "locale"];

/** The desktop's key in `main`: a page of the shell's own. */
export const DESK = "shell.home";

/** What the row asks of ui-identity's service: the person's sheet (openMe); and, until that row is rewritten, the rest (below). */
interface IdentityNow {
  openMe?(): void;
  meSheet?(did: string): void;
  load(): Promise<unknown>;
  toUpgrade(): Promise<boolean>;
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

  const face: DeskFace = {
    hooks: { looks: looksOf(ctx), widgets: widgets.source },
    words: { os: ctx.locale.bind("os") as Say, passport: ctx.locale.bind("passport") as Say, hall: ctx.locale.bind("hall") as Say },
    openApp: (id) => {
      const app = (ctx.get("apps") as AppsService | undefined)?.installed(id);
      if (app) layout.go(layout.appBase(app));
    },
    openMe: () => {
      const identity = ctx.get("uiIdentity") as IdentityNow | undefined;
      // ui-identity's openMe once its row is rewritten (P2「身份」); meSheet(did) is what it has until then.
      if (identity?.openMe) return identity.openMe();
      const me = did();
      if (me !== undefined) identity?.meSheet?.(me);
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

  // Transitional, until P2「身份」rewrites ui-identity, which then does this from its own row and deletes this block:
  // with no identity on this device, someone V0.2 left an identity for is taken to the upgrade's page as the
  // desktop opens, as the desktop drawn by hand asked ui-identity to (toUpgrade).
  ctx.inject(["uiIdentity"], (inner) => {
    const identity = inner.get("uiIdentity") as IdentityNow;
    let asked = -1;
    const upgrade = (): void => {
      const at = layout.panelInfo.getSnapshot();
      if (at.activePanelId !== DESK || at.move === asked) return;
      asked = at.move;
      void (async () => {
        if (await identity.load()) return;
        await identity.toUpgrade();
      })().catch((err: unknown) => inner.logger("ui-desk").debug(err));
    };
    inner.effect(() => layout.panelInfo.subscribe(upgrade), "ui-desk.upgrade");
    upgrade();
  });
}
