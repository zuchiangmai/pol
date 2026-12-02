import {
  type AppContext,
  approvedHostSinceFromReviews,
  cleanLine,
  compareCid,
  derive,
  type EventBody,
  type FoldedFormEntry,
  FormDefs,
  FormReviews,
  fileCid,
  formDefKey,
  HostLists,
  type Item,
  latestHostApplyOf,
  localReady,
  type PAGE_SERVICES,
  parseRef,
  Reviews,
  refusal,
  refused,
  reviewDecisionOf,
  summarizeEventFeedback,
  type Tile,
  Trash,
  VisitorPolicy,
  verifiedEventSignalsOf,
  verifiedHostSinceOf,
} from "@pol/app-kit";
import type { ActionError, ActionOutcome } from "@pol/contract/outcome";
import { actionErrorOf } from "@pol/contract/outcome";
import type { ReviewEventInput } from "@pol-market/events";
import {
  type CurateCity,
  type CurateEvent,
  type CurateFormsSnap,
  type CurateLog,
  type CurateModel,
  type CurateOffice,
  type CurateSnap,
  type CurateSource,
  PLACE_MAX,
  PLACES_MAX,
  WHY_MAX,
} from "./model.ts";
import { Places } from "./records.ts";
import { curateFormsUnit, curateUnit } from "./units.ts";

type Ctx = AppContext<(typeof PAGE_SERVICES)[number]>;

const ARCHIVED = "这场活动来自旧版，发起人还没有升级，保持旧版的审核结果。";
const ERR_NO_EVENT = "找不到这场活动";
const ERR_OFFICE = "仅协调者和策展人可访问";
const ERR_CLOSED = "这座城已关闭，不能再审核活动。";

type Refusal = Readonly<{ ok: false; error: ActionError }>;

type Verdict = Readonly<{ city: string; event: string; body: { readonly ok: boolean; readonly why?: string } }>;

const isRecord = (v: unknown): v is Readonly<Record<string, unknown>> => typeof v === "object" && v !== null;

function verdictOf(input: unknown): Refusal | Readonly<{ ok: true; data: Verdict }> {
  if (!isRecord(input)) return refused("invalid", ERR_NO_EVENT, "key");
  const raw = input;
  const key = raw.key;
  if (typeof key !== "object" || key === null || !("city" in key) || !("event" in key)) return refused("invalid", ERR_NO_EVENT, "key");
  const { city, event } = key;
  if (typeof city !== "string" || typeof event !== "string" || event === "") return refused("invalid", ERR_NO_EVENT, "key");
  const decision = reviewDecisionOf(raw, WHY_MAX);
  if (!decision.ok) return decision;
  return { ok: true, data: { city, event, body: decision.data } };
}

/** V0.2's cleanPlaces: trimmed, cut to PLACE_MAX, each once, at most PLACES_MAX. */
export const cleanPlaces = (list: readonly string[]): string[] =>
  [...new Set(list.map((x) => x.trim().slice(0, PLACE_MAX)).filter((x) => x !== ""))].slice(0, PLACES_MAX);

const sourceOf = (body: EventBody): CurateSource | null =>
  body.src
    ? {
        from: body.src.from,
        id: body.src.id,
        url: body.src.url ?? "",
        group: body.src.group ?? "",
        host: body.src.host ?? "",
        series: body.src.series ?? "",
      }
    : null;

const newest = <T>(a: Item<T>, b: Item<T>): number => b.at - a.at || compareCid(b.cid, a.cid);

function same(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (a instanceof Map || b instanceof Map) {
    if (!(a instanceof Map && b instanceof Map) || a.size !== b.size) return false;
    const there = [...b];
    let i = 0;
    for (const [k, v] of a) {
      const [k2, v2] = there[i++] ?? [];
      if (!Object.is(k, k2) || !same(v, v2)) return false;
    }
    return true;
  }
  if (a instanceof Set || b instanceof Set) {
    if (!(a instanceof Set && b instanceof Set) || a.size !== b.size) return false;
    const there = [...b];
    let i = 0;
    for (const v of a) if (!Object.is(v, there[i++])) return false;
    return true;
  }
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  return ka.every((k) => Object.hasOwn(b, k) && same((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
}

function keptWorld(was: ReadonlyMap<string, CurateEvent>, next: ReadonlyMap<string, CurateEvent>): ReadonlyMap<string, CurateEvent> {
  const out = new Map<string, CurateEvent>();
  const order = [...was.keys()];
  let changed = was.size !== next.size;
  let i = 0;
  for (const [id, e] of next) {
    const old = was.get(id);
    const kept = old !== undefined && same(old, e) ? old : e;
    if (kept !== old || order[i] !== id) changed = true;
    out.set(id, kept);
    i += 1;
  }
  return changed ? out : was;
}

interface Read {
  readonly me: string;
  readonly city: CurateCity | null;
  readonly reviewers: ReadonlySet<string>;
  readonly office: CurateOffice;
  readonly world: ReadonlyMap<string, CurateEvent>;
  readonly log: readonly CurateLog[];
  readonly waiting: boolean;
}

const EMPTY: CurateSnap = { loaded: false, me: "", city: null, office: "", world: new Map(), log: [], online: true };
const EMPTY_FORMS: CurateFormsSnap = { loaded: false, online: true, defs: new Map(), feedback: [], applications: [], vetting: [] };

function tileOf(s: CurateSnap): Tile {
  if (s.office === "" || s.city === null) return {};
  let waiting = 0;
  for (const e of s.world.values()) if (e.review === "wait" && e.trash === null && e.scope !== "link") waiting += 1;
  return waiting > 0 ? { waiting, label: "{n} 场待审核" } : {};
}

export function deskOf(ctx: Ctx): CurateModel {
  const cityDid = ctx.city.now().did;
  const slice = ctx.projections.register(curateUnit(cityDid));
  const formSlice = ctx.projections.register(curateFormsUnit(cityDid));
  void ctx.city.refresh().catch(() => undefined);

  let read: Read | undefined;
  let lastSnap: CurateSnap = EMPTY;
  let lastForms: CurateFormsSnap = EMPTY_FORMS;
  let lastTile: Tile = {};

  const snap = derive(
    [slice, slice.status, formSlice, formSlice.status, ctx.city.source],
    (data, status, formData, formStatus, view): CurateSnap => {
      if (!status.ready) return lastSnap;
      const me = view.me ?? "";
      const to = view.did;
      const reviewers = new Set([...view.holders.curator, ...view.holders.coordinator]);
      const office: CurateOffice = view.holders.coordinator.includes(me)
        ? "coordinator"
        : view.holders.curator.includes(me)
          ? "curator"
          : "";
      let r: Read;
      if (to === "") {
        r = { me, city: null, reviewers, office: "", world: new Map(), log: [], waiting: false };
      } else {
        const { events, joins, reviews, reviewLog, hostLists, trash, trashLog, places, v02 } = data;
        const counted = <T>(list: readonly Item<T>[]): Item<T>[] => list.filter((x) => reviewers.has(x.by));
        const kept =
          counted(places).sort(newest)[0] ??
          v02
            .with(Places, places)
            .filter((p) => p.archived === true)
            .sort(newest)[0];
        const city: CurateCity = {
          id: to,
          name: view.label,
          logo: "",
          places: kept ? cleanPlaces(kept.body.places) : [],
          members: new Set(view.residents),
          allowVisitors: data.allowVisitors(view),
        };
        const verifiedSince = formStatus.ready
          ? verifiedHostSinceOf(formData.fold(view).entries, verifiedEventSignalsOf(reviews, reviewers))
          : approvedHostSinceFromReviews(reviews, reviewers);
        const defaultListed = (host: string, at: number): boolean => {
          if (reviewers.has(host)) return true;
          if (host === to) return false;
          if (city.members.has(host)) return true;
          if (!city.allowVisitors) return false;
          const since = verifiedSince.get(host);
          return since !== undefined && at >= since;
        };
        const standing = new Map(data.calendar(view, verifiedSince).map((h) => [h.ref, h]));
        const lastReview = new Map<string, Item<{ readonly ok: boolean; readonly why?: string }>>();
        for (const rev of counted(reviews).sort(newest)) if (!lastReview.has(rev.key)) lastReview.set(rev.key, rev);
        const everOk = new Set(
          counted(reviewLog)
            .filter((rev) => rev.body.ok)
            .map((rev) => rev.key),
        );
        const world = new Map<string, CurateEvent>();
        for (const item of events) {
          const h = standing.get(`${item.by}~${item.key}`);
          if (!h) continue;
          const { body } = h;
          const review = lastReview.get(h.ref);
          const state = h.standing === "declined" ? "no" : h.standing === "pending" ? "wait" : "ok";
          world.set(h.ref, {
            id: h.ref,
            host: h.host,
            by: h.host,
            at: h.at,
            title: body.title,
            about: body.about,
            place: body.place,
            start: body.start,
            end: body.end > body.start ? body.end : null,
            tz: body.tz ?? "",
            scope: body.scope ?? "public",
            polis: to,
            state: body.cancelled === true || body.state === "cancelled" ? "cancelled" : "",
            cover: body.coverFile ? fileCid(body.coverFile) : (body.cover ?? ""),
            coverType: body.coverFile?.mime ?? "",
            image: body.src ? (body.image ?? "") : "",
            tint: body.tint ?? "",
            review: state,
            why: state === "no" ? (h.why ?? "") : "",
            reviewBy: review?.by ?? "",
            reviewAt: review?.at ?? 0,
            everListed: state === "ok" || defaultListed(h.host, h.at) || everOk.has(h.ref) || h.archived === true || v02.listedBefore(item),
            trash: h.binned ?? null,
            src: sourceOf(body),
            autoBy: "",
            hosts: [...(h.hosts ?? [h.host])],
            going: new Map(h.joined.map((who) => [who, joins.find((j) => j.by === who && j.key === h.ref)?.at ?? 0])),
            pending: item.pending,
            ...(h.archived ? { archived: true } : {}),
          });
        }
        const title = (id: string): string => world.get(id)?.title ?? "";
        const log: CurateLog[] = [];
        for (const rev of counted(reviewLog)) {
          const host = parseRef(rev.key)?.by ?? "";
          const evAt = world.get(rev.key)?.at ?? rev.at;
          const before = defaultListed(host, evAt) || counted(reviewLog).some((o) => o.key === rev.key && o.body.ok && o.at < rev.at);
          log.push({
            kind: "review",
            id: rev.cid,
            at: rev.at,
            by: rev.by,
            ok: rev.body.ok,
            off: !rev.body.ok && before,
            ev: rev.key,
            title: title(rev.key),
            why: rev.body.ok ? "" : (rev.body.why ?? ""),
          });
        }
        for (const tr of counted(trashLog)) {
          if (!world.has(tr.key)) continue;
          log.push({ kind: "trash", id: tr.cid, at: tr.at, by: tr.by, on: tr.body.on, ev: tr.key, title: title(tr.key) });
        }
        if (kept) log.push({ kind: "place", id: kept.cid, at: kept.at, by: kept.by, n: city.places.length });
        log.sort((a, b) => b.at - a.at);
        const waiting = [...reviews, ...hostLists, ...trash, ...places].some((x: Item<unknown>) => x.by === me && x.pending);
        r = { me, city, reviewers, office, world, log, waiting };
      }
      read = r;
      const was = lastSnap;
      const keep = <T>(a: T, b: T): T => (same(a, b) ? a : b);
      const next: CurateSnap = {
        loaded: true,
        me: r.me,
        city: keep(was.city, r.city),
        office: r.office,
        world: keptWorld(was.world, r.world),
        log: keep(was.log, r.log),
        online: !r.waiting,
      };
      const changed = (Object.keys(next) as (keyof CurateSnap)[]).some((k) => next[k] !== was[k]);
      if (changed) lastSnap = next;
      return lastSnap;
    },
  );

  const tile = derive([snap], (s): Tile => {
    const said = tileOf(s);
    if (!same(said, lastTile)) lastTile = said;
    return lastTile;
  });

  const formsSnap = derive(
    [formSlice, formSlice.status, slice, slice.status, ctx.city.source],
    (formData, formStatus, evData, evStatus, view): CurateFormsSnap => {
      if (!formStatus.ready) return lastForms;
      const me = view.me ?? "";
      const to = view.did;
      let next: CurateFormsSnap;
      if (to === "") {
        next = { loaded: true, online: true, defs: new Map(), feedback: [], applications: [], vetting: [] };
      } else {
        const reviewers = new Set([...view.holders.curator, ...view.holders.coordinator]);
        const baseFold = formData.fold(view);
        const hostByEvent = new Map<string, ReadonlySet<string>>();
        const evById = new Map<string, ReturnType<typeof evData.calendar>[number]>();
        const lastEvReview = new Map<string, Item<{ readonly ok: boolean; readonly why?: string }>>();
        const waitingHosts = new Set<string>();
        if (evStatus.ready) {
          const verifiedSince = verifiedHostSinceOf(baseFold.entries, verifiedEventSignalsOf(evData.reviews, reviewers));
          for (const rev of evData.reviews.filter((r) => reviewers.has(r.by)).sort(newest)) {
            if (!lastEvReview.has(rev.key)) lastEvReview.set(rev.key, rev);
          }
          for (const h of evData.calendar(view, verifiedSince)) {
            evById.set(h.ref, h);
            if (!h.binned) {
              hostByEvent.set(h.ref, new Set(h.hosts));
              if (h.standing === "pending" && (h.body.scope ?? "public") !== "link") waitingHosts.add(h.host);
            }
          }
        }
        const folded = formData.fold(view, {
          allowDef: (def) => def.body.scope === "event-feedback" && (hostByEvent.get(def.body.target)?.has(def.by) ?? false),
        });
        const targetIds = [...new Set(folded.entries.filter((x) => x.scope === "event-feedback").map((x) => x.target))];
        const feedback = targetIds
          .map((id) => summarizeEventFeedback(folded.entries, id))
          .sort((a, b) => (b.entries[0]?.at ?? 0) - (a.entries[0]?.at ?? 0) || a.target.localeCompare(b.target));
        const vetting = folded.entries
          .filter((x) => x.scope === "host-apply")
          .map((e): FoldedFormEntry => {
            if (e.status !== "wait" || e.ref === undefined) return e;
            const linked = evById.get(e.ref);
            const evRev = lastEvReview.get(e.ref);
            if (!linked || linked.binned || !evRev) return e;
            return {
              ...e,
              status: evRev.body.ok ? "ok" : "no",
              reviewBy: evRev.by,
              reviewAt: evRev.at,
              reviewRec: evRev.cid,
              ...(e.note === "" && !evRev.body.ok && evRev.body.why ? { note: evRev.body.why } : {}),
            };
          });
        const seenHost = new Set<string>();
        const applications: FoldedFormEntry[] = [];
        for (const e of vetting) {
          const linked = e.ref !== undefined ? evById.get(e.ref) : undefined;
          if (e.status !== "ok" && linked?.binned) continue;
          if (e.status === "wait" && (e.ref !== undefined ? !linked || linked.standing === "pending" : waitingHosts.has(e.by))) {
            continue;
          }
          if (seenHost.has(e.by)) continue;
          seenHost.add(e.by);
          applications.push(e);
        }
        const waiting =
          formData.records.defs.some((d) => d.by === me && d.pending) || formData.records.reviews.some((r) => r.by === me && r.pending);
        const keep = <T>(a: T, b: T): T => (same(a, b) ? a : b);
        next = {
          loaded: true,
          online: !waiting,
          defs: keep(lastForms.defs, folded.defs),
          feedback: keep(lastForms.feedback, feedback),
          applications: keep(lastForms.applications, applications),
          vetting: keep(lastForms.vetting ?? [], vetting),
        };
      }
      const changed = (Object.keys(next) as (keyof CurateFormsSnap)[]).some((k) => next[k] !== lastForms[k]);
      if (changed) lastForms = next;
      return lastForms;
    },
  );

  const office = (): string => {
    snap.getSnapshot();
    const now = ctx.city.source.getSnapshot();
    const me = now.me ?? "";
    if (me === "" || !read?.reviewers.has(me) || read.city === null || read.city.id !== now.did) throw new Error(ERR_OFFICE);
    return now.did;
  };
  const open = (e: CurateEvent): void => {
    if (e.archived === true || read?.world.get(e.id)?.archived === true) throw new Error(ARCHIVED);
  };
  const decide = async (ids: readonly string[], body: Verdict["body"]): Promise<Refusal | undefined> => {
    await localReady(slice);
    snap.getSnapshot();
    const view = ctx.city.source.getSnapshot();
    const me = view.me ?? "";
    if (me === "" || !read?.reviewers.has(me) || read.city?.id !== view.did) return refused("forbidden", ERR_OFFICE);
    if (view.closed !== undefined) return refused("forbidden", ERR_CLOSED);
    for (const id of ids) {
      const e = read.world.get(id);
      if (!e || e.trash !== null) return refused("not_found", ERR_NO_EVENT);
      if (e.archived === true) return refused("forbidden", ARCHIVED);
    }
    for (const id of ids) await Reviews.put(ctx.store, { key: id, to: view.did, body });
    await localReady(slice);
    return undefined;
  };
  const judge = async (list: readonly CurateEvent[], body: Verdict["body"]): Promise<boolean> => {
    if (list.length === 0) return false;
    const no = await decide(
      list.map((e) => e.id),
      body,
    );
    if (no) throw new Error(no.error.messageKey);
    return true;
  };
  const setPlaces = async (list: readonly string[]): Promise<boolean> => {
    await localReady(slice);
    const to = office();
    await Places.put(ctx.store, { key: "list", to, body: { places: cleanPlaces(list) } });
    await localReady(slice);
    return true;
  };
  const places = (): readonly string[] => {
    snap.getSnapshot();
    return read?.city?.places ?? [];
  };
  const reviewEvent = async (input: ReviewEventInput): Promise<ActionOutcome> => {
    const said = verdictOf(input);
    if (!said.ok) return said;
    await localReady(slice);
    const view = ctx.city.source.getSnapshot();
    if (view.did === "" || said.data.city !== view.did) return refused("not_found", ERR_NO_EVENT);
    try {
      return (await decide([said.data.event], said.data.body)) ?? { ok: true, data: undefined };
    } catch (err) {
      return { ok: false, error: actionErrorOf(err) };
    }
  };

  return {
    sources: { curate: snap, forms: formsSnap },
    tile,
    reviewEvent,
    async pass(list, note = "") {
      if (list.length === 0) return false;
      await Promise.all([localReady(slice), localReady(formSlice)]);
      const snapForms = formsSnap.getSnapshot();
      const vetting = snapForms.vetting ?? snapForms.applications;
      const ok = await judge(list, { ok: true });
      if (!ok) return false;
      const to = office();
      const cleanNote = note.trim().slice(0, 1000);
      const reviewed = new Set<string>();
      for (const e of list) {
        const match = latestHostApplyOf(vetting, e.host, e.id);
        if (!match || reviewed.has(match.id)) continue;
        const nextNote = cleanNote !== "" ? cleanNote : match.note;
        if (match.status === "ok" && nextNote === match.note) continue;
        reviewed.add(match.id);
        await FormReviews.put(ctx.store, {
          key: match.id,
          to,
          body: { entry: match.id, status: "ok", ...(nextNote === "" ? {} : { note: nextNote }) },
        });
      }
      if (reviewed.size > 0) await localReady(formSlice);
      return true;
    },
    async decline(list, why, note = "") {
      if (list.length === 0) return false;
      await Promise.all([localReady(slice), localReady(formSlice)]);
      const snapForms = formsSnap.getSnapshot();
      const vetting = snapForms.vetting ?? snapForms.applications;
      const said = cleanLine(why).slice(0, WHY_MAX);
      const ok = await judge(list, said === "" ? { ok: false } : { ok: false, why: said });
      if (!ok) return false;
      const to = office();
      const cleanNote = note.trim().slice(0, 1000);
      const reviewed = new Set<string>();
      for (const e of list) {
        const match = latestHostApplyOf(vetting, e.host, e.id);
        if (match?.status !== "wait" || reviewed.has(match.id)) continue;
        reviewed.add(match.id);
        const nextNote = cleanNote !== "" ? cleanNote : match.note !== "" ? match.note : said;
        await FormReviews.put(ctx.store, {
          key: match.id,
          to,
          body: { entry: match.id, status: "no", ...(nextNote === "" ? {} : { note: nextNote }) },
        });
      }
      if (reviewed.size > 0) await localReady(formSlice);
      return true;
    },
    async bin(e, on) {
      await localReady(slice);
      const to = office();
      await Trash.put(ctx.store, { key: e.id, to, body: { on } });
      await localReady(slice);
      return true;
    },
    async setHosts(e, hosts) {
      await localReady(slice);
      const to = office();
      open(e);
      const list = [...new Set(hosts)].filter((who) => who !== "");
      if (list.length === 0) return false;
      await HostLists.put(ctx.store, { key: e.id, to, body: { hosts: list } });
      await localReady(slice);
      return true;
    },
    async addPlace(name) {
      await localReady(slice);
      const v = name.trim().slice(0, PLACE_MAX);
      if (v === "" || places().includes(v)) return false;
      if (places().length >= PLACES_MAX) throw refusal("常用地点最多 {n} 个", { n: PLACES_MAX });
      return setPlaces([...places(), v]);
    },
    removePlace: async (name) => {
      await localReady(slice);
      return setPlaces(places().filter((x) => x !== name));
    },
    async setAllowVisitors(on) {
      await localReady(slice);
      const to = office();
      await VisitorPolicy.put(ctx.store, { key: "policy", to, body: { allowVisitors: on } });
      await localReady(slice);
      return true;
    },
    async reviewApplication(entryId, status, note = "") {
      await Promise.all([localReady(slice), localReady(formSlice)]);
      const to = office();
      const cleanNote = note.trim().slice(0, 1000);
      await FormReviews.put(ctx.store, {
        key: entryId,
        to,
        body: { entry: entryId, status, ...(cleanNote === "" ? {} : { note: cleanNote }) },
      });
      await localReady(formSlice);
      return true;
    },
    async setFormOpen(def, openFlag) {
      await Promise.all([localReady(slice), localReady(formSlice)]);
      const to = office();
      await FormDefs.put(ctx.store, {
        key: formDefKey(def.scope, def.target),
        to,
        body: { scope: def.scope, target: def.target, title: def.title, open: openFlag, fields: [...def.fields] },
      });
      await localReady(formSlice);
      return true;
    },
  };
}
