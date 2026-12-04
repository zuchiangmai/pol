import {
  type CityView,
  calendar,
  checkedIn,
  type DecisionBody,
  type EventBody,
  type HostsBody,
  hostsOf,
  type Item,
  ref,
  reviewersOf,
  type SeenBody,
  seenByEvent,
  type TrashBody,
} from "@pol/app-kit";
import { Cid, DRISL } from "@pol/zu";
import { expect, test } from "vitest";
import { fold, type Records } from "../src/fold.ts";
import { calendarBefore, foldBefore } from "./fold-before.ts";

const CITY = "did:zu:city";
const PEOPLE = Array.from({ length: 10 }, (_, i) => `did:zu:p${i}`);
const COORDINATOR = PEOPLE[0] as string;
const CURATOR = PEOPLE[1] as string;
const T0 = 1_800_000_000_000;

const view: CityView = {
  did: CITY,
  label: "City",
  me: PEOPLE[2] as string,
  resident: true,
  roles: [],
  residents: PEOPLE,
  holders: { coordinator: [COORDINATOR], curator: [CURATOR], inviter: [] },
  loaded: true,
};

function city(seed: number): Records {
  let x = seed >>> 0;
  const rand = (n: number): number => {
    x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
    return Math.floor((x / 2 ** 32) * n);
  };
  const pick = <T>(list: readonly T[]): T => list[rand(list.length)] as T;
  const enc = new TextEncoder();
  let n = 0;
  const item = <T>(by: string, key: string, body: T, at = T0 + rand(400) * 60_000): Item<T> => ({
    cid: Cid.of(DRISL, enc.encode(`${seed}:${n++}`)).toString(),
    by,
    key,
    at,
    to: CITY,
    body,
    pending: rand(5) === 0,
  });

  const events: Item<EventBody>[] = [];
  const refs: { id: string; by: string; key: string }[] = [];
  const count = 3 + rand(6);
  for (let i = 0; i < count; i++) {
    const by = rand(4) === 0 ? CITY : pick(PEOPLE);
    const key = rand(3) === 0 ? `e${i}~${rand(3)}` : `e${i}`;
    const start = T0 + (100 + rand(300)) * 60_000;
    const body: EventBody = {
      title: `Event ${i}`,
      start,
      end: start + 3_600_000,
      place: "Hall",
      about: "",
      ...(rand(3) === 0 ? { approve: true, approveSince: T0 + rand(200) * 60_000 } : {}),
      ...(rand(4) === 0 ? { cap: 1 + rand(3) } : {}),
      ...(rand(4) === 0 ? { guests: [{ who: pick(PEOPLE), at: T0 + rand(300) * 60_000 }] } : {}),
      ...(rand(6) === 0 ? { state: pick(["cancelled", "removed", "live"] as const) } : {}),
      ...(rand(5) === 0 ? { scope: pick(["public", "polis", "link"] as const) } : {}),
      ...(by === CITY ? { src: { from: "sola", id: `s${i}`, gid: `g${rand(3)}` } } : {}),
    };
    events.push(item(by, key, body));
    refs.push({ id: `${by}~${key}`, by, key });
  }
  refs.push({ id: `${PEOPLE[9]}~ghost`, by: PEOPLE[9] as string, key: "ghost" });

  const edits: Item<EventBody>[] = [];
  const hosts: Item<HostsBody>[] = [];
  const joins: Item<object>[] = [];
  const decisions: Item<DecisionBody>[] = [];
  const seen: Item<SeenBody>[] = [];
  const reviews: Item<{ readonly ok: boolean; readonly why?: string }>[] = [];
  const trash: Item<TrashBody>[] = [];
  const grants: Item<{ on: boolean; key?: string }>[] = [];
  for (let i = 0; i < 200; i++) {
    const e = pick(refs);
    const who = pick(PEOPLE);
    switch (rand(8)) {
      case 0: {
        const start = T0 + (100 + rand(300)) * 60_000;
        edits.push(item(pick([e.by, who]), e.id, { title: `Edit ${i}`, start, end: start + 1, place: "", about: "" }));
        break;
      }
      case 1:
        hosts.push(item(pick([e.by, who, CURATOR]), e.id, { hosts: [e.by, pick(PEOPLE), pick(PEOPLE)] }));
        break;
      case 2:
        decisions.push(
          item(pick([e.by, who]), `${e.id}~${who}`, { event: e.id, who, ok: rand(2) === 0, ...(rand(2) ? { why: "full" } : {}) }),
        );
        break;
      case 3:
        seen.push(
          rand(2) === 0
            ? item(pick([e.by, who]), `${e.key}~${who}`, { who, event: e.id, how: "scan", ...(rand(5) === 0 ? { undo: true } : {}) })
            : item(e.by, `${e.key}~${who}`, { who, ...(rand(5) === 0 ? { undo: true } : {}) }),
        );
        break;
      case 4:
        reviews.push(item(pick([COORDINATOR, CURATOR, who]), e.id, { ok: rand(3) !== 0, ...(rand(2) ? { why: "no" } : {}) }));
        break;
      case 5:
        trash.push(item(pick([COORDINATOR, CURATOR, who]), e.id, { on: rand(2) === 0 }));
        break;
      case 6:
        grants.push(item(pick([COORDINATOR, who]), `g${rand(3)}`, { on: rand(3) !== 0, key: pick([CITY, "did:zu:else"]) }));
        break;
      default:
        joins.push(item(who, e.id, {}));
    }
  }
  return { events, edits, hosts, joins, decisions, seen, reviews, trash, grants };
}

function shuffled(r: Records, seed: number): Records {
  let x = seed >>> 0;
  const mix = <T>(list: readonly T[]): T[] => {
    const out = [...list];
    for (let i = out.length - 1; i > 0; i--) {
      x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
      const j = Math.floor((x / 2 ** 32) * (i + 1));
      [out[i], out[j]] = [out[j] as T, out[i] as T];
    }
    return out;
  };
  return {
    events: mix(r.events),
    edits: mix(r.edits),
    hosts: mix(r.hosts),
    joins: mix(r.joins),
    decisions: mix(r.decisions),
    seen: mix(r.seen),
    reviews: mix(r.reviews),
    trash: mix(r.trash ?? []),
    grants: mix(r.grants ?? []),
  };
}

const json = (value: unknown): string =>
  JSON.stringify(value, (_key, v: unknown) => {
    if (v instanceof Map) return { map: [...v.entries()] };
    if (v instanceof Set) return { set: [...v] };
    return v;
  });

test("the grouped events fold gives what the fold gave before, on random cities in random orders", () => {
  for (let seed = 1; seed <= 60; seed++) {
    const r = shuffled(city(seed), seed * 7);
    const got = fold(view, r);
    expect(json(got)).toBe(json(foldBefore(view, r)));
  }
});

test("the grouped calendar gives what the calendar gave before, with events taken off kept or left out", () => {
  for (let seed = 1; seed <= 60; seed++) {
    const r = shuffled(city(seed), seed * 13);
    for (const keepBinned of [false, true]) {
      const more = { edits: r.edits, hosts: r.hosts, trash: r.trash ?? [], grants: r.grants ?? [], keepBinned };
      const got = calendar(view, r.events, r.joins, r.seen, r.reviews, more);
      expect(json(got)).toBe(json(calendarBefore(view, r.events, r.joins, r.seen, r.reviews, more)));
    }
  }
});

test("each event's check-ins, read from its own group, are those read from every check-in in the city", () => {
  for (let seed = 1; seed <= 60; seed++) {
    const r = shuffled(city(seed), seed * 17);
    const groups = seenByEvent(r.seen);
    for (const event of r.events) {
      const turns = hostsOf(event, r.hosts, reviewersOf(view));
      const own = groups.get(ref(event.by, event.key)) ?? [];
      expect(json(checkedIn(event, own, turns, view))).toBe(json(checkedIn(event, r.seen, turns, view)));
    }
  }
});
