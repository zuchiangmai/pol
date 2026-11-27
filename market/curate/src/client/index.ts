// 策展's interface plugin, as DeepSeek Harness writes one (its ui-slots
// README): a plain Cordis plugin that injects the slot registry and its
// object layer's service, the model the door provides for the app
// (packages/device views.ts show). It registers the app's page under its name
// in `main`, declaring the four places it leaves for other apps (model.ts
// CuratePlaces), and puts its line into the places 活动 and 大使馆 leave for
// it (events.curate, embassy.today); when the app unloads, the model goes,
// this plugin stops, and every registration with it.
//
// What touches the browser is here, in `apply`, not in a component (dsh's
// interface adapter; zumind 0160): the names of people, all at once (the page
// sorts and searches by them; dsh's keyed useName gives one), the minute,
// the clipboard and the city's public address. The page is given them as
// sources and functions, and draws.

import { cell, type Source } from "@pol/app-kit";
import { shortName } from "@pol/contract/names";
import type { NameService } from "@pol/names";
import { withSaid } from "@pol/ui/helpers";
import type { Context } from "cordis";
import { EventLinks, TodayRow } from "./fills.tsx";
import type { CurateActions, CurateDevice, CurateFace, FillFace, NameOf } from "./kit.ts";
import { CuratePage } from "./page.tsx";
import { curateStore } from "./store.ts";

export const inject = ["slots", "model.curate"];

const PLACES = {
  "curate.review": { kind: "list", scope: "root" },
  "curate.row": { kind: "list", scope: "root" },
  "curate.place": { kind: "list", scope: "root" },
  "curate.section": { kind: "list", scope: "root" },
} as const;

/** The minute: what is over changes as one passes. */
function minute(ctx: Context): Source<number> {
  const now = cell(Date.now());
  ctx.effect(() => {
    const timer = setInterval(() => now.set(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, "curate.minute");
  return now;
}

/** What people are called, as ctx.names knows them: a new function each time a name or handle becomes known. */
function namesOf(ctx: Context): Source<NameOf> {
  const lookup = (): NameOf => {
    const names = ctx.get("names", false) as NameService | undefined;
    const fn = (did: string): string => {
      if (did !== "" && !did.startsWith("did:")) return did;
      return names?.of(did) ?? shortName(did);
    };
    return Object.assign(fn, {
      handle: (did: string) => names?.handle(did),
      known: names?.known() ?? [],
    });
  };
  const names = cell<NameOf>(lookup());
  ctx.on("names/changed", () => names.set(lookup()));
  return names;
}

// ---------- the city's address: what is written in the links copied for others ----------

const SITE = "sibian:site";
const ORIGIN = /^https?:\/\/[^/?#\s]+$/;
/** The address the city's site goes by, as its door last told this device (V0.2's address.js); this page's own when it has not. */
function canonical(): string {
  try {
    const v = JSON.parse(localStorage.getItem(SITE) ?? "null") as { at?: unknown; canonical?: unknown; aliases?: unknown } | null;
    if (v && v.at === location.origin && typeof v.canonical === "string" && ORIGIN.test(v.canonical) && Array.isArray(v.aliases)) {
      return v.canonical;
    }
  } catch {
    // Not readable: this page's own address.
  }
  return location.origin;
}

const device: CurateDevice = {
  publicUrl: (path) => new URL(path, `${canonical()}/`).href,
  async copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      return false;
    }
  },
};

export function apply(ctx: Context): void {
  const model = ctx["model.curate"];
  // What an action throws is in source words (app-kit refusal); it reaches the page in the person's.
  const said = withSaid(model, "curate");
  const actions: CurateActions = {
    pass: said.pass,
    decline: said.decline,
    bin: said.bin,
    setHosts: said.setHosts,
    addPlace: said.addPlace,
    removePlace: said.removePlace,
    setAllowVisitors: said.setAllowVisitors,
  };
  const clock = minute(ctx);
  const face: CurateFace = { hooks: { curate: model.sources.curate, names: namesOf(ctx), clock }, ...actions, ...device };
  const store = curateStore();
  ctx.slots.inject("main", () =>
    ctx.slots.register({ name: "main", key: "curate", locale: "curate", children: PLACES, store, inject: () => face }, CuratePage),
  );

  // What 策展 puts into other apps' pages: a line on an event's page (活动's events.curate), and how many wait on
  // 大使馆's today (embassy.today). Each goes in once its page has declared the place, and goes when that page does.
  const fill: FillFace = { hooks: { curate: model.sources.curate, clock } };
  ctx.slots.inject("events.curate", () =>
    ctx.slots.register({ name: "events.curate", id: "curate", order: 10, locale: "curate", inject: () => fill }, EventLinks),
  );
  ctx.slots.inject("embassy.today", () =>
    ctx.slots.register({ name: "embassy.today", id: "curate", order: 10, locale: "curate", inject: () => fill }, TodayRow),
  );
}
