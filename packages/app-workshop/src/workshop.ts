import { cell, derive, keepFields, localReady, readSite, sameData } from "@pol/app-kit";
import type { AppStatus, Shipped as ShippedRow } from "@pol/apps";
import { type City, readCityLocal } from "@pol/contract/city";
import { DEFAULT_TYPE, DESK_TYPE, type Listing, marketOf, TAKEDOWN_TYPE } from "@pol/contract/market";
import type { ProjectionSource, ProjectionState } from "@pol/contract/projection";
import type { HeldRecord } from "@pol/contract/records";
import { cityState, hasRole, INVITE_TYPE, isValueMap, ROLE_TYPE } from "@pol/zu";
import type { Context } from "cordis";
import { optionalOfInWorker, readShipped, type Shipped, scanOptionalServices } from "./catalog.ts";
import { type Cities, type Device, type LinkOpen, type Market, POL, type Standing, type WorkshopModel } from "./model.ts";
import { workshopListingsUnit, workshopWatchUnit } from "./unit.ts";

export interface WorkshopConfig {
  readonly city: string;
  readonly label: string;
  readonly catalog: string;
  readonly followAfterMs: number;
}

const FRESH_MS = 10_000;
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

function sameListingShape(a: Listing, b: Listing): boolean {
  if (a === b) return true;
  if (a.id !== b.id || a.cid !== b.cid || a.desk !== b.desk) return false;
  return sameData({ ...a, code: "" }, { ...b, code: "" });
}

/** Preserves unchanged `Listing` objects, `Set`s, `Map`s, `Standing`, and top-level `Market` reference without `JSON.stringify`. */
export function keptMarket(was: Market, next: Market): Market {
  const listings = next.listings.map((l) => {
    const prev = was.listings.find((p) => sameListingShape(p, l));
    return prev ?? l;
  });
  const keepListings = listings.length === was.listings.length && listings.every((l, i) => l === was.listings[i]) ? was.listings : listings;
  const down = next.down.map((l) => {
    const prev = was.down.find((p) => sameListingShape(p, l));
    return prev ?? l;
  });
  const keepDown = down.length === was.down.length && down.every((l, i) => l === was.down[i]) ? was.down : down;
  return keepFields(was, { ...next, listings: keepListings, down: keepDown });
}

function stripStatusCode(a: AppStatus): Omit<AppStatus, "code"> {
  const { code: _code, ...rest } = a;
  return rest;
}

function sameAppStatusList(a: readonly AppStatus[], b: readonly AppStatus[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const left = a[i];
    const right = b[i];
    if (!left || !right) return false;
    if (left === right) continue;
    if (!sameData(stripStatusCode(left), stripStatusCode(right))) return false;
  }
  return true;
}

function sameShippedRows(a: readonly ShippedRow[], b: readonly ShippedRow[]): boolean {
  return sameData(a, b);
}

interface CitySide {
  readonly city: string;
  readonly read: boolean;
  readonly loading: boolean;
  readonly error: string | undefined;
  readonly town: City | undefined;
  readonly names: ReadonlyMap<string, string>;
}

interface ShippedSide {
  readonly shipped: Shipped | undefined;
  readonly unreachable: boolean;
}

const EMPTY_SIDE: CitySide = {
  city: "",
  read: false,
  loading: false,
  error: undefined,
  town: undefined,
  names: new Map(),
};

/** Builds the reactive `model.workshop` object layer over local projections, narrow side cells, and `derive`. */
export function workshopOf(ctx: Context, config: WorkshopConfig): WorkshopModel {
  const home = config.city;
  let live = true;
  ctx.effect(
    () => () => {
      live = false;
    },
    "workshop live",
  );

  const citiesCell = cell<Cities>({ home, label: config.label, shown: home, known: home ? [home] : [] });

  const readRawDevice = (): Device => ({
    apps: ctx.apps.list(),
    shipped: ctx.apps.shipped(),
    services: new Set(
      ctx.services
        .list()
        .filter((x) => x.active !== undefined)
        .map((x) => x.name),
    ),
  });

  const rawDeviceCell = cell<Device>(readRawDevice());
  let lastDevice: Device = rawDeviceCell.getSnapshot();
  const device = derive([rawDeviceCell], (now): Device => {
    const apps = sameAppStatusList(lastDevice.apps, now.apps) ? lastDevice.apps : now.apps;
    const shippedRows = sameShippedRows(lastDevice.shipped, now.shipped) ? lastDevice.shipped : now.shipped;
    lastDevice = keepFields(lastDevice, { apps, shipped: shippedRows, services: now.services });
    return lastDevice;
  });

  const looked = (): void => {
    if (!live) return;
    rawDeviceCell.set(readRawDevice());
  };

  const me = (): string | undefined => ctx.get("keys")?.did();
  const meCell = cell<string | undefined>(me());
  const sliceRecordsCell = cell<readonly HeldRecord[]>([]);
  const sliceStatusCell = cell<ProjectionState>({ ready: false });
  const sideCell = cell<CitySide>(EMPTY_SIDE);
  const shippedCell = cell<ShippedSide>({ shipped: undefined, unreachable: false });
  const actionErrorCell = cell<string | undefined>(undefined);

  const listingsByCity = new Map<string, ProjectionSource<readonly HeldRecord[]>>();
  let boundCity = "";
  let boundStops: (() => void)[] = [];

  const detachBoundSlice = (): void => {
    for (const stop of boundStops) stop();
    boundStops = [];
    boundCity = "";
  };

  ctx.effect(
    () => () => {
      detachBoundSlice();
      for (const src of listingsByCity.values()) src.dispose();
      listingsByCity.clear();
    },
    "workshop listings",
  );

  const setSliceRecords = (next: readonly HeldRecord[]): void => {
    const prev = sliceRecordsCell.getSnapshot();
    if ("market" in next || "market" in prev) {
      sliceRecordsCell.set(next);
      return;
    }
    if (prev.length === next.length && prev.every((r, i) => r === next[i])) return;
    sliceRecordsCell.set(next);
  };

  const ensureListingsSlice = (city: string): ProjectionSource<readonly HeldRecord[]> | undefined => {
    const projections = ctx.projections ?? ctx.get("projections");
    if (!projections) return undefined;
    let src = listingsByCity.get(city);
    if (!src) {
      src = projections.register(workshopListingsUnit(city));
      listingsByCity.set(city, src);
    }
    return src;
  };

  const bindShownSlice = (city: string): ProjectionSource<readonly HeldRecord[]> | undefined => {
    const src = ensureListingsSlice(city);
    if (!src) return undefined;
    if (boundCity === city) return src;
    detachBoundSlice();
    boundCity = city;
    const syncSlice = (): void => {
      if (!live || citiesCell.getSnapshot().shown !== city) return;
      const snap = src.getSnapshot();
      const prev = sliceRecordsCell.getSnapshot();
      const changed = "market" in snap || "market" in prev || prev.length !== snap.length || prev.some((r, i) => r !== snap[i]);
      if (!("market" in prev) || "market" in snap) {
        setSliceRecords(snap);
      }
      sliceStatusCell.set(keepFields(sliceStatusCell.getSnapshot(), src.status.getSnapshot()));
      if (changed && sideCell.getSnapshot().read && !reading) reread();
    };
    boundStops = [src.subscribe(syncSlice), src.status.subscribe(syncSlice)];
    syncSlice();
    return src;
  };

  const optionals = new Map<string, readonly string[]>();
  const pendingOptionals = new Set<string>();
  const optionalsTick = cell(0);
  const trySyncOptional = (l: Listing): readonly string[] | undefined => {
    if (l.services.length === 0) return [];
    const cached = optionals.get(l.cid);
    if (cached !== undefined) return cached;
    if (l.publisher === POL) {
      const opt = scanOptionalServices(l.code) ?? [];
      optionals.set(l.cid, opt);
      return opt;
    }
    const scanned = scanOptionalServices(l.code);
    if (scanned !== undefined) {
      optionals.set(l.cid, scanned);
      return scanned;
    }
    return undefined;
  };
  const ensureListingOptional = async (l: Listing): Promise<readonly string[]> => {
    const sync = trySyncOptional(l);
    if (sync !== undefined) return sync;
    const opt = await optionalOfInWorker(l.code, { timeoutMs: 1_000, spawnTimeoutMs: 2_000 });
    optionals.set(l.cid, opt);
    return opt;
  };
  let loadingShipped: Promise<Shipped | undefined> | undefined;
  let openedAt = 0;
  let reading = false;
  let again: { catalogue: boolean } | undefined;

  const ensureShipped = (): Promise<Shipped | undefined> => {
    const existing = shippedCell.getSnapshot().shipped;
    if (existing !== undefined) return Promise.resolve(existing);
    loadingShipped ??= readShipped(config.catalog)
      .then((res) => {
        if (res.optional) {
          for (const [cid, opt] of res.optional) optionals.set(cid, opt);
        }
        if (live) shippedCell.set({ shipped: res, unreachable: false });
        return res;
      })
      .catch(() => {
        if (live) shippedCell.set({ shipped: undefined, unreachable: true });
        return undefined;
      })
      .finally(() => {
        loadingShipped = undefined;
      });
    return loadingShipped;
  };

  let lastMarket: Market = EMPTY;

  const market = derive(
    [sliceRecordsCell, sliceStatusCell, citiesCell, sideCell, shippedCell, meCell, actionErrorCell, optionalsTick],
    (records, sliceStatus, citiesSnap, side, shippedSnap, did, actionError): Market => {
      if (!side.read && !side.loading && actionError === undefined) return lastMarket;
      const city = citiesSnap.shown;
      if (side.city !== city || !side.town) {
        lastMarket = keptMarket(lastMarket, {
          ...lastMarket,
          ...(side.city !== "" ? { city: side.city } : {}),
          read: side.read || lastMarket.read,
          loading: side.loading,
          error: actionError ?? side.error,
        });
        return lastMarket;
      }

      const held = marketOf(city, records, side.town.state);
      const shipped = shippedSnap.shipped;
      const ours = city === home ? (shipped?.listings ?? []) : [];
      const own = ours.filter((l) => !held.takenDown.has(l.id));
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
      for (const l of listings) {
        if (l.services.length === 0 || optionals.has(l.cid)) continue;
        if (trySyncOptional(l) !== undefined) continue;
        if (!pendingOptionals.has(l.cid)) {
          pendingOptionals.add(l.cid);
          void ensureListingOptional(l).finally(() => {
            pendingOptionals.delete(l.cid);
            if (live) optionalsTick.set(optionalsTick.getSnapshot() + 1);
          });
        }
      }
      const optional = new Map(listings.filter((l) => optionals.has(l.cid)).map((l) => [l.cid, optionals.get(l.cid) ?? []]));
      const standing: Standing | undefined =
        did === undefined
          ? undefined
          : { resident: side.town.state.residents.has(did), roles: side.town.state.roles.get(did) ?? new Set<string>() };
      const coordinator = did !== undefined && hasRole(side.town.state, did, "coordinator");

      lastMarket = keptMarket(lastMarket, {
        city,
        read: side.read,
        loading: side.loading,
        error: actionError ?? side.error ?? sliceStatus.error,
        unreachable: city === home && shippedSnap.unreachable,
        listings,
        defaults,
        desk,
        takenDown: held.takenDown,
        down,
        optional,
        standing,
        coordinator,
        names: side.names,
      });
      return lastMarket;
    },
  );

  async function namesOf(city: string, listings: readonly Listing[]): Promise<ReadonlyMap<string, string>> {
    const publishers = [...new Set(listings.map((l) => l.publisher).filter((p) => p !== POL))];
    const siteStore =
      typeof ctx.store.localQuery === "function"
        ? {
            query: (q: Parameters<typeof ctx.store.query>[0]) => {
              if (typeof ctx.store.want === "function") void ctx.store.want(q).catch(() => undefined);
              return ctx.store.localQuery(q);
            },
            write: (input: Parameters<typeof ctx.store.write>[0]) => ctx.store.write(input),
            remove: (input: Parameters<typeof ctx.store.remove>[0]) => ctx.store.remove(input),
            verify: (header: Parameters<typeof ctx.store.verify>[0]) => ctx.store.verify(header),
          }
        : ctx.store;
    const got = await Promise.all(
      publishers.map(async (did) => {
        try {
          const site = await readSite(siteStore, city, did);
          return [did, site.card?.body.name.trim() ?? ""] as const;
        } catch {
          return [did, ""] as const;
        }
      }),
    );
    return new Map(got.filter(([, name]) => name !== ""));
  }

  async function townOf(city: string): Promise<City> {
    const keeper = ctx.get("places")?.cityOf(city) ?? (city === home ? ctx.get("city") : undefined);
    const kept = await keeper?.town?.();
    if (kept?.did === city) return kept;
    if (typeof ctx.store.want === "function") {
      void ctx.store.want({ to: city, type: ROLE_TYPE }).catch(() => undefined);
      void ctx.store.want({ to: city, type: INVITE_TYPE }).catch(() => undefined);
    }
    return readCityLocal(ctx.store, city);
  }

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
    const projections = ctx.projections ?? ctx.get("projections");
    if (!live || !projections || watchedCity === city) return;
    stopWatch();
    watchedCity = city;
    let ready = false;
    watchUnit = projections.register(workshopWatchUnit(city, SETTLE_MS));
    unsubWatch = watchUnit.subscribe(() => {
      if (!ready) {
        ready = true;
        return;
      }
      if (!market.getSnapshot().read || city !== citiesCell.getSnapshot().shown) return;
      reread();
    });
  };
  ctx.effect(() => () => stopWatch(), "workshop follow");

  const readListingRecords = async (
    city: string,
    src: ProjectionSource<readonly HeldRecord[]> | undefined,
  ): Promise<readonly HeldRecord[]> => {
    if (src) return localReady(src);
    const unit = workshopListingsUnit(city);
    let state = unit.init();
    const recs =
      typeof ctx.store.localQuery === "function"
        ? await ctx.store.localQuery({ to: city, type: "app/*" })
        : await ctx.store.query({ to: city, type: "app/*" });
    for (const r of recs) state = unit.apply(state, r);
    return unit.view(state);
  };

  async function readOnce(catalogue: boolean): Promise<void> {
    const city = citiesCell.getSnapshot().shown;
    if (!city) return;
    actionErrorCell.set(undefined);
    sideCell.set(keepFields(sideCell.getSnapshot(), { ...sideCell.getSnapshot(), loading: true, error: undefined }));
    try {
      const listingsSrc = bindShownSlice(city);
      const needCatalogue = city === home && shippedCell.getSnapshot().shipped === undefined && catalogue;
      const [records, read] = await Promise.all([
        readListingRecords(city, listingsSrc),
        townOf(city),
        needCatalogue ? ensureShipped() : Promise.resolve(undefined),
      ]);
      if (!live || city !== citiesCell.getSnapshot().shown) return;
      watchShown(city);
      const shipped = shippedCell.getSnapshot().shipped;
      if (city === home && shipped?.catalogued) ctx.apps.retire(shipped.catalogued);
      const held = marketOf(city, records, read.state);
      const dynamicOptionals = held.listings.filter((l) => trySyncOptional(l) === undefined);
      const [names] = await Promise.all([
        namesOf(city, held.listings),
        dynamicOptionals.length > 0 ? Promise.all(dynamicOptionals.map((l) => ensureListingOptional(l))) : Promise.resolve([]),
      ]);
      if (!live || city !== citiesCell.getSnapshot().shown) return;
      setSliceRecords(records);
      sliceStatusCell.set(listingsSrc ? keepFields(sliceStatusCell.getSnapshot(), listingsSrc.status.getSnapshot()) : { ready: true });
      sideCell.set(
        keepFields(sideCell.getSnapshot(), {
          city,
          read: true,
          loading: true,
          error: undefined,
          town: read,
          names,
        }),
      );
      const snap = market.getSnapshot();
      await ctx.apps.follow(snap.listings);
      if (city === home) {
        for (const app of ctx.apps.list()) {
          if (app.city === home && app.enabled && snap.takenDown.has(app.id)) await ctx.apps.setEnabled(app.id, false, false);
        }
        await ctx.apps.applyDefaults(home, snap.listings, snap.defaults);
      }
    } catch (err) {
      if (live) {
        sideCell.set(
          keepFields(sideCell.getSnapshot(), {
            ...sideCell.getSnapshot(),
            city,
            read: true,
            error: message(err),
          }),
        );
      }
    } finally {
      if (catalogue) openedAt = Date.now();
      if (live) {
        sideCell.set(keepFields(sideCell.getSnapshot(), { ...sideCell.getSnapshot(), loading: false }));
        market.getSnapshot();
      }
      looked();
    }
  }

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

  ctx.on("apps/carried", () => void read(true));
  ctx.on("link/state", (state) => {
    if (state === "up" && shippedCell.getSnapshot().unreachable) void read(true);
  });
  ctx.on("keys/loaded", () => {
    meCell.set(me());
    if (market.getSnapshot().read) reread();
  });
  ctx.on("apps/changed", looked);
  ctx.on("apps/chosen", looked);
  ctx.on("internal/service", looked);

  async function seedLocalDefaults(): Promise<void> {
    if (!live || !home || ctx.apps.list().some((a) => a.byDefault === true)) return;
    const listingsSrc = ensureListingsSlice(home);
    const [localRecords, cat] = await Promise.all([
      listingsSrc ? localReady(listingsSrc) : readListingRecords(home, undefined),
      ensureShipped(),
    ]);
    if (!live || !cat || ctx.apps.list().some((a) => a.byDefault === true)) return;
    const view = ctx.get("city")?.now();
    const base = cityState(home, []);
    const residents = new Set<string>(view?.did === home ? view.residents : []);
    const roles = new Map(base.roles);
    if (view?.did === home) {
      for (const did of view.holders.coordinator) roles.set(did, new Set(["coordinator"]));
    }
    const held = marketOf(home, localRecords, { ...base, residents, roles });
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

  if (config.followAfterMs > 0) {
    const hasDefaults = ctx.apps.list().some((a) => a.byDefault === true);
    const layout = ctx.get("layout") as { readonly panelInfo?: { getSnapshot(): { readonly app: string | null } } } | undefined;
    const onAppRoute = (layout?.panelInfo?.getSnapshot().app ?? null) !== null;
    const delay = hasDefaults && !onAppRoute ? config.followAfterMs : 0;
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
    if (live) actionErrorCell.set(error);
    looked();
  }

  const listing = (id: string): Listing | undefined => market.getSnapshot().listings.find((l) => l.id === id);

  const asksKeys = (grants: Readonly<Record<string, unknown>>): boolean => {
    const keys = grants.keys;
    if (!isValueMap(keys)) return false;
    return Array.isArray(keys.types) && keys.types.some((x) => typeof x === "string");
  };

  const missingServicesOf = async (l: Listing): Promise<readonly string[]> => {
    if (l.services.length === 0) return [];
    const opt = optionals.get(l.cid) ?? (await ensureListingOptional(l));
    const active = device.getSnapshot().services;
    return l.services.filter((s) => !opt.includes(s) && !active.has(s));
  };

  const singleNamed = (all: readonly Listing[], name: string | undefined): Listing | undefined => {
    if (!name) return undefined;
    const matching = all.filter((l) => l.name === name);
    const ids = new Set(matching.map((l) => l.id));
    return ids.size === 1 ? matching[0] : undefined;
  };

  async function sign(type: string, id: string, ok: boolean): Promise<void> {
    const city = citiesCell.getSnapshot().shown;
    await ctx.store.write({ type, key: id, to: city, body: { app: id, ok } });
    await read(false);
  }

  return {
    sources: { cities: citiesCell, market, device },
    async open() {
      looked();
      if (Date.now() - openedAt <= FRESH_MS) return;
      await read(true);
    },
    async openForLink({ id, name }): Promise<LinkOpen> {
      if (!live) return { status: "missing" };
      const hasNow = (): boolean => ctx.apps.list().some((a) => (id ? a.id === id : a.name === name));
      if (hasNow()) return { status: "installed" };
      const shown = citiesCell.getSnapshot().shown;
      if (shown === home) {
        const cat = await ensureShipped();
        if (!live) return { status: "missing" };
        const builtIn = cat?.listings.find((l) => (id ? l.id === id : l.name === name));
        if (builtIn && !market.getSnapshot().takenDown.has(builtIn.id)) {
          const missing = await missingServicesOf(builtIn);
          if (missing.length === 0) {
            const isDefault = Boolean(cat?.defaults.has(builtIn.id) && !market.getSnapshot().takenDown.has(builtIn.id));
            await ctx.apps.install(builtIn, home, builtIn.grants, isDefault);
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
      let all = market.getSnapshot().listings;
      let found = id ? listing(id) : (all.find((l) => l.publisher === POL && l.name === name) ?? singleNamed(all, name));
      if (!found) {
        const src = listingsByCity.get(shown);
        if (src?.status.getSnapshot().syncing) {
          await src.settled().catch(() => undefined);
          await read(false);
          if (!live) return { status: "missing" };
          if (hasNow()) return { status: "installed" };
          all = market.getSnapshot().listings;
          found = id ? listing(id) : (all.find((l) => l.publisher === POL && l.name === name) ?? singleNamed(all, name));
        }
      }
      if (!found) {
        return shown === home && shippedCell.getSnapshot().unreachable ? { status: "unreachable" } : { status: "missing" };
      }
      const missing = await missingServicesOf(found);
      if (missing.length > 0) return { status: "blocked", listing: found, missingServices: missing };
      if (found.publisher === POL || !asksKeys(found.grants)) {
        await ctx.apps.install(found, shown, found.grants);
        looked();
        return { status: "installed" };
      }
      return { status: "confirm", listing: found };
    },
    async visit(city) {
      const now = citiesCell.getSnapshot();
      if (city === now.shown && market.getSnapshot().city === city) return;
      citiesCell.set(
        keepFields(now, {
          ...now,
          shown: city,
          known: now.known.includes(city) ? now.known : [...now.known, city],
        }),
      );
      await read(true);
    },
    install: (id) =>
      act(async () => {
        const l = listing(id);
        if (!l) return undefined;
        await ctx.apps.install(l, citiesCell.getSnapshot().shown, l.grants);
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
