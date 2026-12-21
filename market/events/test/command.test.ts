import { start, type TestDevice } from "@pol/app-kit/testing";
import { describe, expect, test, vi } from "vitest";
import * as events from "../src/index.ts";
import {
  ATTENDANCE_PAGE,
  ATTENDANCE_PAGE_MAX,
  ATTENDANCE_QUERY_MAX,
  type AttendanceQuery,
  type BatchGuestsOutcome,
  type Ev,
  type EventKey,
  type EventsSnap,
  type Person,
  WHY_MAX,
} from "../src/model.ts";
import { attendanceOf, manageOf, venueQrOf } from "../src/select.ts";
import type { EventsDriver } from "./cmd-driver.ts";
import { modelOn, one, snapOf } from "./drive.ts";
import * as data from "./screens/data.ts";

const CITY = "did:zu:city";
const HOST = "did:zu:host";
const COHOST = "did:zu:cohost";
const WAITS = "did:zu:waits";
const LATE = "did:zu:late";
const IN = "did:zu:in";
const HERE = "did:zu:here";
const NOPE = "did:zu:nope";
const CREW = "did:zu:crew";
const CURATOR = "did:zu:curator";
const COORD = "did:zu:coord";
const STRANGER = "did:zu:stranger";
const NOBODY = "did:zu:nobody";
const HOUR = 3_600_000;
const NOW = Date.UTC(2026, 10, 18, 12, 0);
const ID = `${HOST}~k1`;
const KEY: EventKey = { city: CITY, event: ID };

async function setup(options: { offline?: boolean; extra?: object } = {}): Promise<{ device: TestDevice; api: EventsDriver }> {
  const device = start(events, {
    me: HOST,
    residents: [HOST, COHOST, WAITS, LATE, IN, HERE, NOPE, CREW, CURATOR, COORD],
    now: NOW,
    ...(options.offline ? { offline: true } : {}),
  });
  device.office("curator", [CURATOR]);
  device.office("coordinator", [COORD]);
  device.seed(HOST, {
    type: "ev/event",
    key: "k1",
    to: CITY,
    at: NOW - 60 * 60_000,
    body: {
      title: "读书会",
      start: NOW - 20 * 60_000,
      end: NOW + 2 * HOUR,
      place: "天台",
      about: "",
      approve: true,
      checkin: "self",
      checkinCode: "venue-secret",
      crew: [CREW],
      ...options.extra,
    },
  });
  device.seed(HOST, { type: "ev/hosts", key: ID, to: CITY, at: NOW - 59 * 60_000, body: { hosts: [HOST, COHOST] } });
  for (const [who, minutes] of [
    [WAITS, 50],
    [LATE, 49],
    [IN, 48],
    [HERE, 47],
    [NOPE, 46],
  ] as const) {
    device.seed(who, { type: "ev/join", key: ID, to: CITY, at: NOW - minutes * 60_000, body: {} });
  }
  const decide = (who: string, ok: boolean, minutes: number): void =>
    device.seed(HOST, { type: "ev/ok", key: `${ID}~${who}`, to: CITY, at: NOW - minutes * 60_000, body: { event: ID, who, ok } });
  decide(IN, true, 40);
  decide(HERE, true, 40);
  decide(NOPE, false, 40);
  device.seed(HOST, { type: "ev/seen", key: `k1~${HERE}`, to: CITY, at: NOW - 10 * 60_000, body: { who: HERE, event: ID, how: "manual" } });
  device.seed(HOST, {
    type: "ev/event",
    key: "k2",
    to: CITY,
    at: NOW - 60 * 60_000,
    body: { title: "夜跑", start: NOW + 48 * HOUR, end: NOW + 50 * HOUR, place: "江边", about: "" },
  });
  const api = await modelOn(device);
  return { device, api };
}

const statuses = (api: EventsDriver): Record<string, string> =>
  Object.fromEntries([...one(api, ID).people.values()].map((p) => [p.who, p.status]));

const codes = (out: BatchGuestsOutcome): [string, string][] => out.items.map((x) => [x.who, x.status === "ok" ? "ok" : x.error.code]);

test("read-only previews respect the active viewer, approval history and event phase", async () => {
  const { api, device } = await setup({ offline: true, extra: { scope: "polis", approve: false } });
  try {
    const show = async (who: string) => {
      device.as(who, [], true);
      await device.settle();
      const result = await api.commands.show.run({ event: ID });
      if (!result.ok) throw new Error(result.error.messageKey);
      return result.data;
    };
    expect((await show(HERE)).preview).toEqual({ join: { state: "going", approval: false, scope: "polis" } });
    expect((await show(NOPE)).preview).toEqual({ join: { state: "open", approval: true, scope: "polis" } });
    const steward = await show(COHOST);
    expect(steward.preview?.update).toBeDefined();
    expect(steward.receipt).toBeUndefined();
    const hidden = await show(STRANGER);
    expect(hidden.preview).toBeUndefined();
    expect(hidden.receipt).toBeUndefined();
    device.tick(2 * HOUR);
    expect(await show(HOST)).toMatchObject({ preview: { join: { state: "ended" } }, receipt: { status: "ended" } });
    expect((await api.commands.join.run({ event: ID })).ok).toBe(false);
  } finally {
    device.dispose();
  }
});

describe("batches answer person by person", () => {
  test("the seeded list reads as expected", async () => {
    const { api } = await setup();
    expect(statuses(api)).toEqual({ [WAITS]: "pending", [LATE]: "pending", [IN]: "going", [HERE]: "checked", [NOPE]: "rejected" });
  });

  test("approving: the waiting are let in, the ones already in stay ok, strangers and bad ids fail on their own", async () => {
    const { device, api } = await setup();
    const out = await api.decide({ key: KEY, whos: [WAITS, IN, NOBODY, "", WAITS, "did:zu:x\u0000y", NOPE], decision: "approve" });
    expect(codes(out)).toEqual([
      [WAITS, "ok"],
      [IN, "ok"],
      [NOBODY, "not_found"],
      ["", "invalid"],
      ["did:zu:x\u0000y", "invalid"],
      [NOPE, "ok"],
    ]);
    const bad = out.items.find((x) => x.who === "");
    expect(bad?.status === "failed" ? bad.error : undefined).toMatchObject({ field: "whos", retryable: false });
    const missing = out.items.find((x) => x.who === NOBODY);
    expect(missing?.status === "failed" ? missing.error : undefined).toMatchObject({
      messageKey: "This person isn’t on the list.",
      retryable: false,
    });
    const written = device
      .records("ev/ok")
      .filter((r) => Number(r.header.at) >= NOW)
      .map((r) => r.body?.who);
    expect(written.sort()).toEqual([NOPE, WAITS].sort());
    expect(statuses(api)).toMatchObject({ [WAITS]: "going", [IN]: "going", [NOPE]: "going", [LATE]: "pending" });
  });

  test("declining: the reason is cleaned and clipped; someone checked in is a conflict and stays checked", async () => {
    const { api } = await setup();
    const reason = `  名额\u0007已满${"字".repeat(WHY_MAX + 50)}  `;
    const out = await api.decide({ key: KEY, whos: [LATE, HERE, IN], decision: "decline", reason });
    expect(codes(out)).toEqual([
      [LATE, "ok"],
      [HERE, "conflict"],
      [IN, "ok"],
    ]);
    const conflict = out.items[1];
    expect(conflict?.status === "failed" ? conflict.error : undefined).toMatchObject({
      messageKey: "Undo this person’s check-in first.",
      retryable: false,
    });
    const late = one(api, ID).people.get(LATE);
    expect(late?.status).toBe("rejected");
    expect(late?.why.startsWith("名额已满")).toBe(true);
    expect(late?.why.length).toBe(WHY_MAX);
    expect(statuses(api)[HERE]).toBe("checked");
  });

  test("declining with uncheck: a check-in is taken back first, then the person declined, offline too, person by person", async () => {
    const { device, api } = await setup({ offline: true });
    const out = await api.decide({ key: KEY, whos: [HERE, LATE, NOBODY], decision: "decline", reason: "名额已满", uncheck: true });
    expect(codes(out)).toEqual([
      [HERE, "ok"],
      [LATE, "ok"],
      [NOBODY, "not_found"],
    ]);
    expect(one(api, ID).people.get(HERE)).toMatchObject({ status: "rejected", why: "名额已满", pending: true });
    expect(statuses(api)[LATE]).toBe("rejected");
    device.online(true);
    await device.settle();
    expect(one(api, ID).people.get(HERE)).toMatchObject({ status: "rejected" });
    expect(one(api, ID).people.get(HERE)?.pending).toBeUndefined();
  });

  test("approving takes no uncheck", async () => {
    const { device, api } = await setup();
    const raw = api.decide as (input: object) => ReturnType<EventsDriver["decide"]>;
    const before = device.records("ev/seen").length;
    const out = await raw({ key: KEY, whos: [HERE], decision: "approve", uncheck: true });
    expect(codes(out)).toEqual([[HERE, "invalid"]]);
    expect(device.records("ev/seen").length).toBe(before);
    expect(statuses(api)[HERE]).toBe("checked");
  });

  test("checking many in: the going are checked, the checked stay ok without a second record, the waiting and strangers fail", async () => {
    const { device, api } = await setup();
    const before = device.records("ev/seen").length;
    const out = await api.checkInMany({ key: KEY, whos: [IN, HERE, WAITS, NOBODY, NOPE] });
    expect(codes(out)).toEqual([
      [IN, "ok"],
      [HERE, "ok"],
      [WAITS, "conflict"],
      [NOBODY, "not_found"],
      [NOPE, "conflict"],
    ]);
    expect(device.records("ev/seen").length - before).toBe(1);
    expect(statuses(api)).toMatchObject({ [IN]: "checked", [HERE]: "checked", [WAITS]: "pending" });
    const failed = out.items.filter((x) => x.status === "failed").map((x) => x.who);
    expect(failed).toEqual([WAITS, NOBODY, NOPE]);
  });

  test("unchecking many: the checked go back to going, the others are conflicts", async () => {
    const { api } = await setup();
    const out = await api.uncheckMany({ key: KEY, whos: [HERE, IN] });
    expect(codes(out)).toEqual([
      [HERE, "ok"],
      [IN, "conflict"],
    ]);
    expect(statuses(api)[HERE]).toBe("going");
  });

  test("an empty batch is empty; a list that is not a list is refused as a whole", async () => {
    const { device, api } = await setup();
    expect(await api.checkInMany({ key: KEY, whos: [] })).toEqual({ items: [] });
    const odd: { key: EventKey; whos: readonly string[] } = JSON.parse(JSON.stringify({ key: KEY, whos: "did:zu:in" }));
    expect(await api.checkInMany(odd)).toEqual({ items: [] });
    expect(device.records("ev/seen")).toHaveLength(1);
  });

  test("a person given as something other than a string is refused as invalid, never turned into a name and let in", async () => {
    const { device, api } = await setup();
    const ok = device.records("ev/ok").length;
    const seen = device.records("ev/seen").length;
    const whos: readonly string[] = JSON.parse(JSON.stringify([[WAITS], { who: IN }, 7]));
    const decided = await api.decide({ key: KEY, whos, decision: "approve" });
    expect(decided.items.map((x) => [x.status, x.status === "failed" ? x.error.code : ""])).toEqual([
      ["failed", "invalid"],
      ["failed", "invalid"],
      ["failed", "invalid"],
    ]);
    expect((await api.checkInMany({ key: KEY, whos })).items.every((x) => x.status === "failed")).toBe(true);
    expect([device.records("ev/ok").length, device.records("ev/seen").length]).toEqual([ok, seen]);
  });

  test("a bad key, another city's key and an unknown event fail every person, and write nothing", async () => {
    const { device, api } = await setup();
    const seen = device.records("ev/seen").length;
    const ok = device.records("ev/ok").length;
    const bad: EventKey = JSON.parse(JSON.stringify({ city: CITY }));
    expect(codes(await api.checkInMany({ key: bad, whos: [IN] }))).toEqual([[IN, "invalid"]]);
    expect(codes(await api.checkInMany({ key: { city: "did:zu:else", event: ID }, whos: [IN] }))).toEqual([[IN, "not_found"]]);
    expect(codes(await api.decide({ key: { city: CITY, event: `${HOST}~none` }, whos: [WAITS], decision: "approve" }))).toEqual([
      [WAITS, "not_found"],
    ]);
    expect(device.records("ev/seen")).toHaveLength(seen);
    expect(device.records("ev/ok")).toHaveLength(ok);
  });

  test("only the host, a co-host and a coordinator may act: everyone else is refused person by person, nothing is written", async () => {
    for (const who of [WAITS, IN, CREW, CURATOR, STRANGER, ""]) {
      const { device, api } = await setup();
      device.as(who);
      await device.settle();
      const seen = device.records("ev/seen").length;
      const ok = device.records("ev/ok").length;
      const outs = [
        await api.decide({ key: KEY, whos: [WAITS], decision: "approve" }),
        await api.decide({ key: KEY, whos: [IN], decision: "decline", reason: "x" }),
        await api.checkInMany({ key: KEY, whos: [IN] }),
        await api.uncheckMany({ key: KEY, whos: [HERE] }),
      ];
      for (const out of outs) {
        expect(out.items).toHaveLength(1);
        expect(out.items[0]).toMatchObject({ status: "failed", error: { code: "forbidden", messageKey: "Only hosts can do this." } });
      }
      expect(device.records("ev/seen")).toHaveLength(seen);
      expect(device.records("ev/ok")).toHaveLength(ok);
    }
    for (const who of [COHOST, COORD]) {
      const { device, api } = await setup();
      device.as(who);
      await device.settle();
      expect(codes(await api.checkInMany({ key: KEY, whos: [IN] }))).toEqual([[IN, "ok"]]);
      expect(codes(await api.decide({ key: KEY, whos: [WAITS], decision: "approve" }))).toEqual([[WAITS, "ok"]]);
    }
  });

  test("offline, approving and checking in land on this device marked pending, then sync once", async () => {
    const { device, api } = await setup({ offline: true });
    expect(one(api, ID).people.get(IN)?.pending).toBeUndefined();
    expect(codes(await api.decide({ key: KEY, whos: [WAITS], decision: "approve" }))).toEqual([[WAITS, "ok"]]);
    expect(codes(await api.checkInMany({ key: KEY, whos: [IN] }))).toEqual([[IN, "ok"]]);
    expect(one(api, ID).people.get(WAITS)).toMatchObject({ status: "going", pending: true });
    expect(one(api, ID).people.get(IN)).toMatchObject({ status: "checked", pending: true });
    expect(one(api, ID).people.get(HERE)?.pending).toBeUndefined();
    const snap = snapOf(api);
    const rows = attendanceOf(snap, { key: KEY, filter: "all" }, (who) => who);
    expect(rows.ok && rows.data.recent.items.find((r) => r.who === IN)?.sync).toEqual({ state: "pending" });
    expect(rows.ok && rows.data.recent.items.find((r) => r.who === HERE)?.sync).toEqual({ state: "synced" });
    const ok = device.records("ev/ok").length;
    const seen = device.records("ev/seen").length;
    device.online(true);
    await device.settle();
    expect(one(api, ID).people.get(WAITS)?.pending).toBeUndefined();
    expect(one(api, ID).people.get(IN)?.pending).toBeUndefined();
    expect(device.records("ev/ok")).toHaveLength(ok);
    expect(device.records("ev/seen")).toHaveLength(seen);
  });

  test("an event the batch did not touch keeps the same object", async () => {
    const { api } = await setup();
    const was = one(api, `${HOST}~k2`);
    await api.checkInMany({ key: KEY, whos: [IN] });
    expect(one(api, ID).people.get(IN)?.status).toBe("checked");
    expect(one(api, `${HOST}~k2`)).toBe(was);
  });

  test("in an event the batch changed, a guest it did not touch keeps the same object", async () => {
    const { api } = await setup();
    const was = one(api, ID).people;
    await api.checkInMany({ key: KEY, whos: [IN] });
    const now = one(api, ID).people;
    expect(now.get(IN)).not.toBe(was.get(IN));
    for (const who of [WAITS, LATE, HERE, NOPE]) expect(now.get(who)).toBe(was.get(who));
    expect([...now.keys()]).toEqual([...was.keys()]);
  });
});

describe("the attendance list, the venue code and the export are the hosts' alone", () => {
  test("counts: approved sign-ups are the base of the rate, a walk-in is counted on its own", async () => {
    const { device, api } = await setup();
    device.tick(60_000);
    await api.checkInMany({ key: KEY, whos: [IN] });
    await api.checkIn(one(api, ID), STRANGER, { add: true });
    const out = attendanceOf(snapOf(api), { key: KEY }, (who) => who);
    expect(out.ok && out.data.counts).toEqual({ approved: 2, checked: 2, walkIn: 1, pending: 2, rejected: 1, rate: 1 });
  });

  test("no approved sign-ups gives no rate", async () => {
    const e = data.ev(data.READING, data.ME, "读书会", data.AT);
    const out = attendanceOf(snapWith(e), { key: { city: data.CITY, event: data.READING } }, (who) => who);
    expect(out.ok && out.data.counts).toEqual({ approved: 0, checked: 0, walkIn: 0, pending: 0, rejected: 0, rate: null });
  });

  test("rows: checked first by time, then the rest by reference; filters, search and pages hold their order", async () => {
    const { device, api } = await setup();
    device.tick(60_000);
    await api.checkInMany({ key: KEY, whos: [IN] });
    const name = (who: string): string => ({ [IN]: "Ingrid", [HERE]: "Hera" })[who] ?? who;
    const all = attendanceOf(snapOf(api), { key: KEY }, name);
    expect(all.ok && all.data.recent.items.map((r) => [r.who, r.status, r.method ?? ""])).toEqual([
      [IN, "checked", "manual"],
      [HERE, "checked", "manual"],
      [LATE, "pending", ""],
      [NOPE, "rejected", ""],
      [WAITS, "pending", ""],
    ]);
    expect(all.ok && all.data.recent.items[0]).toMatchObject({ displayName: "Ingrid", checkedAt: NOW + 60_000, sync: { state: "synced" } });
    const pending = attendanceOf(snapOf(api), { key: KEY, filter: "pending" }, name);
    expect(pending.ok && pending.data.recent.items.map((r) => r.who)).toEqual([LATE, WAITS]);
    const found = attendanceOf(snapOf(api), { key: KEY, query: "  her\u0000A " }, name);
    expect(found.ok && found.data.recent.items.map((r) => r.who)).toEqual([HERE]);
    const byId = attendanceOf(snapOf(api), { key: KEY, query: "did:zu:la" }, name);
    expect(byId.ok && byId.data.recent.items.map((r) => r.who)).toEqual([LATE]);

    const first = attendanceOf(snapOf(api), { key: KEY, page: { limit: 2 } }, name);
    expect(first.ok && first.data.recent.items.map((r) => r.who)).toEqual([IN, HERE]);
    const cursor = first.ok ? first.data.recent.nextCursor : undefined;
    expect(typeof cursor).toBe("string");
    const second = attendanceOf(snapOf(api), { key: KEY, page: { limit: 2, ...(cursor ? { cursor } : {}) } }, name);
    expect(second.ok && second.data.recent.items.map((r) => r.who)).toEqual([LATE, NOPE]);
    const nextCursor = second.ok ? second.data.recent.nextCursor : undefined;
    const last = attendanceOf(snapOf(api), { key: KEY, page: { limit: 2, ...(nextCursor ? { cursor: nextCursor } : {}) } }, name);
    expect(last.ok && last.data.recent).toEqual({ items: [expect.objectContaining({ who: WAITS })] });
  });

  test("bad queries are refused by field: filter, query, limit and cursor", async () => {
    const { api } = await setup();
    const ask = (q: object) => attendanceOf(snapOf(api), { key: KEY, ...q } as AttendanceQuery, (who) => who);
    const field = (q: object): string | undefined => {
      const out = ask(q);
      return out.ok ? undefined : `${out.error.code}:${out.error.field ?? ""}`;
    };
    expect(field({ filter: "everyone" })).toBe("invalid:filter");
    expect(field({ query: "x".repeat(ATTENDANCE_QUERY_MAX + 1) })).toBe("invalid:query");
    expect(field({ query: "x".repeat(ATTENDANCE_QUERY_MAX) })).toBeUndefined();
    for (const limit of [0, -1, 1.5, ATTENDANCE_PAGE_MAX + 1, Number.NaN]) expect(field({ page: { limit } })).toBe("invalid:page.limit");
    expect(field({ page: { limit: ATTENDANCE_PAGE_MAX } })).toBeUndefined();
    for (const cursor of ["", "nope", "12", "x.did:zu:in"]) expect(field({ page: { cursor } })).toBe("invalid:page.cursor");
    const plenty = ask({});
    expect(plenty.ok && plenty.data.recent.items.length).toBeLessThanOrEqual(ATTENDANCE_PAGE);
  });

  test("a cursor is bound to its event, filter and search: one carried to another query is refused, not followed", async () => {
    const { device, api } = await setup();
    device.seed(HOST, {
      type: "ev/event",
      key: "k3",
      to: CITY,
      at: NOW - 60 * 60_000,
      body: { title: "茶会", start: NOW - 20 * 60_000, end: NOW + 2 * HOUR, place: "天台", about: "" },
    });
    for (const who of [WAITS, LATE, IN])
      device.seed(who, { type: "ev/join", key: `${HOST}~k3`, to: CITY, at: NOW - 30 * 60_000, body: {} });
    await device.settle();
    const ask = (q: Omit<AttendanceQuery, "key">, key: EventKey = KEY) => attendanceOf(snapOf(api), { key, ...q }, (who) => who);
    const first = ask({ page: { limit: 1 } });
    const cursor = first.ok ? first.data.recent.nextCursor : undefined;
    expect(typeof cursor).toBe("string");
    const page = { limit: 1, ...(cursor ? { cursor } : {}) };
    expect(ask({ page }).ok).toBe(true);
    const refused = (q: Omit<AttendanceQuery, "key">, key?: EventKey): string | undefined => {
      const out = ask(q, key);
      return out.ok ? undefined : `${out.error.code}:${out.error.field ?? ""}`;
    };
    expect(refused({ page }, { city: CITY, event: `${HOST}~k3` })).toBe("invalid:page.cursor");
    expect(refused({ filter: "pending", page })).toBe("invalid:page.cursor");
    expect(refused({ query: "did:zu", page })).toBe("invalid:page.cursor");
    expect(refused({ query: "  ", page })).toBeUndefined();
  });

  test("a list whose people include added names with spaces pages to its end", async () => {
    const added = ["Lee Chen", "did:zu:plain", "王 小明"];
    const { api } = await setup({ extra: { guests: added.map((who) => ({ who, at: NOW - 30 * 60_000 })) } });
    const seen: string[] = [];
    let cursor: string | undefined;
    for (let i = 0; i < 20; i++) {
      const out = attendanceOf(snapOf(api), { key: KEY, page: { limit: 1, ...(cursor ? { cursor } : {}) } }, (who) => who);
      expect([i, out.ok]).toEqual([i, true]);
      if (!out.ok) return;
      seen.push(...out.data.recent.items.map((r) => r.who));
      cursor = out.data.recent.nextCursor;
      if (!cursor) break;
    }
    expect(seen).toEqual(expect.arrayContaining(added));
    expect(new Set(seen).size).toBe(seen.length);
  });

  test("a cursor that is not a string, carries a raw control character or a raw name, or spells its name another way, is refused by field", async () => {
    const { api } = await setup();
    const first = attendanceOf(snapOf(api), { key: KEY, page: { limit: 1 } }, (who) => who);
    const made = first.ok ? first.data.recent.nextCursor : undefined;
    expect(typeof made).toBe("string");
    const [bound] = (made ?? "").split(".");
    const forged: readonly unknown[] = [
      `${bound}.1.did:zu:a b`,
      `${bound}.1.did:zu:a\u0000`,
      `${bound}.1.did%3azu%3aa`,
      `${bound}.1.%64id%3Azu%3Aa`,
      `${bound}.1.${"x".repeat(513)}`,
      `${bound}.1.%E0%A4%A`,
      7,
      null,
      {},
      [made],
    ];
    const taken = forged.filter((cursor) => {
      const page: NonNullable<AttendanceQuery["page"]> = JSON.parse(JSON.stringify({ limit: 1, cursor }));
      return attendanceOf(snapOf(api), { key: KEY, page }, (who) => who).ok;
    });
    expect(taken).toEqual([]);
  });

  test("anyone but the host, co-hosts and coordinators is refused the list, the venue code and the export", async () => {
    for (const who of [WAITS, IN, CREW, CURATOR, STRANGER, ""]) {
      const { device, api } = await setup();
      device.as(who);
      await device.settle();
      const snap = snapOf(api);
      for (const out of [attendanceOf(snap, { key: KEY }, (x) => x), venueQrOf(snap, KEY), manageOf(snap, KEY)]) {
        expect(out).toEqual({ ok: false, error: { code: "forbidden", retryable: false, messageKey: "Only hosts can do this." } });
      }
    }
    for (const who of [COHOST, COORD]) {
      const { device, api } = await setup();
      device.as(who);
      await device.settle();
      expect(venueQrOf(snapOf(api), KEY)).toEqual({
        ok: true,
        data: { payload: `/events/${ID}/self-checkin?k=venue-secret` },
      });
      expect(manageOf(snapOf(api), KEY)).toMatchObject({ ok: true });
    }
    const { api } = await setup();
    expect(manageOf(snapOf(api), { city: "did:zu:else", event: ID })).toMatchObject({ ok: false, error: { code: "not_found" } });
  });

  test("the venue code is unavailable while self check-in is off", async () => {
    const { api } = await setup({ extra: { checkin: "host", checkinCode: "" } });
    expect(venueQrOf(snapOf(api), KEY)).toMatchObject({
      ok: false,
      error: { code: "unavailable", messageKey: "Self check-in isn’t enabled for this event." },
    });
  });

  test("the list reads in linear time over thousands of people", () => {
    const many = (n: number): Ev => {
      const people = new Map<string, Person>();
      for (let i = 0; i < n; i++) {
        const who = `did:zu:p${i.toString().padStart(6, "0")}`;
        people.set(
          who,
          data.person(who, i % 3 === 0 ? "checked" : "going", data.AT - i, i % 3 === 0 ? { checkAt: data.AT + i, start: true } : {}),
        );
      }
      return data.ev(data.READING, data.ME, "读书会", data.AT, { people });
    };
    const time = (n: number): number => {
      const snap = snapWith(many(n));
      const t0 = performance.now();
      for (let i = 0; i < 5; i++) attendanceOf(snap, { key: { city: data.CITY, event: data.READING }, page: { limit: 50 } }, (who) => who);
      return performance.now() - t0;
    };
    time(1000);
    const small = time(2000);
    const big = time(20_000);
    expect(big).toBeLessThan(Math.max(small, 5) * 25);
    expect(big).toBeLessThan(2000);
  });

  test("a page keeps only the rows it shows: the same rows and cursors as ordering everyone, without sorting the whole list", () => {
    const people = new Map<string, Person>();
    const statuses = ["checked", "going", "pending", "rejected", "checked"];
    for (let i = 0; i < 300; i++) {
      const who = `did:zu:q${((i * 7919) % 300).toString().padStart(3, "0")}`;
      const status = statuses[i % statuses.length] ?? "going";
      people.set(who, data.person(who, status, data.AT, status === "checked" ? { checkAt: data.AT + ((i * 31) % 17), kind: "scan" } : {}));
    }
    const snap = snapWith(data.ev(data.READING, data.ME, "读书会", data.AT, { people }));
    const key = { city: data.CITY, event: data.READING };
    const at = (p: Person): number => (p.status === "checked" && p.checkAt !== null ? p.checkAt : -1);
    const ordered = [...people.values()].sort((a, b) => at(b) - at(a) || (a.who < b.who ? -1 : 1)).map((p) => p.who);
    const sort = vi.spyOn(Array.prototype, "sort");
    try {
      for (const limit of [1, 5, 7]) {
        const walked: string[] = [];
        let cursor: string | undefined;
        for (let n = 0; n < 400; n++) {
          const out = attendanceOf(snap, { key, page: { limit, ...(cursor ? { cursor } : {}) } }, (who) => who);
          if (!out.ok) throw new Error(out.error.code);
          expect(out.data.recent.items.length).toBeLessThanOrEqual(limit);
          walked.push(...out.data.recent.items.map((r) => r.who));
          cursor = out.data.recent.nextCursor;
          if (!cursor) break;
        }
        expect(walked).toEqual(ordered);
      }
      const longest = Math.max(0, ...sort.mock.contexts.map((list) => (Array.isArray(list) ? list.length : 0)));
      expect(longest).toBeLessThanOrEqual(8);
    } finally {
      sort.mockRestore();
    }
  });
});

function snapWith(e: Ev): EventsSnap {
  return {
    loaded: true,
    me: data.ME,
    world: new Map([[e.id, e]]),
    gone: new Set(),
    city: null,
    pref: {},
    reviewSeen: { since: 0, ids: {} },
    joinSeen: { since: 0, ids: {} },
  };
}

describe("batch guards", () => {
  test("approving with a reason is refused as a whole, and nothing is written", async () => {
    const { device, api } = await setup();
    const raw = api.decide as (input: object) => ReturnType<EventsDriver["decide"]>;
    const before = device.records("ev/ok").length;
    const out = await raw({ key: KEY, whos: [WAITS], decision: "approve", reason: "欢迎" });
    expect(out.items).toEqual([
      {
        who: WAITS,
        status: "failed",
        error: { code: "invalid", field: "reason", retryable: false, messageKey: "An approval doesn’t take a reason." },
      },
    ]);
    expect(device.records("ev/ok").length).toBe(before);
  });

  test("a refusal for a person's write is forbidden and not retried, with no raw text", async () => {
    const { device, api } = await setup();
    const store = device.ctx.store;
    const write = store.write;
    store.write = async () => {
      throw Object.assign(new Error("403 deny from host"), { word: "deny" });
    };
    const out = await api.checkInMany({ key: KEY, whos: [IN] });
    store.write = write;
    expect(out.items).toEqual([
      { who: IN, status: "failed", error: { code: "forbidden", retryable: false, messageKey: "The city doesn’t accept this entry." } },
    ]);
  });
});
