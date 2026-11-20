// The row ui-desk: the desktop at "/" (V0.2's home; desk.css): the city's
// top bar, a tile for each app installed and running, the passport's tile and
// the workshop's +, what apps put into home.apps, and the card that reminds
// the person to save their recovery key (zumind 0160 plan: ui-desk). With no
// identity on this device it is a visitor's desktop, with nothing over it.
// Moved as it was out of apps/web main.ts (P1b): drawn by
// hand and put in `main` through the shell's transitional component
// (@pol/ui/dom-page) until P2 rewrites it as components.
//
// It is drawn again, where it was scrolled to, only when what it shows
// changes: an app installed, removed or renamed, what an app says on its tile,
// how the person stands in the city, the city's name, the words.

import { identityOf, readCity, redrawInto, renderView, type ServiceTable, type ViewService } from "@pol/device";
import type { UiService } from "@pol/ui";
import { domPage, type Page } from "@pol/ui/dom-page";
import { domain, appTitle as titleOf } from "@pol/ui/words";
import type { UiCityService } from "@pol/ui-city";
import { colorInto, h, labelled, markClass, markOf, sigilOf, sprite } from "@pol/ui-city/chrome";
import type { UiIdentityService } from "@pol/ui-identity";
import type {} from "@pol/ui-layout";
import type { ArtName } from "@pol/ui-theme/art";
import type { Context } from "cordis";
import { markTile } from "./marks.ts";
import { forSome, hasTile, type OnDesk, tileFor, tileMarks } from "./tiles.ts";

const tShell = domain("pol-shell");
const tOs = domain("os");
const tHall = domain("hall");
const tPassport = domain("passport");

export const name = "ui-desk";
export const inject = ["slots", "layout", "views", "uiCity", "uiIdentity"];

export function apply(ctx: Context): void {
  const layout = ctx.layout;
  const city = ctx.uiCity as UiCityService;
  const identity = ctx.uiIdentity as UiIdentityService;
  const go = (path: string): void => layout.go(path);
  const ui = (): UiService | undefined => ctx.get("ui") as UiService | undefined;

  /** A tile as V0.2 drew it: the app's picture on the ground it had there. `ground` names another ground for the same picture. */
  function tile(name: string, art: ArtName, path: string, ground = ""): HTMLElement {
    return h("button", { class: `tile p-${art} ${ground}`.trim(), onclick: () => go(path) }, sprite(`p-${art}`), h("span", {}, name));
  }
  /** The tiles of the apps installed from the workshop and running; each opens the app's own page. */
  function appTiles(did: string | undefined): HTMLElement[] {
    const apps = ctx.get("apps")?.list() ?? [];
    const signals = ui()?.signals();
    // The tiles of apps for some people only (their listing's `for`, tiles.ts) wait for the city to be read.
    const some: [HTMLElement, OnDesk][] = [];
    // An app that did not come up stays, marked 出错 as in V0.2; its page says why.
    const tiles = apps
      .filter((a) => a.enabled && hasTile(a))
      .map((a) => {
        const button = h(
          "button",
          { class: `tile ${markClass(a)}`, onclick: () => go(layout.appBase(a)) },
          markOf(a),
          h("span", {}, titleOf(a.name, a.title)),
        );
        colorInto(button, a);
        markTile(button, tileMarks(titleOf(a.name, a.title), a.error, signals?.get(a.name)));
        if (forSome(a)) {
          button.hidden = true;
          some.push([button, a]);
        }
        return button;
      });
    const store = ctx.get("store");
    // Nobody is signed in: nobody is anything in the city, and those tiles stay away.
    if (some.length > 0 && store && did !== undefined) {
      void readCity(store, city.did).then(
        (town) => {
          const here = { resident: town.state.residents.has(did), roles: new Set<string>(town.state.roles.get(did) ?? []) };
          for (const [button, a] of some) button.hidden = !tileFor(a, here);
        },
        () => {},
      );
    }
    return tiles;
  }
  const addTile = (): HTMLElement =>
    h(
      "button",
      { class: "tile add", title: tShell("在工坊里装应用"), onclick: () => go("/workshop") },
      sprite("i-plus"),
      h("span", {}, tOs("添加应用")),
    );

  /** The desktop's top: the city in the middle (its visa is in the passport), the person on the right. */
  function top(did: string | undefined): HTMLElement {
    // Beside the city's name, as in V0.2: 参观, or 待准入 once the person has asked to join.
    const visiting = h("span", { class: "city-visit" }, city.waits() ? tOs("待准入") : tOs("参观"));
    visiting.hidden = true;
    const store = ctx.get("store");
    if (did && store) {
      void readCity(store, city.did).then(
        (town) => {
          visiting.hidden = town.state.residents.has(did);
        },
        () => {},
      );
    }
    return h(
      "header",
      { class: "top" },
      h(
        "button",
        { class: "city-btn", title: tShell("本城"), onclick: () => city.status.open() },
        h("i", { class: "city-sig" }, sigilOf(city.did, 28)),
        h("span", {}, city.label()),
        visiting,
        city.status.word(),
        h("i", { class: "chev" }, sprite("i-down")),
      ),
      h(
        "div",
        { class: "me-slot" },
        did &&
          labelled(
            h("button", { class: "me-btn", title: tHall("身份"), onclick: () => identity.meSheet(did) }, sigilOf(did, 44)),
            tHall("身份"),
          ),
      ),
    );
  }

  /** What apps draw into home.apps, for the drawing `page`; drawn again after each click and whenever an app asks. */
  let redrawSlot: (() => void) | undefined;
  (ctx.views as ViewService).watch(() => redrawSlot?.());
  function slotBox(page: Page): HTMLElement {
    const slot = "home.apps";
    const box = h("div", {});
    const report = (err: unknown): void => ctx.logger(slot).warn(err);
    const draw = (): void => {
      if (!page.live) return;
      const drawn = (ctx.views as ViewService).draw(slot, {});
      redrawInto(
        box,
        drawn.map((d) => renderView(d.view, document, report, redraw)),
      );
    };
    const redraw = (): void => {
      draw();
      void (ctx.get("services") as ServiceTable | undefined)?.settled().then(draw);
    };
    redrawSlot = draw;
    page.hold(() => {
      if (redrawSlot === draw) redrawSlot = undefined;
    });
    draw();
    return box;
  }

  async function home(page: Page): Promise<void> {
    const held = await identity.load();
    if (!held) return visitor(page);
    ctx.get("keys")?.load(identityOf(held.did, held.secret));
    page.show(
      h(
        "div",
        { id: "desk" },
        top(held.did),
        // As in V0.2, the shell's own tile is the passport alone: 日志 is in 设置, and 出品 is reached from the
        // workshop's 发布应用, which only residents see (packages/app-workshop bar).
        h("div", { class: "grid" }, tile(tPassport("护照"), "passport", "/passport"), ...appTiles(held.did), addTile()),
        h("section", { class: "widgets" }, slotBox(page)),
      ),
      identity.saveRemind(held, () => page.again()),
    );
  }

  /**
   * No identity on this device: the desktop as a visitor has it, with nothing over it (owner 2026-11-20, 「改成需要時才問」).
   * They are asked for an identity when something they do is to be signed (ui-identity's ask); someone V0.2 left an
   * identity for is taken to the upgrade's page instead.
   */
  async function visitor(page: Page): Promise<void> {
    if (await identity.toUpgrade()) return;
    page.show(
      h(
        "div",
        { id: "desk" },
        top(undefined),
        // The city's default apps are here before anyone signs in: a visitor reads the calendar and the archive
        // without an identity.
        h("div", { class: "grid" }, tile(tPassport("护照"), "passport", "/passport"), ...appTiles(undefined), addTile()),
      ),
    );
  }

  layout.page({ key: "shell.home", exact: ["/"], title: () => undefined });
  const desk = domPage(ctx, { key: "shell.home", draw: home, again: ["apps/changed", "ui-city/standing", "ui-city/named"] });
  // A count or a dot an app put on its tile shows on the desktop at once.
  ctx.inject(["ui"], (inner) => {
    inner.effect(() => (inner.ui as UiService).onSignals(desk.again), "ui-desk.signals");
  });
}
