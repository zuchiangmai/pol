import { type ClockLike, cell, clockNow, derive, keepFields, localReady, readSite, sameData } from "@pol/app-kit";
import type { AppStatus, Shipped as ShippedRow } from "@pol/apps";
import { type City, readCityLocal } from "@pol/contract/city";
import { DEFAULT_TYPE, DESK_TYPE, isCityBoard, type Listing, marketOf, type ShippedCatalog, TAKEDOWN_TYPE } from "@pol/contract/market";
import type { ProjectionSource, ProjectionState } from "@pol/contract/projection";
import type { HeldRecord } from "@pol/contract/records";
import { hasRole, INVITE_TYPE, isValueMap, ROLE_TYPE } from "@pol/zu";
import type { Context } from "cordis";
import { optionalOfInWorker, scanOptionalServices } from "./catalog.ts";
import { workshopCommands } from "./commands.ts";
import { type Cities, type Device, type LinkOpen, type Market, POL, type Standing, type WorkshopModel } from "./model.ts";
import { workshopListingsUnit, workshopWatchUnit } from "./unit.ts";

export interface WorkshopConfig {
  readonly city: string;
  readonly label: string;
}

const FRESH_MS = 10_000;
const SETTLE_MS = 150;

const EMPTY: Market = {
  city: "",
  read: false,
  loading: false,
  error: undefined,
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

function sameShippedCatalog(a: ShippedCatalog, b: ShippedCatalog): boolean {
  if (a === b) return true;
  if (a.listings.length !== b.listings.length || a.defaults.size !== b.defaults.size || a.catalogued.size !== b.catalogued.size) {
    return false;
  }
  for (const id of a.defaults) if (!b.defaults.has(id)) return false;
  for (const id of a.catalogued) if (!b.catalogued.has(id)) return false;
  for (let i = 0; i < a.listings.length; i++) {
    const left = a.listings[i];
    const right = b.listings[i];
    if (!left || !right) return false;
    if (
      left.id !== right.id ||
      left.cid !== right.cid ||
      left.version !== right.version ||
      left.title !== right.title ||
      left.summary !== right.summary ||
      left.desk !== right.desk ||
      !sameData(left.grants, right.grants) ||
      !sameData(left.services, right.services)
    ) {
      return false;
    }
  }
  return true;
}

interface CitySide {
  readonly city: string;
  readonly read: boolean;
  readonly loading: boolean;
  readonly error: string | undefined;
  readonly town: City | undefined;
  readonly names: ReadonlyMap<string, string>;
}

const EMPTY_SIDE: CitySide = {
  city: "",
  read: false,
  loading: false,
  error: undefined,
  town: undefined,
  names: new Map(),
};

export function workshopOf(ctx: Context, config: WorkshopConfig): WorkshopModel {
  const home = config.city;
  const nowMs = (): number => clockNow(ctx.get("clock") as ClockLike | undefined);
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
  const actionErrorCell = cell<string | undefined>(undefined);
  const shippedCell = cell<ShippedCatalog>(ctx.apps.catalog());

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
      if (changed && sideCell.getSnapshot().read && !readPromise) reread();
    };
    boundStops = [src.subscribe(syncSlice), src.status.subscribe(syncSlice)];
    syncSlice();
    return src;
  };

  const optionals = new Map<string, readonly string[]>(shippedCell.getSnapshot().optional);
  const pendingOptionals = new Set<string>();
  const optionalsTick = cell(0);
  let openedAt = 0;
  const syncShippedCatalog = (): boolean => {
    const next = ctx.apps.catalog();
    for (const [cid, list] of next.optional) optionals.set(cid, list);
    if (sameShippedCatalog(shippedCell.getSnapshot(), next)) return false;
    shippedCell.set(next);
    openedAt = 0;
    return true;
  };
  const trySyncOptional = (l: Listing): readonly string[] | undefined => {
    if (l.services.length === 0) return [];
    const cached = optionals.get(l.cid);
    if (cached !== undefined) return cached;
    if (l.optional !== undefined) {
      optionals.set(l.cid, l.optional);
      return l.optional;
    }
    if (l.publisher === POL) {
      const opt = scanOptionalServices(l.code) ?? [];
      optionals.set(l.cid, opt);
      return opt;
    }
    if (l.code === "") {
      optionals.set(l.cid, []);
      return [];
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
  let readPromise: Promise<void> | undefined;
  let again: { markOpened: boolean } | undefined;

  let lastMarket: Market = EMPTY;

  const market = derive(
    [sliceRecordsCell, sliceStatusCell, citiesCell, sideCell, meCell, actionErrorCell, optionalsTick, shippedCell],
    (records, sliceStatus, citiesSnap, side, did, actionError, _optTick, currentShipped): Market => {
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
      const ours = city === home ? currentShipped.listings : [];
      const coordinator = did !== undefined && hasRole(side.town.state, did, "coordinator");
      const offered = (l: Listing) => l.publisher !== POL || !isCityBoard(l.name) || coordinator;
      const own = ours.filter((l) => offered(l) && !held.takenDown.has(l.id));
      const builtIn = own.filter((l) => currentShipped.defaults.has(l.id) && !held.notDefault.has(l.id)).map((l) => l.id);
      const deskOf = (l: Listing): boolean => (held.deskShown.has(l.id) ? true : held.deskHidden.has(l.id) ? false : l.desk !== false);
      const withDesk = (l: Listing): Listing => {
        const on = deskOf(l);
        return l.desk === on ? l : { ...l, desk: on };
      };
      const listings = [...own, ...held.listings.filter(offered)].map(withDesk);
      const down = [...ours.filter((l) => held.takenDown.has(l.id)), ...held.down].filter(offered).map(withDesk);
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

      lastMarket = keptMarket(lastMarket, {
        city,
        read: side.read,
        loading: side.loading,
        error: actionError ?? side.error ?? sliceStatus.error,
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
    freshLocal: boolean,
  ): Promise<readonly HeldRecord[]> => {
    if (src && (!freshLocal || !src.status.getSnapshot().ready || typeof ctx.store.localQuery !== "function")) {
      return localReady(src);
    }
    const unit = workshopListingsUnit(city);
    let state = unit.init();
    const recs =
      typeof ctx.store.localQuery === "function"
        ? await ctx.store.localQuery({ to: city, type: "app/*" })
        : await ctx.store.query({ to: city, type: "app/*" });
    for (const r of recs) state = unit.apply(state, r);
    return unit.view(state);
  };

  async function readOnce(markOpened: boolean): Promise<void> {
    const city = citiesCell.getSnapshot().shown;
    if (!city) return;
    syncShippedCatalog();
    actionErrorCell.set(undefined);
    sideCell.set(keepFields(sideCell.getSnapshot(), { ...sideCell.getSnapshot(), loading: true, error: undefined }));
    try {
      const listingsSrc = bindShownSlice(city);
      const [records, read] = await Promise.all([readListingRecords(city, listingsSrc, markOpened), townOf(city)]);
      if (!live || city !== citiesCell.getSnapshot().shown) return;
      watchShown(city);
      syncShippedCatalog();
      const currentShipped = shippedCell.getSnapshot();
      if (city === home && currentShipped.catalogued.size > 0) ctx.apps.retire(currentShipped.catalogued);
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
      if (markOpened) openedAt = nowMs();
      if (live) {
        sideCell.set(keepFields(sideCell.getSnapshot(), { ...sideCell.getSnapshot(), loading: false }));
        market.getSnapshot();
      }
      looked();
    }
  }

  async function read(markOpened: boolean): Promise<void> {
    if (readPromise) {
      again = { markOpened: markOpened || (again?.markOpened ?? false) };
      await readPromise;
      return;
    }
    const run = (async () => {
      let next: { markOpened: boolean } | undefined = { markOpened };
      while (next && live) {
        const current = next;
        again = undefined;
        await readOnce(current.markOpened);
        next = again;
      }
    })();
    readPromise = run;
    try {
      await run;
    } finally {
      if (readPromise === run) readPromise = undefined;
    }
  }
  const reread = (): void => void read(false);

  ctx.on("apps/carried", () => void read(false));
  ctx.on("keys/loaded", () => {
    meCell.set(me());
    if (market.getSnapshot().read) reread();
  });
  ctx.on("apps/changed", looked);
  ctx.on("apps/catalog", () => {
    if (!live) return;
    if (syncShippedCatalog()) {
      looked();
      if (citiesCell.getSnapshot().shown === home) reread();
    }
  });
  ctx.on("apps/chosen", looked);
  ctx.on("internal/service", looked);

  if (home !== "" && shippedCell.getSnapshot().listings.length > 0) {
    void read(false);
  }

  async function act(fn: () => Promise<string | undefined>): Promise<string | undefined> {
    let error: string | undefined;
    try {
      error = await fn();
    } catch (err) {
      error = message(err);
    }
    if (live) actionErrorCell.set(error);
    looked();
    return error;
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

  const openAction = async (): Promise<void> => {
    syncShippedCatalog();
    looked();
    if (readPromise) {
      await readPromise;
      if (market.getSnapshot().read) return;
    }
    if (openedAt > 0 && market.getSnapshot().read && nowMs() - openedAt <= FRESH_MS) return;
    await read(true);
  };
  const visitAction = async (city: string): Promise<void> => {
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
  };
  const installCmd = (id: string, filesOnly = false): Promise<string | undefined> =>
    act(async () => {
      if (filesOnly) {
        await ctx.apps.download(id);
        return;
      }
      let l = listing(id);
      if (!l) {
        await read(true);
        l = listing(id);
      }
      if (!l && citiesCell.getSnapshot().shown === home) {
        syncShippedCatalog();
        l = shippedCell.getSnapshot().listings.find((x) => x.id === id && !market.getSnapshot().takenDown.has(x.id));
      }
      if (!l || (isCityBoard(l.id) && !market.getSnapshot().coordinator)) return "This app isn’t in the Workshop.";
      await ctx.apps.install(l, citiesCell.getSnapshot().shown, l.grants);
      return ctx.apps.installed(l.id)?.error;
    });
  const uninstallCmd = (id: string): Promise<string | undefined> => act(() => ctx.apps.uninstall(id).then(() => undefined));
  const setEnabledCmd = (id: string, on: boolean): Promise<string | undefined> =>
    act(() => ctx.apps.setEnabled(id, on).then(() => undefined));
  const updateCmd = (id: string): Promise<string | undefined> => act(() => ctx.apps.update(id).then(() => ctx.apps.installed(id)?.error));
  const setDefaultAction = (id: string, on: boolean): Promise<void> => sign(DEFAULT_TYPE, id, on);
  const setDeskAction = (id: string, on: boolean): Promise<void> => sign(DESK_TYPE, id, on);
  const setDownAction = (id: string, on: boolean): Promise<void> => sign(TAKEDOWN_TYPE, id, on);

  const commands = workshopCommands({
    cities: () => citiesCell.getSnapshot(),
    market: () => market.getSnapshot(),
    device: () => device.getSnapshot(),
    open: openAction,
    visit: visitAction,
    install: installCmd,
    uninstall: uninstallCmd,
    setEnabled: setEnabledCmd,
    update: updateCmd,
    setDefault: setDefaultAction,
    setDesk: setDeskAction,
    setDown: setDownAction,
  });

  return {
    sources: { cities: citiesCell, market, device },
    commands,
    open: openAction,
    async openForLink({ id, name }): Promise<LinkOpen> {
      if (!live) return { status: "missing" };
      const hasNow = (): boolean => ctx.apps.list().some((a) => (id ? a.id === id : a.name === name));
      if (hasNow()) return { status: "installed" };
      const shown = citiesCell.getSnapshot().shown;
      if (shown === home) {
        syncShippedCatalog();
        const currentShipped = shippedCell.getSnapshot();
        const builtIn = currentShipped.listings.find((l) => (id ? l.id === id : l.name === name));
        if (
          builtIn &&
          !market.getSnapshot().takenDown.has(builtIn.id) &&
          (!isCityBoard(builtIn.name) || market.getSnapshot().coordinator)
        ) {
          const missing = await missingServicesOf(builtIn);
          if (missing.length === 0) {
            if (ctx.apps.choices()[builtIn.id]?.on === false) return { status: "confirm", listing: builtIn };
            const isDefault = Boolean(currentShipped.defaults.has(builtIn.id) && !market.getSnapshot().takenDown.has(builtIn.id));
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
        return { status: "missing" };
      }
      const missing = await missingServicesOf(found);
      if (missing.length > 0) return { status: "blocked", listing: found, missingServices: missing };
      if (ctx.apps.choices()[found.id]?.on === false) return { status: "confirm", listing: found };
      if (found.publisher === POL || !asksKeys(found.grants)) {
        await ctx.apps.install(found, shown, found.grants);
        looked();
        return { status: "installed" };
      }
      return { status: "confirm", listing: found };
    },
  };
}
