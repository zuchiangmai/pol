// The events fold and the calendar as they were before records were grouped by the event they are about (3af69297),
// kept only as the oracle that fold-equivalence.test.ts compares the grouped fold and calendar against.

import {
  binnedOf,
  bodyOf,
  checkedIn,
  compareCid,
  type DecisionBody,
  type EventBody,
  fileCid,
  type Happening,
  type HostsBody,
  type HostTurn,
  hostAt,
  hostsOf,
  type Item,
  NO_LINKS,
  type OsRecord,
  osRecord,
  ref,
  reviewersOf,
  type SeenBody,
  type Standing,
  type TrashBody,
  takenInNow,
  type V02Links,
} from "@pol/app-kit";
import type { CityView } from "@pol/device";
import type { Ev, EvAgendaPart, EvCheck, EvReview, EvSource, EvSrcHost, EvState, Person, PersonLog } from "../src/model.ts";

interface Records {
  readonly events: readonly Item<EventBody>[];
  readonly edits: readonly Item<EventBody>[];
  readonly hosts: readonly Item<HostsBody>[];
  readonly joins: readonly Item<object>[];
  readonly decisions: readonly Item<DecisionBody>[];
  readonly seen: readonly Item<SeenBody>[];
  readonly reviews: readonly Item<{ readonly ok: boolean; readonly why?: string }>[];
  /** Takings-off by curators and coordinators (ev/trash); an event taken off is gone for every app. */
  readonly trash?: readonly Item<TrashBody>[];
  /** Who continues which V0.2 identity (kinds/v02.ts): a stand-in on the list is counted as the person's DID. */
  readonly links?: V02Links;
  /** Whether a real event took the place of one V0.2 listed (V02Archive.listedBefore). */
  readonly listedBefore?: (event: Item<EventBody>) => boolean;
  /** The intake grants (IntakeGrants): what the city took in under one that holds is on without a review. */
  readonly grants?: readonly Item<{ on: boolean; key?: string }>[];
  /** What led to the record at a ref before it took their place (V02Archive.was): old links to those lead to it. */
  readonly was?: (ref: string) => readonly string[];
}

interface Folded {
  /** The events on show, by id. */
  readonly world: Map<string, Ev>;
  /** The events their hosts took away, and those a curator or coordinator took off every app. */
  readonly gone: Set<string>;
  /** Each event's host list over time, by id: actions are judged against it. */
  readonly turns: Map<string, HostTurn[]>;
  /** The record behind each event, by id. */
  readonly records: Map<string, Item<EventBody>>;
  /** Each event as its hosts last left it, by id: an edit starts from it. */
  readonly bodies: Map<string, EventBody>;
}

interface Act {
  readonly kind: "join" | "add" | "ok" | "no";
  readonly who: string;
  readonly at: number;
  readonly id: string;
  readonly by: string;
  readonly rec: OsRecord;
  readonly why?: string;
}

interface Life {
  state: "" | "going" | "pending" | "rejected";
  rec: OsRecord | null;
  lastOk: boolean | null;
  joinAt: number | null;
  okAt: number | null;
  okBy: string;
  okRec: string;
  noAt: number | null;
  noBy: string;
  why: string;
  readonly log: { at: number; state: string; reg: string; ok: string }[];
  readonly told: PersonLog[];
}

const RANK: Record<Act["kind"], number> = { add: 0, join: 0, ok: 1, no: 1 };

const cleanAgenda = (list: readonly EvAgendaPart[] | undefined): EvAgendaPart[] =>
  [...(list ?? [])]
    .map((x) => ({
      at: x.at,
      title: x.title,
      who: x.who,
      ...(x.by === undefined ? {} : { by: x.by }),
      ...(x.use === undefined ? {} : { use: x.use }),
    }))
    .sort((a, b) => a.at - b.at);

/** Where an event taken in came from, in V0.2's shape; null for the city's own. */
const sourceOf = (body: EventBody): EvSource | null =>
  body.src
    ? {
        from: body.src.from,
        id: body.src.id,
        url: body.src.url ?? "",
        group: body.src.group ?? "",
        host: body.src.host ?? "",
        seen: body.src.seen ?? 0,
        gid: body.src.gid ?? "",
        series: body.src.series ?? "",
      }
    : null;

const srcHostsOf = (body: EventBody): EvSrcHost[] =>
  (body.srcHosts ?? []).map((h) => ({ id: h.id, name: h.name, image: h.image, url: h.url, ...(h.own === true ? { own: true } : {}) }));

/** The fold. `city` gives the offices now. */
export function foldBefore(city: CityView, r: Records): Folded {
  const reviewers = reviewersOf(city);
  const world = new Map<string, Ev>();
  const gone = new Set<string>();
  const turnsOf = new Map<string, HostTurn[]>();
  const records = new Map<string, Item<EventBody>>();
  const bodies = new Map<string, EventBody>();
  const binned = binnedOf(r.trash ?? [], reviewers);
  const who = (did: string): string => r.links?.did(did) ?? did;

  for (const event of r.events) {
    const id = ref(event.by, event.key);
    // What the city keeps from V0.2 (kinds/v02.ts) stands as V0.2 left it: shown when V0.2 listed it, nobody's to
    // edit or review, though curators/coordinators may still take it off with ev/trash and put it back.
    const archived = event.archived === true;
    if (archived && event.listed !== true) continue;
    // (One V0.2 took in from elsewhere that the city has since taken in itself is not among the events given: the
    // archive's reader gives the city's own record in its place, kinds/v02.ts.)
    const turns = hostsOf(event, r.hosts, reviewers);
    turnsOf.set(id, turns);
    records.set(id, event);
    const { body, at: bodyAt } = archived ? { body: event.body, at: event.at } : bodyOf(event, r.edits, turns);
    bodies.set(id, body);
    if (body.state === "removed" || binned.has(id)) {
      gone.add(id);
      continue;
    }
    // The id the event had in V0.2, which the upgrade wrote into the record (packages/upgrade: v02.id).
    const from = (event.body as { v02?: { id?: unknown } }).v02?.id;
    const was = typeof from === "string" && /^[0-9a-f]{64}$/.test(from) ? from : undefined;
    // What led here before this record took its place: the event as the city kept it, its V0.2 id.
    const also = (r.was?.(id) ?? []).filter((x) => x !== was);
    const edited = r.edits.find((x) => x.key === id && x.at === bodyAt && x.by !== event.by);
    const hostList = turns.at(-1)?.hosts ?? [event.by];
    const isHost = (who: string, at?: number): boolean => hostAt(turns, who, at);
    const evRec = osRecord("ev/event", event);
    const scope = body.scope ?? "public";
    const state: EvState = body.state === "cancelled" || body.cancelled === true ? "cancelled" : (body.state ?? "");

    // Review: an event only for those with the link needs none; one signed by a reviewer is on at once.
    let review: EvReview = "";
    let why = "";
    let reviewRec = "";
    let reviewBy = "";
    let reviewAt = 0;
    let everListed = true;
    // On without a review: a reviewer's own event, one V0.2 had listed, one the city took in under a grant that holds.
    const needsNone = reviewers.has(event.by) || r.listedBefore?.(event) === true || takenInNow(city, event, r.grants ?? []);
    if (archived) review = "ok";
    else if (scope !== "link") {
      const said = r.reviews.filter((x) => x.key === id && reviewers.has(x.by)).sort((a, b) => b.at - a.at || compareCid(b.cid, a.cid));
      const last = said[0];
      if (last) {
        review = last.body.ok ? "ok" : "no";
        why = last.body.ok ? "" : (last.body.why ?? "").trim();
        reviewRec = last.cid;
        reviewBy = last.by;
        reviewAt = last.at;
      } else review = needsNone ? "ok" : "wait";
      everListed = needsNone || said.some((x) => x.body.ok);
    }

    // The list: each person's sign-up, a host putting them on it, a host's word on them, in time order.
    const approveAt = (t: number): boolean => body.approve === true && t >= (body.approveSince ?? 0);
    const acts: Act[] = [];
    for (const j of r.joins) {
      if (j.key === id) acts.push({ kind: "join", who: who(j.by), at: j.at, id: j.cid, by: j.by, rec: osRecord("ev/join", j, [id]) });
    }
    const listRec = edited ? osRecord("ev/edit", edited, [id]) : evRec;
    for (const g of body.guests ?? []) acts.push({ kind: "add", who: who(g.who), at: g.at, id: listRec.id, by: listRec.by, rec: listRec });
    for (const d of r.decisions) {
      if (d.body.event !== id || !isHost(d.by, d.at)) continue;
      const rec = osRecord("ev/ok", d, [id, d.body.who]);
      acts.push({
        kind: d.body.ok ? "ok" : "no",
        who: who(d.body.who),
        at: d.at,
        id: d.cid,
        by: d.by,
        rec,
        ...(d.body.ok ? {} : { why: (d.body.why ?? "").trim() }),
      });
    }
    acts.sort((a, b) => a.at - b.at || RANK[a.kind] - RANK[b.kind] || compareCid(a.id, b.id));

    const lives = new Map<string, Life>();
    let going = 0;
    for (const x of acts) {
      // Signing up closes when it begins; a host may still put someone on the list.
      if (x.kind === "join" && x.at >= body.start) continue;
      let p = lives.get(x.who);
      if (!p) {
        p = {
          state: "",
          rec: null,
          lastOk: null,
          joinAt: null,
          okAt: null,
          okBy: "",
          okRec: "",
          noAt: null,
          noBy: "",
          why: "",
          log: [],
          told: [],
        };
        lives.set(x.who, p);
      }
      const was = p.state;
      if (x.kind === "join") {
        if (p.state === "going" || p.state === "pending") continue;
        const next = p.lastOk === true ? "going" : p.lastOk === false || approveAt(x.at) ? "pending" : "going";
        // A full event takes no more sign-ups of its own accord.
        if (next === "going" && body.cap !== undefined && going >= body.cap) continue;
        p.told.push({ k: p.joinAt === null ? "join" : "rejoin", at: x.at, by: x.by });
        p.state = next;
        if (p.lastOk === false) Object.assign(p, { lastOk: null, noAt: null, noBy: "", why: "" });
        Object.assign(p, { rec: x.rec, joinAt: x.at });
      } else if (x.kind === "add") {
        if (p.state !== "going") {
          Object.assign(p, { state: "going", rec: x.rec, joinAt: x.at });
          p.told.push({ k: "add", at: x.at, by: x.by });
        }
      } else if (x.kind === "ok") {
        Object.assign(p, { lastOk: true, okAt: x.at, okBy: x.by, okRec: x.id, noAt: null, noBy: "", why: "" });
        if (p.state === "pending" || p.state === "rejected") p.state = "going";
        p.told.push({ k: "ok", at: x.at, by: x.by });
      } else {
        Object.assign(p, { lastOk: false, noAt: x.at, noBy: x.by, why: x.why ?? "", okAt: null, okBy: "", okRec: "" });
        if (p.state) p.state = "rejected";
        p.told.push({ k: "no", at: x.at, by: x.by, why: x.why ?? "" });
      }
      if (was !== "going" && p.state === "going") going++;
      if (was === "going" && p.state !== "going") going--;
      if (p.state !== was || x.kind === "ok") p.log.push({ at: x.at, state: p.state, reg: p.rec?.id ?? "", ok: p.okRec });
    }
    const stepAt = (p: Life | undefined, t: number): Life["log"][number] | null => {
      let s: Life["log"][number] | null = null;
      for (const x of p?.log ?? []) {
        if (x.at > t) break;
        s = x;
      }
      return s;
    };
    const stateAt = (p: Life | undefined, t: number): string => stepAt(p, t)?.state ?? "";

    // Check-ins: each host's newest word on each person, in time order; it counts when the person was going then.
    const checks = new Map<string, EvCheck & { readonly reg: string; readonly ok: string }>();
    const told = new Map<string, PersonLog[]>();
    const tell = (who: string, x: PersonLog): void => void told.set(who, [...(told.get(who) ?? []), x]);
    const mine = r.seen
      .filter((x) => (x.body.event === undefined ? x.by === event.by && x.key.startsWith(`${event.key}~`) : x.body.event === id))
      .filter((x) => isHost(x.by, x.at))
      .sort((a, b) => a.at - b.at || compareCid(a.cid, b.cid));
    for (const x of mine) {
      const who = x.body.who;
      if (x.body.undo === true) {
        if (checks.has(who)) tell(who, { k: "uncheck", at: x.at, by: x.by });
        checks.delete(who);
        continue;
      }
      if (checks.has(who) || stateAt(lives.get(who), x.at) !== "going") continue;
      const st = stepAt(lives.get(who), x.at);
      const rec = osRecord("ev/check", x, [id, who]);
      const how = x.body.how ?? "manual";
      checks.set(who, { at: x.at, by: x.by, kind: how, rec, here: rec, reg: st?.reg ?? "", ok: st?.ok ?? "" });
      tell(who, { k: "check", at: x.at, by: x.by, how });
    }

    const goingMap = new Map<string, OsRecord>();
    for (const [who, p] of lives) if (p.state === "going" && p.rec) goingMap.set(who, p.rec);
    const atStart = new Set([...lives].filter(([, p]) => stateAt(p, body.start) === "going").map(([who]) => who));
    const here = new Map<string, OsRecord>();
    const checked = new Map<string, EvCheck>();
    for (const [who, x] of checks) {
      here.set(who, x.rec);
      checked.set(who, { at: x.at, by: x.by, kind: x.kind, rec: x.rec, here: x.here });
    }
    const people = new Map<string, Person>();
    for (const who of new Set([...lives.keys(), ...checks.keys()])) {
      const p = lives.get(who);
      const x = checks.get(who);
      if (!x && !p?.state) continue;
      const log = [...(p?.told ?? []), ...(told.get(who) ?? [])].sort((a, b) => a.at - b.at);
      people.set(who, {
        who,
        status: x ? "checked" : (p?.state ?? ""),
        signup: p?.state ?? "",
        joinAt: p?.joinAt ?? null,
        okAt: p?.okAt ?? null,
        okBy: p?.okBy ?? "",
        noAt: p?.noAt ?? null,
        noBy: p?.noBy ?? "",
        why: p?.why ?? "",
        checkAt: x?.at ?? null,
        checkBy: x?.by ?? "",
        kind: x?.kind ?? "",
        start: stateAt(p, body.start) === "going",
        recs: x ? [x.reg, x.ok].filter((s) => s !== "") : [p?.rec?.id ?? "", p?.okRec ?? ""].filter((s) => s !== ""),
        log,
      });
    }

    world.set(id, {
      id,
      host: event.by,
      by: event.by,
      at: event.at,
      title: body.title,
      about: body.about,
      place: body.place,
      start: body.start,
      end: body.end > body.start ? body.end : null,
      tz: body.tz ?? "UTC",
      scope,
      polis: event.to ?? city.did,
      state,
      stateAt: state === "" ? 0 : bodyAt,
      stateFrom: body.stateFrom ?? "",
      // A new version of the event each time a host changes it: minutes since 1970 grow with every change (.ics SEQUENCE).
      sequence: Math.floor(bodyAt / 60_000),
      updated: bodyAt,
      agenda: cleanAgenda(body.agenda),
      steps: [],
      cover: body.coverFile ? fileCid(body.coverFile) : (body.cover ?? ""),
      coverType: body.coverFile?.mime ?? "",
      image: body.src ? (body.image ?? "") : "",
      srcHosts: srcHostsOf(body),
      tint: body.tint ?? "",
      motif: body.motif ?? "",
      crew: [...new Set(body.crew ?? [])],
      mods: [...new Set(body.mods ?? [])],
      guests: (body.guests ?? []).map((g) => g.who),
      medal: body.medal ?? "",
      frame: body.frame ?? "stamp",
      going: goingMap,
      here,
      seen: here,
      badges: new Map(),
      review,
      why,
      reviewRec,
      reviewBy,
      reviewAt,
      leads: [],
      lead: "",
      src: sourceOf(body),
      hosts: hostList,
      hostLog: turns.map((t, i) => ({ at: t.at, id: i === 0 ? id : `${t.by}~${t.at}`, by: t.by, hosts: t.hosts })),
      plan: body.plan ?? null,
      approve: body.approve === true,
      tags: [...(body.tags ?? [])],
      people,
      checked,
      atStart,
      removed: false,
      removedBy: "",
      removedRec: "",
      everListed,
      key: event.key,
      cap: body.cap ?? null,
      pending: event.pending || (edited?.pending ?? false),
      ...(archived ? { archived: true } : {}),
      ...(was ? { was } : {}),
      ...(body.space ? { space: body.space } : {}),
      ...(body.link ? { link: body.link } : {}),
      ...(body.allDay ? { allDay: true } : {}),
      ...(body.live === true ? { live: true } : {}),
      ...(body.series ? { series: body.series } : {}),
      ...(also.length > 0 ? { also } : {}),
    });
  }
  return { world, gone, turns: turnsOf, records, bodies };
}

/** Folds the record types into the calendar. Pure: the same records and offices give the same calendar. */
export function calendarBefore(
  city: CityView,
  events: readonly Item<EventBody>[],
  joins: readonly Item<object>[],
  seen: readonly Item<SeenBody>[],
  reviews: readonly Item<{ readonly ok: boolean; readonly why?: string }>[],
  more: {
    readonly edits?: readonly Item<EventBody>[];
    readonly hosts?: readonly Item<HostsBody>[];
    readonly trash?: readonly Item<TrashBody>[];
    /** Keeps the events taken off every app, marked `binned` (策展 shows them, to put them back). */
    readonly keepBinned?: boolean;
    /** Who continues which V0.2 identity: a sign-up by a stand-in is counted as the person's. */
    readonly links?: V02Links;
    /** Whether a real event took the place of one V0.2 listed (V02Archive.listedBefore): it needs no review again. */
    readonly listedBefore?: (event: Item<EventBody>) => boolean;
    /** The intake grants (IntakeGrants): what the city took in under one that holds is on without a review. */
    readonly grants?: readonly Item<{ on: boolean; key?: string }>[];
  } = {},
): Happening[] {
  const mayReview = reviewersOf(city);
  const bin = binnedOf(more.trash ?? [], mayReview);
  const links = more.links ?? NO_LINKS;
  return events
    .map((event): Happening | undefined => {
      const id = ref(event.by, event.key);
      // What the city keeps from V0.2 stands as V0.2 left it: on the calendar when V0.2 listed it, and nobody's to
      // review or edit, though curators/coordinators may take it off with ev/trash and put it back.
      const archived = event.archived === true;
      if (archived && event.listed !== true) return undefined;
      // (An event V0.2 took in from elsewhere that the city has since taken in itself is not among `events`: the
      // archive's reader gives the city's own record in its place, kinds/v02.ts.)
      const turns = hostsOf(event, more.hosts ?? [], mayReview);
      const { body } = archived ? { body: event.body } : bodyOf(event, more.edits ?? [], turns);
      if (body.state === "removed") return undefined;
      const binned = bin.get(id);
      if (binned && !more.keepBinned) return undefined;
      // The newest review by someone in office decides; a host in office needs none, nor an event V0.2 had listed,
      // nor one the city took in under an intake grant that holds.
      const review = archived ? undefined : reviews.filter((r) => r.key === id && mayReview.has(r.by)).sort((a, b) => b.at - a.at)[0];
      const needsNone =
        archived || mayReview.has(event.by) || more.listedBefore?.(event) === true || takenInNow(city, event, more.grants ?? []);
      const reviewed: Standing = review ? (review.body.ok ? "on" : "declined") : needsNone ? "on" : "pending";
      // Cancelling takes an event off the calendar; it does not put one there that was never on it.
      const cancelled = body.cancelled === true || body.state === "cancelled";
      const standing: Standing = reviewed === "on" && cancelled ? "cancelled" : reviewed;
      return {
        ref: id,
        host: event.by,
        key: event.key,
        at: event.at,
        body,
        standing,
        why: review?.body.why,
        joined: [
          ...new Set(
            joins
              .filter((j) => j.key === id)
              .sort((a, b) => a.at - b.at)
              .map((j) => links.did(j.by)),
          ),
        ],
        seen: [...checkedIn(event, seen, turns).keys()],
        hosts: turns.at(-1)?.hosts ?? [event.by],
        ...(binned ? { binned } : {}),
        ...(archived ? { archived: true as const } : {}),
      };
    })
    .filter((e): e is Happening => e !== undefined)
    .sort((a, b) => a.body.start - b.body.start);
}
