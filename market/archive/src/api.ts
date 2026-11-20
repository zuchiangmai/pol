// What 档案馆 hands to the view that came with pol (V0.2's archive): the
// world folded from the city's records (fold.ts), kept in memory so the view
// never waits, and the actions, each deciding in itself who may do it. The
// compartment has no clock, no timer and no network: time is ctx.clock's,
// bytes go through files.ts (ctx.files), the city's services through
// services.ts (svc.link, svc.ai, svc.stt, each optional).

import {
  type AppContext,
  FileMaterials,
  Hidden,
  Marks,
  type Material,
  Materials,
  newKey,
  notYet,
  type PAGE_SERVICES,
  Parts,
  readCalendar,
  readV02,
  Takes,
  TapeMarks,
  Texts,
} from "@pol/app-kit";
import type {
  ArcBlock,
  ArcCard,
  ArcChan,
  ArcDest,
  ArchiveApi,
  ArcMarkTo,
  ArcNewItem,
  ArcPolicy,
  ArcSharer,
  ArcWorld,
} from "@pol/app-kit/views/archive";
import { type ArchiveFiles, filesOf, type KeptFile } from "./files.ts";
import {
  type CityNow,
  canAdd,
  canShare,
  cleanSharer,
  fold,
  homes,
  idOf,
  linkTitle,
  markable,
  mayTalk,
  type Records,
  visible,
  type World,
  zoneName,
} from "./fold.ts";
import { Channels, Comments, Connects, type Edit, Edits, Prefs, Sharers } from "./records.ts";
import { type ArchiveServices, servicesOf } from "./services.ts";

/** The services the archive cannot do without, and those a city may not run (a button each). */
export type Ctx = AppContext<(typeof PAGE_SERVICES)[number] | "data" | "files", "svc.ai" | "svc.link" | "svc.stt">;

const EMPTY: World = {
  chans: new Map(),
  blocks: new Map(),
  conns: new Map(),
  comments: new Map(),
  cities: new Map(),
  events: new Map(),
  city: { did: "", label: "", residents: [], coordinators: [] },
  byRef: new Map(),
  tapes: new Map(),
};

/** The words a refusal says (V0.2's where it had them). */
export const NO = {
  add: "无法添加到此处",
  set: "仅协调者可设置",
  mark: "没有权限",
  edit: "仅作者可修改",
  talk: "此处不可评论",
  empty: "请先输入内容",
  gone: "素材不存在",
  tape: "recordings are not carried yet",
} as const;

/** A body with nothing undefined in it: what a record may hold. */
type Clean<T> = { [K in keyof T as undefined extends T[K] ? never : K]: T[K] } & {
  [K in keyof T as undefined extends T[K] ? K : never]?: Exclude<T[K], undefined>;
};
const clean = <T extends object>(body: T): Clean<T> =>
  Object.fromEntries(Object.entries(body).filter(([, v]) => v !== undefined)) as Clean<T>;

export function archiveOf(
  ctx: Ctx,
  files: ArchiveFiles = filesOf(ctx.files),
  services: ArchiveServices = servicesOf(
    (name) => ctx[name],
    () => ctx.city.now(),
  ),
): ArchiveApi & { readonly ready: Promise<void> } {
  const listeners = new Set<() => void>();
  let world: World = EMPTY;
  /** The reading under way; a change heard meanwhile (`again`) is read once more before it ends. */
  let reading: Promise<void> | undefined;
  let again = false;
  const pref: Record<string, unknown> = {};

  const say = (): void => {
    for (const listener of [...listeners]) listener();
  };
  const me = (): string => ctx.city.now().me ?? "";
  const to = (): string => ctx.city.now().did;

  const readOnce = async (): Promise<void> => {
    const view = await ctx.city.refresh();
    const at = { to: view.did };
    // What the city keeps from V0.2 for the authors who have not signed it again (kinds/v02.ts), read-only.
    const v02 = await readV02(ctx.store, view.did, ["ev/*", "arc/*", "tape/*"]);
    const [channels, realItems, realFiles, connects, edits, sharers, marks, hides, realComments, calendar, takes, parts, texts, tapeMarks] =
      await Promise.all([
        Channels.list(ctx.store, at),
        Materials.list(ctx.store, at),
        FileMaterials.list(ctx.store, at),
        Connects.list(ctx.store, at),
        Edits.list(ctx.store, at),
        Sharers.list(ctx.store, at),
        Marks.list(ctx.store, at),
        Hidden.list(ctx.store, at),
        Comments.list(ctx.store, at),
        readCalendar(ctx.store, view, v02),
        Takes.list(ctx.store, at),
        Parts.list(ctx.store, at),
        Texts.list(ctx.store, at),
        TapeMarks.list(ctx.store, at),
      ]);
    const items = v02.with(Materials, realItems);
    const fileItems = v02.with(FileMaterials, realFiles);
    const comments = v02.with(Comments, realComments);
    const city: CityNow = { did: view.did, label: view.label, residents: view.residents, coordinators: view.holders.coordinator };
    // 录制's takes, with what the city keeps from V0.2 of recorders who have not signed theirs again.
    const tapes = {
      takes: v02.with(Takes, takes),
      parts: v02.with(Parts, parts),
      texts: v02.with(Texts, texts),
      marks: v02.with(TapeMarks, tapeMarks),
    };
    const records: Records = { channels, items, files: fileItems, connects, edits, sharers, marks, hides, comments, calendar, tapes };
    // How each file stands: one kept here and not on the city's host yet leaves its block unsent.
    const cids = new Set<string>();
    for (const i of items) if (i.body.pic) cids.add(i.body.pic.cid);
    for (const f of fileItems) {
      cids.add(f.body.file.cid);
      if (f.body.cover) cids.add(f.body.cover.cid);
    }
    for (const e of edits) if (e.body.pic) cids.add(e.body.pic.cid);
    const states = await Promise.all([...cids].map(async (cid) => [cid, await files.state(cid).catch(() => "absent")] as const));
    const waiting = new Set(states.filter(([, state]) => state === "pending").map(([cid]) => cid));
    world = fold(city, records, {
      waiting: (cid) => waiting.has(cid),
      tz: zoneName(ctx.clock.zone()),
      here: v02.here,
      who: (did) => v02.links.did(did),
    });
  };
  /** Reads again; whoever waits for it waits for every change heard meanwhile too. */
  const load = (): Promise<void> => {
    if (reading) {
      again = true;
      return reading;
    }
    reading = (async () => {
      try {
        do {
          again = false;
          await readOnce();
          say();
        } while (again);
      } finally {
        reading = undefined;
      }
    })();
    return reading;
  };
  const reload = (): void => void load().catch(() => undefined);

  const readPref = async (): Promise<void> => {
    const kept = await Prefs.list(ctx.data);
    const mine = kept.find((x) => x.key === "pref")?.value;
    if (mine?.person !== undefined) pref.person = mine.person;
    if (mine?.tidy !== undefined) pref.tidy = mine.tidy;
  };

  const stop = ctx.store.watch({}, reload);
  ctx.effect(() => stop, "archive.world");
  // A file reaching the city's host takes its block's unsent mark away.
  ctx.effect(() => files.watch(reload), "archive.files");
  const ready = Promise.all([load(), readPref().catch(() => undefined)]).then(() => say());

  // ---------- reading ----------
  const chanOf = (id: string): ArcChan => {
    const c = world.chans.get(id);
    if (!c) throw new Error(NO.gone);
    return c;
  };
  const blockOf = (id: string): ArcBlock => {
    const b = world.blocks.get(id);
    if (!b) throw new Error(NO.gone);
    return b;
  };
  const w = (x: ArcWorld): World => x as World;
  const resident = (who: string): boolean => world.city.residents.includes(who);
  const fileOk = (chanId: string, x: World = world): boolean => {
    const c = x.chans.get(chanId);
    if (c?.kind !== "event" || c.city === "" || !canAdd(x, c, me())) return false;
    return resident(me()) || !!c.ev?.going.has(me()) || !!c.ev?.here.has(me());
  };
  const dests = (x: ArcWorld, keep = ""): ArcDest[] => {
    const wx = w(x);
    const here = wx.city.did;
    const ok = (c: ArcChan): boolean =>
      canAdd(wx, c, me()) &&
      (c.id === keep ||
        (c.kind === "event"
          ? !!c.ev && c.ev.scope !== "link" && (c.ev.review === "" || c.ev.review === "ok") && c.ev.state !== "cancelled" && c.city === here
          : c.city === here || c.by === me()));
    const all = [...wx.chans.values()].filter(ok);
    const evs = all.filter((c) => c.kind === "event").sort((a, b) => (b.ev?.start ?? 0) - (a.ev?.start ?? 0));
    const tops = all.filter((c) => c.kind !== "event").sort((a, b) => b.updated - a.updated);
    return [...evs, ...tops].map((c) => ({
      id: c.id,
      kind: c.kind === "event" ? "event" : "topic",
      title: c.title || "未命名",
      ...(c.kind === "event" && c.ev ? { start: c.ev.start, tz: c.ev.tz } : {}),
      files: fileOk(c.id, wx),
    }));
  };
  const policyOf = (city: string): ArcPolicy | undefined => (city === "" ? undefined : services.policy(city));
  const cityFor = (x: World, chanId: string): string => {
    const c = x.chans.get(chanId);
    if (c && c.city !== "") return c.city;
    return resident(me()) ? x.city.did : "";
  };

  // ---------- writing ----------
  /** Places a block (or a channel) into a channel, unless it is there already from its author writing it for an event. */
  const place = async (c: ArcChan, targetRef: string, off = false): Promise<void> => {
    const key = `${idOf(c.ref).slice(0, 24)}${idOf(targetRef).slice(0, 24)}`;
    await Connects.put(ctx.store, { key, to: to(), body: clean({ chan: c.ref, to: targetRef, off: off ? true : undefined }) });
  };
  const sharerOf = (sharer: ArcSharer | null | undefined): Material["sharer"] => {
    const s = cleanSharer(sharer);
    if (!s || ("by" in s && s.by === me())) return undefined;
    return "by" in s ? { by: s.by } : clean({ who: s.who, url: s.url });
  };
  const keepPicture = async (p: ArcNewItem["picture"]): Promise<(KeptFile & { w: number; h: number }) | undefined> => {
    if (!p) return undefined;
    const kept = await files.keep(p.bytes, p.type);
    return { cid: kept.cid, type: kept.type, size: kept.size, blob: kept.blob, w: p.w, h: p.h };
  };
  const myEdit = async (ref: string): Promise<Edit> => {
    const mine = await Edits.list(ctx.store, { to: to(), by: me(), key: ref });
    return mine[0]?.body ?? {};
  };

  const api: ArchiveApi & { readonly ready: Promise<void> } = {
    ready,
    get me() {
      return me();
    },
    pref,
    setPref(key, value) {
      pref[key] = value;
      void Prefs.put(
        ctx.data,
        "pref",
        clean({
          person: typeof pref.person === "string" ? pref.person : undefined,
          tidy: typeof pref.tidy === "boolean" ? pref.tidy : undefined,
        }),
      ).catch(() => undefined);
    },
    world: () => world,
    here() {
      const view = ctx.city.now();
      if (view.did === "") return null;
      return { id: view.did, name: view.label, member: view.resident, steward: view.roles.includes("coordinator") };
    },
    load: reload,
    watch(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },

    canAdd: (c, x) => canAdd(w(x), c, me()),
    canAddSome: (x) => dests(x).length > 0,
    canTalk: (x, b) => mayTalk(w(x), b, me()),
    seen: (x, b) => !!b && visible(w(x), b, me()),
    canMark: (x, b, what = "open") => !!b && markable(w(x), b, me(), what),
    canShare: (x, b) => !!b && canShare(w(x), b, me()),
    canFile: (chanId, x) => fileOk(chanId, x ? w(x) : world),
    localOnly: () => false,
    dests,
    have(chanId, x) {
      const wx = w(x);
      const c = wx.chans.get(chanId);
      if (!c) return [];
      return c.list
        .map((k) => (k.block !== undefined ? wx.blocks.get(k.block) : undefined))
        .filter((b): b is ArcBlock => !!b && b.kind === "link" && visible(wx, b, me()))
        .map((b) => b.url);
    },
    people(x, chanId) {
      const c = w(x).chans.get(chanId);
      return [...new Set([me(), ...(c && c.city !== "" ? w(x).city.residents : [])].filter((id) => id !== ""))];
    },
    peopleOf(x, b) {
      const inCity = homes(w(x), b).length > 0 || b.in.some((k) => w(x).chans.get(k.chan)?.city !== "");
      return [...new Set([me(), b.by, ...(inCity ? w(x).city.residents : [])].filter((id) => id !== ""))];
    },
    aiPolicy: (x, chanId) => policyOf(cityFor(w(x), chanId)),
    tidyOn(x, chanId) {
      const city = cityFor(w(x), chanId);
      return city !== "" && resident(me()) && policyOf(city)?.on === true;
    },

    // A take of 录制's, with its files, marks and transcript, as V0.2's player reads it.
    tapeOf: (take, x) => w(x ?? world).tapes.get(take) ?? null,
    decksOf: () => [],
    flipFor: () => null,
    versionsOf: () => [],
    canDeck: () => false,

    async newChannel(title, set = false) {
      const view = ctx.city.now();
      if (set && !view.roles.includes("coordinator")) throw new Error(NO.set);
      const name = title.trim().slice(0, 80);
      if (name === "") throw new Error("请填写名称");
      const key = newKey(ctx.clock.now(), name);
      await Channels.put(ctx.store, {
        key,
        to: to(),
        body: set ? { title: name, about: "", set: true } : { title: name, about: "", status: "open" },
      });
      await load();
      return idOf(`${me()}~${key}`);
    },

    async addItem(chanId, it, priv = false, sharer = null) {
      const c = chanOf(chanId);
      if (!canAdd(world, c, me())) throw new Error(NO.add);
      const now = ctx.clock.now();
      const event = c.kind === "event" ? c.ref : undefined;
      const from = (it.from ?? []).map((id) => world.blocks.get(id)?.ref).filter((ref): ref is string => ref !== undefined);
      const common = {
        private: priv ? true : undefined,
        sharer: sharerOf(sharer),
        event,
        from: from.length > 0 ? from.slice(0, 60) : undefined,
      };
      let key: string;
      if (it.kind === "image" || it.kind === "file") {
        if (it.kind === "file" && !fileOk(chanId)) throw new Error("仅支持图片");
        const bytes = it.kind === "image" ? it.picture?.bytes : it.bytes;
        if (!bytes) throw new Error("无法读取此文件");
        const type = it.kind === "image" ? (it.picture?.type ?? "image/jpeg") : (it.type ?? "application/pdf");
        const kept = await files.keep(bytes, type);
        const cover = it.kind === "file" ? await keepPicture(it.picture).catch(() => undefined) : undefined;
        const title =
          (it.title ?? "").trim().slice(0, 60) ||
          (it.name ?? "").replace(/\.[^.]+$/, "").slice(0, 60) ||
          (it.kind === "image" ? "图片" : "文件");
        key = newKey(now, title);
        await FileMaterials.put(ctx.store, {
          key,
          to: to(),
          body: clean({
            kind: it.kind,
            title,
            file: clean({ cid: kept.cid, type: kept.type, size: kept.size, name: it.name?.slice(0, 120), blob: kept.blob }),
            w: it.kind === "image" ? it.picture?.w : undefined,
            h: it.kind === "image" ? it.picture?.h : undefined,
            pages: it.kind === "file" ? it.pages : undefined,
            cover,
            ...common,
          }),
        });
      } else if (it.kind === "link") {
        const url = (it.url ?? "").trim();
        if (!/^https?:\/\/\S+$/i.test(url)) throw new Error("链接格式不正确");
        const pic = await keepPicture(it.picture).catch(() => undefined);
        const title = (it.title ?? "").trim().slice(0, 120) || linkTitle(url);
        key = newKey(now, url);
        await Materials.put(ctx.store, {
          key,
          to: to(),
          body: clean({
            kind: "link" as const,
            title,
            url,
            desc: it.desc?.slice(0, 400) || undefined,
            site: it.site?.slice(0, 80) || undefined,
            pic,
            about: it.tr?.slice(0, 1000) || undefined,
            ...common,
          }),
        });
      } else {
        const text = String(it.body || it.title || "").trim();
        if (text === "") throw new Error(NO.empty);
        const title = ((it.title ?? "").trim() || (text.split("\n")[0] ?? "")).slice(0, 60).trim() || text.slice(0, 60);
        key = newKey(now, text);
        await Materials.put(ctx.store, {
          key,
          to: to(),
          body: clean({ kind: "note" as const, title, text: text.slice(0, 20_000), ...common }),
        });
      }
      const ref = `${me()}~${key}`;
      // Into an event it went with the item (its `event`); a topic or a set takes an arc/connect.
      if (!event) await place(c, ref);
      await load();
      return idOf(ref);
    },

    async connect(chanId, targetId, on) {
      const c = chanOf(chanId);
      const target = world.blocks.get(targetId) ?? world.chans.get(targetId);
      if (!target) throw new Error(NO.gone);
      if (on) {
        if (!canAdd(world, c, me())) throw new Error(NO.add);
        if (!world.blocks.has(targetId) && c.kind !== "set") throw new Error(NO.add);
        await place(c, target.ref);
      } else {
        const was = world.conns.get(`${chanId}|${targetId}`);
        if (!was) return;
        const mayTake = was.by === me() || c.by === me() || (c.kind === "set" && canAdd(world, c, me()));
        if (!mayTake) throw new Error(NO.mark);
        await place(c, target.ref, true);
      }
      await load();
    },

    async edit(kind, id, key, value) {
      if (kind === "c") {
        const c = chanOf(id);
        if (c.kind === "event" || c.by !== me()) throw new Error(NO.edit);
        const mine = (await Channels.list(ctx.store, { to: to(), by: me() })).find((x) => `${x.by}~${x.key}` === c.ref);
        if (!mine) throw new Error(NO.gone);
        const body = { ...mine.body };
        if (key === "title" && typeof value === "string" && value.trim() !== "") body.title = value.trim().slice(0, 80);
        else if (key === "about" && typeof value === "string") body.about = value.slice(0, 400);
        else if (key === "status" && (value === "open" || value === "closed") && body.set !== true) body.status = value;
        else return;
        await Channels.put(ctx.store, { key: mine.key, to: to(), body: clean(body) });
        await load();
        return;
      }
      const b = blockOf(id);
      if (key === "sharer") {
        if (!canShare(world, b, me())) throw new Error(NO.mark);
        const s = cleanSharer(value) ?? { by: b.by };
        await Sharers.put(ctx.store, {
          key: b.ref,
          to: to(),
          body: { sharer: "by" in s ? { by: s.by } : clean({ who: s.who, url: s.url }) },
        });
        await load();
        return;
      }
      if (b.by !== me()) throw new Error(NO.edit);
      if (typeof value !== "string" || (key !== "title" && key !== "body")) return;
      const was = await myEdit(b.ref);
      const body: Edit = { ...was, [key]: key === "title" ? value.trim().slice(0, 120) : value.slice(0, 20_000) };
      await Edits.put(ctx.store, { key: b.ref, to: to(), body: clean(body) });
      await load();
    },

    setStatus: (id, status) => api.edit("c", id, "status", status),

    async comment(id, text) {
      const b = blockOf(id);
      const said = text.trim();
      if (said === "") throw new Error(NO.empty);
      if (!mayTalk(world, b, me())) throw new Error(NO.talk);
      await Comments.put(ctx.store, { key: newKey(ctx.clock.now(), said), to: to(), body: { item: b.ref, text: said.slice(0, 2000) } });
      await load();
    },

    async mark(id, what: ArcMarkTo) {
      const b = blockOf(id);
      if (!markable(world, b, me(), what)) throw new Error(NO.mark);
      if (what === "drop" && b.by === me()) {
        // Its author deletes it: the record goes, from this device and from the city.
        const [item] = (await Materials.list(ctx.store, { to: to(), by: me() })).filter((x) => `${x.by}~${x.key}` === b.ref);
        if (item) await Materials.remove(ctx.store, { key: item.key, to: to() });
        else {
          const [file] = (await FileMaterials.list(ctx.store, { to: to(), by: me() })).filter((x) => `${x.by}~${x.key}` === b.ref);
          if (file) await FileMaterials.remove(ctx.store, { key: file.key, to: to() });
        }
      }
      await Marks.put(ctx.store, { key: b.ref, to: to(), body: { to: what } });
      await load();
    },

    async fillCard(b) {
      if (b.kind !== "link" || b.by !== me() || b.pic !== "" || b.desc !== "") return;
      const card = await services.card(b.url).catch(() => null);
      if (!card) return;
      const auto = b.title === "" || b.title === linkTitle(b.url);
      const was = await myEdit(b.ref);
      const body: Edit = clean({
        ...was,
        desc: card.desc?.slice(0, 400),
        site: card.site?.slice(0, 80),
        title: card.title && auto && card.title !== b.title ? card.title.slice(0, 120) : was.title,
      });
      if (body.desc === was.desc && body.site === was.site && body.title === was.title) return;
      await Edits.put(ctx.store, { key: b.ref, to: to(), body });
      await load();
    },

    canCard: () => ctx["svc.link"] !== undefined,
    async card(url): Promise<ArcCard | null> {
      const got = await services.card(url).catch(() => null);
      if (!got) return null;
      return clean({ title: got.title, desc: got.desc, site: got.site });
    },
    readFile: (cid) => files.read(cid),
    design: (payload) => services.design(payload),
    async saveFlip() {
      throw notYet(NO.tape);
    },
  };
  return api;
}
