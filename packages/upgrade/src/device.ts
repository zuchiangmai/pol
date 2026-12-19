import { type ClockLike, clockNow } from "@pol/app-kit";
import { field, fields, type LiveFields, readLive } from "@pol/boot/config";
import type { CityService, CityView, DataService, HeldRecord, LinkService, RecordClient, RequestOptions } from "@pol/device";
import { bodyCid, type Cid, heldAt, orderChain, parseRoleBody, ROLE_TYPE, type ValueMap } from "@pol/zu";
import { type Context, Service } from "cordis";
import { claimsOf, type Found, type OldResolution, resolveOld } from "./continuity.ts";
import { type Conversion, type ConvertContext, convert } from "./convert.ts";
import { type AtPath, BY_OFFICE, settled } from "./convert-sola.ts";
import { collect, type Line, withheld } from "./corpus.ts";
import { type GuideApi, guideModel, type UpgradeGuideModel, upgradeGuide } from "./guide.ts";
import { keysOf, type OldIdentity } from "./identity.ts";
import { type LinkAnswer, type Preview, RECARRY_MS, type Standing, type Table, type UpgradeModel, upgradeModel } from "./model.ts";
import { listOld, type OldEntry } from "./old.ts";
import { type OldApps, oldApps } from "./old-apps.ts";
import { type Prepared, preparedOf } from "./prepared.ts";
import {
  didLogs,
  FROM_TYPE,
  fromBody,
  type ItemVerdict,
  keyCheckOf,
  type LinkRefusal,
  parseItems,
  parseSola,
  parseTrashed,
  ROSTER_TYPE,
  type Role,
  readFrom,
  readRoster,
  successorStatement,
} from "./records.ts";
import { type OpenedOwn, openOwn } from "./sealed-v02.ts";
import { upgradeRolesUnit } from "./unit.ts";

export * from "./continuity.ts";
export type { Line } from "./corpus.ts";
export * from "./identity.ts";
export * from "./old.ts";
export * from "./oldKey.ts";

declare module "cordis" {
  interface Context {
    upgrade: UpgradeService;
  }
}

import {
  type Carried,
  findOld,
  GUIDE,
  hostWord,
  isMap,
  MAX_PAGES,
  type ModelSide,
  NAME_TYPE,
  type Office,
  pathOf,
  ROLES,
  readLink,
  readOld,
  readTable,
  SETTINGS,
  TABLE_TYPE,
  type UpgradeConfig,
  WRITE_BATCH,
  WRITES,
} from "./device-old.ts";

export { type Carried, findOld, GUIDE, type ModelSide, NAME_TYPE, readOld, TABLE_TYPE, type UpgradeConfig, WRITES };

export class UpgradeService extends Service {
  static readonly inject = ["store", "keys"];
  static readonly Config = fields<UpgradeConfig>({
    v02City: field.string(""),
    recarryMs: field.volatile(field.integer(0, 30 * 86_400_000, RECARRY_MS)),
  });

  private readonly config: LiveFields<UpgradeConfig>;
  private readonly own: {
    readonly query: RecordClient["query"];
    readonly write: RecordClient["write"];
    readonly writeAll: RecordClient["writeAll"];
    readonly unsent: () => number;
    readonly did: () => string | undefined;
    readonly pub: () => string | undefined;
    readonly get: (path: string, options?: RequestOptions) => Promise<Response> | undefined;
    readonly online: () => boolean;
    readonly sync: (q: { readonly to: string; readonly type: string }) => Promise<void>;
    readonly city: () => CityService | undefined;
    readonly data: () => DataService | undefined;
    readonly now: () => number;
    readonly debug: (err: unknown) => void;
  };
  private readonly w: {
    readonly forOffice: Map<string, { readonly did: string; readonly list: Map<string, Conversion> }>;
    roleChanges: number;
    signing: Promise<void>;
    readonly due: Set<string>;
    model: UpgradeModel | undefined;
    guide: UpgradeGuideModel | undefined;
    show: ((guide: GuideApi) => void) | undefined;
    readonly tables: Map<string, Table>;
  } = {
    forOffice: new Map(),
    roleChanges: 0,
    signing: Promise.resolve(),
    due: new Set(),
    model: undefined,
    guide: undefined,
    show: undefined,
    tables: new Map(),
  };

  constructor(ctx: Context, config: LiveFields<UpgradeConfig>) {
    super(ctx, "upgrade");
    this.config = config;
    this.own = {
      query: (q) => (ctx.store as RecordClient).query(q),
      write: (input) => (ctx.store as RecordClient).write(input),
      writeAll: (inputs) => (ctx.store as RecordClient).writeAll(inputs),
      unsent: () => {
        const did = ctx.get("keys")?.did();
        const store = ctx.get("store") as RecordClient | undefined;
        return did === undefined || !store ? 0 : store.pending().filter((e) => e.header.by === did).length;
      },
      did: () => ctx.get("keys")?.did(),
      pub: () => ctx.get("keys")?.pub(),
      get: (path, options) => (ctx.get("link") as LinkService | undefined)?.request(path, {}, options),
      online: () => (ctx.get("link") as LinkService | undefined)?.state !== "down",
      sync: async (q) => {
        await ctx.get("sync")?.now(q);
      },
      city: () => ctx.get("city") as CityService | undefined,
      data: () => ctx.get("data") as DataService | undefined,
      now: () => clockNow(ctx.get("clock") as ClockLike | undefined),
      debug: (err) => ctx.logger("upgrade").debug(err),
    };
    ctx.inject(["projections"], (c) => {
      const source = c.projections.register(upgradeRolesUnit());
      let seen = false;
      let last: ReadonlyMap<string, string> = new Map();
      c.effect(
        () =>
          source.subscribe(() => {
            const next = source.getSnapshot();
            if (!seen) {
              seen = true;
              last = next;
              for (const city of this.w.forOffice.keys()) if (next.has(city)) this.soon(city);
              return;
            }
            const changed = new Set<string>();
            for (const [city, sig] of next) if (last.get(city) !== sig) changed.add(city);
            for (const city of last.keys()) if (!next.has(city)) changed.add(city);
            last = next;
            if (changed.size === 0) return;
            this.w.roleChanges += changed.size;
            for (const city of changed) {
              if (this.w.forOffice.has(city)) this.soon(city);
            }
            const active = this.w.model?.city;
            if (active !== undefined && changed.has(active)) this.w.model?.wake("city");
          }),
        "upgrade.roles",
      );
    });
    ctx.on("link/state", (state, was, origin) => {
      const link = ctx.get("link");
      if (origin !== undefined && link !== undefined && origin !== link.origin) return;
      if (state === "up" && was === "down") this.w.model?.wake("link");
    });
    ctx.effect(
      () => () => {
        this.w.guide?.stop();
        this.w.model?.stop();
      },
      "upgrade model",
    );
    const w = this.w;
    ctx.use({
      name: GUIDE,
      apply(own: Context) {
        let provided: (() => void) | undefined;
        const show = (guide: GuideApi): void => {
          provided?.();
          provided = own.provide("model.upgrade", guideModel(guide));
        };
        w.show = show;
        if (w.guide) show(w.guide);
        own.effect(
          () => () => {
            if (w.show === show) w.show = undefined;
          },
          "upgrade guide",
        );
      },
    });
  }

  private me(): string {
    const did = this.own.did();
    if (!did) throw new Error("the keys are locked");
    return did;
  }

  private async put(type: string, key: string, to: string, body: ValueMap): Promise<boolean> {
    const live = (await this.own.query({ by: this.me(), type, key })).filter((r) => r.header.to === to);
    if (live.some((r) => r.header.body?.equals(bodyCid(body)) || (r.body !== undefined && r.body.v02 === undefined))) return false;
    if (live.length === 0) {
      const all = await this.own.query({ by: this.me(), type, key, all: true });
      if (all.some((r) => r.header.to === to && r.header.body === null)) return false;
    }
    await this.own.write({ type, key, to, body });
    return true;
  }

  private async atPath(type: string, key: string, to: string): Promise<AtPath[]> {
    const held = (await this.own.query({ type, key })).filter((r) => r.header.to === to);
    const out = held.map((r) => ({ by: r.header.by, at: Number(r.header.at), v02: r.body?.v02 !== undefined }));
    const me = this.me();
    if (!out.some((r) => r.by === me)) {
      const all = await this.own.query({ by: me, type, key, all: true });
      const removed = all.find((r) => r.header.to === to && r.header.body === null);
      if (removed) out.push({ by: me, at: Number(removed.header.at), v02: false });
    }
    return out;
  }

  private async office(cityDid: string): Promise<Office | undefined> {
    const city = this.own.city();
    if (!city || city.now().did !== cityDid) return undefined;
    const view = await city.refresh({ force: true }).catch(() => city.now());
    const terms = view.terms;
    if (!view.loaded || terms === undefined) return undefined;
    const me = this.me();
    const held = terms.filter((t) => t.who === me && (t.role === "curator" || t.role === "coordinator") && t.until === undefined);
    return {
      counts: (did, at) => heldAt(terms, did, "curator", at) || heldAt(terms, did, "coordinator", at),
      since: held.length === 0 ? undefined : Math.min(...held.map((t) => t.from)),
    };
  }

  private async byOffice(c: Conversion, office: Office | undefined): Promise<"written" | "same" | "wait"> {
    if (settled(c.type, this.me(), await this.atPath(c.type, c.key, c.to), office?.counts ?? (() => false))) return "same";
    if (office?.since === undefined) return "wait";
    await this.own.write({ type: c.type, key: c.key, to: c.to, body: c.body, at: Math.max(this.own.now(), office.since) });
    return "written";
  }

  private note(city: string, gated: readonly Conversion[], waiting: readonly Conversion[]): void {
    const did = this.me();
    const had = this.w.forOffice.get(city);
    const list = had?.did === did ? had.list : new Map<string, Conversion>();
    for (const c of gated) list.delete(pathOf(c));
    for (const c of waiting) list.set(pathOf(c), c);
    if (list.size === 0) this.w.forOffice.delete(city);
    else this.w.forOffice.set(city, { did, list });
  }

  private soon(city: string): void {
    const w = this.w;
    if (w.due.has(city)) return;
    w.due.add(city);
    w.signing = w.signing
      .then(async () => {
        w.due.delete(city);
        const waiting = w.forOffice.get(city);
        if (!waiting || waiting.did !== this.own.did()) return;
        const office = await this.office(city);
        if (office?.since === undefined) return;
        for (const [path, c] of waiting.list) if ((await this.byOffice(c, office)) !== "wait") waiting.list.delete(path);
        if (waiting.list.size === 0 && w.forOffice.get(city) === waiting) w.forOffice.delete(city);
      })
      .catch((err: unknown) => this.own.debug(err));
  }

  async carryOwn(old: OldIdentity, lines: readonly Line[]): Promise<OpenedOwn> {
    const got = await openOwn(old, lines);
    const keys = this.ctx.get("keys");
    if (!keys?.seals()) return got;
    const keep = async (name: string, value: ValueMap): Promise<void> => {
      const slot = this.ctx.store.sealed(name);
      const [newest] = await slot.read();
      if (newest && JSON.stringify(newest) === JSON.stringify(value)) return;
      await slot.write(value);
    };
    if (got.people.length > 0) await keep("people", { v: 1, from: old.id, records: [...got.people] });
    if (got.own.length > 0) await keep("own", { v: 1, from: old.id, records: [...got.own] });
    return got;
  }

  async fromHost(oldId: string): Promise<Line[]> {
    try {
      const res = await this.own.get(`/.well-known/pol-upgrade/v02/${oldId}`);
      if (!res) return [];
      const { recs } = (await res.json()) as { recs?: { raw?: unknown; tags?: unknown }[] };
      const lines: Line[] = [];
      for (const r of recs ?? []) {
        if (typeof r.raw !== "string") continue;
        const tags = Array.isArray(r.tags) ? r.tags.filter((t): t is string => typeof t === "string") : [];
        for (const tag of tags.length > 0 ? tags : [""]) lines.push({ tag, raw: r.raw });
      }
      return lines;
    } catch {
      return [];
    }
  }

  async preparedFromHost(oldId: string): Promise<ReadonlyMap<string, Prepared> | "unknown"> {
    try {
      const res = await this.own.get(`/.well-known/pol-upgrade/prepared/${oldId}`);
      if (!res) return new Map();
      if (!res.ok) return res.status === 404 ? new Map() : "unknown";
      const { garden } = ((await res.json()) ?? {}) as { garden?: unknown };
      const at = (garden as { at?: unknown } | null)?.at;
      const g = garden ? preparedOf(oldId, garden, typeof at === "number" ? at : 0) : undefined;
      return g ? new Map([[oldId, g]]) : new Map();
    } catch (err) {
      return (err as { word?: unknown } | null)?.word === "none" ? new Map() : "unknown";
    }
  }

  async verdictsFromHost(): Promise<{ items?: Map<string, ItemVerdict>; trashed?: Set<string>; sola?: Set<string> }> {
    try {
      const res = await this.own.get("/.well-known/pol-upgrade/items");
      if (!res?.ok) return {};
      const { items, trashed, sola } = (await res.json()) as { items?: unknown; trashed?: unknown; sola?: unknown };
      return {
        ...(items === null || items === undefined ? {} : { items: parseItems(items) }),
        ...(trashed === null || trashed === undefined ? {} : { trashed: parseTrashed(trashed) }),
        ...(sola === null || sola === undefined ? {} : { sola: parseSola(sola) }),
      };
    } catch {
      return {};
    }
  }

  async link(old: OldIdentity, cityDid: string): Promise<boolean> {
    const did = this.me();
    const held = await this.own.query({ by: did, type: FROM_TYPE, key: old.id });
    const { statement } = await keysOf(old);
    const mine = `did:key:${statement.pub}`;
    const same = (_id: string, key: string) =>
      key === mine ? ({ ok: true, check: "did" } as const) : ({ ok: false, code: "key-not-current" } as const);
    if (held.some((r) => r.body && readFrom(r.header, r.body, same).ok)) return false;
    const said = await this.hostCity();
    if (said !== undefined && said !== cityDid) {
      throw new Error(`this page is in ${cityDid}, but its host runs ${said}: open the page again before linking`);
    }
    const text = await successorStatement(statement, old.id, did, this.own.now());
    return this.put(FROM_TYPE, old.id, cityDid, fromBody(old.id, text));
  }

  private async hostCity(): Promise<string | undefined> {
    try {
      const res = await this.own.get("/.well-known/pol-city");
      if (!res?.ok) return undefined;
      const said = ((await res.json()) as { did?: unknown } | null)?.did;
      return typeof said === "string" ? said : undefined;
    } catch {
      return undefined;
    }
  }

  private async linkWord(oldId: string): Promise<LinkAnswer | "absent" | undefined> {
    try {
      const res = await this.own.get(`/.well-known/pol-upgrade/link/${oldId}`);
      return res?.ok ? readLink(await res.json()) : undefined;
    } catch (err) {
      return (err as { word?: unknown } | null)?.word === "none" ? "absent" : undefined;
    }
  }

  async linkStatus(oldId: string): Promise<LinkAnswer | undefined> {
    const word = await this.linkWord(oldId);
    return word === "absent" ? undefined : word;
  }

  async find(cityDid: string, oldId: string, pub: string): Promise<Found> {
    const claims: string[] = [];
    let reached = false;
    let linked: Found["linked"];
    try {
      let from: string | undefined;
      for (let page = 0; page < MAX_PAGES; page++) {
        const params = new URLSearchParams({ to: cityDid, type: FROM_TYPE });
        if (from !== undefined) params.set("from", from);
        const res = await this.own.get(`/.well-known/zu-recs?${params}`, { always: true });
        if (!res) break;
        const read = claimsOf(new Uint8Array(await res.arrayBuffer()), oldId, pub);
        claims.push(...read.claims.filter((did) => !claims.includes(did)));
        if (read.next === undefined) {
          reached = true;
          break;
        }
        from = read.next;
      }
    } catch {
      reached = false;
    }
    if (reached) {
      const word = await this.linkWord(oldId);
      if (word === undefined) reached = false;
      else if (word !== "absent" && word.state === "linked")
        linked = { did: word.did, ...(word.key === undefined ? {} : { key: word.key }) };
    }
    if (reached) await this.own.sync({ to: cityDid, type: FROM_TYPE }).catch(() => undefined);
    const verified = await this.own.query({ to: cityDid, type: FROM_TYPE });
    return { verified, reached, claims, ...(linked ? { linked } : {}) };
  }

  async preview(oldId: string): Promise<Preview | undefined> {
    try {
      const res = await this.own.get(`/.well-known/pol-upgrade/person/${oldId}`);
      if (!res?.ok) return undefined;
      const got: unknown = await res.json();
      if (!isMap(got) || got.id !== oldId) return undefined;
      const link = readLink(got.link);
      if (!link) return undefined;
      const count = (n: unknown): number => (typeof n === "number" && Number.isSafeInteger(n) && n >= 0 ? n : 0);
      const roles: readonly unknown[] = Array.isArray(got.roles) ? got.roles : [];
      const handle = isMap(got.handle) ? got.handle : undefined;
      return {
        id: oldId,
        ...(typeof got.name === "string" && got.name !== "" ? { name: got.name } : {}),
        member: got.member === true,
        roles: ROLES.filter((r) => roles.includes(r)),
        records: count(got.records),
        waiting: count(got.waiting),
        office: count(got.office),
        ...(handle && typeof handle.name === "string" && typeof handle.id === "string" && typeof handle.at === "number"
          ? { handle: { name: handle.name, id: handle.id, at: handle.at } }
          : {}),
        link,
      };
    } catch {
      return undefined;
    }
  }

  who(): { did: string; pub: string } | undefined {
    const did = this.own.did();
    const pub = this.own.pub();
    return did === undefined || pub === undefined ? undefined : { did, pub };
  }

  async ownLinks(cityDid: string): Promise<string[]> {
    const did = this.own.did();
    if (did === undefined) return [];
    const held = (await this.own.query({ by: did, type: FROM_TYPE })).filter((r) => r.header.to === cityDid && r.body);
    held.sort((a, b) => Number(BigInt(a.header.at) - BigInt(b.header.at)));
    return [...new Set(held.map((r) => r.header.key))];
  }

  async ownLink(cityDid: string, oldId: string): Promise<"none" | "unsent" | "sent"> {
    const did = this.own.did();
    if (did === undefined) return "none";
    const held = (await this.own.query({ by: did, type: FROM_TYPE, key: oldId })).filter((r) => r.header.to === cityDid && r.body);
    if (held.length === 0) return "none";
    return held.every((r) => r.pending) ? "unsent" : "sent";
  }

  private async rosterOf(cityDid: string): Promise<readonly { readonly id: string; readonly roles: readonly Role[] }[] | undefined> {
    const roster = (await this.own.query({ by: cityDid, type: ROSTER_TYPE })).find((r) => r.header.to === cityDid && r.body);
    return roster?.body ? readRoster(roster.body)?.members : undefined;
  }

  private async town(
    cityDid: string,
    force = false,
  ): Promise<{
    view: CityView | undefined;
    held: HeldRecord[];
    latest: Cid | undefined;
    asked: Standing["asked"];
  }> {
    const me = this.me();
    const city = this.own.city();
    const view = city && city.now().did === cityDid ? await city.refresh({ force }).catch(() => city.now()) : undefined;
    const held = await this.own.query({ to: cityDid, type: ROLE_TYPE, all: true });
    const { chain } = orderChain(held.map((r) => ({ cid: r.cid, header: r.header, body: r.body && parseRoleBody(r.body) })));
    let asked: Standing["asked"] = "no";
    for (const r of chain)
      if (r.header.by === me && r.body?.kind === "resident" && r.body.who === me) asked = r.body.ok ? "waiting" : "left";
    return { view: view?.me === me ? view : undefined, held, latest: chain.at(-1)?.cid, asked };
  }

  async standing(cityDid: string, oldId: string): Promise<Standing> {
    const { view, held, asked } = await this.town(cityDid);
    const resident = view?.resident === true;
    const roster = await this.rosterOf(cityDid);
    const member = roster?.find((m) => m.id === oldId);
    const given = (member?.roles ?? []).filter((role) =>
      held.some((r) => r.header.by === cityDid && r.header.key === `v02-${role}-${oldId}` && r.body !== undefined),
    );
    return {
      loaded: view?.loaded === true,
      ...(roster ? { roster: { member: member !== undefined, roles: member?.roles ?? [] } } : {}),
      resident,
      roles: resident ? [...(view?.roles ?? [])] : [],
      given,
      asked: resident ? "no" : asked,
    };
  }

  async join(cityDid: string): Promise<"signed" | "resident" | "waiting" | "left"> {
    const me = this.me();
    for (let attempt = 0; ; attempt++) {
      const town = await this.town(cityDid, true);
      if (town.view?.resident === true) return "resident";
      if (town.asked !== "no") return town.asked;
      try {
        await this.own.write({
          type: ROLE_TYPE,
          key: `join-${this.own.now()}`,
          to: cityDid,
          body: { who: me, kind: "resident", ok: true },
          prev: town.latest ? [town.latest] : [],
        });
        return "signed";
      } catch (err) {
        if ((err as { word?: unknown } | null)?.word !== "stale" || attempt > 0) throw err;
      }
    }
  }

  async nameOf(cityDid: string): Promise<string | undefined> {
    const did = this.own.did();
    if (did === undefined) return undefined;
    const mine = (await this.own.query({ by: did, to: cityDid, type: NAME_TYPE })).filter((r) => r.body !== undefined && !r.pending);
    return mine.sort((a, b) => Number(BigInt(b.header.at) - BigInt(a.header.at)))[0]?.header.key;
  }

  async holderOf(name: string): Promise<string | undefined> {
    try {
      const res = await this.own.get(`/.well-known/pol-garden/name/${encodeURIComponent(name)}`);
      if (!res) throw new Error("no link to the city's host");
      return (await res.text()).trim();
    } catch (err) {
      if ((err as { word?: unknown } | null)?.word === "none") return undefined;
      throw err;
    }
  }

  async takeName(cityDid: string, name: string, from?: { readonly id: string; readonly at: number }): Promise<boolean> {
    const held = await this.own.query({ by: this.me(), type: NAME_TYPE, key: name });
    if (held.some((r) => r.header.to === cityDid && r.body !== undefined && !r.pending)) return false;
    if (from && !held.some((r) => r.header.to === cityDid)) {
      const all = await this.own.query({ by: this.me(), type: NAME_TYPE, key: name, all: true });
      if (all.some((r) => r.header.to === cityDid && r.header.body === null)) return false;
    }
    const body: ValueMap = from ? { v02: { id: from.id, at: from.at } } : {};
    await this.own.write({ type: NAME_TYPE, key: name, to: cityDid, body, confirmed: true });
    return true;
  }

  listOld(idb?: IDBFactory): Promise<OldEntry[]> {
    return listOld(idb);
  }

  resolveOld(cityDid: string, old: OldIdentity, isCurrentKey: (did: string, pub: string) => Promise<boolean>): Promise<OldResolution> {
    return resolveOld(old, {
      find: (oldId, pub) => this.find(cityDid, oldId, pub),
      isCurrentKey,
    });
  }

  oldApps(lines: Iterable<Line>, oldId: string): OldApps {
    return oldApps(lines, oldId);
  }

  model(side: ModelSide): UpgradeModel {
    const w = this.w;
    if (w.model) {
      if (w.model.city !== side.city) throw new Error(`the upgrade's steps are of ${w.model.city}, not of ${side.city}`);
      return w.model;
    }
    const own = this.own;
    const config = this.config;
    const city = side.city;
    const browser = typeof indexedDB !== "undefined";
    w.model = upgradeModel({
      city,
      submit: (did, op) => side.submit(did, op),
      isCurrentKey: (did, pub) => side.isCurrentKey(did, pub),
      keep: (held) => side.keep(held),
      ...(side.apps ? { apps: side.apps } : {}),
      olds: side.olds ?? (() => (browser ? listOld() : Promise.resolve([]))),
      readOld: side.readOld ?? ((oldId) => (browser ? readOld(oldId) : Promise.resolve([]))),
      me: () => this.who(),
      upgrade: {
        find: (oldId, pub) => this.find(city, oldId, pub),
        link: (old) => this.link(old, city),
        ownLink: (oldId) => this.ownLink(city, oldId),
        ownLinks: () => this.ownLinks(city),
        linkStatus: (oldId) => this.linkStatus(oldId),
        preview: (oldId) => this.preview(oldId),
        standing: (oldId) => this.standing(city, oldId),
        join: () => this.join(city),
        nameOf: () => this.nameOf(city),
        holderOf: (name) => this.holderOf(name),
        takeName: (name, from) => this.takeName(city, name, from),
        fromHost: (oldId) => this.fromHost(oldId),
        carryOver: (oldId, lines, progress) => this.carryOver(oldId, city, lines, { names: false, ...(progress ? { progress } : {}) }),
        unsent: () => this.own.unsent(),
        carryOwn: (old, lines) => this.carryOwn(old, lines),
      },
      table: {
        async load() {
          const data = own.data();
          if (!data) return w.tables.get(city);
          return readTable((await data.read(TABLE_TYPE)).find((item) => item.key === city)?.value, city);
        },
        async save(table) {
          const data = own.data();
          if (!data) {
            if (table) w.tables.set(city, table);
            else w.tables.delete(city);
          } else if (table) await data.write(TABLE_TYPE, city, JSON.parse(JSON.stringify(table)) as ValueMap);
          else await data.remove(TABLE_TYPE, city);
        },
      },
      online: () => own.online(),
      later: (fn, ms) => {
        const timer = setTimeout(fn, ms);
        return () => clearTimeout(timer);
      },
      now: () => own.now(),
      get recarryMs() {
        return readLive(config.recarryMs);
      },
      debug: (err) => own.debug(err),
    });
    w.guide = upgradeGuide(w.model, {
      olds: side.olds ?? (() => (browser ? listOld() : Promise.resolve([]))),
      debug: (err) => own.debug(err),
    });
    w.show?.(w.guide);
    return w.model;
  }

  async v02CityOf(cityDid: string): Promise<string | undefined> {
    if (this.config.v02City !== "") return this.config.v02City;
    const rosters = await this.own.query({ by: cityDid, type: ROSTER_TYPE });
    return rosters.find((r) => r.header.to === cityDid)?.header.key;
  }

  async carryOver(
    oldId: string,
    cityDid: string,
    lines: readonly Line[],
    options: {
      readonly names?: boolean;
      readonly progress?: (signed: number, total: number) => void;
    } = {},
  ): Promise<Carried> {
    await this.w.signing;
    const corpus = collect(lines);
    const keyCheck = keyCheckOf(didLogs(corpus));
    const links = new Map<string, string>();
    let held = false;
    let why: LinkRefusal = "not-a-link";
    for (const r of await this.own.query({ to: cityDid, type: FROM_TYPE })) {
      if (!r.body) continue;
      const link = readFrom(r.header, r.body, keyCheck);
      if (link.ok && !links.has(link.id)) links.set(link.id, link.did);
      if (r.header.by === this.me() && r.header.key === oldId) {
        if (link.ok) held = true;
        else why = link.code;
      }
    }
    if (!held) return { written: 0, same: 0, plan: { done: [], waiting: [] }, forOffice: [], refused: why };
    links.set(oldId, this.me());
    const city = await this.v02CityOf(cityDid);
    if (city === undefined) throw new Error("the city has signed no v02/roster: which V0.2 city it was is not known here");
    const { items, trashed, sola } = await this.verdictsFromHost();
    const prepared = await this.preparedFromHost(oldId);
    const roster = (await this.own.query({ by: cityDid, type: ROSTER_TYPE })).find((r) => r.header.to === cityDid && r.body);
    const members = roster?.body ? readRoster(roster.body)?.members : undefined;
    const ctx: ConvertContext = {
      city,
      cityDid,
      successor: (id) => links.get(id),
      withheld: withheld(corpus, items),
      ...(items ? { items } : {}),
      ...(trashed ? { trashed } : {}),
      ...(sola ? { sola } : {}),
      prepared,
      ...(members ? { coordinators: new Set(members.filter((m) => m.roles.includes("coordinator")).map((m) => m.id)) } : {}),
    };
    const plan = convert(corpus, ctx, oldId);
    const me = this.me();
    let written = 0;
    let same = 0;
    const gated = plan.done.filter((c) => BY_OFFICE.has(c.type));
    const forOffice: Conversion[] = [];
    const seen = this.w.roleChanges;
    const office = gated.length > 0 ? await this.office(cityDid) : undefined;
    const turnedDown: { type: string; key: string; word: string }[] = [];
    const plain: Conversion[] = [];
    const toSign = plan.done.filter((c) => options.names !== false || c.type !== NAME_TYPE).length;
    const told = (): void => options.progress?.(written + same + turnedDown.length, toSign);
    told();
    for (const c of plan.done) {
      if (options.names === false && c.type === NAME_TYPE) continue;
      if (BY_OFFICE.has(c.type)) {
        const word = await this.byOffice(c, office);
        if (word === "wait") forOffice.push(c);
        else if (word === "written") written++;
        else same++;
        told();
        continue;
      }
      if (SETTINGS.has(c.type) && settled(c.type, me, await this.atPath(c.type, c.key, c.to), () => true)) {
        same++;
        continue;
      }
      if (c.type !== NAME_TYPE) {
        plain.push(c);
        continue;
      }
      try {
        if (await this.put(c.type, c.key, c.to, c.body)) written++;
        else same++;
      } catch (err) {
        const word = hostWord(err);
        if (word === undefined) throw err;
        turnedDown.push({ type: c.type, key: c.key, word });
      }
    }
    const liveBefore = new Map<string, { readonly bodyCid: string; readonly edited: boolean }>();
    const removedBefore = new Set<string>();
    for (const type of new Set(plain.map((c) => c.type))) {
      for (const r of await this.own.query({ by: me, type })) {
        if (r.header.body) {
          liveBefore.set(`${type}\u0000${r.header.key}\u0000${r.header.to ?? ""}`, {
            bodyCid: r.header.body.toString(),
            edited: r.body !== undefined && r.body.v02 === undefined,
          });
        }
      }
      for (const r of await this.own.query({ by: me, type, all: true })) {
        const pathKey = `${type}\u0000${r.header.key}\u0000${r.header.to ?? ""}`;
        if (r.header.body === null && !liveBefore.has(pathKey)) removedBefore.add(pathKey);
      }
    }
    const fresh = plain.filter((c) => {
      const pathKey = `${c.type}\u0000${c.key}\u0000${c.to}`;
      const live = liveBefore.get(pathKey);
      const had = live ? live.edited || live.bodyCid === bodyCid(c.body).toString() : removedBefore.has(pathKey);
      if (had) same++;
      return !had;
    });
    told();
    for (let i = 0; i < fresh.length; i += WRITE_BATCH) {
      const batch = fresh.slice(i, i + WRITE_BATCH);
      await this.own.writeAll(batch.map((c) => ({ type: c.type, key: c.key, to: c.to, body: c.body })));
      written += batch.length;
      told();
    }
    this.note(cityDid, gated, forOffice);
    if (forOffice.length > 0 && this.w.roleChanges !== seen) this.soon(cityDid);
    return { written, same, plan, forOffice, ...(turnedDown.length > 0 ? { turnedDown } : {}) };
  }
}

export { type OldApps, oldApps } from "./old-apps.ts";

export default UpgradeService;
