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
