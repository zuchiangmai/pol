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
// pol's own, carried as it was out of apps/web main.ts (P1b) until P2
// rewrites it as components: how the page stands with the city's host and the
// city's sheet (status.ts, cities.ts), which this row puts in shell.overlay
// through the shell's transitional component (@pol/ui/dom-page); the shell's
// bar with the city's mark (chrome.ts); how the person stands in the city;
// the city's name and description as the city signed them; and the cities an
// older page or another city's site leave this device to keep.

import { cell, type Source } from "@pol/app-kit/source";
import { field, fields } from "@pol/boot/config";
import {
  type CityService,
  type CityStanding,
  type KeyService,
  type PlacesService,
  type RecordClient,
  readCity,
  readCityName,
} from "@pol/device";
import { type CityNow, type SlotScopeAdapter, type StandardSourceBinding, sourceOf } from "@pol/ui";
import { domPage } from "@pol/ui/dom-page";
import { domain } from "@pol/ui/words";
import type {} from "@pol/ui-layout";
import { backTitle } from "@pol/ui-layout/back";
import type { ArtName } from "@pol/ui-theme/art";
import { ROLE_TYPE } from "@pol/zu";
import { type Context, Service } from "cordis";
import { appDotOf, type BarEnv, barOf, type Child, dotOf, type Marked, pageOf, sigilOf } from "./chrome.ts";
import { cameFrom, cityAtSite, knownCities, originOf, readCityAbout, searchCities } from "./cities.ts";
import { renderArea } from "./scope.tsx";
import { type CityStatus, mountCityStatus } from "./status.ts";
import { VERSION } from "./version.ts";

declare module "cordis" {
  interface Context {
    uiCity: UiCityService;
  }
  interface Events {
    /** How the person stands in the city changed: an office came or went, a join was signed or let in. */
    "ui-city/standing"(): void;
    /** What the city is called or says it is changed: its own signed card was read. */
    "ui-city/named"(): void;
  }
}

const tShell = domain("pol-shell");
const tOs = domain("os");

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

/** How the person stands in a city, in V0.2's words for its switcher. */
const standingWord = (s: CityStanding | undefined): string | undefined =>
  s === "coordinator"
    ? tOs("协调者")
    : s === "curator"
      ? tOs("策展人")
      : s === "resident"
        ? tOs("居民")
        : s === "waiting"
          ? tOs("待准入")
          : s === "visitor"
            ? tOs("参观")
            : undefined;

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
  /** How the page stands with the city's host: the word beside the city's mark, the line under a page's bar, the sheet. */
  readonly status: CityStatus;
  /** The city as components read it (useCity). */
  readonly city: Source<CityNow>;

  // What changes is kept in one object: a service reached through another plugin's ctx is an object derived from
  // this one, and a field set there would not be set here.
  private readonly m: {
    /** The name the shell shows: the host's word at first, the city's signed name once it is checked; empty while the city has none. */
    shown: string;
    /** What the city says it is: the host's word at first, the signed card once it is read; empty when it says nothing. */
    about: string;
    /** How the person stands here as the passport last worked it out: whether a join of theirs waits for a coordinator. */
    standing: Standing | undefined;
    /** The offices the person holds here, as last read; undefined until first read. */
    offices: string | undefined;
  };

  constructor(ctx: Context, config: UiCityConfig) {
    super(ctx, "uiCity");
    const city = config.city;
    this.did = city;
    const m: UiCityService["m"] = {
      shown: config.label === "本城" ? "" : config.label,
      about: config.about.trim(),
      standing: undefined,
      offices: undefined,
    };
    this.m = m;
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

    // useCity: the city as this device holds it, with the name the shell shows.
    this.city = sourceOf(ctx, (): CityNow => {
      const now = cityNow();
      return now
        ? { did: now.did, name: m.shown, loaded: now.loaded, resident: now.resident, roles: now.roles }
        : { did: city, name: m.shown, loaded: true, resident: false, roles: [] };
    }, ["city/changed", "keys/loaded", "ui-city/named"]);
    ctx.slots.provideRoot({ hooks: { city: this.city } });

    /** The person has asked to join this city and is not admitted yet. */
    const waitsHere = (): boolean => m.standing === "waiting" && cityNow()?.resident !== true;
    /** Shows another city: its pages on this site; the page loads again there and lands in it, as V0.2 replayed its landing. */
    const showCity = (did: string): void => location.assign(places()?.addressOf(did, "/") ?? "/");
    this.status = mountCityStatus(
      ctx,
      { name: () => this.label(), sigil: (size) => sigilOf(city, size), about: () => m.about },
      {
        here: () => city,
        // How the person stands here, in V0.2's words for its switcher; nothing with no identity on this device.
        role: () => {
          const view = cityNow();
          if (!view?.me) return undefined;
          if (view.roles.includes("coordinator")) return tOs("协调者");
          if (view.roles.includes("curator")) return tOs("策展人");
          if (view.resident) return tOs("居民");
          return waitsHere() ? tOs("待准入") : tOs("参观");
        },
        visiting: () => {
          const view = cityNow();
          return view?.me !== undefined && view.loaded && !view.resident;
        },
        waiting: waitsHere,
        known: () =>
          (places()?.list() ?? [])
            .filter((p) => !p.shown)
            .map((p) => {
              const role = standingWord(p.standing);
              return {
                did: p.did,
                name: p.name || p.handle || `…${p.did.slice(-6)}`,
                ...(role === undefined ? {} : { role }),
                fresh: p.fresh,
                member: p.own || (p.standing !== undefined && p.standing !== "visitor"),
              };
            }),
        fresh: () =>
          places()
            ?.list()
            .some((p) => p.fresh) ?? false,
        sigil: (did, size) => sigilOf(did, size),
        go: showCity,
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
          if (found.did === city) return;
          places()?.add({ did: found.did, host: found.origin, name: found.name });
          showCity(found.did);
        },
        forget: (did) => void places()?.remove(did),
        // The passport signs the join, as its own 申请加入 does (packages/app-passport `ask`); with no passport, it is opened.
        apply: async () => {
          const passport = ctx.get("passport") as { ask(): Promise<Standing> } | undefined;
          if (!passport) return ctx.layout.go("/passport");
          m.standing = await passport.ask();
          // The join is signed; the desktop's top reads the city again for the person's place in it, when it can.
          await (ctx.get("city") as CityService | undefined)?.refresh().catch(() => undefined);
          ctx.emit("ui-city/standing");
        },
      },
      // The city's sheet lies over every page (shell.overlay), drawn by hand as it was.
      (sheet) =>
        void domPage(ctx, { slot: "shell.overlay", key: "ui-city.sheet", order: 10, words: false, draw: (page) => page.show(sheet) }),
    );

    // How the person stands here, read again when the person or the city's governance records change: the sheet and
    // the desktop's top say it again when it changed, and the desktop is drawn again when an office came or went, so
    // the tiles for it come and go while it is open (ui-desk listens to ui-city/standing).
    const readOffices = async (): Promise<string | undefined> => {
      const did = (ctx.get("keys") as KeyService | undefined)?.did();
      const store = ctx.get("store") as RecordClient | undefined;
      if (did === undefined || !store) return undefined;
      const town = await readCity(store, city);
      return [...(town.state.roles.get(did) ?? [])].sort().join(" ");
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
      this.status.refresh();
      ctx.emit("ui-city/standing");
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
    ctx.on("store/changed", (header) => {
      if (header.to === city && header.type === ROLE_TYPE) readStandingLater();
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
    const confirm = async (): Promise<void> => {
      const store = ctx.get("store") as RecordClient | undefined;
      if (!store || city === "") return;
      const [signed, said] = await Promise.all([readCityName(store, city), readCityAbout(store, city)]);
      const name = signed ?? m.shown;
      const about = said ?? m.about;
      if (name === m.shown && about === m.about) return;
      m.shown = name;
      m.about = about;
      // The page's cities keep what each one is called (zumind 0157); the page's own city is also kept for the next start.
      places()?.note(city, { ...(m.shown ? { name: m.shown } : {}), ...(m.about ? { about: m.about } : {}) });
      if (config.other) return;
      try {
        site?.setItem(CITY_KEPT, JSON.stringify({ did: city, name: m.shown || undefined, about: m.about || undefined }));
      } catch {
        // no storage: read again next time
      }
      this.status.refresh();
      ctx.emit("ui-city/named");
    };
    void confirm().catch((err: unknown) => ctx.logger("city").warn(err));
  }

  /** The city's name as the shell says it, in the person's words when the city has no name. */
  label(): string {
    return this.m.shown || tShell("本城");
  }

  /** The city's name as the shell shows it: empty while the city has none. */
  shown(): string {
    return this.m.shown;
  }

  /** What the city says it is; empty when it says nothing. */
  about(): string {
    return this.m.about;
  }

  /** The person has asked to join this city and is not admitted yet. */
  waits(): boolean {
    return this.m.standing === "waiting" && (this.ctx.get("city", false) as CityService | undefined)?.now().resident !== true;
  }

  /** V0.2's bar at the top of a page (chrome.ts barOf), with this city's mark at its end. */
  bar(title: string, dot: HTMLElement, named = true): HTMLElement {
    return barOf(this.env(), title, dot, named);
  }

  /** A page the desktop opens, under V0.2's bar, the city's line at the top of its body (chrome.ts pageOf). */
  page(title: string, art: ArtName, ...children: Child[]): HTMLElement {
    return pageOf(this.env(), title, art, ...children);
  }

  /** The small square with a picture in a page's bar. */
  dot(art: ArtName, ground = ""): HTMLElement {
    return dotOf(art, ground);
  }

  /** The bar's picture for an app's page: the app's own mark, as on its tile. */
  appDot(app: Marked | undefined): HTMLElement {
    return appDotOf(app);
  }

  private env(): BarEnv {
    const layout = this.ctx.layout;
    return {
      backTitle: () => backTitle(layout.panelInfo.getSnapshot()),
      back: () => layout.back(),
      cityName: () => this.label(),
      citySigil: (size) => sigilOf(this.did, size),
      status: this.status,
    };
  }
}

export default UiCityService;
