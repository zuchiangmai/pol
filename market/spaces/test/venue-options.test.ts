import { readInteraction, unwrapOutcome } from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import { expect, test } from "vitest";
import * as spaces from "../src/index.ts";
import type { SpacesModel } from "../src/model.ts";

const me = "did:zu:member";
const manager = "did:zu:manager";
const city = "did:zu:city";
const now = Date.UTC(2026, 10, 17, 10);
const hour = 3_600_000;
const slot = { start: now + hour, end: now + 2 * hour };

function setup() {
  const device = start(spaces, { city, me, residents: [me, manager], now, offline: true, hangHost: true });
  device.office("coordinator", [manager]);
  const commands = device.model<SpacesModel>("spaces").commands;
  const room = (key: string, fields = {}) =>
    device.seed(manager, {
      type: "space/item",
      key,
      to: city,
      at: now - hour,
      body: { name: key, rule: "direct", ...fields },
    });
  return { commands, device, room };
}

test("space options distinguish pending requests from occupied slots and update when the person changes", async () => {
  const { device, commands, room } = setup();
  try {
    room("Hall", { rule: "review", place: "Atrium", cap: 12 });
    const options = commands.venueOptions;
    expect(options.effect).toBe("read");
    expect(readInteraction(commands.book.args)?.fields.space).toEqual({
      control: "place",
      source: "venueOptions",
      maxLength: 256,
      countField: "attendees",
      localOnly: true,
    });
    const items = async () => (await unwrapOutcome(options.run(slot))).items;
    expect(await items()).toEqual([{ id: "Hall", name: "Hall", detail: "Atrium", capacity: 12, state: "review" }]);
    const { id } = await unwrapOutcome(commands.book.run({ ...slot, space: "Hall", title: "Private booking", attendees: 8 }));
    await device.settle();
    expect((await items())[0]?.state).toBe("pending");
    device.as(manager, ["coordinator"], true);
    await device.settle();
    expect((await items())[0]?.state).toBe("available");
    await unwrapOutcome(commands.approve.run({ id }));
    await device.settle();
    expect(await items()).toEqual([{ id: "Hall", name: "Hall", detail: "Atrium", capacity: 12, state: "busy" }]);
    device.as(me, [], true);
    await device.settle();
    expect((await items())[0]?.state).toBe("mine");
    expect((await unwrapOutcome(options.run({ start: slot.end, end: slot.end + hour }))).items[0]?.state).toBe("review");
  } finally {
    device.dispose();
  }
});

test("filter before limiting and never mark an incomplete or past time range available", async () => {
  const { device, commands, room } = setup();
  try {
    for (let i = 0; i < 35; i++) room(`Venue ${i}`);
    room("Workshop", { place: "Workshop", cap: 8, maxHours: 1 });
    room("zz", { name: "Venue" });
    const options = commands.venueOptions;
    expect((await unwrapOutcome(options.run({}))).items).toHaveLength(20);
    const first = await unwrapOutcome(options.run({ query: "venue", limit: 50 }));
    expect(first.items).toHaveLength(20);
    expect(first.items[0]).toEqual({ id: "zz", name: "Venue" });
    expect(first.nextCursor).toBe(first.items.at(-1)?.id);
    const second = await unwrapOutcome(options.run({ query: "venue", cursor: first.nextCursor ?? "" }));
    expect(second.items).toHaveLength(16);
    expect(second.nextCursor).toBeUndefined();
    expect(new Set([...first.items, ...second.items].map((space) => space.id)).size).toBe(36);
    expect(await unwrapOutcome(options.run({ query: "venue", cursor: "Workshop" }))).toEqual({ items: [] });
    expect((await unwrapOutcome(options.run({ id: "zz" }))).items).toEqual([{ id: "zz", name: "Venue" }]);
    expect((await unwrapOutcome(options.run({ query: "zz" }))).items).toEqual([]);
    for (const range of [{}, { start: slot.start }, { end: slot.end }, { start: slot.end, end: slot.start }]) {
      expect((await unwrapOutcome(options.run({ query: "work", ...range }))).items).toEqual([
        { id: "Workshop", name: "Workshop", capacity: 8 },
      ]);
    }
    const item = async (range: typeof slot, count = 8) => (await unwrapOutcome(options.run({ ...range, query: "work", count }))).items[0];
    expect((await item(slot, 9))?.state).toBe("small");
    expect((await item(slot))?.state).toBe("available");
    expect((await item({ ...slot, end: slot.end + hour }))?.state).toBe("review");
    expect((await item({ start: now - hour, end: now }))?.state).toBe("closed");
  } finally {
    device.dispose();
  }
});
