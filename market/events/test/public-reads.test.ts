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
