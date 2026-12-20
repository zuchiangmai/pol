import { checkUnit, readInteraction, unwrapOutcome } from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import { expect, test } from "vitest";
import * as events from "../src/index.ts";
import type { EventsModel } from "../src/model.ts";
import { eventVenuesUnit } from "../src/units.ts";

const me = "did:zu:member";
const manager = "did:zu:manager";
const city = "did:zu:city";
const now = Date.UTC(2026, 10, 17, 10);
const hour = 3_600_000;
const slot = { start: now + hour, end: now + 2 * hour };

function setup() {
  const device = start(events, { city, me, residents: [me, manager], now, offline: true, hangHost: true });
  device.office("coordinator", [manager]);
  const commands = device.model<EventsModel>("events").commands;
  function room(key: string, name: string, fields = {}) {
    device.seed(manager, {
      type: "space/item",
      key,
      to: city,
      at: now - hour,
      body: { name, rule: "direct", ...fields },
    });
  }
  return { device, commands, room };
}

test("event venue projection replays reservations independently of the shared event calendar", () => {
  const { device, room } = setup();
  try {
    room("studio", "Studio");
    device.seed(me, {
      type: "space/hold",
      key: "request",
      to: city,
      at: now - 200,
      body: { ...slot, title: "Rehearsal", space: "studio" },
    });
    device.seed(manager, { type: "space/policy", key: "studio", to: city, at: now - 100, body: { space: "studio" } });
    const records = device.records();
    device.seed(me, {
      type: "ev/event",
      key: "another",
      to: city,
      at: now,
      body: { title: "Concert", place: "Studio", about: "", start: slot.end, end: slot.end + hour },
    });
    const projection = checkUnit(eventVenuesUnit(city), records, device.records("ev/event"));
    const board = projection.fold(device.ctx.city.now(), now);
    expect(board.holds).toMatchObject([{ space: "studio", standing: "wait" }]);
  } finally {
    device.dispose();
  }
});

test("the event picker respects local policies, screening, capacity and hidden rooms without leaking booking details", async () => {
  const { device, commands, room } = setup();
  try {
    room("reading", "Reading Room", { cap: 8, place: "North Garden" });
    room("policy", "Policy");
    room("studio", "Studio", { screenForm: "space-screen:podcast" });
    room("hidden", "Hidden", { off: true });
    room("small", "Small", { cap: 3 });
    room("reserved", "Reserved");
    device.seed(manager, { type: "space/policy", key: "policy", to: city, at: now - 200, body: { space: "policy" } });
    device.seed(manager, {
      type: "space/hold",
      key: "private-booking",
      to: city,
      at: now - 100,
      body: { ...slot, title: "Private", note: "Not for the picker", space: "reserved" },
    });
    expect(readInteraction(commands.create.args)?.fields.place).toEqual({
      control: "place",
      maxLength: 120,
      source: "venueOptions",
      binding: "space",
      search: "places",
      countField: "cap",
      expectedField: "plan",
    });
    const venues = commands.venueOptions;
    expect(venues.effect).toBe("read");
    expect((await unwrapOutcome(venues.run({ start: slot.start, id: "reserved" }))).items[0]?.state).toBe("busy");
    expect((await unwrapOutcome(venues.run({ start: slot.end, id: "reserved" }))).items[0]?.state).toBe("available");
    const results = await unwrapOutcome(venues.run({ ...slot, count: 4 }));
    expect(results.items).toEqual([
      { id: "policy", name: "Policy", state: "review" },
      { id: "reading", name: "Reading Room", detail: "North Garden", capacity: 8, state: "available" },
      { id: "reserved", name: "Reserved", state: "busy" },
      { id: "small", name: "Small", capacity: 3, state: "small" },
      { id: "studio", name: "Studio", state: "review" },
    ]);
    expect((await unwrapOutcome(venues.run({ query: " NORTH   garden " }))).items).toEqual([
      { id: "reading", name: "Reading Room", detail: "North Garden", capacity: 8 },
    ]);
    expect((await unwrapOutcome(venues.run({ query: "private" }))).items).toEqual([]);
    expect((await unwrapOutcome(venues.run({ id: "hidden" }))).items).toEqual([]);
    const first = await unwrapOutcome(venues.run({ ...slot, query: "re", limit: 1 }));
    expect(first.nextCursor).toBe("reading");
    const second = await unwrapOutcome(venues.run({ ...slot, query: "re", limit: 1, cursor: first.nextCursor ?? "" }));
    expect(second).toEqual({ items: [{ id: "reserved", name: "Reserved", state: "busy" }] });
    expect(device.records("space/hold")).toHaveLength(1);
    expect(device.records("ev/event")).toHaveLength(0);
  } finally {
    device.dispose();
  }
});

test("a personal reservation still conflicts, while publishing in the next slot occupies it exactly once", async () => {
  const { device, commands, room } = setup();
  try {
    room("room", "Room");
    device.seed(me, {
      type: "space/hold",
      key: "mine",
      to: city,
      at: now - 100,
      body: { ...slot, title: "Workshop", space: "room" },
    });
    const next = { start: slot.end, end: slot.end + hour };
    const status = async (range: typeof slot) => (await unwrapOutcome(commands.venueOptions.run(range))).items[0]?.state;
    expect(await status(slot)).toBe("mine");
    const fields = { title: "Workshop", space: "room", place: "Room" };
    expect(await commands.create.run({ ...fields, ...slot })).toMatchObject({ ok: false, error: { code: "conflict" } });
    expect(await status(next)).toBe("available");
    await unwrapOutcome(commands.create.run({ ...fields, ...next }));
    await device.settle();
    expect(await status(next)).toBe("busy");
    expect(await status(slot)).toBe("mine");
    expect(device.records("space/hold")).toHaveLength(1);
    expect(device.records("ev/event")).toHaveLength(1);
  } finally {
    device.dispose();
  }
});

test("an open commons still needs an event request and closed screening prevents a new request", async () => {
  const { device, commands, room } = setup();
  try {
    room("commons", "Commons", { rule: "open" });
    room("limited", "Workshop", { hours: "By arrangement", place: "Courtyard" });
    room("screened", "Studio", { screenForm: "space-screen:studio" });
    device.seed(manager, {
      type: "form/def",
      key: "space-screen:studio",
      to: city,
      at: now - hour,
      body: { scope: "space-screen", target: "studio", title: "Closed", open: false, fields: [] },
    });
    expect((await unwrapOutcome(commands.venueOptions.run(slot))).items).toEqual([
      { id: "commons", name: "Commons", state: "review" },
      { id: "limited", name: "Workshop", detail: "Courtyard · By arrangement" },
      { id: "screened", name: "Studio", state: "closed" },
    ]);
  } finally {
    device.dispose();
  }
});

test("a long slot respects explicit limits, manager exceptions and mandatory screening", async () => {
  const { device, room, commands } = setup();
  try {
    room("open", "Room");
    room("limited", "Limited", { maxHours: 1 });
    room("review", "Review", { rule: "review" });
    room("ask", "Questions", { screenForm: "space-screen:podcast" });
    const states = async () =>
      Object.fromEntries(
        (await unwrapOutcome(commands.venueOptions.run({ start: slot.start, end: slot.start + 5 * hour }))).items.map((i) => [
          i.id,
          i.state,
        ]),
      );
    expect(await states()).toEqual({ open: "available", limited: "review", review: "review", ask: "review" });
    device.as(manager, ["coordinator"], true);
    await device.settle();
    expect(await states()).toEqual({ open: "available", limited: "available", review: "available", ask: "review" });
  } finally {
    device.dispose();
  }
});
