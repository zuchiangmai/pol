import { cell, derive, keepFields, type Source, sameData } from "@pol/app-kit";
import type {} from "@pol/app-passport";
import { CITY_CARD_KEY, CITY_CARD_TYPE, cardOf } from "@pol/contract/city";
import type { ProjectionSource } from "@pol/contract/projection";
import type { RecordClient } from "@pol/device";
import type {} from "@pol/pod";
import type { Context } from "cordis";
import pkg from "../package.json" with { type: "json" };
import { type HallAddCityInput, hallCommands } from "./commands.ts";
import {
  type Hall,
  type HallApp,
  type HallCity,
  type HallData,
  type HallFiles,
  type HallModel,
  type HallSigned,
  type HallSpace,
  type HallStanding,
  isSyncCandidate,
  NO_POD,
  NOT_CLOSED,
  NOT_RESIDENT_SYNC,
  OFFLINE,
  SIGNED_SHOWN,
  SWITCH_SYNC_FIRST,
} from "./model.ts";
import { foldHallRecords, type HallFoldView, hallRecordsUnit, signedBy } from "./unit.ts";

export { type HallAddCityInput, type HallCommandOps, type HallCommands, hallCommands } from "./commands.ts";

export const name = "app-hall";
export const about = {
  title: "Language & Data",
  summary: "Interface language and local storage usage on this device",
  version: pkg.version,
  home: "/settings",
};
export const inject = ["store"];

function signs(grants: Readonly<Record<string, unknown>>): readonly string[] {
  const keys = grants.keys;
  if (keys === null || typeof keys !== "object") return [];
  const types: unknown = (keys as Record<string, unknown>).types;
  return Array.isArray(types) ? types.filter((x): x is string => typeof x === "string") : [];
}

function appFor<Row extends { readonly title: string; readonly signs: readonly string[] }>(
  type: string,
  rows: readonly Row[],
): Row | undefined {
  const prefix = `${type.split("/")[0]}/`;
  let best: { row: Row; n: number } | undefined;
  for (const row of rows) {
    if (!row.signs.includes(type)) continue;
    const n = row.signs.filter((t) => t.startsWith(prefix)).length;
    if (!best || n > best.n) best = { row, n };
  }
  return best?.row;
}

export function kept(was: Hall, next: Hall): Hall {
  return keepFields(was, next);
}

const DAY = 86_400_000;
const NOTHING: HallData = { records: 0, mine: 0, pending: 0, refused: 0 };

interface PlaceSnapshot {
  readonly did: string;
  readonly name: string;
  readonly handle?: string;
  readonly about?: string;
  readonly host?: string;
  readonly standing?: HallStanding;
  readonly own: boolean;
  readonly shown: boolean;
  readonly quiet: boolean;
  readonly closed?: number;
  readonly coordinators: readonly string[];
}

interface ShippedRow {
  readonly title: string;
  readonly name: string;
  readonly signs: readonly string[];
}

interface CountedState {
  readonly settled: boolean;
  readonly data: HallData;
  readonly files: HallFiles | undefined;
  readonly newest: readonly HallSigned[];
  readonly byCity: ReadonlyMap<string, number>;
  readonly days: ReadonlyMap<string, number>;
}

interface EnvState {
  readonly me: string;
  readonly syncCity: string | undefined;
  readonly city: string;
  readonly host: string;
  readonly places: readonly PlaceSnapshot[];
  readonly apps: readonly HallApp[];
  readonly shipped: readonly ShippedRow[];
  readonly services: readonly string[];
}

export function apply(ctx: Context): void {
  const store: RecordClient = ctx.store;
  const me = (): string => ctx.get("keys")?.did() ?? "";

  const appsNow = (): HallApp[] =>
    (ctx.get("apps")?.list() ?? []).map((a) => ({
      id: a.id,
      name: a.name,
      title: a.title,
      version: a.version,
      publisher: a.publisher,
      city: a.city,
      icon: a.icon,
      color: a.color,
      byDefault: a.byDefault,
      enabled: a.enabled,
      grants: a.grants,
      services: a.services ?? [],
      ...(a.error === undefined ? {} : { error: a.error }),
      ...(a.waiting === undefined
        ? {}
        : { waiting: { version: a.waiting.version, grants: a.waiting.grants, services: a.waiting.services } }),
    }));

  const shippedNow = (): ShippedRow[] =>
    (ctx.get("apps")?.shipped() ?? [])
      .filter((r) => r.home !== undefined)
      .map((r) => ({ title: r.title, name: r.id.replace(/^app-/, ""), signs: signs(r.grants) }));

  const servicesNow = (): string[] =>
    (ctx.get("services")?.list() ?? [])
      .filter((s) => s.active !== undefined)
      .map((s) => s.name)
      .sort();

  const placesNow = (): PlaceSnapshot[] => {
    const places = ctx.get("places");
    return (places?.list() ?? []).map((p) => ({
      did: p.did,
      name: p.name ?? "",
      ...(p.handle === undefined ? {} : { handle: p.handle }),
      ...(p.about === undefined ? {} : { about: p.about }),
      ...(p.host === undefined ? {} : { host: p.host }),
      ...(p.standing === undefined ? {} : { standing: p.standing }),
      own: p.own,
      shown: p.shown,
      quiet: p.quiet === true,
      ...(p.closed === undefined ? {} : { closed: p.closed }),
      coordinators: places?.cityOf(p.did)?.now().holders.coordinator ?? [],
    }));
  };

  const readEnv = (): EnvState => {
    const pod = ctx.get("pod");
    return {
      me: me(),
      syncCity: pod ? pod.anchor() : undefined,
      city: ctx.get("city")?.now().label ?? "",
      host: ctx.get("link")?.origin ?? "",
      places: placesNow(),
      apps: appsNow(),
      shipped: shippedNow(),
      services: servicesNow(),
    };
  };

  const countedCell = cell<CountedState>({
    settled: false,
    data: NOTHING,
    files: undefined,
    newest: [],
    byCity: new Map(),
    days: new Map(),
  });
  const spaceCell = cell<HallSpace | undefined>(undefined);
  const envCell = cell<EnvState>(readEnv());

  const refreshEnv = (): void => {
    const next = readEnv();
    if (!sameData(envCell.getSnapshot(), next)) envCell.set(next);
  };

  const named = (list: readonly HallSigned[], installed: readonly HallApp[], shipped: readonly ShippedRow[]): HallSigned[] => {
    const rows = [
      ...installed.map((a) => ({ title: a.title, name: a.publisher === "pol" ? a.name : undefined, signs: signs(a.grants) })),
      ...shipped,
    ];
    return list.map((r) => {
      const app = appFor(r.type, rows);
      return app === undefined ? r : { ...r, app: app.title, ...(app.name === undefined ? {} : { appName: app.name }) };
    });
  };

  const buildCities = (
    places: readonly PlaceSnapshot[],
    who: string,
    byCity: ReadonlyMap<string, number>,
    days: ReadonlyMap<string, number>,
  ): HallCity[] =>
    places.map((p) => {
      const stayDays = p.closed === undefined ? undefined : days.get(p.did);
      return {
        did: p.did,
        name: p.name || p.handle || `…${p.did.slice(-6)}`,
        ...(p.handle !== undefined && p.handle.includes(".") ? { handle: p.handle } : {}),
        ...(p.about === undefined ? {} : { about: p.about }),
        ...(p.host === undefined ? {} : { host: p.host }),
        ...(p.standing === undefined ? {} : { standing: p.standing }),
        own: p.own,
        shown: p.shown,
        quiet: p.quiet,
        records: byCity.get(p.did) ?? 0,
        lastCoordinator: who !== "" && p.coordinators.length === 1 && p.coordinators[0] === who,
        ...(p.closed === undefined ? {} : { closed: p.closed }),
        ...(stayDays === undefined ? {} : { days: stayDays }),
      };
    });

  let previousHall: Hall | undefined;
  const hall = derive([countedCell, spaceCell, envCell], (counted, space, env): Hall => {
    const raw: Hall = {
      settled: counted.settled,
      data: counted.data,
      files: counted.files,
      signed: named(counted.newest, env.apps, env.shipped),
      space,
      city: env.city,
      host: env.host,
      ...(env.syncCity === undefined ? {} : { syncCity: env.syncCity }),
      cities: buildCities(env.places, env.me, counted.byCity, counted.days),
      apps: env.apps,
      services: env.services,
    };
    const stabilized = previousHall ? kept(previousHall, raw) : raw;
    previousHall = stabilized;
    return stabilized;
  });

  let recordsSrc: ProjectionSource<HallFoldView> | undefined;

  const stays = async (): Promise<ReadonlyMap<string, number>> => {
    const passport = ctx.get("passport");
    const out = new Map<string, number>();
    for (const p of ctx.get("places")?.list() ?? []) {
      if (p.closed === undefined || !passport?.stay) continue;
      const stay = await passport.stay(p.did).catch(() => undefined);
      if (stay === undefined) continue;
      const until = Math.min(stay.until ?? p.closed, p.closed);
      out.set(p.did, Math.max(1, Math.round((until - stay.from) / DAY)));
    }
    return out;
  };

  const count = async (): Promise<CountedState> => {
    const who = me();
    const folded = recordsSrc
      ? await recordsSrc.settled()
      : foldHallRecords(typeof store.localQuery === "function" ? await store.localQuery({ all: true }) : await store.query({ all: true }));
    const refused = store.refused();
    const newest = signedBy(folded, who, SIGNED_SHOWN);
    const byCity = folded.byCity;
    const days = await stays();
    const data: HallData = {
      records: folded.total + refused.length,
      mine: (folded.byAuthorCount.get(who) ?? 0) + refused.filter((r) => r.entry.header.by === who).length,
      pending: folded.pending,
      refused: refused.length,
    };
    const service = ctx.get("files");
    let files: HallFiles;
    if (service) {
      let have = 0;
      let waiting = 0;
      for (const cid of folded.blobCids) {
        const state = await service.state(cid);
        if (state === "absent") continue;
        have += 1;
        if (state === "pending") waiting += 1;
      }
      files = { kept: have, pending: waiting };
    } else files = { kept: 0, pending: 0 };
    return { settled: true, data, files, newest, byCity, days };
  };

  let reading: Promise<void> | undefined;
  let again = false;
  const reload = (): Promise<void> => {
    if (reading) {
      again = true;
      return reading;
    }
    reading = (async () => {
      try {
        do {
          again = false;
          const nextCounted = await count();
          refreshEnv();
          if (!sameData(countedCell.getSnapshot(), nextCounted)) countedCell.set(nextCounted);
        } while (again);
      } catch (err) {
        ctx.logger("app-hall").warn(err);
      } finally {
        reading = undefined;
      }
    })();
    return reading;
  };

  let spaceAsked = false;
  const readSpace = async (): Promise<void> => {
    spaceAsked = true;
    let space: HallSpace | undefined;
    if (ctx.get("link")?.state !== "down") {
      try {
        const mine = await ctx.get("garden")?.mine();
        space = mine ? { used: mine.used, quota: mine.quota } : undefined;
      } catch {
        space = undefined;
      }
    }
    if (!sameData(spaceCell.getSnapshot(), space)) spaceCell.set(space);
  };

  const recover = async (): Promise<{ before: number; after: number }> => {
    const sync = ctx.get("sync");
    if (!sync || ctx.get("link")?.state === "down") throw new Error(OFFLINE);
    await reload();
    const before = hall.getSnapshot().data.records;
    const who = me();
    if (who !== "") await sync.want({ by: who });
    await sync.now();
    if (ctx.get("link")?.state === "down") throw new Error(OFFLINE);
    await reload();
    return { before, after: hall.getSnapshot().data.records };
  };

  const setSyncCity = async (did: string): Promise<void> => {
    const pod = ctx.get("pod");
    if (!pod) throw new Error(NO_POD);
    const list = bookmarks(did || undefined).list();
    if (did === "") {
      if (list.some(isSyncCandidate)) throw new Error(NOT_RESIDENT_SYNC);
      await pod.setAnchor("");
      refreshEnv();
      return;
    }
    const target = list.find((p) => p.did === did);
    if (!target || !isSyncCandidate(target)) throw new Error(NOT_RESIDENT_SYNC);
    await pod.setAnchor(did);
    refreshEnv();
  };

  const leave = async (did: string): Promise<void> => {
    const passport = ctx.get("passport");
    if (!passport) throw new Error(OFFLINE);
    await passport.leave(did);
    await ctx.get("places")?.cityOf(did)?.refresh();
    const pod = ctx.get("pod");
    if (pod && pod.anchor() === did) {
      const remaining = (ctx.get("places")?.list() ?? []).find((p) => p.did !== did && isSyncCandidate(p));
      await pod.setAnchor(remaining?.did ?? "");
    }
    refreshEnv();
    await reload();
  };

  const closedCity = async (did: string): Promise<void> => {
    if (ctx.get("places")?.get(did)?.closed !== undefined) return;
    const held = await store.localQuery({ by: did, to: did, type: CITY_CARD_TYPE, key: CITY_CARD_KEY });
    if (cardOf(held.find((r) => r.header.by === did)?.body)?.closed === undefined) throw new Error(NOT_CLOSED);
  };

  const exportCity = async (did: string): Promise<readonly Uint8Array[]> => {
    await closedCity(did);
    const pod = ctx.get("pod");
    if (!pod) throw new Error(NO_POD);
    return pod.exportCar({ scope: "all", city: did, includeFiles: true });
  };

  const removeCity = async (did: string): Promise<number> => {
    await closedCity(did);
    const pod = ctx.get("pod");
    if (!pod) throw new Error(NO_POD);
    if (pod.anchor() === did) {
      const hasOtherOpenResident = (ctx.get("places")?.list() ?? []).some((p) => p.did !== did && isSyncCandidate(p));
      if (hasOtherOpenResident) throw new Error(SWITCH_SYNC_FIRST);
      await pod.setAnchor("");
    }
    const gone = await pod.removeCityData(did);
    refreshEnv();
    await reload();
    return gone;
  };

  let woken = false;
  let follow: (() => void) | undefined;
  const wake = (): void => {
    if (woken) return;
    woken = true;
    follow?.();
    void reload();
  };
  const shown: Source<Hall> = {
    getSnapshot: () => {
      wake();
      return hall.getSnapshot();
    },
    subscribe: (listener) => {
      wake();
      return hall.subscribe(listener);
    },
  };

  const bookmarks = (did?: string) => {
    const places = ctx.get("places");
    if (!places) throw new Error(NO_POD);
    if (did !== undefined && !places.get(did)) {
      throw Object.assign(new Error("City not found."), { word: "none", nextStep: "Run pol hall cities." });
    }
    if (ctx.get("nodeStorage", false) && !ctx.get("keys")?.seals()) {
      throw Object.assign(new Error("Sign in first."), { word: "auth", nextStep: "Run pol identity accounts and unlock an account." });
    }
    return places;
  };
  const syncBookmarks = async (mode: "read" | "write") => {
    if (!ctx.get("nodeStorage", false) || !me()) return;
    const pod = ctx.get("pod");
    if (!pod) throw new Error(NO_POD);
    await pod.syncPlaces(mode);
  };
  const quiet = async (did: string, on: boolean): Promise<void> => {
    bookmarks(did).note(did, { quiet: on });
    await syncBookmarks("write");
    refreshEnv();
  };
  const addCity = async (input: HallAddCityInput): Promise<void> => {
    bookmarks().add(input);
    await syncBookmarks("write");
    refreshEnv();
  };
  const forgetCity = async (did: string): Promise<{ readonly removed: boolean }> => {
    const removed = bookmarks(did).remove(did);
    if (removed) await syncBookmarks("write");
    refreshEnv();
    return { removed };
  };
  const setAppEnabled = async (id: string, on: boolean): Promise<void> => {
    await ctx.get("apps")?.setEnabled(id, on);
    refreshEnv();
  };
  const updateApp = async (id: string): Promise<void> => {
    await ctx.get("apps")?.update(id);
    refreshEnv();
  };
  const uninstallApp = async (id: string): Promise<void> => {
    await ctx.get("apps")?.uninstall(id);
    refreshEnv();
  };

  const ready = async (): Promise<void> => {
    await syncBookmarks("read");
    if (!woken) {
      woken = true;
      follow?.();
    }
    await reload();
  };
  const ops = {
    preferences: () => ctx.get("hallPreferences", false),
    recover,
    readSpace,
    quiet,
    forgetCity,
    leave,
    setSyncCity,
    exportCity,
    removeCity,
    setAppEnabled,
    updateApp,
    uninstallApp,
  };
  const model: HallModel = {
    sources: { hall: shown },
    commands: hallCommands({ snapshot: () => hall.getSnapshot(), ready, addCity, ...ops }),
  };

  refreshEnv();
  ctx.inject(["projections"], (c) => {
    const folded = c.projections.register(hallRecordsUnit());
    recordsSrc = folded;
    c.effect(() => {
      let ready = false;
      let unsub: (() => void) | undefined;
      follow = () => {
        unsub ??= folded.subscribe(() => {
          if (!ready) {
            ready = true;
            return;
          }
          void reload();
        });
      };
      if (woken) follow();
      return () => {
        unsub?.();
        follow = undefined;
        if (recordsSrc === folded) recordsSrc = undefined;
      };
    }, "app-hall.records");
  });
  ctx.on("keys/loaded", () => {
    refreshEnv();
    if (woken) void reload();
    if (spaceAsked) void readSpace();
  });
  ctx.on("apps/changed", () => refreshEnv());
  ctx.on("internal/service", (svcName) => {
    if (svcName.startsWith("svc.") || svcName === "pod" || svcName === "places" || svcName === "apps" || svcName === "city") {
      refreshEnv();
    }
  });
  ctx.on("places/changed", () => refreshEnv());
  ctx.on("city/changed", () => refreshEnv());
  ctx.on("pod/anchor", () => refreshEnv());
  ctx.provide("model.hall", model);
}
