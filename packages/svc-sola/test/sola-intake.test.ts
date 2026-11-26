// The automatic intake of Social Layer events (sola-intake.ts), against a fake
// Social Layer and the city's records in memory: what the city takes in and
// signs, what it follows, what it leaves, and how a round went. Whether an
// event is on the calendar is asked of the shared fold (kinds/events.ts), as
// every app reads it. No call leaves this process.

import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { calendar, type Item, sameSource } from "@pol/app-kit";
import type { CityView } from "@pol/device";
import { ProviderError } from "@pol/svc-kit";
import { heldAt, type OfficeTerm, type Role, type ValueMap } from "@pol/zu";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  fileIntakeStore,
  type IntakeOptions,
  type IntakeState,
  type IntakeStore,
  intake,
  type Rec,
  remoteOf,
  type SolaReader,
} from "../src/sola-intake.ts";

const CITY = "did:zu:city";
const ADA = "did:zu:ada"; // a coordinator
const CY = "did:zu:cy"; // a curator
const BOB = "did:zu:bob"; // a resident
const DAY = 86_400_000;
const NOW = Date.UTC(2026, 10, 19, 4, 0);
const WEB = "https://sola.day";
const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");

/** The city's records in memory: one per signer and path, as a host keeps what each path refers to. */
function memory() {
  let n = 0;
  const recs: (Rec & { type: string })[] = [];
  return {
    recs,
    put(by: string, type: string, key: string, body: Record<string, unknown>, at: number): void {
      const i = recs.findIndex((r) => r.by === by && r.type === type && r.key === key);
      if (i >= 0) recs.splice(i, 1);
      recs.push({ cid: `c${String(n++).padStart(4, "0")}`, by, type, key, at, body: structuredClone(body) });
    },
    of(type: string): Rec[] {
      return recs.filter((r) => r.type === type).sort((a, b) => b.at - a.at || (a.cid < b.cid ? 1 : -1));
    },
    /** How many records the city has signed so far, replaced ones included. */
    signed: 0,
  };
}

/** A Social Layer group's events: listed without their text and hosts, read whole one by one. */
function fakeSola() {
  const events = new Map<string, Record<string, unknown>>();
  const asked: { group: string; tags?: readonly string[]; from?: number; to?: number }[] = [];
  const sola = {
    events,
    asked,
    down: false,
    add(id: string, days: number, over: Record<string, unknown> = {}): void {
      events.set(id, {
        id,
        title: `Event ${id}`,
        content: `About ${id}`,
        start_time: iso(NOW + days * DAY),
        end_time: iso(NOW + days * DAY + 2 * 3_600_000),
        timezone: "Asia/Bangkok",
        status: "published",
        group: { id: "77", name: "builders", nickname: "Builders" },
        owner: { id: 5, nickname: "Maker", image_url: "https://datastore.sola.day/maker.png" },
        venue: { id: "v1", name: "Hall" },
        max_participant: 40,
        image_url: "https://datastore.sola.day/cover.png",
        recurring_id: null,
        event_roles: [],
        ...over,
      });
    },
    reader: {
      async listRaw(query) {
        asked.push(query);
        if (sola.down) throw new ProviderError("Social Layer", 503, "down for maintenance");
        return [...events.values()]
          .filter((e) => (query.from === undefined ? Date.parse(String(e.start_time)) > NOW : true))
          .map(({ content: _c, event_roles: _r, ...listed }) => listed);
      },
      async get(id) {
        if (sola.down) throw new ProviderError("Social Layer", 503, "down for maintenance");
        const e = events.get(id);
        if (!e) throw new ProviderError("Social Layer", 404, "not found");
        return e;
      },
    } satisfies SolaReader,
  };
  return sola;
}

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pol-intake-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function setup(over: Partial<IntakeOptions> = {}) {
  const db = memory();
  const sola = fakeSola();
  /** Who held which office when, as the city's governance chain gives it (officeTerms). */
  const terms: OfficeTerm[] = [
    { who: ADA, role: "coordinator", from: 0 },
    { who: CY, role: "curator", from: 0 },
  ];
  const holding = (role: Role): string[] => terms.filter((t) => t.role === role && t.until === undefined).map((t) => t.who);
  let now = NOW;
  const store: IntakeStore = fileIntakeStore(join(dir, "sola"), CITY);
  const job = intake({
    city: CITY,
    web: WEB,
    reader: sola.reader,
    reviewers: () => new Set([...holding("coordinator"), ...holding("curator")]),
    reviewerAt: (did, at) => heldAt(terms, did, "coordinator", at) || heldAt(terms, did, "curator", at),
    records: (type) => db.of(type),
    async sign(type, key, body: ValueMap) {
      db.put(CITY, type, key, body as Record<string, unknown>, now);
      db.signed++;
      return "ok";
    },
    store,
    broken: () => false,
    maxNew: 60,
    pullMs: 600_000,
    now: () => now,
    ...over,
  });
  const tick = (ms = 60_000) => {
    now += ms;
  };
  /** The city gives someone an office, or takes it away, now. */
  const appoint = (who: string, role: Role) => {
    tick(1_000);
    terms.push({ who, role, from: now });
  };
  const dismiss = (who: string, role: Role) => {
    tick(1_000);
    const i = terms.findIndex((t) => t.who === who && t.role === role && t.until === undefined);
    terms[i] = { ...(terms[i] as OfficeTerm), until: now };
  };
  const city = (): CityView => ({
    did: CITY,
    label: "",
    me: undefined,
    resident: false,
    roles: [],
    residents: [ADA, CY, BOB],
    holders: { coordinator: holding("coordinator"), curator: holding("curator"), inviter: [] },
    terms: [...terms],
    loaded: true,
  });
  // The bodies are taken as the fold's: each type's own checks are not what is tested here.
  const item = (r: Rec): Item<never> => ({ cid: r.cid, by: r.by, key: r.key, at: r.at, to: CITY, body: r.body as never, pending: false });
  /** The city's calendar as every app folds it: ref → standing. */
  const listed = () =>
    new Map(
      calendar(city(), db.of("ev/event").map(item), [], [], db.of("ev/review").map(item), {
        edits: db.of("ev/edit").map(item),
        hosts: db.of("ev/hosts").map(item),
        trash: db.of("ev/trash").map(item),
        grants: db.of("sola/auto").map(item),
      }).map((h) => [h.ref, h]),
    );
  const sign = (by: string, type: string, key: string, body: Record<string, unknown>) => {
    tick(1_000);
    db.put(by, type, key, body, now);
  };
  const grant = (on = true, more: Record<string, unknown> = {}) =>
    sign(
      ADA,
      "sola/auto",
      "77",
      on ? { name: "builders", nickname: "Builders", on, key: CITY, since: "2026-11-19", weekly: true, ...more } : { on },
    );
  const follow = (on = true) => sign(ADA, "sola/follow", "77", { name: "builders", nickname: "Builders", on });
  return { db, sola, job, tick, appoint, dismiss, listed, sign, grant, follow, store, now: () => now };
}

const body = (s: ReturnType<typeof setup>, sid: string) => s.db.recs.find((r) => r.by === CITY && r.key === `sola-${sid}`)?.body;

test("a grant that holds: the group's events are signed by the city, listed, and the next round signs nothing", async () => {
  const s = setup();
  s.sola.add("101", 2);
  s.sola.add("102", 1, { max_participant: null, image_url: "https://evil.example/x.png" });
  s.follow();
  s.grant();
  expect(await s.job.round()).toMatchObject({ groups: 1, took: 2, fixed: 0, ok: true });

  expect(body(s, "101")).toEqual({
    title: "Event 101",
    start: NOW + 2 * DAY,
    end: NOW + 2 * DAY + 2 * 3_600_000,
    place: "Hall",
    about: "About 101",
    tz: "Asia/Bangkok",
    scope: "public",
    plan: 40,
    image: "https://datastore.sola.day/cover.png",
    srcHosts: [{ id: "5", name: "Maker", image: "https://datastore.sola.day/maker.png", url: "https://sola.day/profile/5", own: true }],
    src: {
      from: "Social Layer",
      id: "101",
      url: "https://sola.day/event/detail/101",
      group: "Builders",
      host: "Maker",
      seen: s.now(),
      gid: "77",
    },
  });
  // Only Social Layer's own pictures; no plan when there is no cap.
  expect(body(s, "102")).not.toHaveProperty("image");
  expect(body(s, "102")).not.toHaveProperty("plan");
  const cal = s.listed();
  expect(cal.get(`${CITY}~sola-101`)?.standing).toBe("on");
  expect(cal.get(`${CITY}~sola-102`)?.standing).toBe("on");
  // In time order: the earlier one first.
  expect([...cal.keys()]).toEqual([`${CITY}~sola-102`, `${CITY}~sola-101`]);

  // The status, as market/sola reads it.
  expect(s.db.of("sola/host")[0]?.body).toEqual({ broken: false, auto: { key: CITY, at: s.now(), ok: true } });
  // What it saw is kept beside the city's login, readable only by the host.
  expect(statSync(join(dir, "sola", `${CITY.replace(/[^A-Za-z0-9._-]/g, "_")}.intake.json`)).mode & 0o777).toBe(0o600);

  const signed = s.db.signed;
  s.tick();
  expect(await s.job.round()).toMatchObject({ took: 0, fixed: 0, ok: true });
  expect(s.db.signed).toBe(signed);
});

test("a change over there is followed; a change made here that Social Layer did not change again stays", async () => {
  const s = setup();
  s.sola.add("101", 2);
  s.follow();
  s.grant();
  await s.job.round();
  // A curator puts themself on the host list and moves the event to another room.
  const ref = `${CITY}~sola-101`;
  s.sign(CY, "ev/hosts", ref, { hosts: [CITY, CY] });
  s.sign(CY, "ev/edit", ref, { ...body(s, "101"), place: "Room 2", title: "Our title" });
  expect(s.listed().get(ref)?.body).toMatchObject({ place: "Room 2", title: "Our title" });

  // Over there: the time and the cap change; the title and the place do not.
  const e = s.sola.events.get("101") as Record<string, unknown>;
  Object.assign(e, { start_time: iso(NOW + 3 * DAY), end_time: iso(NOW + 3 * DAY + 3_600_000), max_participant: 80 });
  s.tick();
  expect(await s.job.round()).toMatchObject({ took: 0, fixed: 1 });
  expect(s.listed().get(ref)?.body).toMatchObject({
    title: "Our title",
    place: "Room 2",
    start: NOW + 3 * DAY,
    end: NOW + 3 * DAY + 3_600_000,
    plan: 80,
    src: { id: "101", gid: "77" },
  });

  // Now the title changes over there: that is carried, the room stays ours.
  e.title = "Renamed there";
  s.tick();
  expect(await s.job.round()).toMatchObject({ fixed: 1 });
  expect(s.listed().get(ref)?.body).toMatchObject({ title: "Renamed there", place: "Room 2" });

  // A co-host is added there: the maker is the same, so the listing shows nothing; the whole event is read when the maker changes.
  e.owner = { id: 6, nickname: "New maker" };
  e.event_roles = [{ role: "co_host", item_type: "User", item_id: 9, display_name: "Helper" }];
  s.tick();
  expect(await s.job.round()).toMatchObject({ fixed: 1 });
  expect(s.listed().get(ref)?.body.srcHosts).toEqual([
    { id: "6", name: "New maker", image: "", url: "https://sola.day/profile/6", own: true },
    { id: "9", name: "Helper", image: "", url: "https://sola.day/profile/9" },
  ]);
});

test("cancelled there is cancelled here, and restored when it is restored; gone there is cancelled", async () => {
  const s = setup();
  s.sola.add("101", 2);
  s.sola.add("103", 4);
  s.follow();
  s.grant();
  await s.job.round();
  const ref = `${CITY}~sola-101`;

  (s.sola.events.get("101") as Record<string, unknown>).status = "cancelled";
  s.tick();
  expect(await s.job.round()).toMatchObject({ fixed: 1 });
  expect(body(s, "101")).toMatchObject({ cancelled: true, state: "cancelled", stateFrom: "Social Layer" });
  expect(s.listed().get(ref)?.standing).toBe("cancelled");

  (s.sola.events.get("101") as Record<string, unknown>).status = "published";
  s.tick();
  expect(await s.job.round()).toMatchObject({ fixed: 1 });
  expect(body(s, "101")).toMatchObject({ cancelled: false, stateFrom: "Social Layer" });
  expect(body(s, "101")).not.toHaveProperty("state");
  expect(s.listed().get(ref)?.standing).toBe("on");

  // Deleted there: no longer listed, and read as not found.
  s.sola.events.delete("103");
  s.tick();
  expect(await s.job.round()).toMatchObject({ fixed: 1 });
  expect(s.listed().get(`${CITY}~sola-103`)?.standing).toBe("cancelled");
});

test("grant off, group unfollowed: nothing new is signed, and what it took in leaves the calendar", async () => {
  const s = setup();
  s.sola.add("101", 2);
  s.follow();
  s.grant();
  await s.job.round();
  const ref = `${CITY}~sola-101`;
  expect(s.listed().get(ref)?.standing).toBe("on");

  // Off.
  s.grant(false);
  s.sola.add("104", 5);
  (s.sola.events.get("101") as Record<string, unknown>).title = "Changed";
  const signed = s.db.signed;
  expect(await s.job.round()).toMatchObject({ groups: 0, took: 0, fixed: 0 });
  expect(s.db.signed).toBe(signed);
  expect(s.listed().get(ref)?.standing).toBe("pending");

  // On again; then the group unfollowed (the app turns the grant off first: market/sola unfollow).
  s.grant();
  expect(s.listed().get(ref)?.standing).toBe("on");
  s.follow(false);
  expect(await s.job.round()).toMatchObject({ groups: 0 });
  expect(s.db.signed).toBe(signed);
  expect(body(s, "104")).toBeUndefined();
  s.grant(false);
  expect(s.listed().get(ref)?.standing).toBe("pending");

  // Someone not in office cannot grant it.
  s.follow(true);
  s.sign(BOB, "sola/auto", "77", { on: true, key: CITY, since: "2026-11-19" });
  expect(await s.job.round()).toMatchObject({ groups: 0 });
  expect(s.listed().get(ref)?.standing).toBe("pending");
});

test("the granter leaves office: the host keeps taking in and following, and what it took in stays on the calendar", async () => {
  const s = setup();
  s.sola.add("101", 2);
  s.follow();
  s.grant();
  expect(await s.job.round()).toMatchObject({ groups: 1, took: 1 });

  // The coordinator who followed the group and granted the intake is dismissed.
  s.dismiss(ADA, "coordinator");
  s.sola.add("104", 5);
  (s.sola.events.get("101") as Record<string, unknown>).title = "Changed";
  s.tick();
  expect(await s.job.round()).toMatchObject({ groups: 1, took: 1, fixed: 1, ok: true });
  expect(body(s, "101")?.title).toBe("Changed");
  const cal = s.listed();
  expect(cal.get(`${CITY}~sola-101`)?.standing).toBe("on");
  expect(cal.get(`${CITY}~sola-104`)?.standing).toBe("on");
});

test("a grant counts by its signer's office when signing it: not once appointed later; a reviewer's later off stops it", async () => {
  const s = setup();
  s.sola.add("101", 2);
  s.follow();
  const ref = `${CITY}~sola-101`;

  // A resident grants, and is made a curator afterwards: the grant was not a reviewer's when signed.
  s.sign(BOB, "sola/auto", "77", { on: true, key: CITY, since: "2026-11-19" });
  s.appoint(BOB, "curator");
  expect(await s.job.round()).toMatchObject({ groups: 0, took: 0 });

  // The coordinator grants and is dismissed: the grant holds.
  s.grant();
  s.dismiss(ADA, "coordinator");
  s.tick();
  expect(await s.job.round()).toMatchObject({ groups: 1, took: 1 });
  expect(s.listed().get(ref)?.standing).toBe("on");

  // A curator in office turns it off: newer than the dismissed coordinator's, it stops the intake.
  s.sign(CY, "sola/auto", "77", { on: false });
  s.sola.add("104", 5);
  const signed = s.db.signed;
  expect(await s.job.round()).toMatchObject({ groups: 0, took: 0 });
  expect(s.db.signed).toBe(signed);
  expect(s.listed().get(ref)?.standing).toBe("pending");

  // The resident made curator signs his grant again, in office now: it counts.
  s.sign(BOB, "sola/auto", "77", { on: true, key: CITY, since: "2026-11-19" });
  expect(await s.job.round()).toMatchObject({ groups: 1, took: 1 });
  expect(s.listed().get(ref)?.standing).toBe("on");
  expect(s.listed().get(`${CITY}~sola-104`)?.standing).toBe("on");
});

test("what is deleted, skipped, sent from here, cancelled, too early or out of scope is not taken in", async () => {
  const s = setup({ maxNew: 2 });
  s.sola.add("101", 2, { recurring_id: 9 });
  s.sola.add("102", 3, { recurring_id: 9 });
  s.sola.add("103", 4);
  s.sola.add("104", 5);
  s.sola.add("105", 6, { status: "cancelled" });
  s.sola.add("106", 7);
  s.sola.add("107", 8);
  s.sola.add("108", 9, { group: { id: "99", name: "other" } });
  s.follow();
  s.grant(true, { tags: ["ai"] });
  // At most two a round, the earliest first; the rest the next round.
  expect(await s.job.round()).toMatchObject({ took: 2 });
  expect(s.sola.asked.at(-1)).toMatchObject({ group: "77", tags: ["ai"] });
  expect(body(s, "101")?.src).toMatchObject({ series: "9" });

  // A curator deletes 101 with the series from here on, skips 103, and the city sent 104 out itself.
  s.sign(CY, "ev/trash", `${CITY}~sola-101`, { on: true, series: true });
  s.sign(CY, "sola/skip", "103", {});
  s.sign(CY, "sola/sent", "did:zu:ada~talk", { state: "sent", id: "104" });
  s.sola.add("109", 10, { recurring_id: 9 });
  s.tick();
  expect(await s.job.round()).toMatchObject({ took: 2 });
  expect([...s.db.of("ev/event").map((r) => r.key)].sort()).toEqual(["sola-101", "sola-102", "sola-106", "sola-107"]);
  expect(s.listed().has(`${CITY}~sola-101`)).toBe(false);

  // Deleted here: not taken again, not followed.
  (s.sola.events.get("101") as Record<string, unknown>).title = "Changed";
  s.tick();
  expect(await s.job.round()).toMatchObject({ took: 0, fixed: 0 });

  // Weekly events left out, and a start day later than some.
  const t = setup();
  t.sola.add("201", 1, { recurring_id: 3 });
  t.sola.add("202", 1);
  t.sola.add("203", 5);
  t.follow();
  t.grant(true, { weekly: false, since: "2026-11-22" });
  expect(await t.job.round()).toMatchObject({ took: 1 });
  expect(t.db.of("ev/event").map((r) => r.key)).toEqual(["sola-203"]);
});

test("an event the city holds only as an archived V0.2 entry is taken in as the city's own; one it deleted is not", async () => {
  const s = setup();
  s.sola.add("101", 2);
  s.sola.add("102", 3);
  const archived = (sid: string) => ({
    type: "ev/event",
    key: `v02-${sid}`,
    author: "v02-key",
    at: NOW - DAY,
    from: "v02",
    body: { title: `Old ${sid}`, start: NOW, end: NOW + 1, place: "", about: "", src: { from: "Social Layer", id: sid, gid: "77" } },
  });
  s.sign(CITY, "v02-ev/event", "a101", archived("101"));
  s.sign(CITY, "v02-ev/event", "a102", archived("102"));
  // 102 was taken in by the city and then deleted here.
  s.sign(CITY, "ev/event", "sola-102", {
    title: "x",
    start: NOW,
    end: NOW + 1,
    place: "",
    about: "",
    src: { from: "Social Layer", id: "102", gid: "77" },
  });
  s.sign(CY, "ev/trash", `${CITY}~sola-102`, { on: true });
  s.follow();
  s.grant();
  expect(await s.job.round()).toMatchObject({ took: 1 });
  const src = body(s, "101")?.src as { from: string; id: string; gid: string };
  expect(src).toMatchObject({ from: "Social Layer", id: "101", gid: "77" });
  // The archive's reader hides its entry by this comparison.
  expect(sameSource(src, archived("101").body.src)).toBe(true);
  expect(sameSource(src, archived("102").body.src)).toBe(false);
  // V0.2 took some events in by hand before it wrote the group's id: the same event all the same.
  expect(sameSource(src, { from: "Social Layer", id: "101" })).toBe(true);
  expect(sameSource(src, { from: "Social Layer", id: "101", gid: "another-group" })).toBe(false);
  expect(sameSource(src, { from: "elsewhere", id: "101" })).toBe(false);
  expect(sameSource(src, { from: "Social Layer", id: "" })).toBe(false);
  expect(body(s, "102")?.title).toBe("x");
});

test("what V0.2's reviewers deleted or skipped (the city's own skips) and what V0.2 sent from here are not taken in", async () => {
  const OLD = "a".repeat(64);
  const kept = new Set([OLD]);
  const s = setup({ kept: (id) => kept.has(id) });
  s.sola.add("101", 2);
  s.sola.add("102", 3, { recurring_id: 9 });
  s.sola.add("103", 4, { recurring_id: 9 });
  s.sola.add("104", 5, { external_url: `https://city.example/events/${OLD}` });
  s.sola.add("105", 6, { external_url: `https://city.example/events/${"b".repeat(64)}` });
  s.sola.add("106", 7);
  // The import's skips, signed by the city: one plain, one with the rest of its series; a resident's counts for nothing.
  s.sign(CITY, "sola/skip", "101", { v02: { id: "c".repeat(64), at: 1 } });
  s.sign(CITY, "sola/skip", "102", { v02: { id: "d".repeat(64), at: 1 }, series: "9" });
  s.sign(BOB, "sola/skip", "106", {});
  s.follow();
  s.grant();
  expect(await s.job.round()).toMatchObject({ took: 2 });
  // 104 links back to a V0.2 event this city keeps; 105 links to a page the city does not know, and is taken in.
  expect(
    s.db
      .of("ev/event")
      .map((r) => r.key)
      .sort(),
  ).toEqual(["sola-105", "sola-106"]);
});

test("a start day before today reads that stretch too", async () => {
  const s = setup();
  s.sola.add("100", -2);
  s.follow();
  s.grant(true, { since: "2026-11-16" });
  expect(await s.job.round()).toMatchObject({ took: 1 });
  expect(s.sola.asked.at(-1)).toMatchObject({ from: Date.parse("2026-11-15T00:00:00Z"), to: s.now() + DAY });
});

test("a failed round says what Social Layer answered; the next good one says so again", async () => {
  const s = setup();
  s.sola.add("101", 2);
  s.follow();
  s.grant();
  s.sola.down = true;
  expect(await s.job.round()).toMatchObject({ ok: false, said: "down for maintenance", took: 0 });
  expect(s.db.of("sola/host")[0]?.body).toEqual({
    broken: false,
    auto: { key: CITY, at: s.now(), ok: false, said: "down for maintenance", next: s.now() + 600_000 },
  });
  expect(s.listed().size).toBe(0);

  s.sola.down = false;
  s.tick();
  expect(await s.job.round()).toMatchObject({ ok: true, took: 1 });
  expect(s.db.of("sola/host")[0]?.body).toEqual({ broken: false, auto: { key: CITY, at: s.now(), ok: true } });
});

test("the job runs a round at once and then on its timer, and stops when asked", async () => {
  const s = setup({ pullMs: 20 });
  s.follow();
  s.grant();
  const stop = s.job.start();
  // Waited for, not timed: on a busy machine the first two rounds of a 20 ms timer can take longer than any fixed wait
  // (2026-11-26: a load of 188 on ten cores, one round in 70 ms).
  await vi.waitFor(() => expect(s.sola.asked.length).toBeGreaterThanOrEqual(2), { timeout: 10_000, interval: 5 });
  stop();
  const asked = s.sola.asked.length;
  await new Promise((r) => setTimeout(r, 50));
  expect(s.sola.asked.length).toBe(asked);
});

test("an event as Social Layer answers it: ids as numbers, a time without a zone, an unknown zone", () => {
  const x = remoteOf(
    {
      data: {
        id: 7,
        title: "T",
        start_time: "2026-12-01T10:00:00",
        end_time: "2026-12-01T09:00:00",
        timezone: "Mars/Olympus",
        recurring_id: 12,
        event_roles: [{ role: "custom_host", display_name: "The Club" }],
        owner: { id: "5", name: "maker" },
      },
    },
    WEB,
  );
  expect(x).toMatchObject({
    id: "7",
    start: Date.UTC(2026, 11, 1, 10),
    end: null,
    tz: "UTC",
    series: "12",
    host: "The Club",
    hosts: [{ id: "", name: "The Club", image: "", url: "" }],
    full: true,
  });
  expect(remoteOf({ id: "x y", start_time: "2026-12-01T10:00:00Z" }, WEB)).toBeUndefined();
});

test("the state file reads back what was written, and a broken one reads as empty", () => {
  const store = fileIntakeStore(join(dir, "sola"), CITY);
  expect(store.read()).toEqual({ seen: {} });
  const st: IntakeState = { seen: {}, signed: { ok: true, said: "", broken: false, at: 1 } };
  store.write(st);
  expect(store.read()).toEqual(st);
});
