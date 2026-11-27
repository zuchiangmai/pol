// 档案馆's model: the world folded from the city's records (fold.ts), with
// what the person may do to each channel and block, read into one source
// (model.ts Archive), how this device remembers the person looks at it
// (pref), and the actions, each deciding in itself who may do it. The
// compartment has no clock, no timer and no network: time is ctx.clock's,
// bytes go through files.ts (ctx.files), the city's services through
// services.ts (svc.link, svc.ai, svc.stt, each optional).
//
// It reads when the app comes up, and again whenever records change here or
// a file reaches the city's host. Only that first reading may ask the city's
// host for the city's chain (ctx.city.refresh); a reading again reads this
// device alone (ctx.city.settled): bringing it in line with the host is the
// sync service's work. A channel or a block that did not change keeps its
// reference, and the archive itself when nothing did, so a component that
// picks one is not drawn again.

import {
  type AppContext,
  cell,
  derive,
  FileMaterials,
  localReady,
  Marks,
  type Material,
  Materials,
  newKey,
  type PAGE_SERVICES,
  readTranscript,
  readTranslation,
  type Take,
  type TranscriptFile,
  type TranslationFile,
} from "@pol/app-kit";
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
  type TapeMemo,
  visible,
  type World,
  zoneName,
} from "./fold.ts";
import type {
  ArcBlock,
  ArcCard,
  ArcChan,
  ArcDest,
  Archive,
  ArchiveModel,
  ArchivePref,
  ArcMarkTo,
  ArcNewItem,
  ArcSharer,
  Block,
  Chan,
} from "./model.ts";
import { Channels, Comments, Connects, type Edit, Edits, Prefs, Sharers } from "./records.ts";
import { type ArchiveServices, servicesOf } from "./services.ts";
import { type ArchiveSlice, archiveUnit } from "./units.ts";

/** The services the archive cannot do without, and those a city may not run (a button each). */
export type Ctx = AppContext<(typeof PAGE_SERVICES)[number] | "data" | "files", "svc.ai" | "svc.link" | "svc.stt">;

const EMPTY_WORLD: World = {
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

const EMPTY: Archive = {
  read: false,
  me: "",
  here: null,
  residents: [],
  chans: new Map(),
  blocks: new Map(),
  conns: new Map(),
  comments: new Map(),
  cities: new Map(),
  tapes: new Map(),
  dests: [],
  ai: "",
  cards: false,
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
} as const;

/** A body with nothing undefined in it: what a record may hold. */
type Clean<T> = { [K in keyof T as undefined extends T[K] ? never : K]: T[K] } & {
  [K in keyof T as undefined extends T[K] ? K : never]?: Exclude<T[K], undefined>;
};
const clean = <T extends object>(body: T): Clean<T> =>
  Object.fromEntries(Object.entries(body).filter(([, v]) => v !== undefined)) as Clean<T>;

/** Whether two readings are the same: plain data, arrays, maps and sets, compared by what they hold. */
export function same(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (a instanceof Map) {
    if (!(b instanceof Map) || a.size !== b.size) return false;
    for (const [k, v] of a) if (!b.has(k) || !same(v, b.get(k))) return false;
    return true;
  }
  if (a instanceof Set) {
    if (!(b instanceof Set) || a.size !== b.size) return false;
    for (const v of a) if (!b.has(v)) return false;
    return true;
  }
  if (a instanceof Uint8Array || b instanceof Map || b instanceof Set) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  return ka.every((k) => Object.hasOwn(b, k) && same((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
}

/** `next`'s map, each entry that reads the same as in `was` kept as `was` had it; `was` itself when nothing changed. */
function keptMap<K, V>(was: ReadonlyMap<K, V>, next: ReadonlyMap<K, V>): ReadonlyMap<K, V> {
  let changed = was.size !== next.size;
  const out = new Map<K, V>();
  for (const [k, v] of next) {
    const old = was.get(k);
    if (old !== undefined && same(old, v)) out.set(k, old);
    else {
      out.set(k, v);
      changed = true;
    }
  }
  return changed ? out : was;
}

/** `next`, with each part that reads the same as in `was` kept as `was` had it; `was` itself when nothing changed. */
export function kept(was: Archive, next: Archive): Archive {
  const keep = <T>(a: T, b: T): T => (same(a, b) ? a : b);
  const archive: Archive = {
    read: next.read,
    ...(next.syncing ? { syncing: true } : {}),
    me: next.me,
    here: keep(was.here, next.here),
    residents: keep(was.residents, next.residents),
    chans: keptMap(was.chans, next.chans),
    blocks: keptMap(was.blocks, next.blocks),
    conns: keptMap(was.conns, next.conns),
    comments: keptMap(was.comments, next.comments),
    cities: keptMap(was.cities, next.cities),
    tapes: keptMap(was.tapes, next.tapes),
    dests: keep(was.dests, next.dests),
    ai: next.ai,
    cards: next.cards,
  };
  return (Object.keys(archive) as (keyof Archive)[]).every((k) => archive[k] === was[k]) ? was : archive;
}

/** What the person may do with each channel and block of `w`, and where they may add: the archive the page draws. */
export function archiveFrom(
  w: World,
  me: string,
  here: Archive["here"],
  services: { readonly ai: boolean; readonly cards: boolean },
): Archive {
  const resident = w.city.residents.includes(me);
  // PDFs and PPTX go to any event or topic of a city the person may add to; the city's file service keeps them, so a
  // topic takes them from the city's residents, an event also from its hosts and those signed up or seen there (an
  // event whose host lives elsewhere: from the city's residents only).
  const fileOk = (c: ArcChan): boolean => {
    if ((c.city === "" && !(c.kind === "event" && resident)) || !canAdd(w, c, me)) return false;
    if (c.kind !== "event") return resident;
    return resident || c.ev?.host === me || !!c.ev?.hosts?.includes(me) || !!c.ev?.going.has(me) || !!c.ev?.here.has(me);
  };
  const chans = new Map<string, Chan>();
  for (const c of w.chans.values()) chans.set(c.id, { ...c, may: { add: canAdd(w, c, me), file: fileOk(c) } });
  const blocks = new Map<string, Block>();
  for (const b of w.blocks.values()) {
    const inCity = homes(w, b).length > 0 || b.in.some((k) => w.chans.get(k.chan)?.city !== "");
    const may = {
      see: visible(w, b, me),
      talk: mayTalk(w, b, me),
      share: canShare(w, b, me),
      open: markable(w, b, me, "open"),
      hide: markable(w, b, me, "hide"),
      drop: markable(w, b, me, "drop"),
      mine: markable(w, b, me, "mine"),
    };
    blocks.set(b.id, { ...b, may, inCity });
  }
  // Where the person may add: an event of this city on the calendar, open to the city, not cancelled; a topic of this
  // city, or their own. The others they may add to are offered only from their own page (`open: false`).
  const city = w.city.did;
  const offered = (c: Chan): boolean =>
    c.kind === "event"
      ? !!c.ev && c.ev.scope !== "link" && (c.ev.review === "" || c.ev.review === "ok") && c.ev.state !== "cancelled" && c.city === city
      : c.city === city || c.by === me;
  const all = [...chans.values()].filter((c) => c.may.add);
  const evs = all.filter((c) => c.kind === "event").sort((a, b) => (b.ev?.start ?? 0) - (a.ev?.start ?? 0));
  const tops = all.filter((c) => c.kind !== "event").sort((a, b) => b.updated - a.updated);
  const dests: ArcDest[] = [...evs, ...tops].map((c) => ({
    id: c.id,
    kind: c.kind === "event" ? "event" : "topic",
    title: c.title,
    ...(c.kind === "event" && c.ev ? { start: c.ev.start, tz: c.ev.tz } : {}),
    files: c.may.file,
    open: offered(c),
  }));
  return {
    read: true,
    me,
    here,
    residents: w.city.residents,
    chans,
    blocks,
    conns: w.conns,
    comments: w.comments,
    cities: w.cities,
    tapes: w.tapes,
    dests,
    ai: services.ai && here?.member ? here.id : "",
    cards: services.cards,
  };
}

export function archiveOf(
  ctx: Ctx,
  files: ArchiveFiles = filesOf(ctx.files),
  services: ArchiveServices = servicesOf(ctx, () => ctx.city.now()),
): ArchiveModel {
  const pref = cell<ArchivePref>({});
  let world: World = EMPTY_WORLD;
  let lastArchive: Archive = EMPTY;
  /** The takes' transcripts and translations read so far, by the file's CID: a file's bytes never change. */
  const transcripts = new Map<string, TranscriptFile>();
  const translations = new Map<string, TranslationFile>();
  /** A moment for the page to answer a tap before the reading goes on (none where the clock has no pause). */
  const breath = (ms?: number): Promise<void> => ctx.clock.pause?.(ms) ?? Promise.resolve();

  /** The recordings drawn at the last reading: one that has not changed is the same object, not compared again. */
  const tapeMemo: TapeMemo = new Map();
  /** Pending file CIDs and transcript/translation load revision, fed into `derive`. */
  const fileExtras = cell<{ readonly waiting: ReadonlySet<string>; readonly revision: number }>({ waiting: new Set(), revision: 0 });
  /**
   * Reads the files these takes name that were not read yet. When `remote` is false (automatic fold pass),
   * reads only files already stored on this device so opening `/archive` never fires dozens of RASL requests;
   * when `remote` is true (opening a recording or searching transcripts), fetches missing files from the host.
   */
  const readTapeFiles = async (takes: readonly Take[], remote: boolean): Promise<boolean> => {
    const wanted: { cid: string; kind: "text" | "translation" }[] = [];
    for (const t of takes) {
      if (t.body.text && !transcripts.has(t.body.text.file)) wanted.push({ cid: t.body.text.file, kind: "text" });
      for (const x of t.body.translations ?? []) if (!translations.has(x.file)) wanted.push({ cid: x.file, kind: "translation" });
    }
    let loaded = false;
    await Promise.all(
      wanted.map(async ({ cid, kind }) => {
        if (!remote) {
          const st = await files.state(cid).catch(() => "absent");
          if (st === "absent") return;
        }
        const bytes = await files.read(cid).catch(() => undefined);
        if (bytes === undefined) return;
        // A transcript is long: each is read in a task of its own, so that a tap is answered between two.
        await breath();
        if (kind === "text") {
          const file = readTranscript(bytes);
          if (file) {
            transcripts.set(cid, file);
            loaded = true;
          }
        } else {
          const file = readTranslation(bytes);
          if (file) {
            translations.set(cid, file);
            loaded = true;
          }
        }
      }),
    );
    return loaded;
  };

  /** Bumped by every file check: only the latest one decides which blocks still show unsent. */
  let generation = 0;
  /** Reads locally-held take files and checks delivery state of own/pending files; no lock, the newest check wins. */
  const syncFiles = async (): Promise<void> => {
    const run = ++generation;
    const data: ArchiveSlice = slice.getSnapshot();
    const loadedTape = await readTapeFiles(data.takes, false);
    const who = ctx.city.source.getSnapshot().me ?? "";
    const prevWaiting = fileExtras.getSnapshot().waiting;
    const cids = new Set<string>(prevWaiting);
    if (who !== "") {
      for (const i of data.items) if (i.by === who && i.body.pic) cids.add(i.body.pic.cid);
      for (const f of data.files) {
        if (f.by !== who) continue;
        cids.add(f.body.file.cid);
        if (f.body.cover) cids.add(f.body.cover.cid);
      }
      for (const e of data.edits) if (e.by === who && e.body.pic) cids.add(e.body.pic.cid);
    }
    const states =
      cids.size > 0 ? await Promise.all([...cids].map(async (cid) => [cid, await files.state(cid).catch(() => "absent")] as const)) : [];
    const nextWaiting = new Set(states.filter(([, state]) => state === "pending").map(([cid]) => cid));
    const prev = fileExtras.getSnapshot();
    const waiting = run === generation ? nextWaiting : prev.waiting;
    if (loadedTape || !same(prev.waiting, waiting)) {
      fileExtras.set({ waiting, revision: prev.revision + 1 });
    }
  };

  const cityDid = ctx.city.now().did;
  const slice = ctx.projections.register(archiveUnit(cityDid));
  // Ask the host for the city's governance chain once on open; afterwards ctx.city.source updates from store/batch.
  void ctx.city.refresh().catch(() => undefined);

  const archive = derive([slice, slice.status, ctx.city.source, fileExtras], (data, status, view, extras): Archive => {
    if (!status.ready) return lastArchive;
    const city: CityNow = { did: view.did, label: view.label, residents: view.residents, coordinators: view.holders.coordinator };
    const tapes = { takes: data.takes, transcripts, translations };
    const records: Records = {
      channels: data.channels,
      items: data.items,
      files: data.files,
      connects: data.connects,
      edits: data.edits,
      sharers: data.sharers,
      marks: data.marks,
      hides: data.hides,
      comments: data.comments,
      calendar: data.calendar(view),
      tapes,
    };
    world = fold(city, records, {
      waiting: (cid) => extras.waiting.has(cid),
      tz: zoneName(ctx.clock.zone()),
      here: data.v02.here,
      who: (did) => data.v02.links.did(did),
      tapes: tapeMemo,
    });
    const here =
      view.did === "" ? null : { id: view.did, name: view.label, member: view.resident, steward: view.roles.includes("coordinator") };
    const next: Archive = {
      ...archiveFrom(world, view.me ?? "", here, { ai: ctx["svc.ai"] !== undefined, cards: ctx["svc.link"] !== undefined }),
      ...(status.syncing ? { syncing: true } : {}),
    };
    lastArchive = kept(lastArchive, next);
    return lastArchive;
  });

  const me = (): string => ctx.city.source.getSnapshot().me ?? "";
  const to = (): string => ctx.city.source.getSnapshot().did;
  const load = async (): Promise<void> => {
    await localReady(slice);
    await syncFiles();
    archive.getSnapshot();
  };

  const readPref = async (): Promise<void> => {
    const keptPref = await Prefs.list(ctx.data);
    const mine = keptPref.find((x) => x.key === "pref")?.value;
    pref.set(clean({ space: mine?.space, tidy: mine?.tidy }));
  };

  const triggerSync = (): void => void syncFiles().catch(() => undefined);
  const stopRecords = slice.subscribe(triggerSync);
  ctx.effect(() => stopRecords, "archive.world");
  // A file reaching the city's host takes its block's unsent mark away.
  // Only those: a transcript this reading fetched, or another app's file, changes nothing that is drawn.
  ctx.effect(
    () =>
      files.watch((cid) => {
        if (fileExtras.getSnapshot().waiting.has(cid)) triggerSync();
      }),
    "archive.files",
  );
  void localReady(slice).then(triggerSync, () => undefined);
  void readPref().catch(() => undefined);

  // ---------- reading ----------
  const currentWorld = (): World => {
    archive.getSnapshot();
    return world;
  };
  const chanOf = (id: string): ArcChan => {
    const c = currentWorld().chans.get(id);
    if (!c) throw new Error(NO.gone);
    return c;
  };
  const blockOf = (id: string): ArcBlock => {
    const b = currentWorld().blocks.get(id);
    if (!b) throw new Error(NO.gone);
    return b;
  };
  const resident = (who: string): boolean => currentWorld().city.residents.includes(who);
  const fileOk = (chanId: string): boolean => {
    const w = currentWorld();
    const c = w.chans.get(chanId);
    const who = me();
    if (!c || (c.city === "" && !(c.kind === "event" && resident(who))) || !canAdd(w, c, who)) return false;
    if (c.kind !== "event") return resident(who);
    return resident(who) || c.ev?.host === who || !!c.ev?.hosts?.includes(who) || !!c.ev?.going.has(who) || !!c.ev?.here.has(who);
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

  const model: ArchiveModel = {
    sources: { archive, pref },

    // A write to this device's own data (ctx.data), not a record of the city's: it is done offline as well.
    async setPref(key, value) {
      const was = pref.getSnapshot();
      const asked = key === "space" ? value : was.space;
      const tidy = key === "tidy" ? value : was.tidy;
      const space: ArchivePref["space"] = asked === "me" || asked === "city" ? asked : undefined;
      const next: ArchivePref = clean({ space, tidy: typeof tidy === "boolean" ? tidy : undefined });
      pref.set(next);
      await Prefs.put(ctx.data, "pref", next);
    },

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

    setStatus: (id, status) => model.edit("c", id, "status", status),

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

    async fillCard(id) {
      const b = currentWorld().blocks.get(id);
      if (b?.kind !== "link" || b.by !== me() || b.pic !== "" || b.desc !== "") return;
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

    async card(url): Promise<ArcCard | null> {
      const got = await services.card(url).catch(() => null);
      if (!got) return null;
      return clean({ title: got.title, desc: got.desc, site: got.site });
    },
    readFile: (cid) => files.read(cid),
    async loadTapes(takeIds) {
      const all = slice.getSnapshot().takes;
      const wanted = takeIds === undefined ? all : all.filter((t) => takeIds.includes(`${t.by}~${t.key}`));
      if (wanted.length === 0) return;
      if (await readTapeFiles(wanted, true)) {
        const prev = fileExtras.getSnapshot();
        fileExtras.set({ waiting: prev.waiting, revision: prev.revision + 1 });
      }
    },
    design: (payload) => services.design(payload),
  };
  return model;
}
