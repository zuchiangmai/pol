// 设置: V0.2's 市政厅 (hall). A plugin that came with pol, in the boot group,
// so it uses the kernel's store, sync and files directly (zumind 0132). Its
// page is V0.2's view, drawn by the React layer (packages/ui/src/views/hall),
// which it hands an `api` (@pol/app-kit/views/hall) with ctx.views.show; the
// shell shows it at /settings, a section at /settings/hall/<section>. The view
// draws 语言, 数据 and 应用 itself and leaves V0.2's place hall.section for the
// sections others bring: 身份 (the shell, which holds the keys) and 服务
// (packages/app-services).
//
// The language is the page's: V0.2's i18n.js keeps the person's choice on
// this device, and the view picks it there; picking one applies it at once,
// with no reload (i18n.js applyPrefs, @pol/ui/words applyLanguages): the
// packs it needs are loaded, the React layer and the shell draw again in the
// new words, and these rows with them. What the plugin answers is what the
// device keeps, and reading it all again from the city's host.

import type { HallApi, HallCity, HallData, HallFiles, HallRecovered, HallSigned, HallSpace } from "@pol/app-kit/views/hall";
import type { RecordClient } from "@pol/device";
import { domain } from "@pol/ui/words";
import { findBlobRefs } from "@pol/zu";
import type { Context } from "cordis";
import pkg from "../package.json" with { type: "json" };

export const name = "app-hall";
export const about = {
  title: "语言与数据",
  summary: "界面用哪门语言；这台设备存着什么、存了多少",
  version: pkg.version,
  home: "/settings",
};
export const inject = ["views", "store"];

/** Where the sections are: the shell draws /settings/<name>/… with the plugin app-<name> (apps/web main.ts). */
export const HOME = "/settings/hall";

// The plugin's words (packages/ui words.ts): pol's own, in pol-hall.
const tPol = domain("pol-hall");

const OFFLINE = "无法连接到本城，请联网后再试。";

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

export function apply(ctx: Context): void {
  const store: RecordClient = ctx.store;
  const m = {
    data: { records: 0, mine: 0, pending: 0, refused: 0 } as HallData,
    /** Records held, by the city they are written to. */
    byCity: new Map<string, number>(),
    listeners: new Set<() => void>(),
    reading: undefined as Promise<void> | undefined,
    again: false,
    /** The records have been counted once: before that, the counts are not known, not zero. */
    counted: false,
  };
  const me = (): string => ctx.get("keys")?.did() ?? "";

  // The newest records the person signed here, read with the counts so the view has them as it draws.
  let signed: HallSigned[] = [];
  const count = async (): Promise<HallData> => {
    const who = me();
    const held = await store.query({ all: true });
    signed = held
      .filter((r) => who !== "" && r.header.by === who)
      .map((r) => ({ type: r.header.type, at: Number(r.header.at) }))
      .sort((a, b) => b.at - a.at)
      .slice(0, 20);
    const refused = store.refused();
    m.byCity = new Map();
    for (const r of held) if (r.header.to !== undefined) m.byCity.set(r.header.to, (m.byCity.get(r.header.to) ?? 0) + 1);
    return {
      records: held.length + refused.length,
      mine: held.filter((r) => r.header.by === who).length + refused.filter((r) => r.entry.header.by === who).length,
      pending: held.filter((r) => r.pending === true).length,
      refused: refused.length,
    };
  };
  // One count at a time, and once more when records changed during it.
  const reload = (): Promise<void> => {
    if (m.reading) {
      m.again = true;
      return m.reading;
    }
    m.reading = (async () => {
      try {
        do {
          m.again = false;
          m.data = await count();
          m.counted = true;
          for (const listener of [...m.listeners]) listener();
        } while (m.again);
      } catch (err) {
        ctx.logger("app-hall").warn(err);
      } finally {
        m.reading = undefined;
      }
    })();
    return m.reading;
  };

  const files = async (): Promise<HallFiles> => {
    const service = ctx.get("files");
    if (!service) return { kept: 0, pending: 0 };
    const cids = new Set<string>();
    for (const r of await store.query({ all: true })) if (r.body) for (const ref of findBlobRefs(r.body)) cids.add(ref.ref.toString());
    let kept = 0;
    let pending = 0;
    for (const cid of cids) {
      const state = await service.state(cid);
      if (state === "absent") continue;
      kept += 1;
      if (state === "pending") pending += 1;
    }
    return { kept, pending };
  };

  const recover = async (): Promise<HallRecovered> => {
    const sync = ctx.get("sync");
    if (!sync || ctx.get("link")?.state === "down") throw new Error(tPol(OFFLINE));
    await reload();
    const before = m.data.records;
    const who = me();
    // The person's own records are a set like any other: asked for once, it is read in full, and compared after that.
    if (who !== "") await sync.want({ by: who });
    await sync.now();
    if (ctx.get("link")?.state === "down") throw new Error(tPol(OFFLINE));
    await reload();
    return { before, after: m.data.records };
  };

  const space = async (): Promise<HallSpace | undefined> => {
    try {
      const mine = await ctx.get("garden")?.mine();
      return mine ? { used: mine.used, quota: mine.quota } : undefined;
    } catch {
      return undefined; // offline: the section says nothing about the space rather than something wrong
    }
  };

  // Who signs what, read at each ask: apps come and go without a record changing.
  const named = (list: readonly HallSigned[]): HallSigned[] => {
    const apps = ctx.get("apps");
    // The short name its title is said in (the view says it in the person's language): an app that came with pol by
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

  // 设置 › 城 (zumind 0157): the page's cities, how the person stands in each, and leaving one.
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
        records: m.byCity.get(p.did) ?? 0,
        lastCoordinator: who !== "" && holders.length === 1 && holders[0] === who,
      };
    });
  };
  const leave = async (did: string): Promise<void> => {
    // The passport signs the leaving (packages/app-passport `leave`): it is the plugin granted city/role.
    const passport = ctx.get("passport" as never) as { leave(city: string): Promise<void> } | undefined;
    if (!passport) throw new Error(tPol(OFFLINE));
    await passport.leave(did);
    await ctx.get("places")?.cityOf(did)?.refresh();
    await reload();
  };

  const api: HallApi = {
    me,
    city: () => ctx.get("city")?.now().label ?? "",
    space,
    signed: (n) => named(signed.slice(0, n)),
    settled: () => m.counted,
    apps: () => ctx.get("apps")?.list().length ?? 0,
    host: () => ctx.get("link")?.origin ?? "",
    data: () => m.data,
    files,
    recover,
    cities,
    quiet: (did, on) => ctx.get("places")?.note(did, { quiet: on }),
    forgetCity: (did) => ctx.get("places")?.remove(did) ?? false,
    leave,
    watch: (changed) => {
      m.listeners.add(changed);
      return () => m.listeners.delete(changed);
    },
  };

  void reload();
  store.watch({}, () => void reload());
  ctx.on("keys/loaded", () => void reload());
  ctx.on("places/changed", () => {
    for (const listener of [...m.listeners]) listener();
  });
  ctx.views.show("hall", api);
}
