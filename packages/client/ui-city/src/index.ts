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
    "ui-city/named"(): void;
    "ui-identity/settled"(): void;
  }
}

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
    label: field.string("This city"),
    about: field.string(""),
    other: field.boolean(false),
    index: field.string(""),
  });
  static readonly about = {
    title: "Cities",
    summary: "Current city session scope, city switcher sheet, and status labels",
    version: VERSION,
  };

  readonly did: string;
  readonly model: CityModel;
  readonly city: Source<CityNow>;

  constructor(ctx: Context, config: UiCityConfig) {
    super(ctx, "uiCity");
    const city = config.city;
    this.did = city;
    const m: {
      shown: string;
      tagline: string | undefined;
      about: string;
      admit: "open" | "manual" | undefined;
      standing: Standing | undefined;
      offices: string | undefined;
    } = {
      shown: config.label === "本城" || config.label === "This city" ? "" : config.label,
      tagline: undefined,
      about: config.about.trim(),
      admit: undefined,
      standing: undefined,
      offices: undefined,
    };
    const places = (): PlacesService | undefined => ctx.get("places") as PlacesService | undefined;
    const cityNow = () => (ctx.get("city", false) as CityService | undefined)?.now();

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
    const handleNow = (): { readonly handle?: string } => {
      const target = cityNow()?.did ?? city;
      const h = target !== "" ? places()?.get(target)?.handle : undefined;
      return h !== undefined && h !== "" ? { handle: h } : {};
    };
    const keysHydrating = (): boolean => {
      if ((ctx.get("keys", false) as KeyService | undefined)?.did() !== undefined) return false;
      const raw: unknown = ctx.get("uiIdentity", false);
      if (typeof raw !== "object" || raw === null || !("hydrating" in raw) || typeof raw.hydrating !== "function") return false;
      return raw.hydrating() === true;
    };
    this.city = sourceOf(
      ctx,
      (): CityNow => {
        const now = cityNow();
        const loaded = !keysHydrating() && (now ? now.loaded : true);
        return now
          ? {
              did: now.did,
              name: m.shown,
              ...handleNow(),
              ...tagline(),
              loaded,
              resident: now.resident,
              roles: now.roles,
              ...(now.closed === undefined ? {} : { closed: now.closed }),
            }
          : { did: city, name: m.shown, ...handleNow(), ...tagline(), loaded, resident: false, roles: [] };
      },
      ["city/changed", "keys/loaded", "keys/unloaded", "ui-identity/settled", "ui-city/named", "places/changed"],
      undefined,
      ["city", "keys", "uiIdentity"],
    );
    ctx.slots.provideRoot({ hooks: { city: this.city } });

    const waitsHere = (): boolean => m.standing === "waiting" && cityNow()?.resident !== true;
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
      search: (q) => searchCities(config.index, q),
      pick: (found) => {
        let confirmedHandle: string | undefined;
        if (found.handle !== undefined && found.handle !== "") {
          try {
            if (new URL(found.origin).hostname.toLowerCase() === found.handle.toLowerCase()) {
              confirmedHandle = found.handle.toLowerCase();
            }
          } catch {}
        }
        places()?.add({
          did: found.did,
          host: found.origin,
          name: found.name,
          ...(found.about === undefined ? {} : { about: found.about }),
          ...(confirmedHandle === undefined ? {} : { handle: confirmedHandle }),
        });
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
      need: () => (ctx.get("registration") as { need(): void } | undefined)?.need(),
      apply: async (note) => {
        const passport = ctx.get("passport") as { ask(note?: string): Promise<Standing> } | undefined;
        if (!passport) return ctx.layout.go("/passport");
        m.standing = await passport.ask(note);
        await (ctx.get("city") as CityService | undefined)?.refresh().catch(() => undefined);
        model.again();
      },
    });
    this.model = model;
    ctx.effect(() => () => model.dispose(), "ui-city.model");
    for (const event of ["sync/status", "link/state", "places/changed", "city/changed", "keys/loaded", "locale/change"] as const) {
      ctx.on(event, () => model.again());
    }
    const syncForeignPrefix = (): void => {
      if (!config.other || city === "") return;
      const confirmed = places()?.get(city)?.handle;
      if (confirmed !== undefined && confirmed !== "") ctx.layout.setPrefix(`/${confirmed}`);
    };
    syncForeignPrefix();
    ctx.on("places/changed", syncForeignPrefix);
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
    ctx.use(client);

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
    let soon: ReturnType<typeof setTimeout> | undefined;
    const readStandingLater = (): void => {
      clearTimeout(soon);
      soon = setTimeout(() => void readStanding().catch((err: unknown) => ctx.logger("passport").debug(err)), 250);
    };
    ctx.effect(() => () => clearTimeout(soon), "ui-city.standing");
    ctx.on("keys/loaded", readStandingLater);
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
    const site = storage();
    const older = knownCities(site);
    for (const c of older) if (c.did !== city && !places()?.get(c.did)) places()?.add({ did: c.did, host: c.origin, name: c.name });
    if (older.length > 0) {
      try {
        site?.removeItem("pol.cities");
      } catch {}
    }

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
      if (textChanged) {
        places()?.note(city, { ...(m.shown ? { name: m.shown } : {}), ...(m.about ? { about: m.about } : {}) });
      }
      model.again();
      if (textChanged) ctx.emit("ui-city/named");
      if (config.other || !textChanged) return;
      try {
        site?.setItem(CITY_KEPT, JSON.stringify({ did: city, name: m.shown || undefined, about: m.about || undefined }));
      } catch {}
    };
    void confirm().catch((err: unknown) => ctx.logger("city").warn(err));
  }
}

export default UiCityService;
