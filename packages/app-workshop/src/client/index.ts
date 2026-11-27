// 工坊's interface plugin, as DeepSeek Harness writes one (its ui-slots
// README): a plain Cordis plugin that injects the slot registry, the words,
// the layout and the workshop's model (model.workshop, which the workshop's
// row provides itself, ../index.ts). It registers the workshop's addresses
// with the layout and its page in `main` under the key "workshop", and puts
// 大使馆's 本城的应用 into the place 大使馆 leaves for it (embassy.apps). When
// the workshop's row unloads, the model goes, this plugin stops, and all of it
// with it.
//
// Three things the page does besides drawing are here, where the layout is:
// the listings are read again when the page is opened (the model's open); the
// workshop opened from the address of an app that is not here (the page that
// says it is missing, 前往工坊) goes back there once that app is installed; and
// at the desktop's width the keys of the list (`/`, ↑, ↓, Enter) are heard on
// the document while the workshop's page is shown, and handed to the page as a
// source of presses.

import { cell, derive } from "@pol/app-kit";
import { SHORT_NAME } from "@pol/contract/market";
import { holderOf, type KnownListing, OPENING_PAGE, SHIPPED_APPS } from "@pol/contract/routes";
import type { Cell } from "@pol/contract/source";
import type { T } from "@pol/locale/words";
import { withSaid } from "@pol/ui/helpers";
import type { Context } from "cordis";
import { type AppAsked, addressOf, BASE, cameForApp, inWorkshop, KEY } from "./address.ts";
import { CityApps } from "./city-apps.tsx";
import { type OpeningFace, OpeningPage, type OpeningView } from "./opening.tsx";
import { type WorkshopFace, WorkshopPage } from "./page.tsx";
import type { KeyPress } from "./parts.tsx";
import type { Say } from "./words.tsx";

export const inject = ["slots", "locale", "layout", "model.workshop"];

export function apply(ctx: Context): void {
  const model = ctx["model.workshop"];
  const { layout } = ctx;
  // dsh binds one domain's words to an entry (`t`, pol-workshop here); the workshop says V0.2's sentences in
  // V0.2's domains too, so their translations apply: the page binds those as it draws.
  const say: Say = (domain) => ctx.locale.bind(domain) as T;
  // What an action throws is in source words; it reaches the page in the person's.
  const actions = withSaid(
    {
      visit: model.visit,
      install: model.install,
      uninstall: model.uninstall,
      setEnabled: model.setEnabled,
      update: model.update,
      setDefault: model.setDefault,
      setDesk: model.setDesk,
      setDown: model.setDown,
    },
    "app-workshop",
  );

  layout.page({ key: KEY, exact: [BASE], prefixes: [`${BASE}/`], title: () => say("kiln")("工坊"), wide: true });
  const listedApps = derive([model.sources.market], (m): ReadonlyMap<string, KnownListing> => {
    const byName = new Map<
      string,
      { readonly id: string; readonly name: string; readonly title: string; readonly publisher: string; readonly byDefault: boolean }[]
    >();
    for (const l of m.listings) {
      if (SHIPPED_APPS.has(l.name) || !SHORT_NAME.test(l.name)) continue;
      let group = byName.get(l.name);
      if (!group) {
        group = [];
        byName.set(l.name, group);
      }
      if (!group.some((x) => x.id === l.id)) {
        group.push({ id: l.id, name: l.name, title: l.title, publisher: l.publisher, byDefault: m.defaults.has(l.id) });
      }
    }
    const out = new Map<string, KnownListing>();
    for (const [name, same] of byName) {
      const winner = same.length === 1 ? same[0] : holderOf(same);
      if (winner) out.set(name, { id: winner.id, name: winner.name, title: winner.title });
    }
    return out;
  });
  layout.knownListings(listedApps);
  const move = (path: string): void => layout.go(addressOf(path));
  const select = (path: string): void => layout.go(addressOf(path), { replace: true });
  const keys = cell<KeyPress>({ n: 0, key: "" });
  const back = (lists: readonly string[]): void => {
    const from = layout.panelInfo.getSnapshot().from;
    const came = from === undefined ? undefined : inWorkshop(from);
    if (came !== undefined && lists.includes(came)) layout.back();
    else move(lists[0] ?? "");
  };
  const face = (): WorkshopFace => ({
    hooks: { ...model.sources, at: layout.panelInfo, keys },
    say,
    move,
    select,
    back,
    visit: actions.visit,
    install: actions.install,
    uninstall: actions.uninstall,
    setEnabled: actions.setEnabled,
    update: actions.update,
  });
  const openingState = cell<OpeningView>({ status: "opening" });
  const openingFace = (): OpeningFace => ({
    hooks: { state: openingState },
    say,
    back: () => layout.back(),
    install: actions.install,
  });
  ctx.slots.inject("main", () => {
    const offWorkshop = ctx.slots.register({ name: "main", key: KEY, locale: "pol-workshop", inject: face }, WorkshopPage);
    const offOpening = ctx.slots.register({ name: "main", key: OPENING_PAGE, locale: "pol-workshop", inject: openingFace }, OpeningPage);
    return () => {
      offOpening();
      offWorkshop();
    };
  });

  ctx.slots.inject("embassy.apps", () =>
    ctx.slots.register(
      {
        name: "embassy.apps",
        id: "workshop",
        locale: "pol-embassy",
        inject: () => ({
          hooks: { market: model.sources.market },
          say,
          setDefault: actions.setDefault,
          setDesk: actions.setDesk,
          setDown: actions.setDown,
        }),
      },
      CityApps,
    ),
  );

  ctx.effect(() => listKeys(() => layout.panelInfo.getSnapshot().activePanelId === KEY, keys), "workshop.keys");

  // Each move to the workshop: the listings are read again when the last reading is a while old. One made from the
  // address of an app that is not here onto that app's own page in the workshop (前往工坊) waits for that app, and
  // goes back there once it is installed (address.ts cameForApp). The list (the desktop's 添加应用) waits for none.
  const has = (key: string): boolean => model.sources.device.getSnapshot().apps.some((a) => a.name === key || a.id === key);
  const appAsked = (address: string): AppAsked | undefined => {
    const lead = layout.lead(address);
    return lead.kind === "app" ? { name: lead.name, ...(lead.id === undefined ? {} : { id: lead.id }) } : undefined;
  };
  let seen = -1;
  let wanted: { readonly key: string; readonly move: number } | undefined;
  let openingKey = "";
  let openingRound = 0;
  const checkDeepLink = (): void => {
    const at = layout.panelInfo.getSnapshot();
    const missing = at.missing;
    if (missing?.kind !== "app") {
      openingKey = "";
      openingRound++;
      if (openingState.getSnapshot().status !== "opening") openingState.set({ status: "opening" });
      return;
    }
    const key = `${at.move} ${missing.id ?? ""} ${missing.name}`;
    if (key === openingKey) return;
    openingKey = key;
    const round = ++openingRound;
    openingState.set({ status: "opening" });
    void model
      .openForLink({ ...(missing.id ? { id: missing.id } : {}), ...(missing.name ? { name: missing.name } : {}) })
      .then((res) => {
        if (round !== openingRound) return;
        if (res.status !== "installed") {
          openingState.set(res);
          layout.openingSettled();
        }
      })
      .catch(() => {
        if (round !== openingRound) return;
        openingState.set({ status: "missing" });
        layout.openingSettled();
      });
  };
  const arrive = (): void => {
    checkDeepLink();
    const at = layout.panelInfo.getSnapshot();
    if (at.move === seen) return;
    seen = at.move;
    const path = inWorkshop(at.path);
    const here = path !== undefined;
    const asked = here ? cameForApp(at.from, path, appAsked, has) : undefined;
    wanted = asked === undefined ? undefined : { key: asked.name === "" ? (asked.id ?? "") : asked.name, move: at.move };
    if (here) void model.open();
    else if (at.missing?.kind === "none" && !model.sources.market.getSnapshot().read) {
      const [first = ""] = at.path.slice(1).split("/");
      if (SHORT_NAME.test(first) && !layout.reserved(first)) void model.open();
    }
  };
  ctx.effect(() => {
    const off = layout.panelInfo.subscribe(arrive);
    return () => {
      openingRound++;
      off();
    };
  }, "workshop.arrive");
  arrive();
  ctx.effect(
    () =>
      model.sources.device.subscribe(() => {
        if (wanted === undefined || !has(wanted.key) || layout.panelInfo.getSnapshot().move !== wanted.move) return;
        wanted = undefined;
        layout.back();
      }),
    "workshop.came-for",
  );
}

/** The width at which the list and an app's page stand side by side (workshop.css), and the list's keys work. */
const WIDE = "(min-width: 960px)";

/**
 * Hears the list's keys on the document while `here` (the workshop's page is shown, at the desktop's width) and
 * counts each into `keys`: `/` anywhere but in a field, ↑ and ↓ there or in the workshop's search, Enter where nothing
 * else takes it or in the search (Enter on a button or a link presses it, as always). Returns the way to stop.
 */
function listKeys(here: () => boolean, keys: Cell<KeyPress>): () => void {
  if (typeof document === "undefined") return () => {};
  const on = (e: KeyboardEvent): void => {
    if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || !here()) return;
    if (typeof matchMedia === "function" && !matchMedia(WIDE).matches) return;
    const target = e.target instanceof HTMLElement ? e.target : undefined;
    const field = target !== undefined && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));
    const search = target?.dataset.wsSearch !== undefined;
    // Enter on something that takes it itself (a link, a button, a field) is left to it.
    const idle = target === undefined || target.closest("a, button, input, select, textarea, [role], [contenteditable]") === null;
    const key =
      e.key === "/" && !field
        ? "search"
        : (e.key === "ArrowUp" || e.key === "ArrowDown") && (!field || search)
          ? e.key === "ArrowUp"
            ? "up"
            : "down"
          : e.key === "Enter" && (idle || search)
            ? "enter"
            : undefined;
    if (key === undefined) return;
    e.preventDefault();
    keys.set({ n: keys.getSnapshot().n + 1, key });
  };
  document.addEventListener("keydown", on);
  return () => document.removeEventListener("keydown", on);
}
