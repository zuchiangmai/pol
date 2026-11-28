// The row ui-city: the city this page shows, as dsh's ui-session gives the
// session a page is in (dsh-client-ui-session src/client/index.ts). It
// installs dsh's session scope with the city as the session, keyed by its
// DID: a session-scoped place is bound to this city (its `cityId`), and what
// a component keeps for a city (dsh's store) is kept apart by that key; with
// no city there is no binding. It puts `useCity` on the root. A page shows one
// city for its life (zumind 0157: another city is the page loaded again at
// its address), so the scope is bound once; to change cities while the page
// runs, this adapter would change its binding.
//
// pol's own beside it: the city's model (state.ts), which folds how the page
// stands with the city's host, how the person stands in the city, the other
// cities kept here, finding a city and asking to join into sources; its
// interface (client/: the city's sheet in shell.overlay, and the factories
// city.bar, city.line and city.button other pages draw); how the person
// stands in the city, read again as governance records arrive; the city's
// name and description as the city signed them; and the cities an older page
// or another city's site leave this device to keep. What touches the browser
// is here, in the row (dsh's interface adapter): the city index and other
// cities' sites (fetch), this site's storage, and loading the page again at
// another city's address.

import { localReady } from "@pol/app-kit";
import type { Source } from "@pol/app-kit/source";
import { field, fields } from "@pol/boot/config";
import { CITY_CARD_KEY, CITY_CARD_TYPE, readCityCardLocal, readCityLocal } from "@pol/contract/city";
import type { CityStanding } from "@pol/contract/places";
import type { ProjectionSource } from "@pol/contract/projection";
import type { CityService, KeyService, RecordClient, SyncService } from "@pol/device";
import type { PlacesService } from "@pol/places";
import { type CityNow, type SlotScopeAdapter, type StandardSourceBinding, sourceOf } from "@pol/ui";
import type {} from "@pol/ui-layout";
import { type Context, Service } from "cordis";
import { cameFrom, cityAtSite, knownCities, originOf, searchCities } from "./cities.ts";
import * as client from "./client/index.ts";
import type { CityModel } from "./model.ts";
import { renderArea } from "./scope.tsx";
import { type CityState, cityState } from "./state.ts";
import { type CityRolesView, cityRolesUnit } from "./unit.ts";
import { VERSION } from "./version.ts";

declare module "cordis" {
  interface Context {
    uiCity: UiCityService;
  }
  interface Events {
    /** What the city is called or says it is changed: its own signed card was read (useCity reads it again). */
    "ui-city/named"(): void;
  }
}

/** How the person stands in this city as the passport works it out (packages/app-passport `standing`). */
type Standing = "none" | "visitor" | "waiting" | "resident";

export interface UiCityConfig {
  /** The city the page shows, by its DID; empty for none. */
  readonly city: string;
  /** The page's own city: the one whose host serves the page. */
  readonly own: string;
  /** Where the shown city's host is. */
  readonly host: string;
  /** What the city is called as the page starts (its host's word, else as this device last saw it); 本城 when unknown. */
  readonly label: string;
  /** What the city says it is as the page starts; empty when it says nothing. */
  readonly about: string;
  /** The page shows another city than its own (at its prefix, zumind 0157). */
  readonly other: boolean;
  /** The city index that finds a city by its name (zumind 0153). */
  readonly index: string;
}

/** Where the page keeps its own city between starts (apps/web main.ts reads it as it starts). */
export const CITY_KEPT = "pol.city";

const storage = (): Storage | undefined => {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
};

export class UiCityService extends Service {
  static readonly inject = ["slots", "layout"];
  static readonly Config = fields<UiCityConfig>({
    city: field.string(""),
    own: field.string(""),
    host: field.string(""),
    label: field.string("本城"),
    about: field.string(""),
    other: field.boolean(false),
    index: field.string(""),
  });
  static readonly about = { title: "城", summary: "这一页的城：dsh 的会话作用域、城的面板和状态词", version: VERSION };

  /** The city the page shows; empty for none. */
  readonly did: string;
  /** The city's model: what its mark, the line under a page's bar and its sheet say, and what the sheet does. */
  readonly model: CityModel;
  /** The city as components read it (useCity). */
  readonly city: Source<CityNow>;

  constructor(ctx: Context, config: UiCityConfig) {
    super(ctx, "uiCity");
    const city = config.city;
    this.did = city;
    // What changes is kept in one object closed over by the service methods.
    const m: {
      shown: string;
      /** Undefined until the city's signed card is read here (CityNow's tagline). */
      tagline: string | undefined;
      about: string;
      admit: "open" | "manual" | undefined;
      standing: Standing | undefined;
      offices: string | undefined;
    } = {
      shown: config.label === "本城" ? "" : config.label,
      tagline: undefined,
      about: config.about.trim(),
      admit: undefined,
      standing: undefined,
      offices: undefined,
    };
    const places = (): PlacesService | undefined => ctx.get("places") as PlacesService | undefined;
    const cityNow = () => (ctx.get("city", false) as CityService | undefined)?.now();

    // dsh's session scope: the city this page shows, by its DID; no binding with none.
    const absent: StandardSourceBinding = { key: undefined, hooks: {}, keyedHooks: {}, props: { cityId: undefined } };
    const bound: StandardSourceBinding & { readonly ctx: Context } = { key: city, ctx, hooks: {}, keyedHooks: {}, props: { cityId: city } };
    const still = <T>(value: T): Source<T> => ({ getSnapshot: () => value, subscribe: () => () => {} });
    const current = still<StandardSourceBinding>(city === "" ? absent : bound);
    const none = still(absent);
    const adapter: SlotScopeAdapter = {
      current,
      bindingSource: (target) => (target !== undefined && target === city && city !== "" ? current : none),
      renderArea,
    };
    ctx.slots.installScope("session", adapter);

    const tagline = (): { readonly tagline?: string } => (m.tagline === undefined ? {} : { tagline: m.tagline });
    // useCity: the city as this device holds it, with the name the shell shows (and its tagline, once its card is read).
    this.city = sourceOf(ctx, (): CityNow => {
      const now = cityNow();
      return now
        ? {
            did: now.did,
            name: m.shown,
            ...tagline(),
            loaded: now.loaded,
            resident: now.resident,
            roles: now.roles,
            ...(now.closed === undefined ? {} : { closed: now.closed }),
          }
        : { did: city, name: m.shown, ...tagline(), loaded: true, resident: false, roles: [] };
    }, ["city/changed", "keys/loaded", "ui-city/named"]);
    ctx.slots.provideRoot({ hooks: { city: this.city } });

    /** The person has asked to join this city and is not admitted yet. */
    const waitsHere = (): boolean => m.standing === "waiting" && cityNow()?.resident !== true;
    /** Shows another city: its pages on this site; the page loads again there and lands in it, as V0.2 replayed its landing. */
    const showCity = (did: string): void => location.assign(places()?.addressOf(did, "/") ?? "/");
    const model: CityState = cityState({
      did: city,
      status: () =>
        (ctx.get("sync") as SyncService | undefined)?.status() ?? {
          link: "up",
          live: false,
          syncing: false,
          syncedAt: undefined,
          first: undefined,
          pending: 0,
          held: undefined,
          refused: [],
          cut: [],
        },
      view: () => cityNow(),
      places: () => places()?.list() ?? [],
      name: () => m.shown,
      waits: waitsHere,
      show: showCity,
      // A city by its site's address: the site says its DID (pol-city), the page keeps the city by it and shows it.
      add: async (address) => {
        const origin = originOf(address);
        if (origin === undefined) return false;
        if (origin === config.host) return true;
        const there = await cityAtSite(origin);
        if (!there) return false;
        if (there.did !== city) {
          places()?.add({ did: there.did, host: origin, name: there.name });
          showCity(there.did);
        }
        return true;
      },
      // A city by its name: the city index beside the directory finds it (zumind 0153).
      search: (q) => searchCities(config.index, q),
      pick: (found) => {
        places()?.add({ did: found.did, host: found.origin, name: found.name });
        showCity(found.did);
      },
      forget: (did) => void places()?.remove(did),
      admit: () => m.admit,
      ...(ctx.get("uiIdentity") !== undefined
        ? {
            signIn: () => {
              const identity = ctx.get("uiIdentity") as { login?(): void } | undefined;
              if (identity?.login) identity.login();
              else ctx.layout.go("/receive");
            },
          }
        : {}),
      // Whoever can ask the person for the recovery key (ui-identity) hears it from the kernel.
      need: () => (ctx.get("registration") as { need(): void } | undefined)?.need(),
      // The passport signs the join, as its own 申请加入 does (packages/app-passport `ask`); with no passport, it is opened.
      apply: async (note) => {
        const passport = ctx.get("passport") as { ask(note?: string): Promise<Standing> } | undefined;
        if (!passport) return ctx.layout.go("/passport");
        m.standing = await passport.ask(note);
        // The join is signed; the city is read again for the person's place in it, when it can.
        await (ctx.get("city") as CityService | undefined)?.refresh().catch(() => undefined);
        model.again();
      },
    });
    this.model = model;
    ctx.effect(() => () => model.dispose(), "ui-city.model");
    for (const event of ["sync/status", "link/state", "places/changed", "city/changed", "keys/loaded", "locale/change"] as const) {
      ctx.on(event, () => model.again());
    }
    // The way to the city's host on the page's root (<html data-link>, and data-held while the queue is held: the
    // directory lacks the person's identity), for the one part that only needs a style: @pol/ui-kit's Unsent, which
    // says 未发送 or 正在发送 on a record (client/city.css). The way is the one the city's mark says, held steady
    // (steady.ts), so a record does not flip between 未发送 and 正在发送 on a network that comes and goes. Each write
    // only when it changes something: sync/status comes many times a second.
    const linked = (): void => {
      if (typeof document === "undefined") return;
      const status = (ctx.get("sync") as SyncService | undefined)?.status();
      const root = document.documentElement.dataset;
      const link = model.sources.mark.getSnapshot().link;
      const held = status?.held ?? "";
      if (root.link !== link) root.link = link;
      if ((root.held ?? "") !== held) {
        if (held === "") delete root.held;
        else root.held = held;
      }
    };
    linked();
    ctx.on("sync/status", linked);
    ctx.effect(() => model.sources.mark.subscribe(linked), "ui-city.linked");
    // The city's sheet and the factories other pages draw (client/).
    ctx.plugin(client);

    // How the person stands here, read again when the person or the city's governance records change: the city's
    // mark, the desktop's city button and the sheet say it again when it changed (the desktop's tiles follow useCity).
    let rolesSrc: ProjectionSource<CityRolesView> | undefined;
    const readOffices = async (): Promise<string | undefined> => {
      const did = (ctx.get("keys") as KeyService | undefined)?.did();
      if (did === undefined) return undefined;
      if (rolesSrc) {
        const folded = await localReady(rolesSrc);
        return [...(folded.state.roles.get(did) ?? [])].sort().join(" ");
      }
      const kept = await (ctx.get("city", false) as CityService | undefined)?.town?.();
      const store = ctx.get("store") as RecordClient | undefined;
      const town = kept?.did === city ? kept : store && (await readCityLocal(store, city));
      return town && [...(town.state.roles.get(did) ?? [])].sort().join(" ");
    };
    const readStanding = async (): Promise<void> => {
      const passport = ctx.get("passport") as { standing(): Promise<Standing> } | undefined;
      const [now, held] = await Promise.all([passport?.standing(), readOffices()]);
      // The first reading is what the desktop was drawn by: its tiles read the city themselves.
      const moved = m.offices !== undefined && held !== m.offices;
      m.offices = held;
      const view = cityNow();
      if (view?.me !== undefined && view.loaded) {
        const kind: CityStanding = view.roles.includes("coordinator")
          ? "coordinator"
          : view.roles.includes("curator")
            ? "curator"
            : view.resident
              ? "resident"
              : now === "waiting"
                ? "waiting"
                : "visitor";
        places()?.note(city, { standing: kind });
      }
      if (now === m.standing && !moved) return;
      m.standing = now;
      model.again();
    };
    // Once the records that are arriving together have arrived: a city's chain comes in many governance records at a time.
    let soon: ReturnType<typeof setTimeout> | undefined;
    const readStandingLater = (): void => {
      clearTimeout(soon);
      soon = setTimeout(() => void readStanding().catch((err: unknown) => ctx.logger("passport").debug(err)), 250);
    };
    ctx.effect(() => () => clearTimeout(soon), "ui-city.standing");
    ctx.on("keys/loaded", readStandingLater);
    // A join, an admission or a departure signed here or arriving from the city.
    ctx.inject(["projections"], (c) => {
      const roles = c.projections.register(cityRolesUnit(city, 250));
      rolesSrc = roles;
      let ready = false;
      let lastCardCid = roles.getSnapshot().cardCid;
      c.effect(() => {
        const unsub = roles.subscribe(() => {
          const nextCardCid = roles.getSnapshot().cardCid;
          if (nextCardCid !== lastCardCid) {
            lastCardCid = nextCardCid;
            void confirm().catch((err: unknown) => ctx.logger("city").warn(err));
          }
          if (!ready) {
            ready = true;
            return;
          }
          readStandingLater();
        });
        return () => {
          unsub();
          if (rolesSrc === roles) rolesSrc = undefined;
        };
      }, "ui-city.roles");
    });

    // Arriving from another city's site (its sheet's switch says which): that city is listed here too, and the address
    // loses the word.
    if (typeof location !== "undefined") {
      const from = cameFrom(location.search);
      if (from !== undefined && from !== location.origin) {
        const url = new URL(location.href);
        url.searchParams.delete("from");
        ctx.layout.go(url.pathname + url.search + url.hash, { replace: true });
        void cityAtSite(from).then((there) => {
          if (there && there.did !== city) places()?.add({ did: there.did, host: from, name: there.name });
        });
      }
    }
    // The cities an older page kept by their sites (cities.ts, pol.cities) are kept by their DIDs from now on.
    const site = storage();
    const older = knownCities(site);
    for (const c of older) if (c.did !== city && !places()?.get(c.did)) places()?.add({ did: c.did, host: c.origin, name: c.name });
    if (older.length > 0) {
      try {
        site?.removeItem("pol.cities");
      } catch {
        // kept: carried again next time, which changes nothing
      }
    }

    // The city's name and description as the city signed them (pol/city), checked on this device. Where they are
    // not what the host said, the signed ones are what the shell shows from now on, and what this device keeps.
    let wantedCard = false;
    const confirm = async (): Promise<void> => {
      const store = ctx.get("store") as RecordClient | undefined;
      if (!store || city === "") return;
      const card = await readCityCardLocal(store, city);
      if (!wantedCard && typeof store.want === "function") {
        wantedCard = true;
        void store.want({ by: city, to: city, type: CITY_CARD_TYPE, key: CITY_CARD_KEY }).catch(() => undefined);
      }
      const signed = card?.name !== undefined && card.name !== "" ? card.name : undefined;
      const said = card ? (card.about?.trim() ?? "") : undefined;
      const line = card ? (card.tagline?.trim() ?? "") : undefined;
      const admit: "open" | "manual" = card?.admit === "open" ? "open" : "manual";
      const name = signed ?? m.shown;
      const about = said ?? m.about;
      const taglineNow = line ?? m.tagline;
      const changed = name !== m.shown || about !== m.about || taglineNow !== m.tagline || admit !== m.admit;
      if (!changed) return;
      const textChanged = name !== m.shown || about !== m.about || taglineNow !== m.tagline;
      m.shown = name;
      m.about = about;
      m.tagline = taglineNow;
      m.admit = admit;
      // The page's cities keep what each one is called (zumind 0157); the page's own city is also kept for the next start.
      if (textChanged) {
        places()?.note(city, { ...(m.shown ? { name: m.shown } : {}), ...(m.about ? { about: m.about } : {}) });
      }
      model.again();
      if (textChanged) ctx.emit("ui-city/named");
      if (config.other || !textChanged) return;
      try {
        site?.setItem(CITY_KEPT, JSON.stringify({ did: city, name: m.shown || undefined, about: m.about || undefined }));
      } catch {
        // no storage: read again next time
      }
    };
    void confirm().catch((err: unknown) => ctx.logger("city").warn(err));
  }
}

export default UiCityService;
