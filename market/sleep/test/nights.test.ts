// 睡眠's model, driven as its interface plugin drives it: the nights kept
// sealed on this device with each night's index worked out here (the source
// `mine`), shares that say only V0.2's few numbers and the comments on them
// (the source `feed`), read from the records on this device, the same
// reference while nothing changed.

import { start } from "@pol/app-kit/testing";
import { expect, test, vi } from "vitest";
import * as sleep from "../src/index.ts";
import type { SleepModel, SleepNight } from "../src/model.ts";
import { sleepOf } from "../src/nights.ts";
import { dayOf, scoreOf, shareBody, shift } from "../src/score.ts";

const HOUR = 3_600_000;
const NOW = Date.UTC(2026, 10, 18, 12, 0);

/** A plain night of `hours` asleep, waking at 07:00 UTC on `day`. */
function night(day: string, hours = 8, eff: number | null = 0.95): SleepNight {
  const e = Date.parse(`${day}T07:00:00Z`);
  const s = e - hours * HOUR;
  const minutes = hours * 60;
  return {
    day,
    s,
    e,
    off: 0,
    src: "Watch",
    asleep: minutes,
    awake: 0,
    light: minutes,
    deep: 0,
    rem: 0,
    eff,
    mid: 180 - minutes / 2,
    segs: [[0, minutes, 1]],
  };
}

const modelOf = (device: ReturnType<typeof start>): SleepModel => device.model<SleepModel>("sleep");

test("the index is V0.2's: length half, regularity three tenths, continuity two tenths", () => {
  expect(shift("2026-03-01", -1)).toBe("2026-02-28");
  expect(shift("2024-12-31", 1)).toBe("2025-01-01");
  const all = new Map<string, SleepNight>();
  for (const day of ["2026-11-14", "2026-11-15", "2026-11-16", "2026-11-17"]) all.set(day, night(day));
  const last = all.get("2026-11-17") as SleepNight;
  expect(scoreOf(last, all)).toEqual({ score: 100, duration: 100, regular: 100, continuity: 100 });
  // Five hours, no regularity yet, continuity unknown: length alone.
  const short = night("2026-11-01", 5, null);
  expect(scoreOf(short, new Map([[short.day, short]])).score).toBe(33);
  expect(shareBody("week", all, "2026-11-17")).toEqual({ span: "week", day: "2026-11-17", score: 100, hours: 8, nights: 4, regular: 100 });
  expect(shareBody("week", all, "2026-11-30")).toBeNull();
  // What the page draws of a night: its index, its week (the mean also in whole minutes), what sharing either sends.
  expect(dayOf(last, all)).toEqual({
    night: last,
    score: { score: 100, duration: 100, regular: 100, continuity: 100 },
    week: { end: "2026-11-17", nights: 4, score: 100, hours: 8, asleep: 480, regular: 100 },
    share: {
      night: { span: "night", day: "2026-11-17", score: 100, hours: 8, regular: 100 },
      week: { span: "week", day: "2026-11-17", score: 100, hours: 8, nights: 4, regular: 100 },
    },
  });
  expect(dayOf(short, new Map([[short.day, short]])).week).toBeNull();
});

test("nights read from an export are kept sealed on this device, the same snapshot until they change; wiping forgets them", async () => {
  const device = start(sleep, { me: "did:zu:sleeper", now: NOW });
  const model = modelOf(device);
  // Before what is kept has been read: nothing, and no waiting.
  expect(model.sources.mine.getSnapshot()).toMatchObject({ loaded: false, days: [] });
  await device.settle();
  const empty = model.sources.mine.getSnapshot();
  expect(empty).toMatchObject({ loaded: true, broken: false, meta: null, days: [] });

  let changes = 0;
  model.sources.mine.subscribe(() => changes++);
  expect(await model.keep("apple", [night("2026-11-17", 6.5, 0.875), night("2026-11-16")])).toBe(2);
  expect(changes).toBe(1);
  expect(await model.keep("apple", [night("2026-11-17", 7), night("2026-11-18")])).toBe(1);
  const mine = model.sources.mine.getSnapshot();
  expect(mine.days).toEqual(["2026-11-16", "2026-11-17", "2026-11-18"]);
  expect(mine.nights.get("2026-11-17")?.night.asleep).toBe(420);
  expect(mine.nights.get("2026-11-18")?.week).toMatchObject({ nights: 3 });
  expect(mine.meta).toEqual({ at: NOW, kind: "apple", n: 2 });
  // Records changed: the nights did not, and their snapshot is the same.
  device.seed("did:zu:neighbour", { type: "sleep/say", key: "x", to: "did:zu:city", body: { on: "a~b", text: "早" } });
  device.online(true);
  await device.settle();
  expect(model.sources.mine.getSnapshot()).toBe(mine);
  // Kept on the device, never signed.
  expect(device.records()).toHaveLength(1);
  const kept = device.kept.get("sleep/import\u0000all") as { nights: { day: string; eff?: number }[] };
  expect(kept.nights.map((n) => n.eff)).toEqual([950, 950, 950]);

  await model.wipe();
  expect(model.sources.mine.getSnapshot()).toMatchObject({ days: [], meta: null });
  expect(model.sources.mine.getSnapshot().nights.size).toBe(0);
});

/** A device's ctx.data that holds `kept` (or cannot be opened), for a run of the app that reads what an earlier one left. */
const deviceWith = (device: ReturnType<typeof start>, kept: Map<string, unknown> | "broken") => ({
  ...device.ctx,
  effect: () => {},
  data: {
    read: async (type: string) => {
      if (kept === "broken") throw new Error("the device's copy cannot be opened");
      return [...kept]
        .filter(([path]) => path.startsWith(`${type}\u0000`))
        .map(([path, value]) => ({ key: path.slice(type.length + 1), value }));
    },
    write: async () => {},
    remove: async () => {},
  },
});

test("what was kept is read back the next time; what cannot be opened reads as nothing kept, and says so", async () => {
  const device = start(sleep, { me: "did:zu:sleeper", now: NOW });
  await device.settle();
  await modelOf(device).keep("hc", [night("2026-11-16"), night("2026-11-17", 7, null)]);
  const kinds = { Shares: sleep.Shares, Says: sleep.Says, Imports: sleep.Imports };

  const next = sleepOf(deviceWith(device, new Map(device.kept)) as never, kinds);
  await device.settle();
  const mine = next.sources.mine.getSnapshot();
  expect(mine).toMatchObject({ loaded: true, broken: false, meta: { at: NOW, kind: "hc", n: 2 }, days: ["2026-11-16", "2026-11-17"] });
  expect(mine.nights.get("2026-11-17")?.night).toEqual(night("2026-11-17", 7, null));

  const broken = sleepOf(deviceWith(device, "broken") as never, kinds);
  await device.settle();
  expect(broken.sources.mine.getSnapshot()).toMatchObject({ loaded: true, broken: true, meta: null, days: [] });
});

test("a resident shares only V0.2's numbers, comments on a share, and takes both back", async () => {
  const device = start(sleep, { me: "did:zu:sleeper", residents: ["did:zu:sleeper", "did:zu:neighbour"], now: NOW });
  const model = modelOf(device);
  await device.settle();
  await model.keep("hc", [night("2026-11-15"), night("2026-11-16"), night("2026-11-17", 7.25)]);

  await expect(model.share("night", "2026-11-01")).rejects.toThrow("所选日期的数据不足");
  expect(await model.share("night", "2026-11-17")).toBe(true);
  expect(await model.share("week", "2026-11-17")).toBe(true);
  const signed = device.records("sleep/share");
  expect(signed.map((r) => [r.header.key, r.header.to, r.body])).toEqual([
    ["2026-11-17", "did:zu:city", { index: 100, span: "night", day: "2026-11-17", minutes: 450 }],
    ["week-2026-11-17", "did:zu:city", { index: 100, span: "week", day: "2026-11-17", minutes: 480, nights: 3 }],
  ]);

  const feed = model.sources.feed.getSnapshot();
  expect(feed.city).toBe("did:zu:city");
  expect(feed.shares.map((x) => x.body)).toEqual([
    { span: "night", day: "2026-11-17", score: 100, hours: 7.5 },
    { span: "week", day: "2026-11-17", score: 100, hours: 8, nights: 3 },
  ]);
  const share = feed.shares[0];
  if (!share) throw new Error("no share in the feed");
  expect(share.id).toBe("did:zu:sleeper~2026-11-17");

  device.seed("did:zu:neighbour", { type: "sleep/say", key: "b1", to: "did:zu:city", body: { on: share.id, text: "羡慕" } });
  device.seed("did:zu:outsider", { type: "sleep/say", key: "e1", to: "did:zu:city", body: { on: share.id, text: "外人" } });
  device.tick(60_000);
  expect(await model.say(share.id, "   ")).toBe(false);
  expect(await model.say(share.id, "  睡得真好  ")).toBe(true);
  const says = model.sources.feed.getSnapshot().shares[0]?.says ?? [];
  expect(says.map((x) => x.body.text)).toEqual(["羡慕", "睡得真好"]);

  // Someone else's comment is not the person's to take back.
  expect(await model.off("did:zu:neighbour~b1")).toBe(false);
  expect(await model.off(says[1]?.id ?? "")).toBe(true);
  expect(await model.off(share.id)).toBe(true);
  expect(device.records("sleep/say").map((r) => r.header.by)).toEqual(["did:zu:neighbour", "did:zu:outsider"]);
  expect(model.sources.feed.getSnapshot().shares.map((x) => x.body.span)).toEqual(["week"]);
});

test("the feed shows residents' shares that say a night or a week; others share nothing", async () => {
  const device = start(sleep, { me: "did:zu:sleeper", residents: ["did:zu:sleeper", "did:zu:neighbour"], now: NOW });
  const put = (by: string, key: string, body: object): void =>
    device.seed(by, { type: "sleep/share", key, to: "did:zu:city", body: body as never });
  put("did:zu:neighbour", "2026-11-17", { index: 80, span: "night", day: "2026-11-17", minutes: 420, regular: 90 });
  // Not a resident; only pol's own index; hours not to the half hour; the key not the day it says.
  put("did:zu:outsider", "2026-11-17", { index: 99, span: "night", day: "2026-11-17", minutes: 420 });
  put("did:zu:neighbour", "2026-11-16", { index: 70 });
  put("did:zu:neighbour", "2026-11-15", { index: 70, span: "night", day: "2026-11-15", minutes: 425 });
  put("did:zu:neighbour", "2026-11-14", { index: 70, span: "night", day: "2026-11-13", minutes: 420 });
  const model = modelOf(device);
  await device.settle();
  expect(model.sources.feed.getSnapshot().shares.map((x) => [x.by, x.body])).toEqual([
    ["did:zu:neighbour", { span: "night", day: "2026-11-17", score: 80, hours: 7, regular: 90 }],
  ]);

  // A visitor reads, but shares and comments nothing, told in source words.
  device.as("did:zu:visitor", [], false);
  await model.keep("apple", [night("2026-11-17")]);
  await expect(model.share("night", "2026-11-17")).rejects.toThrow("仅本城居民可分享");
  await expect(model.say("did:zu:neighbour~2026-11-17", "好")).rejects.toThrow("仅本城居民可分享");
});

test("reading again reads this device alone, and a feed that did not change is the same feed", async () => {
  const device = start(sleep, { me: "did:zu:sleeper", residents: ["did:zu:sleeper", "did:zu:neighbour"], now: NOW });
  // The first reading, as the app came up, asked the host for the city's chain; from here on none asks.
  const refresh = vi.spyOn(device.ctx.city, "refresh");
  const settled = vi.spyOn(device.ctx.city, "settled");
  const model = modelOf(device);
  await device.settle();
  const first = model.sources.feed.getSnapshot();

  // The records changed (what waited was delivered): read again, from here, and nothing in the feed changed.
  device.online(true);
  await device.settle();
  expect(model.sources.feed.getSnapshot()).toBe(first);
  expect(refresh).not.toHaveBeenCalled();
  expect(settled).toHaveBeenCalled();

  device.seed("did:zu:neighbour", {
    type: "sleep/share",
    key: "2026-11-17",
    to: "did:zu:city",
    body: { index: 80, span: "night", day: "2026-11-17", minutes: 420 },
  });
  // A neighbour's share arrives: read again, and the feed is a new one.
  device.online(true);
  await device.settle();
  expect(model.sources.feed.getSnapshot()).not.toBe(first);
  expect(model.sources.feed.getSnapshot().shares).toHaveLength(1);
  expect(refresh).not.toHaveBeenCalled();
});

test("with no way to the city, the nights are there, a share is kept on the device and goes later", async () => {
  const device = start(sleep, { me: "did:zu:sleeper", offline: true, now: NOW });
  const model = modelOf(device);
  await device.settle();
  await model.keep("apple", [night("2026-11-17")]);
  expect(model.sources.mine.getSnapshot().days).toEqual(["2026-11-17"]);
  expect(await model.share("night", "2026-11-17")).toBe(true);
  expect(model.sources.feed.getSnapshot().shares[0]?.pending).toBe(true);
  device.online(true);
  await device.settle();
  expect(model.sources.feed.getSnapshot().shares[0]?.pending).toBe(false);
});
