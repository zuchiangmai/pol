import { start } from "@pol/app-kit/testing";
import { expect, test } from "vitest";
import { bodyFor } from "../src/api.ts";
import * as events from "../src/index.ts";
import { arrive, modelOn, one, snapOf } from "./drive.ts";

const CITY = "did:zu:city";
const COORD = "did:zu:coord";
const HOST = "did:zu:host";
const GUEST = "did:zu:guest";
const NOW = Date.UTC(2026, 11, 5, 12, 0);
const at = (day: number, hour: number): number => Date.UTC(2026, 11, day, hour, 0);
const body = (title: string) => ({ title, start: at(20, 19), end: at(20, 21), place: "天台", about: "" });

test("a Season holds the events put into it by its reviewers or runners, and no one else's say", async () => {
  const device = start(events, { me: COORD, roles: ["coordinator"], residents: [COORD, HOST, GUEST], now: NOW });
  const api = await modelOn(device);
  const season = await api.create({ kind: "season", title: "Longevity", start: at(1, 0), end: at(32, 0), allDay: true, place: "" });
  expect(one(api, season.id).kind).toBe("season");
  const talk = await api.create({ title: "Talk", start: at(20, 19), end: at(20, 21), place: "天台", season: season.id });
  expect(one(api, talk.id).season).toBe(season.id);

  const run = `${HOST}~k1`;
  device.seed(HOST, { type: "ev/event", key: "k1", to: CITY, at: NOW - 1_000, body: body("Run") });
  device.seed(GUEST, { type: "ev/season", key: run, to: CITY, at: NOW - 500, body: { season: season.id, on: true } });
  await arrive(device);
  expect(one(api, run).season).toBeUndefined();

  await api.pickSeason(one(api, run), season.id);
  expect(one(api, run).season).toBe(season.id);
  await api.pickSeason(one(api, run), "");
  expect(one(api, run).season).toBeUndefined();

  await api.setHosts(one(api, season.id), [COORD, HOST]);
  device.seed(HOST, { type: "ev/season", key: run, to: CITY, at: NOW + 1_000, body: { season: season.id, on: true } });
  await arrive(device);
  expect(one(api, run).season).toBe(season.id);
  expect(
    [...snapOf(api).world.values()]
      .filter((e) => e.season === season.id)
      .map((e) => e.title)
      .sort(),
  ).toEqual(["Run", "Talk"]);
});

test("turning an event into a Season lets go of its space, and a Season can't go into another", async () => {
  const device = start(events, { me: COORD, roles: ["coordinator"], residents: [COORD, HOST], now: NOW });
  const api = await modelOn(device);
  device.seed(HOST, { type: "ev/event", key: "k1", to: CITY, at: NOW - 1_000, body: { ...body("ETHChiangMai"), space: "room" } });
  await arrive(device);
  const id = `${HOST}~k1`;
  await api.edit(one(api, id), { kind: "season", place: "", space: "" });
  const s = one(api, id);
  expect(s).toMatchObject({ kind: "season", place: "" });
  expect(s.space).toBeUndefined();
  const other = await api.create({ kind: "season", title: "Longevity", start: at(1, 0), end: at(32, 0), allDay: true, place: "" });
  await expect(api.pickSeason(s, other.id)).rejects.toThrow();
});

test("a Season's body carries no space and no Season of its own", () => {
  const out = bodyFor({ kind: "season", season: "x~y", space: "room" }, { ...body("Month"), space: "room" }, NOW);
  expect(out.kind).toBe("season");
  expect(out.space).toBeUndefined();
  expect(out.season).toBeUndefined();
  expect(bodyFor({ kind: "" }, out, NOW).kind).toBeUndefined();
});

test("offline, a Season and the events put into it show at once and wait to reach the city", async () => {
  const device = start(events, { me: COORD, roles: ["coordinator"], residents: [COORD, HOST], now: NOW, offline: true });
  const api = await modelOn(device);
  const season = await api.create({ kind: "season", title: "ETHChiangMai", start: at(1, 0), end: at(32, 0), allDay: true, place: "" });
  const talk = await api.create({ title: "Opening", start: at(6, 18), end: at(6, 21), place: "Weave" });
  await api.pickSeason(one(api, talk.id), season.id);
  expect(one(api, talk.id).season).toBe(season.id);
  expect(one(api, season.id).pending).toBe(true);
  await arrive(device);
  expect(one(api, talk.id).season).toBe(season.id);
  expect(one(api, season.id).pending).toBe(false);
});

const SEASON_GUARD_ERROR = "This event already has Archive materials. Create a new Season and add this event to it.";

test.each([
  {
    name: "arc/file",
    seed: (eventId: string) => ({
      type: "arc/file",
      key: "shot",
      to: CITY,
      at: NOW - 500,
      body: {
        kind: "image",
        title: "Opening photo",
        event: eventId,
        file: { cid: "photo-1", type: "image/jpeg", size: 120 },
      },
    }),
  },
  {
    name: "arc/item",
    seed: (eventId: string) => ({
      type: "arc/item",
      key: "note",
      to: CITY,
      at: NOW - 500,
      body: { kind: "text", title: "Session notes", text: "Notes", event: eventId },
    }),
  },
  {
    name: "arc/deck",
    seed: (eventId: string) => ({
      type: "arc/deck",
      key: "slides",
      to: CITY,
      at: NOW - 500,
      body: {
        title: "Deck",
        pages: 3,
        event: eventId,
        files: [{ cid: "deck-1", type: "application/pdf", size: 200 }],
      },
    }),
  },
  {
    name: "tape/take",
    seed: (eventId: string) => ({
      type: "tape/take",
      key: "rec",
      to: CITY,
      at: NOW - 500,
      body: { event: eventId, title: "Recording", start: NOW - 600, end: NOW - 500 },
    }),
  },
  {
    name: "active arc/connect",
    seed: (eventId: string) => ({
      type: "arc/connect",
      key: "conn",
      to: CITY,
      at: NOW - 500,
      body: { chan: eventId, to: `${HOST}~standalone` },
    }),
  },
])("converting an event with $name into a Season is rejected and leaves the event unchanged", async ({ seed }) => {
  const device = start(events, { me: COORD, roles: ["coordinator"], residents: [COORD, HOST], now: NOW });
  const api = await modelOn(device);
  device.seed(HOST, { type: "ev/event", key: "k1", to: CITY, at: NOW - 1_000, body: body("ETHChiangMai") });
  const id = `${HOST}~k1`;
  device.seed(HOST, seed(id));
  await arrive(device);
  await expect(api.edit(one(api, id), { kind: "season", place: "", space: "" })).rejects.toThrow(SEASON_GUARD_ERROR);
  await arrive(device);
  expect(one(api, id).kind).toBeUndefined();
});

test("converting an event whose only materials are private, dropped, or disconnected still succeeds", async () => {
  const device = start(events, { me: COORD, roles: ["coordinator"], residents: [COORD, HOST], now: NOW });
  const api = await modelOn(device);
  device.seed(HOST, { type: "ev/event", key: "k2", to: CITY, at: NOW - 1_000, body: body("EmptyEvent") });
  const id = `${HOST}~k2`;
  device.seed(HOST, {
    type: "arc/file",
    key: "priv",
    to: CITY,
    at: NOW - 500,
    body: {
      kind: "image",
      title: "Private photo",
      event: id,
      private: true,
      file: { cid: "photo-priv", type: "image/jpeg", size: 80 },
    },
  });
  device.seed(HOST, {
    type: "arc/item",
    key: "dropped",
    to: CITY,
    at: NOW - 450,
    body: { kind: "text", title: "Dropped note", text: "Gone", event: id },
  });
  device.seed(HOST, {
    type: "arc/mark",
    key: `${HOST}~dropped`,
    to: CITY,
    at: NOW - 400,
    body: { to: "drop" },
  });
  device.seed(HOST, {
    type: "arc/connect",
    key: "old-conn",
    to: CITY,
    at: NOW - 350,
    body: { chan: id, to: `${HOST}~standalone` },
  });
  device.seed(HOST, {
    type: "arc/connect",
    key: "old-conn-off",
    to: CITY,
    at: NOW - 300,
    body: { chan: id, to: `${HOST}~standalone`, off: true },
  });
  await arrive(device);
  await api.edit(one(api, id), { kind: "season", place: "", space: "" });
  expect(one(api, id).kind).toBe("season");
});
