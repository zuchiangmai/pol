import { checkCommandSchemas, checkCommandsOffline, start } from "@pol/app-kit/testing";
import { expect, test } from "vitest";
import * as events from "../src/index.ts";
import type { EventsModel } from "../src/model.ts";

const CITY = "did:zu:city";
const HOST = "did:zu:host1111111111111111111111";
const GUEST = "did:zu:guest2222222222222222222222";
const COHOST = "did:zu:cohost333333333333333333333";
const HOUR = 3_600_000;
const NOW = Date.UTC(2026, 10, 18, 12, 0);
const at = (day: number, hour: number): number => Date.UTC(2026, 10, day, hour, 0);

test("cold-start CLI commands succeed immediately on a freshly seeded offline device without any UI subscriber", async () => {
  const device = start(events, {
    me: HOST,
    roles: ["coordinator"],
    residents: [HOST, GUEST, COHOST],
    now: NOW,
    offline: true,
    hangHost: true,
  });
  device.seed(HOST, { type: "garden/name", key: "alice", to: CITY, at: NOW - 120_000, body: {} });
  device.seed(GUEST, { type: "garden/name", key: "bob", to: CITY, at: NOW - 110_000, body: {} });
  device.seed(COHOST, { type: "garden/name", key: "carol", to: CITY, at: NOW - 100_000, body: {} });
  device.seed(HOST, {
    type: "space/item",
    key: "sp-hall",
    to: CITY,
    at: NOW - 90_000,
    body: { name: "Main Hall", kind: "public", rule: "direct", cap: 60 },
  });
  device.seed(HOST, {
    type: "ev/event",
    key: "season-autumn",
    to: CITY,
    at: NOW - 80_000,
    body: {
      title: "Autumn Gathering",
      kind: "season",
      start: at(19, 0),
      end: at(28, 23),
      place: "Main Hall",
      about: "Pop-up city season",
    },
  });
  device.seed(HOST, {
    type: "ev/event",
    key: "dinner-01",
    to: CITY,
    at: NOW - 60_000,
    body: {
      title: "Weekly Dinner",
      start: at(20, 19),
      end: at(20, 21),
      place: "Main Hall",
      space: "sp-hall",
      about: "Bring a dish",
      approve: true,
      season: `${HOST}~season-autumn`,
    },
  });
  device.seed(GUEST, { type: "ev/join", key: `${HOST}~dinner-01`, to: CITY, at: NOW - 30_000, body: {} });

  const model = device.model<EventsModel>("events");

  const shown = await model.commands.show.run({ event: "dinner-01" });
  expect(shown.ok).toBe(true);
  if (!shown.ok) throw new Error(shown.error.messageKey);
  const { code, slug } = shown.data;
  expect(shown.data.id).toBe(`${HOST}~dinner-01`);
  expect(shown.data.counts?.pending).toBe(1);

  const bySlug = await model.commands.show.run({ event: slug });
  expect(bySlug.ok).toBe(true);
  if (bySlug.ok) expect(bySlug.data.id).toBe(`${HOST}~dinner-01`);

  const byCode = await model.commands.show.run({ event: code });
  expect(byCode.ok).toBe(true);
  if (byCode.ok) expect(byCode.data.id).toBe(`${HOST}~dinner-01`);

  const listed = await model.commands.list.run({});
  expect(listed.ok).toBe(true);
  if (listed.ok) expect(listed.data.items.map((x) => x.id)).toEqual([`${HOST}~dinner-01`]);

  const seasons = await model.commands.seasons.run({ includeEvents: true });
  expect(seasons.ok).toBe(true);
  if (seasons.ok) {
    expect(seasons.data.total).toBe(1);
    expect(seasons.data.seasons[0]?.eventCount).toBe(1);
  }

  const spaces = await model.commands.spaces.run({});
  expect(spaces.ok).toBe(true);
  if (spaces.ok) {
    expect(spaces.data.spaces.map((x) => x.id)).toEqual(["sp-hall"]);
  }

  const created = await model.commands.create.run({
    title: "Cold Start Tea",
    place: "Courtyard",
    start: at(22, 15),
    end: at(22, 17),
    hosts: ["@alice", "@carol"],
  });
  expect(created.ok).toBe(true);
  if (!created.ok) throw new Error(created.error.messageKey);
  expect(created.data.code.length).toBeGreaterThan(0);

  const exported = await model.commands.exportGuests.run({ event: code });
  expect(exported.ok).toBe(true);
  if (exported.ok) {
    expect(exported.data.guests).toHaveLength(1);
    expect(exported.data.guests[0]?.who).toBe(GUEST);
    expect(exported.data.csv).toContain("Name,Identity ID,Status,Signed up at,Approved at,Checked in at,Check-in method");
    expect(exported.data.csv).toContain("bob");
    expect(exported.data.csv).toContain("did:zu:guest2222");
  }

  expect(checkCommandSchemas("events", model.commands)).toEqual([]);
  expect(await checkCommandsOffline("events", model.commands)).toEqual([]);
  device.dispose();
});

test("commands address events by short code or slug and people by @handle across writes", async () => {
  const device = start(events, { me: HOST, roles: ["coordinator"], residents: [HOST, GUEST, COHOST], now: NOW, offline: true });
  device.seed(HOST, { type: "garden/name", key: "alice", to: CITY, at: NOW - 120_000, body: {} });
  device.seed(GUEST, { type: "garden/name", key: "bob", to: CITY, at: NOW - 110_000, body: {} });
  device.seed(COHOST, { type: "garden/name", key: "carol", to: CITY, at: NOW - 100_000, body: {} });
  const model = device.model<EventsModel>("events");

  const made = await model.commands.create.run({
    title: "Evening Salon",
    place: "Rooftop",
    start: at(21, 18),
    end: at(21, 20),
    approve: true,
  });
  expect(made.ok).toBe(true);
  if (!made.ok) throw new Error(made.error.messageKey);
  const { code, id } = made.data;

  const hostsUpdated = await model.commands.setHosts.run({ event: code, hosts: ["@alice", "@carol"] });
  expect(hostsUpdated.ok).toBe(true);
  if (hostsUpdated.ok) expect(hostsUpdated.data.hosts).toEqual([HOST, COHOST]);

  device.as(GUEST);
  const joined = await model.commands.join.run({ event: code });
  expect(joined.ok).toBe(true);

  device.as(COHOST);
  const approved = await model.commands.decide.run({ event: code, whos: ["@bob"], decision: "approve" });
  expect(approved.ok).toBe(true);
  if (approved.ok) expect(approved.data.items).toEqual([{ who: GUEST, status: "ok" }]);

  const checked = await model.commands.checkin.run({ event: code, who: "@bob" });
  expect(checked.ok).toBe(true);
  if (checked.ok) expect(checked.data.who).toBe(GUEST);

  const guests = await model.commands.guests.run({ event: code });
  expect(guests.ok).toBe(true);
  if (guests.ok) expect(guests.data.counts.checked).toBe(1);

  const updated = await model.commands.update.run({ event: code, title: "Late Night Salon" });
  expect(updated.ok).toBe(true);

  const cancelled = await model.commands.cancel.run({ event: code });
  expect(cancelled.ok).toBe(true);
  if (cancelled.ok) expect(cancelled.data).toMatchObject({ id, state: "cancelled" });

  const missing = await model.commands.show.run({ event: "nope-404" });
  expect(missing.ok).toBe(false);
  if (!missing.ok) {
    expect(missing.error.code).toBe("not_found");
    expect(missing.error.nextStep).toBeTruthy();
  }
  device.dispose();
});

test("EventsTable range index serves list queries over 500 events with p50 < 6 ms", async () => {
  const device = start(events, { me: HOST, roles: ["coordinator"], residents: [HOST], now: NOW, offline: true });
  for (let i = 0; i < 500; i++) {
    const startMs = NOW + i * HOUR;
    device.seed(HOST, {
      type: "ev/event",
      key: `ev-${String(i).padStart(4, "0")}`,
      to: CITY,
      at: NOW - 60_000 + i,
      body: {
        title: `Session ${i}`,
        start: startMs,
        end: startMs + HOUR,
        place: "Hall",
        about: "",
      },
    });
  }
  const model = device.model<EventsModel>("events");
  const from = NOW + 100 * HOUR;
  const until = NOW + 125 * HOUR;

  const warm = await model.commands.list.run({ from, until, includeSeasons: true });
  expect(warm.ok).toBe(true);
  if (warm.ok) expect(warm.data.total).toBe(25);

  const samples: number[] = [];
  for (let i = 0; i < 25; i++) {
    const t0 = performance.now();
    const res = await model.commands.list.run({ from, until, includeSeasons: true });
    samples.push(performance.now() - t0);
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.data.total).toBe(25);
  }
  samples.sort((a, b) => a - b);
  const p50 = samples[Math.floor(samples.length / 2)] ?? Number.POSITIVE_INFINITY;
  expect(p50).toBeLessThan(6);
  device.dispose();
});
