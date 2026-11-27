// 设置: V0.2's 市政厅 (hall). A plugin that came with pol, in the boot group,
// so it runs with its real ctx and uses the kernel's store, sync and files
// directly (zumind 0132). It provides its model itself, as a DeepSeek Harness
// plugin provides its object layer's service: `model.hall` (model.ts), for as
// long as it stays loaded. Its interface plugin (client/) injects that
// service and draws 设置 at /settings, a section at /settings/hall/<section>:
// 城, 语言, 数据 and 应用 itself, and the place hall.section for the sections
// others bring, 身份 (the shell, which holds the keys) and 服务
// (packages/app-services).
//
// The model counts what the device keeps once 设置 first reads it, and again
// whenever records change here, reading this device alone: a device that never
// opens 设置 does not fold its records for it. The person's space is asked of
// the city's host only when 数据 asks for it (readSpace), and reading
// everything again from the host only when the person asks (recover). A part
// that did not change keeps its reference.

import { cell, type Source } from "@pol/app-kit/source";
import type {} from "@pol/app-passport";
import { CITY_CARD_KEY, CITY_CARD_TYPE, cardOf } from "@pol/contract/city";
import type { ProjectionSource } from "@pol/contract/projection";
import type { RecordClient } from "@pol/device";
import type {} from "@pol/pod";
import type { Context } from "cordis";
import pkg from "../package.json" with { type: "json" };
import {
  type Hall,
  type HallApp,
  type HallCity,
  type HallData,
  type HallModel,
  type HallSigned,
  NO_POD,
  NOT_CLOSED,
  OFFLINE,
  SIGNED_SHOWN,
} from "./model.ts";
import { foldHallRecords, type HallFoldView, hallRecordsUnit, signedBy } from "./unit.ts";

export const name = "app-hall";
export const about = {
  title: "语言与数据",
  summary: "界面用哪门语言；这台设备存着什么、存了多少",
  version: pkg.version,
  home: "/settings",
};
export const inject = ["store"];

/** The record types a row's grant lets it sign: its `keys.types`, matched exactly by the kernel (packages/device keys.ts). */
function signs(grants: Readonly<Record<string, unknown>>): readonly string[] {
  const keys = grants.keys;
  if (keys === null || typeof keys !== "object") return [];
  const types: unknown = (keys as Record<string, unknown>).types;
  return Array.isArray(types) ? types.filter((x): x is string => typeof x === "string") : [];
}

/**
 * The name of the app that signs `type`, from the rows that may: the installed apps, then the rows that came with pol
 * and have a page (the upgrade, which signs many kinds once, has none). When several may, the one that signs most
 * types of the same prefix is taken (arc/item: 档案馆 over the apps that also file into it).
 */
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

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** `next`, with each part that reads the same as in `was` kept as `was` had it; `was` itself when nothing changed. */
export function kept(was: Hall, next: Hall): Hall {
  const keep = <T>(a: T, b: T): T => (same(a, b) ? a : b);
  const hall: Hall = {
    settled: next.settled,
    data: keep(was.data, next.data),
    files: keep(was.files, next.files),
    signed: keep(was.signed, next.signed),
    space: keep(was.space, next.space),
    city: next.city,
    host: next.host,
    cities: keep(was.cities, next.cities),
    apps: keep(was.apps, next.apps),
    services: keep(was.services, next.services),
  };
  return (Object.keys(hall) as (keyof Hall)[]).every((k) => hall[k] === was[k]) ? was : hall;
}

const DAY = 86_400_000;

const NOTHING: HallData = { records: 0, mine: 0, pending: 0, refused: 0 };

export function apply(ctx: Context): void {
  const store: RecordClient = ctx.store;
  const me = (): string => ctx.get("keys")?.did() ?? "";
  const hall = cell<Hall>({
    settled: false,
    data: NOTHING,
    files: undefined,
    signed: [],
    space: undefined,
    city: "",
    host: "",
    cities: [],
    apps: [],
    services: [],
  });
  const put = (part: Partial<Hall>): void => hall.set(kept(hall.getSnapshot(), { ...hall.getSnapshot(), ...part }));

  /** Records held, by the city they are written to. */
  let byCity: ReadonlyMap<string, number> = new Map();
  /** For each closed city the person lived in, how many days they lived there (read with the counts). */
  let days: ReadonlyMap<string, number> = new Map();
  /** The person's newest signed records, before they are named by the app that signs them. */
  let newest: HallSigned[] = [];
  /** Registered pure fold unit when projections is available. */
  let recordsSrc: ProjectionSource<HallFoldView> | undefined;

  // Who signs what, read as the records are counted and when the apps change: apps come and go without a record changing.
  const named = (list: readonly HallSigned[]): HallSigned[] => {
    const apps = ctx.get("apps");
    // The short name its title is said in (the page says it in the person's language): an app that came with pol by
    // its name, a plugin that came with pol by its row's id (app-passport: passport); a resident's app has none.
    const rows = [
      ...(apps?.list() ?? []).map((a) => ({ title: a.title, name: a.publisher === "pol" ? a.name : undefined, signs: signs(a.grants) })),
      ...(apps?.shipped() ?? [])
        .filter((r) => r.home !== undefined)
        .map((r) => ({ title: r.title, name: r.id.replace(/^app-/, ""), signs: signs(r.grants) })),
    ];
    return list.map((r) => {
      const app = appFor(r.type, rows);
      return app === undefined ? r : { ...r, app: app.title, ...(app.name === undefined ? {} : { appName: app.name }) };
    });
  };

  /** A closed city's `closed`, and the days the person lived there when known. */
  const stayIn = (did: string, closed: number | undefined): Pick<HallCity, "closed" | "days"> => {
    if (closed === undefined) return {};
    const n = days.get(did);
    return n === undefined ? { closed } : { closed, days: n };
  };

  // 设置 › 城 (zumind 0157): the page's cities, how the person stands in each, and how much of each this device holds.
  const cities = (): HallCity[] => {
    const places = ctx.get("places");
    const who = me();
    return (places?.list() ?? []).map((p) => {
      const holders = places?.cityOf(p.did)?.now().holders.coordinator ?? [];
      return {
        did: p.did,
        name: p.name || p.handle || `…${p.did.slice(-6)}`,
        ...(p.about === undefined ? {} : { about: p.about }),
        ...(p.host === undefined ? {} : { host: p.host }),
        ...(p.standing === undefined ? {} : { standing: p.standing }),
        own: p.own,
        shown: p.shown,
        quiet: p.quiet === true,
        records: byCity.get(p.did) ?? 0,
        lastCoordinator: who !== "" && holders.length === 1 && holders[0] === who,
        ...stayIn(p.did, p.closed),
      };
    });
  };

  // What the city is called and where its host is: read as the records are counted, and when the city changes.
  const where = (): Pick<Hall, "city" | "host"> => ({ city: ctx.get("city")?.now().label ?? "", host: ctx.get("link")?.origin ?? "" });

  // Installed apps on this device and currently active city/device services, for 设置 › 应用.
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

  const servicesNow = (): string[] =>
    (ctx.get("services")?.list() ?? [])
      .filter((s) => s.active !== undefined)
      .map((s) => s.name)
      .sort();

  // How long the person lived in each closed city (zumind 0184): from becoming a resident to leaving, or to the day
  // it closed, whichever came first, as the passport's page in the past says it. Read from this device alone.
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

  // Counts what this device holds: reads the pure fold unit (or folds store directly when projections is absent)
  // and queries blob states for referenced files (this device's own word).
  const count = async (): Promise<Partial<Hall>> => {
    const who = me();
    const folded = recordsSrc ? await recordsSrc.settled() : foldHallRecords(await store.query({ all: true }));
    const refused = store.refused();
    newest = signedBy(folded, who, SIGNED_SHOWN);
    byCity = folded.byCity;
    days = await stays();
    const data: HallData = {
      records: folded.total + refused.length,
      mine: (folded.byAuthorCount.get(who) ?? 0) + refused.filter((r) => r.entry.header.by === who).length,
      pending: folded.pending,
      refused: refused.length,
    };
    const service = ctx.get("files");
    let files: Hall["files"];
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
    return { settled: true, data, files, signed: named(newest), cities: cities(), apps: appsNow(), services: servicesNow(), ...where() };
  };

  // One count at a time, and once more when records changed during it.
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
          put(await count());
        } while (again);
      } catch (err) {
        ctx.logger("app-hall").warn(err);
      } finally {
        reading = undefined;
      }
    })();
    return reading;
  };

  // The person's space: asked of the city's host when 数据 asks for it, and again for the next person once asked.
  let spaceAsked = false;
  const readSpace = async (): Promise<void> => {
    spaceAsked = true;
    let space: Hall["space"];
    try {
      const mine = await ctx.get("garden")?.mine();
      space = mine ? { used: mine.used, quota: mine.quota } : undefined;
    } catch {
      space = undefined; // offline: the section says nothing about the space rather than something wrong
    }
    put({ space });
  };

  const recover = async (): Promise<{ before: number; after: number }> => {
    const sync = ctx.get("sync");
    if (!sync || ctx.get("link")?.state === "down") throw new Error(OFFLINE);
    await reload();
    const before = hall.getSnapshot().data.records;
    const who = me();
    // The person's own records are a set like any other: asked for once, it is read in full, and compared after that.
    if (who !== "") await sync.want({ by: who });
    await sync.now();
    if (ctx.get("link")?.state === "down") throw new Error(OFFLINE);
    await reload();
    return { before, after: hall.getSnapshot().data.records };
  };

  const leave = async (did: string): Promise<void> => {
    // The passport signs the leaving (packages/app-passport `leave`): it is the plugin granted city/role.
    const passport = ctx.get("passport");
    if (!passport) throw new Error(OFFLINE);
    await passport.leave(did);
    await ctx.get("places")?.cityOf(did)?.refresh();
    await reload();
  };

  /** A closed city, by its DID, as the page keeps it; what only a closed city's page does is refused for any other. */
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
    const gone = await pod.removeCityData(did);
    await reload();
    return gone;
  };

  // The counts start when something first reads the hall: 设置's page, not the device coming up.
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

  const model: HallModel = {
    sources: { hall: shown },
    recover,
    readSpace,
    quiet: async (did, on) => ctx.get("places")?.note(did, { quiet: on }),
    forgetCity: async (did) => ctx.get("places")?.remove(did) ?? false,
    leave,
    exportCity,
    removeCity,
    setAppEnabled: async (id, on) => {
      await ctx.get("apps")?.setEnabled(id, on);
      put({ apps: appsNow() });
    },
    updateApp: async (id) => {
      await ctx.get("apps")?.update(id);
      put({ apps: appsNow() });
    },
    uninstallApp: async (id) => {
      await ctx.get("apps")?.uninstall(id);
      put({ apps: appsNow() });
    },
  };

  put({ apps: appsNow(), services: servicesNow() });
  ctx.inject(["projections"], (c) => {
    const folded = c.projections.register(hallRecordsUnit());
    recordsSrc = folded;
    c.effect(() => {
      let ready = false;
      let unsub: (() => void) | undefined;
      // Following the fold starts it: only once the hall is read.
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
    if (woken) void reload();
    if (spaceAsked) void readSpace();
  });
  ctx.on("apps/changed", () => put({ signed: named(newest), apps: appsNow() }));
  ctx.on("internal/service", (svcName) => {
    if (svcName.startsWith("svc.")) put({ services: servicesNow() });
  });
  ctx.on("places/changed", () => put({ cities: cities() }));
  ctx.on("city/changed", () => put({ cities: cities(), ...where() }));
  ctx.provide("model.hall", model);
}
