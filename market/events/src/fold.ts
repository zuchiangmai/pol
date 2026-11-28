// The events fold: from the city's ev/* records to what V0.2's views read
// (sibian-os src/lib/ev.js, events()), in its output shape. Pure: the same
// records and offices give the same map. Offices are judged here, where the
// records are read: an edit, a decision or a check-in counts only from
// someone on the event's host list when they signed it; a review only from a
// curator or coordinator now.
//
// What V0.2 kept as a log, pol keeps as the newest record at each path: a
// sign-up taken back is a removed ev/join, so a person's history here is what
// their records say now (V0.2's leave, drop and rejoin are not told apart).

import {
  binnedOf,
  bodyOf,
  byKey,
  compareCid,
  type DecisionBody,
  type EventBody,
  fileCid,
  groupBy,
  type HostsBody,
  type HostTurn,
  hostAt,
  hostsOf,
  type Item,
  type OsRecord,
  osRecord,
  ref,
  reviewersOf,
  type SeenBody,
  type SelfCheckinBody,
  seenByEvent,
  type TrashBody,
  takenInNow,
  type V02Links,
} from "@pol/app-kit";
import type { CityView } from "@pol/device";
import type { Ev, EvAgendaPart, EvCheck, EvReview, EvSource, EvSrcHost, EvState, Person, PersonLog } from "./model.ts";

export interface Records {
  readonly events: readonly Item<EventBody>[];
  readonly edits: readonly Item<EventBody>[];
  readonly hosts: readonly Item<HostsBody>[];
  readonly joins: readonly Item<object>[];
  readonly decisions: readonly Item<DecisionBody>[];
  readonly seen: readonly Item<SeenBody>[];
  readonly selfCheckins?: readonly Item<SelfCheckinBody>[];
  readonly reviews: readonly Item<{ readonly ok: boolean; readonly why?: string }>[];
  /** Takings-off by curators and coordinators (ev/trash); an event taken off is gone for every app. */
  readonly trash?: readonly Item<TrashBody>[];
  /** Who continues which V0.2 identity (kinds/v02.ts): a stand-in on the list is counted as the person's DID. */
  readonly links?: V02Links;
  /** Whether a real event took the place of one V0.2 listed (V02Archive.listedBefore). */
  readonly listedBefore?: (event: Item<EventBody>) => boolean;
  /** The intake grants (IntakeGrants): what the city took in under one that holds is on without a review. */
  readonly grants?: readonly Item<{ on: boolean; key?: string }>[];
  /** Whether visitors' events go on the calendar without waiting for a review (default true). */
  readonly allowVisitors?: boolean;
  /** What led to the record at a ref before it took their place (V02Archive.was): old links to those lead to it. */
  readonly was?: (ref: string) => readonly string[];
}

export interface Folded {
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

const HOUR = 3_600_000;
export const endOf = (e: Pick<Ev, "start" | "end">): number => e.end ?? e.start + 3 * HOUR;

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

const NONE: readonly never[] = [];

/**
 * The fold. `city` gives the offices now. The records about events are grouped by the event they are about first,
 * so each event reads only its own: the work grows with the records, not with events times records.
 */
export function fold(city: CityView, r: Records): Folded {
  const reviewers = reviewersOf(city);
  const residents = new Set(city.residents);
  const world = new Map<string, Ev>();
  const gone = new Set<string>();
  const turnsOf = new Map<string, HostTurn[]>();
  const records = new Map<string, Item<EventBody>>();
  const bodies = new Map<string, EventBody>();
  const binned = binnedOf(r.trash ?? [], reviewers);
  const who = (did: string): string => r.links?.did(did) ?? did;
  const hostsBy = byKey(r.hosts);
  const editsBy = byKey(r.edits);
  const reviewsBy = byKey(r.reviews);
  const joinsBy = byKey(r.joins);
  const decisionsBy = groupBy(r.decisions, (d) => d.body.event);
  const seenBy = seenByEvent(r.seen);
  const selfBy = byKey(r.selfCheckins ?? []);
  const grantsBy = byKey(r.grants ?? []);

  for (const event of r.events) {
    const id = ref(event.by, event.key);
    // What the city keeps from V0.2 (kinds/v02.ts) stands as V0.2 left it: shown when V0.2 listed it, nobody's to
    // edit or review, though curators/coordinators may still take it off with ev/trash and put it back.
    const archived = event.archived === true;
    if (archived && event.listed !== true) continue;
    // (One V0.2 took in from elsewhere that the city has since taken in itself is not among the events given: the
    // archive's reader gives the city's own record in its place, kinds/v02.ts.)
    const turns = hostsOf(event, hostsBy.get(id) ?? NONE, reviewers);
    turnsOf.set(id, turns);
    records.set(id, event);
    const edits = editsBy.get(id) ?? NONE;
    const { body, at: bodyAt } = archived ? { body: event.body, at: event.at } : bodyOf(event, edits, turns);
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
    const edited = edits.find((x) => x.at === bodyAt && x.by !== event.by);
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
    const needsNone =
      reviewers.has(event.by) ||
      r.listedBefore?.(event) === true ||
      (event.by === city.did
        ? takenInNow(city, event, grantsBy.get(event.body.src?.gid ?? "") ?? NONE)
        : residents.has(event.by) || r.allowVisitors !== false);
    if (archived) review = "ok";
    else if (scope !== "link") {
      const said = (reviewsBy.get(id) ?? NONE).filter((x) => reviewers.has(x.by)).sort((a, b) => b.at - a.at || compareCid(b.cid, a.cid));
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
    for (const j of joinsBy.get(id) ?? NONE) {
      acts.push({ kind: "join", who: who(j.by), at: j.at, id: j.cid, by: j.by, rec: osRecord("ev/join", j, [id]) });
    }
    const listRec = edited ? osRecord("ev/edit", edited, [id]) : evRec;
    for (const g of body.guests ?? []) acts.push({ kind: "add", who: who(g.who), at: g.at, id: listRec.id, by: listRec.by, rec: listRec });
    for (const d of decisionsBy.get(id) ?? NONE) {
      if (!isHost(d.by, d.at)) continue;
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
    const eventEnd = endOf({ start: body.start, end: body.end > body.start ? body.end : null });
    for (const x of acts) {
      if (x.kind === "join" && x.at > eventEnd) continue;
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

    const checks = new Map<string, EvCheck & { readonly reg: string; readonly ok: string }>();
    const told = new Map<string, PersonLog[]>();
    const tell = (who: string, x: PersonLog): void => void told.set(who, [...(told.get(who) ?? []), x]);
    type CheckAct = {
      readonly who: string;
      readonly by: string;
      readonly at: number;
      readonly cid: string;
      readonly undo: boolean;
      readonly how: string;
      readonly rec: OsRecord;
      readonly self: boolean;
    };
    const checkActs: CheckAct[] = [];
    for (const x of (seenBy.get(id) ?? NONE)
      .filter((x) => (x.body.event === undefined ? x.by === event.by && x.key.startsWith(`${event.key}~`) : x.body.event === id))
      .filter((x) => isHost(x.by, x.at))) {
      checkActs.push({
        who: x.body.who,
        by: x.by,
        at: x.at,
        cid: x.cid,
        undo: x.body.undo === true,
        how: x.body.how ?? "manual",
        rec: osRecord("ev/check", x, [id, x.body.who]),
        self: false,
      });
    }
    if (body.checkin === "self" && body.checkinCode) {
      for (const x of selfBy.get(id) ?? NONE) {
        if (x.body.code !== body.checkinCode) continue;
        const person = who(x.by);
        checkActs.push({
          who: person,
          by: person,
          at: x.at,
          cid: x.cid,
          undo: x.body.undo === true,
          how: "self",
          rec: osRecord("ev/checkin", x, [id, person]),
          self: true,
        });
      }
    }
    checkActs.sort((a, b) => a.at - b.at || compareCid(a.cid, b.cid));
    for (const x of checkActs) {
      if (x.undo) {
        if (checks.has(x.who)) tell(x.who, { k: "uncheck", at: x.at, by: x.by });
        checks.delete(x.who);
        continue;
      }
      if (checks.has(x.who)) continue;
      if (x.self) {
        const curState = stateAt(lives.get(x.who), x.at);
        if (body.approve === true && curState !== "going") continue;
        if (curState === "rejected") continue;
      } else if (stateAt(lives.get(x.who), x.at) !== "going") {
        continue;
      }
      const st = stepAt(lives.get(x.who), x.at);
      checks.set(x.who, { at: x.at, by: x.by, kind: x.how, rec: x.rec, here: x.rec, reg: st?.reg ?? "", ok: st?.ok ?? "" });
      tell(x.who, { k: "check", at: x.at, by: x.by, how: x.how });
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
      checkin: body.checkin ?? "off",
      checkinCode: body.checkinCode ?? "",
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
