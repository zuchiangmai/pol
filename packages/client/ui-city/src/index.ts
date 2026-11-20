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
//
// For the shell's pages still drawn by hand until P2 rewrites them (ui-desk,
// ui-identity, ui-notes), the service keeps `page`, `status`, `label`,
// `shown`, `about` and `waits` (chrome.ts), and says `ui-city/standing` and
// `ui-city/named`; they go with chrome.ts once those pages are React.

import type { Source } from "@pol/app-kit/source";
import { field, fields } from "@pol/boot/config";
import {
  type CityService,
  type CityStanding,
  type KeyService,
  type PlacesService,
  type RecordClient,
  readCity,
  readCityName,
  type SyncService,
} from "@pol/device";
import { type CityNow, type SlotScopeAdapter, type StandardSourceBinding, sourceOf } from "@pol/ui";
import { domain } from "@pol/ui/words";
import type {} from "@pol/ui-layout";
import { backTitle } from "@pol/ui-layout/back";
import type { ArtName } from "@pol/ui-theme/art";
import { ROLE_TYPE } from "@pol/zu";
import { type Context, Service } from "cordis";
import { type Child, type CityStatus, pageOf, sigilOf, statusOf } from "./chrome.ts";
import { cameFrom, cityAtSite, knownCities, originOf, readCityAbout, searchCities } from "./cities.ts";
import * as client from "./client/index.ts";
import type { CityModel } from "./model.ts";
import { renderArea } from "./scope.tsx";
import { type CityState, cityState } from "./state.ts";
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
  /** For the pages drawn by hand (chrome.ts): the word and the line as nodes, and the sheet. Goes with chrome.ts. */
  readonly status: CityStatus;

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
      about: () => m.about,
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
      // Whoever can ask the person for the recovery key (ui-identity) hears it from the kernel.
      need: () => (ctx.get("registration") as { need(): void } | undefined)?.need(),
      // The passport signs the join, as its own 申请加入 does (packages/app-passport `ask`); with no passport, it is opened.
      apply: async () => {
        const passport = ctx.get("passport") as { ask(): Promise<Standing> } | undefined;
        if (!passport) return ctx.layout.go("/passport");
        m.standing = await passport.ask();
        // The join is signed; the desktop's top reads the city again for the person's place in it, when it can.
        await (ctx.get("city") as CityService | undefined)?.refresh().catch(() => undefined);
        ctx.emit("ui-city/standing");
      },
    });
    this.model = model;
    ctx.effect(() => () => model.dispose(), "ui-city.model");
    for (const event of ["sync/status", "link/state", "places/changed", "city/changed", "keys/loaded", "locale/change"] as const) {
      ctx.on(event, () => model.again());
    }
    this.status = statusOf(model.sources.mark, model.open, model.need, () => tOs("有新消息"));
    // The way to the city's host on the page's root (<html data-link>, and data-held while the queue is held: the
    // directory lacks the person's identity), for what only needs a style and is not rewritten yet: @pol/ui-kit's
    // Unsent (未发送 or 正在发送) and the buttons still marked `net` (app-kit's data trees, ui-identity), which say
    // 要联网 while the city cannot be reached (apps/web city.css). The React parts read useLink. This goes once those
    // read useLink too. Each write only when it changes something: sync/status comes many times a second.
    const linked = (): void => {
      if (typeof document === "undefined") return;
      const status = (ctx.get("sync") as SyncService | undefined)?.status();
      const root = document.documentElement.dataset;
      const link = status?.link ?? "up";
      const held = status?.held ?? "";
      if (root.link !== link) root.link = link;
      if ((root.held ?? "") !== held) {
        if (held === "") delete root.held;
        else root.held = held;
      }
    };
    linked();
    ctx.on("sync/status", linked);
    ctx.on("link/state", linked);
    // The city's sheet and the factories other pages draw (client/).
    ctx.plugin(client);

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
      model.again();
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
      model.again();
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

  /** For the pages drawn by hand: a page the desktop opens, under V0.2's bar, the city's line at the top of its body (chrome.ts). */
  page(title: string, art: ArtName, ...children: Child[]): HTMLElement {
    const layout = this.ctx.layout;
    return pageOf(
      {
        backTitle: () => backTitle(layout.panelInfo.getSnapshot()),
        back: () => layout.back(),
        cityName: () => this.label(),
        citySigil: (size) => sigilOf(this.did, size),
        status: this.status,
      },
      title,
      art,
      ...children,
    );
  }
}

export default UiCityService;
