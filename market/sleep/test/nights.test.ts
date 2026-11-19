// What 睡眠 hands to the view that came with pol (V0.2's sleep page): nights
// kept sealed on this device, shares that say only V0.2's few numbers, and
// comments on them, read from the records and answered at once.

import { start } from "@pol/app-kit/testing";
import type { SleepApi, SleepNight } from "@pol/app-kit/views/sleep";
import { expect, test } from "vitest";
import * as sleep from "../src/index.ts";
import { scoreOf, shareBody, shift } from "../src/score.ts";

const HOUR = 3_600_000;
const settle = async (): Promise<void> => {
  for (let i = 0; i < 4; i++) await new Promise<void>((resolve) => setTimeout(resolve, 0));
};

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

const apiOf = (device: ReturnType<typeof start>): SleepApi => {
  const shown = device.shown();
  expect(shown?.view).toBe("sleep");
  return shown?.api as SleepApi;
};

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
});

test("nights read from an export are kept sealed on this device and answered at once; wiping forgets them", async () => {
  const device = start(sleep, { me: "did:zu:sleeper" });
  const api = apiOf(device);
  await settle();
  expect(api.loaded()).toBe(true);
  expect(api.nights().size).toBe(0);
  expect(api.meta()).toBeNull();

  let changes = 0;
  api.watch(() => changes++);
  expect(await api.keep("apple", [night("2026-11-16"), night("2026-11-17", 6.5, 0.875)])).toBe(2);
  expect(changes).toBeGreaterThan(0);
  expect(await api.keep("apple", [night("2026-11-17", 7), night("2026-11-18")])).toBe(1);
  expect([...api.nights().keys()].sort()).toEqual(["2026-11-16", "2026-11-17", "2026-11-18"]);
  expect(api.nights().get("2026-11-17")?.asleep).toBe(420);
  expect(api.meta()).toEqual({ at: Date.UTC(2026, 10, 18, 12, 0), kind: "apple", n: 2 });
  // Kept on the device, never signed.
  expect(device.records()).toHaveLength(0);
  const kept = device.kept.get("sleep/import\u0000all") as { nights: { day: string; eff?: number }[] };
  expect(kept.nights.map((n) => n.eff)).toEqual([950, 950, 950]);

  await api.wipe();
  expect(api.nights().size).toBe(0);
  expect(api.meta()).toBeNull();
});

test("a resident shares only V0.2's numbers, comments on a share, and takes both back", async () => {
  const device = start(sleep, { me: "did:zu:sleeper", residents: ["did:zu:sleeper", "did:zu:neighbour"] });
  const api = apiOf(device);
  await settle();
  await api.keep("hc", [night("2026-11-15"), night("2026-11-16"), night("2026-11-17", 7.25)]);

  await expect(api.share("night", "2026-11-01")).rejects.toThrow("所选日期的数据不足");
  expect(await api.share("night", "2026-11-17")).toBe(true);
  expect(await api.share("week", "2026-11-17")).toBe(true);
  const signed = device.records("sleep/share");
  expect(signed.map((r) => [r.header.key, r.header.to, r.body])).toEqual([
    ["2026-11-17", "did:zu:city", { index: 100, span: "night", day: "2026-11-17", minutes: 450 }],
    ["week-2026-11-17", "did:zu:city", { index: 100, span: "week", day: "2026-11-17", minutes: 480, nights: 3 }],
  ]);

  const feed = api.feed("did:zu:city");
  expect(feed.map((x) => x.body)).toEqual([
    { span: "night", day: "2026-11-17", score: 100, hours: 7.5 },
    { span: "week", day: "2026-11-17", score: 100, hours: 8, nights: 3 },
  ]);
  const share = feed[0];
  if (!share) throw new Error("no share in the feed");
  expect(share.id).toBe("did:zu:sleeper~2026-11-17");

  device.seed("did:zu:neighbour", { type: "sleep/say", key: "b1", to: "did:zu:city", body: { on: share.id, text: "羡慕" } });
  device.seed("did:zu:outsider", { type: "sleep/say", key: "e1", to: "did:zu:city", body: { on: share.id, text: "外人" } });
  device.tick(60_000);
  expect(await api.say(share.id, "   ")).toBe(false);
  expect(await api.say(share.id, "  睡得真好  ")).toBe(true);
  const says = api.feed("did:zu:city")[0]?.says ?? [];
  expect(says.map((x) => x.body.text)).toEqual(["羡慕", "睡得真好"]);

  // Someone else's comment is not the person's to take back.
  expect(await api.off({ id: "did:zu:neighbour~b1" })).toBe(false);
  expect(await api.off({ id: says[1]?.id ?? "" })).toBe(true);
  expect(await api.off(share)).toBe(true);
  expect(device.records("sleep/say").map((r) => r.header.by)).toEqual(["did:zu:neighbour", "did:zu:outsider"]);
  expect(api.feed("did:zu:city").map((x) => x.body.span)).toEqual(["week"]);
});

test("the feed shows residents' shares that say a night or a week; others share nothing", async () => {
  const device = start(sleep, { me: "did:zu:sleeper", residents: ["did:zu:sleeper", "did:zu:neighbour"] });
  const put = (by: string, key: string, body: object): void =>
    device.seed(by, { type: "sleep/share", key, to: "did:zu:city", body: body as never });
  put("did:zu:neighbour", "2026-11-17", { index: 80, span: "night", day: "2026-11-17", minutes: 420, regular: 90 });
  // Not a resident; only pol's own index; hours not to the half hour; the key not the day it says.
  put("did:zu:outsider", "2026-11-17", { index: 99, span: "night", day: "2026-11-17", minutes: 420 });
  put("did:zu:neighbour", "2026-11-16", { index: 70 });
  put("did:zu:neighbour", "2026-11-15", { index: 70, span: "night", day: "2026-11-15", minutes: 425 });
  put("did:zu:neighbour", "2026-11-14", { index: 70, span: "night", day: "2026-11-13", minutes: 420 });
  const api = apiOf(device);
  await settle();
  expect(api.feed("did:zu:city").map((x) => [x.by, x.body])).toEqual([
    ["did:zu:neighbour", { span: "night", day: "2026-11-17", score: 80, hours: 7, regular: 90 }],
  ]);
  expect(api.feed("did:zu:elsewhere")).toEqual([]);

  // A visitor reads, but shares and comments nothing.
  device.as("did:zu:visitor", [], false);
  await api.keep("apple", [night("2026-11-17")]);
  await expect(api.share("night", "2026-11-17")).rejects.toThrow("仅本城居民可分享");
  await expect(api.say("did:zu:neighbour~2026-11-17", "好")).rejects.toThrow("仅本城居民可分享");
});

test("with no way to the city, a share is kept on the device and goes later", async () => {
  const device = start(sleep, { me: "did:zu:sleeper", offline: true });
  const api = apiOf(device);
  await settle();
  await api.keep("apple", [night("2026-11-17")]);
  expect(await api.share("night", "2026-11-17")).toBe(true);
  expect(api.feed("did:zu:city")[0]?.pending).toBe(true);
  device.online(true);
  await settle();
  expect(api.feed("did:zu:city")[0]?.pending).toBe(false);
});
