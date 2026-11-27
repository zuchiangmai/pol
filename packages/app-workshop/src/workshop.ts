// 工坊's model: the workshop of the city shown, read from the records on this
// device into one source (model.ts Market), what this device has into
// another (Device), the cities the switcher offers into a third (Cities),
// and the things a person does here.
//
// A reading reads this device alone: the city's app/* records (a
// projection), its chain (readCity) and the names on publishers' cards
// (readSite). It runs when the device is up a moment (followAfterMs), when the
// page is opened and the last reading is a while old (open), when another
// city is picked (visit), and a moment after the last of the city's app/*,
// city/* or site/* records changed here. Only the first three may fetch the
// catalogue of the apps that came with pol from the page (catalog.ts), and
// only until it has been had: a change of records reads nothing but this
// device, and bringing it in line with the host is the sync service's work.
//
// After each reading of the home city the apps installed here follow their
// listings (0108), what the city takes down stops on this device, and the
// city's defaults are installed (ctx.apps; all of it on this device). One
// reading at a time; a change that comes meanwhile is read once more after it.

import { cell, localReady, readSite } from "@pol/app-kit";
import { type City, readCity } from "@pol/contract/city";
import { DEFAULT_TYPE, DESK_TYPE, type Listing, marketOf, TAKEDOWN_TYPE } from "@pol/contract/market";
import type { ProjectionSource } from "@pol/contract/projection";
import type { HeldRecord } from "@pol/contract/records";
import { cityState, hasRole } from "@pol/zu";
import type { Context } from "cordis";
import { optionalOf, readShipped, type Shipped } from "./catalog.ts";
import { type Cities, type Device, type LinkOpen, type Market, POL, type Standing, type WorkshopModel } from "./model.ts";
import { workshopListingsUnit, workshopWatchUnit } from "./unit.ts";

export interface WorkshopConfig {
  readonly city: string;
  readonly label: string;
  readonly catalog: string;
  readonly followAfterMs: number;
}

/** How long a reading stays fresh: opening the page within it reads nothing. */
const FRESH_MS = 10_000;
/** How long after the last change of records the city is read again. */
const SETTLE_MS = 150;

const EMPTY: Market = {
  city: "",
  read: false,
  loading: false,
  error: undefined,
  unreachable: false,
  listings: [],
  defaults: new Set(),
  desk: new Set(),
  takenDown: new Set(),
  down: [],
  optional: new Map(),
  standing: undefined,
  coordinator: false,
  names: new Map(),
};

const message = (err: unknown): string => (err instanceof Error ? err.message : String(err));

const sameList = (a: readonly Listing[], b: readonly Listing[]): boolean =>
  a.length === b.length && a.every((l, i) => l.cid === b[i]?.cid && l.desk === b[i]?.desk);
const sameSet = (a: ReadonlySet<string>, b: ReadonlySet<string>): boolean => a.size === b.size && [...a].every((x) => b.has(x));
const sameMap = <V>(a: ReadonlyMap<string, V>, b: ReadonlyMap<string, V>, eq: (x: V, y: V) => boolean): boolean =>
  a.size === b.size && [...a].every(([k, v]) => b.has(k) && eq(v, b.get(k) as V));
const sameStrings = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((x, i) => x === b[i]);
const sameStanding = (a: Standing | undefined, b: Standing | undefined): boolean =>
  a === b || (a !== undefined && b !== undefined && a.resident === b.resident && sameSet(a.roles, b.roles));

/** `next`, with each part that reads the same as in `was` kept as `was` had it; `was` itself when nothing changed. */
export function keptMarket(was: Market, next: Market): Market {
  const market: Market = {
    city: next.city,
    read: next.read,
    loading: next.loading,
    error: next.error,
    unreachable: next.unreachable,
    listings: sameList(was.listings, next.listings) ? was.listings : next.listings,
    defaults: sameSet(was.defaults, next.defaults) ? was.defaults : next.defaults,
    desk: sameSet(was.desk, next.desk) ? was.desk : next.desk,
    takenDown: sameSet(was.takenDown, next.takenDown) ? was.takenDown : next.takenDown,
    down: sameList(was.down, next.down) ? was.down : next.down,
    optional: sameMap(was.optional, next.optional, sameStrings) ? was.optional : next.optional,
    standing: sameStanding(was.standing, next.standing) ? was.standing : next.standing,
    coordinator: next.coordinator,
    names: sameMap(was.names, next.names, (x, y) => x === y) ? was.names : next.names,
  };
  return (Object.keys(market) as (keyof Market)[]).every((k) => market[k] === was[k]) ? was : market;
}

/** What an installed app's status says, but its code: two readings that say the same are the same. */
const said = (value: unknown): string => JSON.stringify(value, (key, v) => (key === "code" ? undefined : v));

export function workshopOf(ctx: Context, config: WorkshopConfig): WorkshopModel {
  const home = config.city;
  // A reading or a signature may finish after the plugin is unloaded: then nothing is set.
  let live = true;
  ctx.effect(
    () => () => {
      live = false;
    },
    "workshop live",
  );
  const cities = cell<Cities>({ home, label: config.label, shown: home, known: home ? [home] : [] });
  const market = cell<Market>(EMPTY);
  const deviceNow = (): Device => ({
    apps: ctx.apps.list(),
    shipped: ctx.apps.shipped(),
    services: new Set(
      ctx.services
        .list()
        .filter((x) => x.active !== undefined)
        .map((x) => x.name),
    ),
  });
  const device = cell<Device>(deviceNow());
  /** Reads what this device has again; the same object when nothing changed. */
  const looked = (): void => {
    if (!live) return;
    const was = device.getSnapshot();
    const now = deviceNow();
    const next: Device = {
      apps: said(was.apps) === said(now.apps) ? was.apps : now.apps,
      shipped: said(was.shipped) === said(now.shipped) ? was.shipped : now.shipped,
      services: sameSet(was.services, now.services) ? was.services : now.services,
    };
    if (next.apps !== was.apps || next.shipped !== was.shipped || next.services !== was.services) device.set(next);
  };

  const put = (next: Market): void => {
    if (live) market.set(keptMarket(market.getSnapshot(), next));
  };
  const say = (error: string | undefined): void => put({ ...market.getSnapshot(), error });

  const me = (): string | undefined => ctx.get("keys")?.did();
  const listingsByCity = new Map<string, ProjectionSource<readonly HeldRecord[]>>();
  ctx.effect(
    () => () => {
      for (const src of listingsByCity.values()) src.dispose();
      listingsByCity.clear();
    },
    "workshop listings",
  );
  /** The city services an app can do without, by listing CID: read once from its code. */
  const optionals = new Map<string, readonly string[]>();
  /** The apps that came with pol, once the page's catalogue has been read; undefined until then, or when reading it failed. */
  let shipped: Shipped | undefined;
  let loadingShipped: Promise<Shipped | undefined> | undefined;
  /** Fetching the catalogue failed the last time it was tried. */
  let unreachable = false;
  let town: City | undefined;
  /** When a reading that may fetch the catalogue last finished: opening the page within FRESH_MS of it reads nothing. */
  let openedAt = 0;
  let reading = false;
  let again: { catalogue: boolean } | undefined;

  const ensureShipped = (): Promise<Shipped | undefined> => {
    if (shipped !== undefined) return Promise.resolve(shipped);
    loadingShipped ??= readShipped(config.catalog)
      .then((res) => {
        shipped = res;
        unreachable = false;
        if (res.optional) {
          for (const [cid, opt] of res.optional) optionals.set(cid, opt);
        }
        return res;
      })
      .catch(() => {
        unreachable = true;
        return undefined;
      })
      .finally(() => {
        loadingShipped = undefined;
      });
    return loadingShipped;
  };

  const standingOf = (): Standing | undefined => {
    const did = me();
    const state = town?.state;
    return did === undefined || state === undefined
      ? undefined
      : { resident: state.residents.has(did), roles: state.roles.get(did) ?? new Set<string>() };
  };
  const isCoordinator = (): boolean => {
    const did = me();
    return did !== undefined && town !== undefined && hasRole(town.state, did, "coordinator");
  };

  /** The names on the cards of those who published these listings, read from this device. */
  async function namesOf(city: string, listings: readonly Listing[]): Promise<ReadonlyMap<string, string>> {
    const publishers = [...new Set(listings.map((l) => l.publisher).filter((p) => p !== POL))];
    const got = await Promise.all(
      publishers.map(async (did) => {
        try {
          const site = await readSite(ctx.store, city, did);
          return [did, site.card?.body.name.trim() ?? ""] as const;
        } catch {
          return [did, ""] as const;
        }
      }),
    );
    return new Map(got.filter(([, name]) => name !== ""));
  }

  /**
   * A city's chain and state. The city's own service on this page works it out once for every plugin that asks
   * (ctx.city for the home city, ctx.places' for another one it keeps); without one, or with one that keeps no
   * chain (a stand-in has no `town`), it is read here.
   */
  async function townOf(city: string): Promise<City> {
    const keeper = ctx.get("places")?.cityOf(city) ?? (city === home ? ctx.get("city") : undefined);
    const kept = await keeper?.town?.();
    return kept?.did === city ? kept : await readCity(ctx.store, city);
  }

  async function readOnce(catalogue: boolean): Promise<void> {
    const city = cities.getSnapshot().shown;
    if (!city) return;
    put({ ...market.getSnapshot(), loading: true, error: undefined });
    try {
      let listingsSrc = listingsByCity.get(city);
      if (!listingsSrc) {
        listingsSrc = ctx.projections.register(workshopListingsUnit(city));
        listingsByCity.set(city, listingsSrc);
      }
      const needCatalogue = city === home && shipped === undefined && catalogue;
      const [records, read] = await Promise.all([
        listingsSrc.settled(),
        townOf(city),
        needCatalogue ? ensureShipped() : Promise.resolve(undefined),
      ]);
      if (city !== cities.getSnapshot().shown) return;
      watchShown(city);
      town = read;
      const held = marketOf(city, records, read.state);
      // What pol no longer ships goes from this device: there is nothing here to draw it with. No choice of the
      // person's, so nothing of it goes to their other devices (ctx.apps.retire).
      if (city === home && shipped?.catalogued) ctx.apps.retire(shipped.catalogued);
      const ours = city === home ? (shipped?.listings ?? []) : [];
      const own = ours.filter((l) => !held.takenDown.has(l.id));
      // V0.2's default apps come with pol as defaults in every city, until the city says one is not (app/default
      // `ok: false`). Nothing is signed for them, as V0.2 signed nothing.
      const builtIn = own.filter((l) => shipped?.defaults.has(l.id) && !held.notDefault.has(l.id)).map((l) => l.id);
      const deskOf = (l: Listing): boolean => (held.deskShown.has(l.id) ? true : held.deskHidden.has(l.id) ? false : l.desk !== false);
      const withDesk = (l: Listing): Listing => {
        const on = deskOf(l);
        return l.desk === on ? l : { ...l, desk: on };
      };
      const listings = [...own, ...held.listings].map(withDesk);
      const down = [...ours.filter((l) => held.takenDown.has(l.id)), ...held.down].map(withDesk);
      const defaults = new Set([...held.defaults, ...builtIn]);
      const desk = new Set([...listings, ...down].filter((l) => l.desk).map((l) => l.id));
      for (const l of listings) if (l.services.length > 0 && !optionals.has(l.cid)) optionals.set(l.cid, optionalOf(l.code));
      put({
        city,
        read: true,
        loading: true,
        error: undefined,
        unreachable: city === home && unreachable,
        listings,
        defaults,
        desk,
        takenDown: held.takenDown,
        down,
        optional: new Map(listings.filter((l) => optionals.has(l.cid)).map((l) => [l.cid, optionals.get(l.cid) ?? []])),
        standing: standingOf(),
        coordinator: isCoordinator(),
        names: await namesOf(city, listings),
      });
      await ctx.apps.follow(listings);
      // The design's rule: what the city takes down stops on every device that has it, and says why.
      if (city === home) {
        for (const app of ctx.apps.list()) {
          if (app.city === home && app.enabled && held.takenDown.has(app.id)) await ctx.apps.setEnabled(app.id, false, false);
        }
        await ctx.apps.applyDefaults(home, listings, defaults);
      }
    } catch (err) {
      put({ ...market.getSnapshot(), read: true, error: message(err) });
    } finally {
      if (catalogue) openedAt = Date.now();
      put({ ...market.getSnapshot(), loading: false });
      looked();
    }
  }

  /** Reads the city shown; with `catalogue`, the catalogue too while it has not been had. */
  async function read(catalogue: boolean): Promise<void> {
    if (reading) {
      again = { catalogue: catalogue || (again?.catalogue ?? false) };
      return;
    }
    reading = true;
    try {
      await readOnce(catalogue);
    } finally {
      reading = false;
    }
    const next = again;
    again = undefined;
    if (next && live) await read(next.catalogue);
  }
  const reread = (): void => void read(false);

  // A city's app/*, city/* and site/* records that change on this device (出品 wrote one, one arrived from the
  // city's host, a resident named themselves) are read a moment after the last of them.
  // Only once the workshop has been read (its page opened, or the device following from the start): a device that
  // opens no page of it does not register a projection or read the market by itself.
  let watchedCity = "";
  let watchUnit: ProjectionSource<number> | undefined;
  let unsubWatch: (() => void) | undefined;
  const stopWatch = (): void => {
    unsubWatch?.();
    unsubWatch = undefined;
    watchUnit?.dispose();
    watchUnit = undefined;
    watchedCity = "";
  };
  const watchShown = (city: string): void => {
    if (!live || watchedCity === city) return;
    stopWatch();
    watchedCity = city;
    let ready = false;
    watchUnit = ctx.projections.register(workshopWatchUnit(city, SETTLE_MS));
    unsubWatch = watchUnit.subscribe(() => {
      if (!ready) {
        ready = true;
        return;
      }
      if (!market.getSnapshot().read || city !== cities.getSnapshot().shown) return;
      reread();
    });
  };
  ctx.effect(() => () => stopWatch(), "workshop follow");
  // The upgrade handed over what the person had in V0.2 (ctx.apps.carry): the listings are read again now, so those apps are installed.
  ctx.on("apps/carried", () => void read(true));
  // Another person on this device: what they are in the city is read again.
  ctx.on("keys/loaded", () => {
    if (market.getSnapshot().read) reread();
  });
  // What this device has changes with the apps installed and with the city services provided.
  ctx.on("apps/changed", looked);
  ctx.on("apps/chosen", looked);
  ctx.on("internal/service", looked);

  /** Installs shipped + locally-held city defaults immediately without blocking on host `zu-recs` round-trips. */
  async function seedLocalDefaults(): Promise<void> {
    if (!live || !home || ctx.apps.list().some((a) => a.byDefault === true)) return;
    let listingsSrc = listingsByCity.get(home);
    if (!listingsSrc) {
      listingsSrc = ctx.projections.register(workshopListingsUnit(home));
      listingsByCity.set(home, listingsSrc);
    }
    const [, cat] = await Promise.all([localReady(listingsSrc), ensureShipped()]);
    if (!live || !cat || ctx.apps.list().some((a) => a.byDefault === true)) return;
    const view = ctx.get("city")?.now();
    const base = cityState(home, []);
    const residents = new Set<string>(view?.did === home ? view.residents : []);
    const roles = new Map(base.roles);
    if (view?.did === home) {
      for (const did of view.holders.coordinator) roles.set(did, new Set(["coordinator"]));
    }
    const held = marketOf(home, listingsSrc.getSnapshot(), { ...base, residents, roles });
    if (cat.catalogued) ctx.apps.retire(cat.catalogued);
    const own = cat.listings.filter((l) => !held.takenDown.has(l.id));
    const builtIn = own.filter((l) => cat.defaults.has(l.id) && !held.notDefault.has(l.id)).map((l) => l.id);
    const deskOf = (l: Listing): boolean => (held.deskShown.has(l.id) ? true : held.deskHidden.has(l.id) ? false : l.desk !== false);
    const listings = [...own, ...held.listings].map((l) => {
      const on = deskOf(l);
      return l.desk === on ? l : { ...l, desk: on };
    });
    const defaults = new Set([...held.defaults, ...builtIn]);
    await ctx.apps.applyDefaults(home, listings, defaults);
    looked();
  }

  // The apps on this device follow their publishers from the start, not only once the workshop's page is opened:
  // a moment after the device is up the market is read once, in the background. When this device has none of the
  // city's default apps yet (a new device, a visitor, or a direct deep-link on first visit), seed local/shipped
  // defaults right away before waiting on network `zu-recs` sync.
  if (config.followAfterMs > 0) {
    const hasDefaults = ctx.apps.list().some((a) => a.byDefault === true);
    const delay = hasDefaults ? config.followAfterMs : 0;
    const first = setTimeout(() => {
      if (!hasDefaults) {
        void seedLocalDefaults()
          .catch(() => undefined)
          .finally(() => {
            if (live) void read(true);
          });
      } else {
        void read(true);
      }
    }, delay);
    ctx.effect(() => () => clearTimeout(first), "workshop first follow");
  }

  async function act(fn: () => Promise<string | undefined>): Promise<void> {
    let error: string | undefined;
    try {
      error = await fn();
    } catch (err) {
      error = message(err);
    }
    say(error);
    looked();
  }

  const listing = (id: string): Listing | undefined => market.getSnapshot().listings.find((l) => l.id === id);

  const asksKeys = (grants: Readonly<Record<string, unknown>>): boolean => {
    const types = (grants as { keys?: { types?: unknown } }).keys?.types;
    return Array.isArray(types) && types.some((x) => typeof x === "string");
  };

  const missingServicesOf = (l: Listing): readonly string[] => {
    if (l.services.length === 0) return [];
    const opt = optionals.get(l.cid) ?? optionalOf(l.code);
    optionals.set(l.cid, opt);
    const active = deviceNow().services;
    return l.services.filter((s) => !opt.includes(s) && !active.has(s));
  };

  const singleNamed = (all: readonly Listing[], name: string | undefined): Listing | undefined => {
    if (!name) return undefined;
    const matching = all.filter((l) => l.name === name);
    const ids = new Set(matching.map((l) => l.id));
    return ids.size === 1 ? matching[0] : undefined;
  };

  async function sign(type: string, id: string, ok: boolean): Promise<void> {
    const city = cities.getSnapshot().shown;
    await ctx.store.write({ type, key: id, to: city, body: { app: id, ok } });
    await read(false);
  }

  return {
    sources: { cities, market, device },
    async open() {
      looked();
      if (Date.now() - openedAt <= FRESH_MS) return;
      await read(true);
    },
    async openForLink({ id, name }): Promise<LinkOpen> {
      if (!live) return { status: "missing" };
      const hasNow = (): boolean => ctx.apps.list().some((a) => (id ? a.id === id : a.name === name));
      if (hasNow()) return { status: "installed" };
      const shown = cities.getSnapshot().shown;
      if (shown === home) {
        const cat = await ensureShipped();
        if (!live) return { status: "missing" };
        const builtIn = cat?.listings.find((l) => (id ? l.id === id : l.name === name));
        if (builtIn && !market.getSnapshot().takenDown.has(builtIn.id)) {
          const missing = missingServicesOf(builtIn);
          if (missing.length === 0) {
            await ctx.apps.install(builtIn, home, builtIn.grants);
            looked();
            return { status: "installed" };
          }
        }
      }
      if (!market.getSnapshot().read || (id !== undefined && !listing(id))) {
        await read(true);
      }
      if (!live) return { status: "missing" };
      if (hasNow()) return { status: "installed" };
      const all = market.getSnapshot().listings;
      const found = id ? listing(id) : (all.find((l) => l.publisher === POL && l.name === name) ?? singleNamed(all, name));
      if (!found) {
        return shown === home && unreachable ? { status: "unreachable" } : { status: "missing" };
      }
      const missing = missingServicesOf(found);
      if (missing.length > 0) return { status: "blocked", listing: found, missingServices: missing };
      if (found.publisher === POL || !asksKeys(found.grants)) {
        await ctx.apps.install(found, shown, found.grants);
        looked();
        return { status: "installed" };
      }
      return { status: "confirm", listing: found };
    },
    async visit(city) {
      const now = cities.getSnapshot();
      if (city === now.shown && market.getSnapshot().city === city) return;
      cities.set({ ...now, shown: city, known: now.known.includes(city) ? now.known : [...now.known, city] });
      await read(true);
    },
    install: (id) =>
      act(async () => {
        const l = listing(id);
        if (!l) return undefined;
        await ctx.apps.install(l, cities.getSnapshot().shown, l.grants);
        return ctx.apps.installed(l.id)?.error;
      }),
    uninstall: (id) =>
      act(async () => {
        await ctx.apps.uninstall(id);
        return undefined;
      }),
    setEnabled: (id, on) =>
      act(async () => {
        await ctx.apps.setEnabled(id, on);
        return undefined;
      }),
    update: (id) =>
      act(async () => {
        await ctx.apps.update(id);
        return ctx.apps.installed(id)?.error;
      }),
    setDefault: (id, on) => sign(DEFAULT_TYPE, id, on),
    setDesk: (id, on) => sign(DESK_TYPE, id, on),
    setDown: (id, on) => sign(TAKEDOWN_TYPE, id, on),
  };
}
