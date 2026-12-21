import { cell, derive, unwrapCommands } from "@pol/app-kit";
import { SHORT_NAME } from "@pol/contract/market";
import { holderOf, type KnownListing, OPENING_PAGE, SHIPPED_APPS } from "@pol/contract/routes";
import type { Cell } from "@pol/contract/source";
import type { T } from "@pol/locale/words";
import { bindCommands } from "@pol/ui/helpers";
import type { Context } from "cordis";
import { type AppAsked, addressOf, BASE, cameForApp, inWorkshop, KEY, sentForApp } from "./address.ts";
import { CityApps } from "./city-apps.tsx";
import { type OpeningFace, OpeningPage, type OpeningView } from "./opening.tsx";
import { type WorkshopFace, WorkshopPage } from "./page.tsx";
import type { KeyPress } from "./parts.tsx";
import type { Say } from "./words.tsx";

export const inject = ["slots", "locale", "layout", "model.workshop"];

const ignore = (call: Promise<unknown>): Promise<void> => call.then(() => undefined);

export function apply(ctx: Context): void {
  const model = ctx["model.workshop"];
  const { layout } = ctx;
  const say: Say = (domain) => ctx.locale.bind(domain) as T;
  const rawCmds = bindCommands(model.commands, "pol-workshop", {
    toast: (text, bad) => layout.toast?.(text, bad),
  });
  const cmds = unwrapCommands(rawCmds);
  const pending = new Map<string, Promise<void>>();
  const oncePer = (key: string, fn: () => Promise<void>): Promise<void> => {
    const existing = pending.get(key);
    if (existing) return existing;
    const task = fn().finally(() => {
      if (pending.get(key) === task) pending.delete(key);
    });
    pending.set(key, task);
    return task;
  };
  const userActs = {
    visit: (city: string) => ignore(cmds.visit({ city })),
    install: (app: string, filesOnly = false) =>
      oncePer(`install:${app}`, async () => {
        const result = await rawCmds.install({ app, filesOnly });
        if (filesOnly && result.ok) layout.toast?.(say("pol-workshop")("Downloaded"));
      }),
    uninstall: (app: string) => oncePer(`uninstall:${app}`, () => ignore(rawCmds.remove({ app }))),
    setEnabled: (app: string, on: boolean) =>
      oncePer(`toggle:${app}`, () => ignore(on ? rawCmds.enable({ app }) : rawCmds.disable({ app }))),
    update: (app: string) => oncePer(`update:${app}`, () => ignore(rawCmds.update({ app }))),
  };
  const cityActs = {
    setDefault: (app: string, on: boolean) => ignore(cmds.setDefault({ app, on })),
    setDesk: (app: string, on: boolean) => ignore(cmds.setDesk({ app, on })),
    setDown: (app: string, on: boolean) => ignore(cmds.setDown({ app, on })),
  };

  layout.page({
    key: KEY,
    exact: [BASE],
    navigation: {
      order: 10,
      add: () => ({ name: say("os")("Add Apps"), title: say("pol-shell")("Install apps from Workshop") }),
      terms: "workshop store apps",
      picture: { art: "stoa", ground: "kiln" },
    },
    prefixes: [`${BASE}/`],
    title: () => say("kiln")("Workshop"),
    wide: true,
  });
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
  const face = (): WorkshopFace => ({ hooks: { ...model.sources, at: layout.panelInfo, keys }, say, move, select, ...userActs });
  const openingState = cell<OpeningView>({ status: "opening" });
  const openingFace = (): OpeningFace => ({ hooks: { state: openingState }, say, back: () => layout.back(), install: userActs.install });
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
        inject: () => ({ hooks: { market: model.sources.market }, say, ...cityActs }),
      },
      CityApps,
    ),
  );

  ctx.effect(() => listKeys(() => layout.panelInfo.getSnapshot().activePanelId === KEY, keys), "workshop.keys");

  const has = (key: string): boolean => model.sources.device.getSnapshot().apps.some((a) => a.name === key || a.id === key);
  const appAsked = (address: string): AppAsked | undefined => {
    const lead = layout.lead(address);
    return lead.kind === "app" ? { name: lead.name, ...(lead.id === undefined ? {} : { id: lead.id }) } : undefined;
  };
  let seen = -1;
  let wanted: { readonly key: string; readonly move: number; readonly back?: string } | undefined;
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
    const sent = here && asked === undefined ? sentForApp(at.search, path, has) : undefined;
    wanted =
      asked !== undefined
        ? { key: asked.name === "" ? (asked.id ?? "") : asked.name, move: at.move }
        : sent !== undefined
          ? { key: sent.key, move: at.move, back: sent.back }
          : undefined;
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
        const at = layout.panelInfo.getSnapshot();
        if (wanted === undefined || !has(wanted.key) || at.move !== wanted.move) return;
        const { back } = wanted;
        wanted = undefined;
        if (back === undefined || at.from === back) layout.back();
        else layout.go(back);
      }),
    "workshop.came-for",
  );
}

const WIDE = "(min-width: 960px)";

function listKeys(here: () => boolean, keys: Cell<KeyPress>): () => void {
  if (typeof document === "undefined") return () => {};
  const on = (e: KeyboardEvent): void => {
    if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || !here()) return;
    if (typeof matchMedia === "function" && !matchMedia(WIDE).matches) return;
    const target = e.target instanceof HTMLElement ? e.target : undefined;
    const field = target !== undefined && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));
    const search = target?.dataset.wsSearch !== undefined;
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
