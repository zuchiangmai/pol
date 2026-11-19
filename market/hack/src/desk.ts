// What 黑客松 hands to the views that came with pol (V0.2's hackathon pages,
// and its part of the event page): the city's events and hackathon records,
// read from this device and kept in memory, so the views never wait; and the
// actions, each judged here before anything is signed. The compartment has
// no clock, no timer and no network: the time is ctx.clock's.
//
// A deck's bytes are kept on this device at once (ctx.files) and the project
// record carries each file's blob reference, so the city's host takes the
// file once it holds the record. Link cards come from the city's link service
// (svc.link, optional).

import {
  type AppContext,
  Events,
  type Happening,
  HostLists,
  hostsOf,
  newKey,
  type PAGE_SERVICES,
  readCalendar,
  ref,
  reviewersOf,
} from "@pol/app-kit";
import {
  FILE_MAX,
  FILE_TYPES,
  type HackApi,
  type Hackathon,
  type HackEvent,
  type HackProjectInput,
  type HackSetupInput,
  JUDGES_MAX,
  NAME_MAX,
  TEAM_MAX,
} from "@pol/app-kit/views/hack";
import type { BlobRef } from "@pol/zu";
import { Edits, Joins, Opens, Projects, Ranks, Scores, Setups } from "./records.ts";
import { cleanFiles, cleanLinks, type HackRecords, hackathon, NO_RECORDS } from "./rules.ts";

type Ctx = AppContext<(typeof PAGE_SERVICES)[number] | "files", "svc.link">;

/** pol's calendar entry as V0.2's hackathon reads an event; `log`: its host list over time. */
export function eventOf(
  e: Happening,
  city: string,
  log: HackEvent["hostLog"] = [{ at: Number.NEGATIVE_INFINITY, hosts: [e.host] }],
): HackEvent {
  return {
    id: e.ref,
    title: e.body.title,
    start: e.body.start,
    end: e.body.end,
    host: e.host,
    hosts: e.hosts ?? [e.host],
    hostLog: log,
    by: e.host,
    going: new Set(e.joined),
    here: new Set(e.seen),
    tz: e.body.tz,
    polis: city,
  };
}

/** The blob reference each file entry of a project carries, so the city's host keeps the file. */
const blobOf = (entry: unknown): BlobRef | undefined => {
  if (entry === null || typeof entry !== "object") return undefined;
  const blob = (entry as { blob?: unknown }).blob;
  return blob !== null && typeof blob === "object" && (blob as { $type?: unknown }).$type === "blob" ? (blob as BlobRef) : undefined;
};

interface Read {
  readonly city: string;
  readonly coordinators: ReadonlySet<string>;
  readonly world: ReadonlyMap<string, HackEvent>;
  readonly records: HackRecords;
}

/** The api, and for the app's own page a way to wait for a reading. */
export type Desk = HackApi & { refresh(): Promise<void> };

export function deskOf(ctx: Ctx): Desk {
  const listeners = new Set<() => void>();
  let read: Read | undefined;
  // Each event's hackathon, folded once per reading.
  let folded = new Map<string, Hackathon>();
  // The reading under way, and at most one more queued behind it.
  let chain: Promise<void> = Promise.resolve();
  let queued: Promise<void> | undefined;
  /** Blob references by CID: of the decks kept here, and of those the records carry. */
  const blobs = new Map<string, BlobRef>();

  const say = (): void => {
    for (const listener of [...listeners]) listener();
  };

  const readOnce = async (): Promise<void> => {
    const view = await ctx.city.refresh();
    const to = view.did;
    const [calendar, events, lists, setups, projects, edits, joins, scores, ranks, opens] = await Promise.all([
      readCalendar(ctx.store, view),
      Events.list(ctx.store, { to }),
      HostLists.list(ctx.store, { to }),
      Setups.list(ctx.store, { to }),
      Projects.list(ctx.store, { to }),
      Edits.list(ctx.store, { to }),
      Joins.list(ctx.store, { to }),
      Scores.list(ctx.store, { to }),
      Ranks.list(ctx.store, { to }),
      Opens.list(ctx.store, { to }),
    ]);
    const reviewers = reviewersOf(view);
    const logs = new Map(events.map((e) => [ref(e.by, e.key), hostsOf(e, lists, reviewers).map((t) => ({ at: t.at, hosts: t.hosts }))]));
    // The blob references of the files projects carry: an edit that keeps a file carries its reference on.
    for (const p of [...projects, ...edits]) {
      for (const f of p.body.files ?? []) {
        const blob = blobOf(f);
        if (blob) blobs.set(f.file, blob);
      }
    }
    read = {
      city: to,
      coordinators: new Set(view.holders.coordinator),
      world: new Map(calendar.map((e) => [e.ref, eventOf(e, to, logs.get(e.ref))])),
      records: { setups, projects, edits, joins, scores, ranks, opens },
    };
    folded = new Map();
    say();
  };
  /** Reads again: one reading at a time; whoever asks meanwhile waits for one more that starts after the current one. */
  const load = (): Promise<void> => {
    if (queued) return queued;
    const next = chain.then(() => {
      queued = undefined;
      return readOnce();
    });
    queued = next;
    chain = next.catch(() => undefined);
    return next;
  };
  const reload = (): void => void load().catch(() => undefined);

  // Records change behind the views: read again.
  const stop = ctx.store.watch({}, reload);
  ctx.effect(() => stop, "hack.desk");

  const me = (): string => ctx.city.now().me ?? "";
  const state = (e: HackEvent): Hackathon => {
    const had = folded.get(e.id);
    if (had) return had;
    const x = hackathon(read?.records ?? NO_RECORDS, e, {
      coordinators: read?.coordinators ?? new Set(ctx.city.now().holders.coordinator),
      now: () => ctx.clock.now(),
    });
    folded.set(e.id, x);
    return x;
  };
  const canSubmit = (e: HackEvent, x: Hackathon = state(e)): boolean =>
    x.on && !x.closed() && (e.going.has(me()) || e.here.has(me())) && !x.memberOf.has(me());

  /** The project body pol signs: the creator first in `members`, then the invited. */
  const bodyOf = (by: string, input: HackProjectInput, x: Hackathon) => {
    const links = cleanLinks(input.links);
    const team = [...new Set(input.team.filter((who) => typeof who === "string" && who !== "" && who !== by))].slice(0, x.team - 1);
    return {
      title: input.title.trim().slice(0, 80),
      line: input.line.trim().slice(0, 140),
      about: input.about.trim().slice(0, 4000),
      members: [by, ...team],
      links,
      // Each file with its blob reference, when this device knows it, so the city's host takes the file.
      files: cleanFiles(input.files).map((f) => {
        const blob = blobs.get(f.file);
        return blob ? { ...f, blob } : f;
      }),
    };
  };
  const written = async (work: () => Promise<void>): Promise<void> => {
    await work();
    await load();
  };
  const projectOf = (x: Hackathon, pid: string) => {
    const p = x.byId.get(pid);
    if (!p) throw new Error("未找到项目");
    return p;
  };

  return {
    get me() {
      return me();
    },
    world: () => read?.world ?? new Map(),
    state,
    look: () => reload(),
    refresh: () => load(),
    runs: (e) => state(e).runs(me()),
    resident: () => ctx.city.now().resident,
    // Every event in pol belongs to the city, whose host would keep the files.
    canUpload: (e) => e.polis !== "",
    kind: (type) => FILE_TYPES[type] ?? "",
    online: () => ctx.city.now().loaded,
    onChange(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    canSubmit,

    setup: (e, input: HackSetupInput) =>
      written(async () => {
        if (!state(e).runs(me())) throw new Error("仅主办和本城协调者可设置");
        const criteria = input.criteria.map((c) => ({ name: c.name.trim().slice(0, NAME_MAX), w: c.w })).filter((c) => c.name !== "");
        const judges = [...new Set(input.judges.filter((who) => typeof who === "string" && who !== ""))].slice(0, JUDGES_MAX);
        await Setups.put(ctx.store, {
          key: e.id,
          to: ctx.city.now().did,
          body: {
            criteria: criteria.slice(0, 6).map((c) => c.name),
            weights: criteria.slice(0, 6).map((c) => Math.min(5, Math.max(1, Math.round(c.w)))),
            judges,
            open: true,
            on: input.on,
            mode: input.mode,
            due: Math.round(input.due),
            team: Math.min(TEAM_MAX, Math.max(1, Math.round(input.team))),
          },
        });
      }),

    async submit(e, input) {
      const x = state(e);
      if (!canSubmit(e, x))
        throw new Error(
          !x.on ? "本场活动未开启黑客松" : x.closed() ? "已截止" : x.memberOf.has(me()) ? "你已在一个项目中" : "请先报名本场活动",
        );
      if (input.title.trim() === "") throw new Error("请先填写名称");
      const now = ctx.clock.now();
      const key = newKey(now, `${me()}${input.title}`);
      const body = bodyOf(me(), input, x);
      await written(() =>
        Projects.put(ctx.store, {
          key,
          to: ctx.city.now().did,
          body: { event: e.id, ...body, ...(body.links[0] ? { link: body.links[0].url } : {}) },
        }),
      );
      return ref(me(), key);
    },

    edit: (e, pid, input) =>
      written(async () => {
        const x = state(e);
        const p = projectOf(x, pid);
        if (!p.members.has(me())) throw new Error("未找到项目");
        if (x.closed()) throw new Error("已截止");
        if (input.title.trim() === "") throw new Error("请先填写名称");
        await Edits.put(ctx.store, { key: pid, to: ctx.city.now().did, body: bodyOf(p.by, input, x) });
      }),

    withdraw: (e, pid) =>
      written(async () => {
        const x = state(e);
        if (!projectOf(x, pid).members.has(me())) throw new Error("未找到项目");
        if (x.closed()) throw new Error("已截止");
        await Edits.put(ctx.store, { key: pid, to: ctx.city.now().did, body: { gone: true } });
      }),

    join: (e, pid) =>
      written(async () => {
        const x = state(e);
        const p = projectOf(x, pid);
        if (x.closed()) throw new Error("已截止");
        if (!p.team.includes(me())) throw new Error("未找到项目");
        await Joins.put(ctx.store, { key: e.id, to: ctx.city.now().did, body: { project: pid } });
      }),

    leave: (e, pid) =>
      written(async () => {
        const x = state(e);
        if (!projectOf(x, pid).members.has(me())) throw new Error("未找到项目");
        if (x.closed()) throw new Error("已截止");
        await Joins.put(ctx.store, { key: e.id, to: ctx.city.now().did, body: { project: pid, off: true } });
      }),

    score: (e, pid, marks) =>
      written(async () => {
        const x = state(e);
        if (!x.isJudge(me())) throw new Error("仅评委可评分");
        if (x.open) throw new Error("已公布结果");
        if (projectOf(x, pid).members.has(me())) throw new Error("仅评委可评分");
        if (marks.length !== x.criteria.length || !marks.every((v) => Number.isInteger(v) && v >= 1 && v <= 5)) {
          throw new Error("每项须为 1–5 分");
        }
        await Scores.put(ctx.store, { key: pid, to: ctx.city.now().did, body: { scores: [...marks] } });
      }),

    rank: (e, order) =>
      written(async () => {
        const x = state(e);
        if (!x.isJudge(me())) throw new Error("仅评委可评分");
        if (x.open) throw new Error("已公布结果");
        const known = [...new Set(order)].filter((id) => x.byId.has(id));
        await Ranks.put(ctx.store, { key: e.id, to: ctx.city.now().did, body: { order: known } });
      }),

    publish: (e) =>
      written(async () => {
        const x = state(e);
        if (!x.canPublish(me())) throw new Error("仅主办和本城协调者可设置");
        if (x.open) throw new Error("已公布结果");
        // What counts in the ranking now, as the publisher sees it under 名次; anything signed later does not count.
        const ids = [...x.scores.values(), ...x.ranks.values()].map((r) => r.id);
        await Opens.put(ctx.store, { key: e.id, to: ctx.city.now().did, body: { ids } });
      }),

    async keepDeck(bytes, type) {
      if (FILE_TYPES[type] === undefined) throw new Error("仅支持 PDF 和 PPTX");
      if (bytes.length > FILE_MAX) throw new Error("文件过大，上限为 50 MB");
      const kept = await ctx.files.put(bytes, type);
      blobs.set(kept.cid, kept.ref);
      return { file: kept.cid, size: kept.size, type: kept.type };
    },
    async deckBytes(file) {
      const bytes = await ctx.files.read(file.file);
      if (bytes === undefined) throw new Error("无法读取此文件");
      return bytes;
    },
    linksOn: () => ctx["svc.link"] !== undefined,
    async linkCard(url) {
      const link = ctx["svc.link"];
      if (!link) return null;
      const card = await link.call("card", { url });
      const text = (v: unknown, max: number): string => (typeof v === "string" ? v.trim().slice(0, max) : "");
      return { title: text(card.title, 120), desc: text(card.desc, 280), site: text(card.site, 60) };
    },
  };
}
