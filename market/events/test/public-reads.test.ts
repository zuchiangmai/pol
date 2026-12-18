import { resolveRecordSlug } from "@pol/app-kit";
import { type Happening, publicEventCommands, publicEventIndex } from "@pol/app-kit/kinds";
import { expect, test } from "vitest";

function event(key: string, start: number, body: Partial<Happening["body"]> = {}, extra: Partial<Happening> = {}): Happening {
  return {
    ref: `host~${key}`,
    key,
    host: "host",
    at: 1,
    standing: "on",
    joined: ["secret"],
    why: "secret",
    seen: [],
    body: { title: `Lecture ${key}`, place: "Hall", start, end: start + 10, about: "Hello", checkinCode: "secret", ...body },
    ...extra,
  };
}

test("public Events reads expose only published fields, bound dates, and allow checking an explicit cancellation", async () => {
  const rows = [
    event("b", 12),
    event("a", 10, { scope: "public" }),
    event("c", 13),
    event("old", 9),
    event("hidden", 11, { scope: "link" }),
    event("polis", 11, { scope: "polis" }),
    event("gone", 11, { state: "removed" }),
    event("season", 11, { kind: "season" }),
    event("pending", 11, {}, { standing: "pending" }),
    event("declined", 11, {}, { standing: "declined" }),
    event("cancelled", 11, {}, { standing: "cancelled" }),
  ];
  const api = publicEventCommands(async () => ({ events: publicEventIndex(rows), at: 5 }));
  const result = await api.list.run({ from: 10, until: 13, limit: 1 });
  expect(result).toMatchObject({ ok: true, data: { total: 2, nextCursor: "host~a", items: [{ id: "host~a" }] } });
  expect(JSON.stringify(result)).not.toContain("secret");
  if (!result.ok) return;
  expect(await api.show.run({ event: result.data.items[0]?.href ?? "" })).toMatchObject({
    ok: true,
    data: { id: "host~a", about: "Hello" },
  });
  expect(await api.list.run({ from: 10, until: 13, cursor: "host~a" })).toMatchObject({ ok: true, data: { items: [{ id: "host~b" }] } });
  expect(await api.show.run({ event: "host~cancelled" })).toMatchObject({ ok: true, data: { state: "cancelled" } });
  for (const id of ["hidden", "polis", "gone", "season", "pending", "declined"])
    expect(await api.show.run({ event: `host~${id}` })).toMatchObject({ ok: false, error: { code: "not_found" } });
});

test("public Events reject missing data and ambiguous links", async () => {
  const unavailable = publicEventCommands(async () => undefined);
  expect(await unavailable.list.run({})).toMatchObject({ ok: false, error: { code: "unavailable" } });
  const one = event("same", 100, { title: "Workshop 讲座" });
  const two = { ...one, ref: "other~same" };
  const events = publicEventIndex([one, two]);
  const api = publicEventCommands(async () => ({ at: 200, events }));
  expect(await api.show.run({ event: "same" })).toMatchObject({ ok: false });
  expect(await api.list.run({ query: "讲座", when: "past" })).toMatchObject({ ok: true, data: { total: 2 } });
  expect(await api.list.run({ cursor: "deleted" })).toMatchObject({ ok: false, error: { code: "invalid" } });
  for (const e of events) expect(await api.show.run({ event: e.summary.href })).toMatchObject({ ok: true, data: { id: e.summary.id } });
});

test("a public link resolves to its author even when a link-only event has the same key", async () => {
  const hidden = event("workshop", 10, { scope: "link", title: "Unlisted" }, { host: "other", ref: "other~workshop" });
  const visible = event("workshop", 20, { scope: "public" });
  const events = publicEventIndex([hidden, visible]);
  const api = publicEventCommands(async () => ({ at: 5, events }));
  const result = await api.list.run({});
  if (!result.ok) throw new Error("Missing public calendar");
  const item = result.data.items[0];
  if (!item) throw new Error("Missing workshop");
  expect(result.data.total).toBe(1);
  expect(JSON.stringify(result)).not.toContain(hidden.ref);
  for (const world of [[hidden, visible], [visible]]) {
    const linked = resolveRecordSlug(
      item.href.slice("/events/".length),
      world,
      (e) => e.ref,
      (e) => e.body.title,
    );
    expect(linked?.ref).toBe(visible.ref);
  }
  expect(await api.show.run({ event: item.href })).toMatchObject({ ok: true, data: { id: visible.ref } });
});

test.each([
  ["2025-03-09T12:00Z", "2025-03-03T05:00Z", "2025-03-10T04:00Z", 167],
  ["2025-11-02T12:00Z", "2025-10-27T04:00Z", "2025-11-03T05:00Z", 169],
] as const)("the current week uses local midnight at both boundaries around %s", async (now, start, end, hours) => {
  const at = Date.parse(now);
  const from = Date.parse(start);
  const until = Date.parse(end);
  const tz = "EST5EDT";
  const events = publicEventIndex([
    event("before", from - 1),
    event("first", from, { title: "Music 音乐" }),
    event("last", until - 1, { title: "Music 音乐" }),
    event("later", until),
  ]);
  const api = publicEventCommands(async () => ({ at, events }));
  for (const query of ["music", "音乐", ""]) {
    const result = await api.list.run({ week: "current", query, tz });
    expect(result).toMatchObject({
      ok: true,
      data: { at, tz, from, until, weekStart: "monday", total: 2, items: [{ id: "host~first" }, { id: "host~last" }] },
    });
    if (!result.ok) throw new Error("Expected a calendar page");
    expect(Number(result.data.until) - Number(result.data.from)).toBe(hours * 3_600_000);
  }
});

test("the default week follows the public calendar and supports a different first weekday", async () => {
  const at = Date.parse("2025-01-06T02:00Z");
  const tz = "EST5EDT";
  const events = publicEventIndex([
    event("public", at, { tz }),
    event("private", at, { tz: "UTC", scope: "link" }),
    event("cancelled", at, { tz: "UTC", state: "cancelled" }),
    event("hidden", at, { tz: "UTC", scope: "polis" }),
  ]);
  const api = publicEventCommands(async () => ({ at, events }));
  expect(await api.list.run({ week: "current" })).toMatchObject({
    ok: true,
    data: { tz, from: Date.parse("2024-12-30T05:00Z"), until: Date.parse("2025-01-06T05:00Z"), weekStart: "monday", total: 1 },
  });
  expect(await api.list.run({ week: "current", weekStart: "sunday" })).toMatchObject({
    ok: true,
    data: { tz, from: Date.parse("2025-01-05T05:00Z"), until: Date.parse("2025-01-12T05:00Z"), weekStart: "sunday" },
  });
  const empty = publicEventCommands(async () => ({ at, events: [] }));
  expect(await empty.list.run({ week: "current" })).toMatchObject({
    ok: true,
    data: { tz: "UTC", from: Date.parse("2025-01-06T00:00Z"), until: Date.parse("2025-01-13T00:00Z"), total: 0 },
  });
});

test("invalid week options and unknown arguments cannot silently widen a public read", async () => {
  const api = publicEventCommands(async () => ({ at: 0, events: publicEventIndex([event("a", 0)]) }));
  for (const fields of [{ from: 1 }, { until: 1 }, { tz: "Not/AZone" }, { tz: "+02:00" }, { unexpected: true }]) {
    expect(await api.list.run({ week: "current", ...fields })).toMatchObject({ ok: false, error: { code: "invalid" } });
  }
  expect(await api.list.run({ tz: "UTC" })).toMatchObject({ ok: false, error: { code: "invalid" } });
  expect(await api.list.run({ weekStart: "sunday" })).toMatchObject({ ok: false, error: { code: "invalid" } });
  const invalid = { event: "host~a", unknown: true };
  expect(await api.show.run(invalid)).toMatchObject({
    ok: false,
    error: { code: "invalid" },
  });
});

test("public Events list and show format local wall-clock startText and endText across time zones and DST", async () => {
  const springStart = Date.parse("2025-03-03T05:00:00Z");
  const springEnd = Date.parse("2025-03-09T18:30:00Z");
  const bangkokStart = Date.parse("2026-12-14T02:00:00Z");
  const bangkokEnd = Date.parse("2026-12-14T03:30:00Z");
  const kolkataStart = Date.parse("2026-12-14T04:00:00Z");
  const kolkataEnd = Date.parse("2026-12-14T05:00:00Z");
  const events = publicEventIndex([
    event("spring", springStart, { end: springEnd, tz: "EST5EDT" }),
    event("bangkok", bangkokStart, { end: bangkokEnd, tz: "Asia/Bangkok" }),
    event("bangkok2", bangkokStart + 3_600_000, {
      end: bangkokEnd + 3_600_000,
      tz: "Asia/Bangkok",
    }),
    event("kolkata", kolkataStart, { end: kolkataEnd, tz: "Asia/Kolkata" }),
    event("fallback", bangkokStart, { end: bangkokEnd }),
  ]);
  const api = publicEventCommands(async () => ({ at: bangkokStart, events }));
  const listed = await api.list.run({});
  expect(listed).toMatchObject({
    ok: true,
    data: {
      items: [
        {
          id: "host~spring",
          startText: "2025-03-03T00:00-05:00",
          endText: "2025-03-09T14:30-04:00",
        },
        {
          id: "host~bangkok",
          startText: "2026-12-14T09:00+07:00",
          endText: "2026-12-14T10:30+07:00",
        },
        {
          id: "host~fallback",
          startText: "2026-12-14T09:00+07:00",
          endText: "2026-12-14T10:30+07:00",
        },
        {
          id: "host~bangkok2",
          startText: "2026-12-14T10:00+07:00",
          endText: "2026-12-14T11:30+07:00",
        },
        {
          id: "host~kolkata",
          startText: "2026-12-14T09:30+05:30",
          endText: "2026-12-14T10:30+05:30",
        },
      ],
    },
  });
  expect(await api.show.run({ event: "host~bangkok" })).toMatchObject({
    ok: true,
    data: {
      startText: "2026-12-14T09:00+07:00",
      endText: "2026-12-14T10:30+07:00",
    },
  });
});
