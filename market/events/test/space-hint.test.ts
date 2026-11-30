import type { CityHold, CitySpace } from "@pol/app-kit";
import { expect, test } from "vitest";
import { hintsOf } from "../src/client/form.tsx";
import { buildDaySchedule, findSpaceConflict, spaceRuleHint } from "../src/client/lib/space.ts";
import type { EvCity } from "../src/model.ts";

const DAY = Date.UTC(2026, 11, 3);
const H = 3_600_000;
const SECRET_TITLE = "私人求婚排练";
const SECRET_WHO = "did:zu:secretbooker";
const SECRET_WHY = "因为私人原因";

const t = (s: string, values?: Record<string, string | number>): string =>
  s.replace(/\{(\w+)\}/g, (_, name: string) => String(values?.[name] ?? `{${name}}`));

const space = (rule: CitySpace["rule"] = "review"): CitySpace => ({
  id: "hall",
  name: "大厅",
  place: "",
  kind: "room",
  cap: 30,
  hours: "",
  rule,
  about: "",
  order: 0,
  by: "did:zu:ada",
  at: DAY,
  pending: false,
});

const hold = (over: Partial<CityHold> = {}): CityHold => ({
  id: `${SECRET_WHO}~h1`,
  key: "h1",
  space: "hall",
  start: DAY + 10 * H,
  end: DAY + 12 * H,
  tz: "UTC",
  title: SECRET_TITLE,
  by: SECRET_WHO,
  at: DAY,
  standing: "ok",
  why: SECRET_WHY,
  reviewBy: "did:zu:ada",
  reviewAt: DAY,
  from: "spaces",
  ref: "",
  eventHold: false,
  pending: false,
  ...over,
});

const leaks = (value: unknown): boolean => {
  const text = JSON.stringify(value);
  return [SECRET_TITLE, SECRET_WHO, SECRET_WHY, "secretbooker"].some((x) => text.includes(x));
};

test("the conflict hint says when the space is taken, never by whom, for what or why", () => {
  const hit = findSpaceConflict(t, [hold()], space(), [{ start: DAY + 11 * H, end: DAY + 13 * H }], "UTC");
  expect(hit).toBeDefined();
  expect(Object.keys(hit ?? {}).sort()).toEqual(["end", "message", "start", "timeText"]);
  expect(hit).toMatchObject({ start: DAY + 10 * H, end: DAY + 12 * H, timeText: "10:00–12:00" });
  expect(hit?.message).toBe("该时段已被占用（10:00–12:00）");
  expect(leaks(hit)).toBe(false);

  const later = findSpaceConflict(
    t,
    [hold({ start: DAY + 34 * H, end: DAY + 36 * H })],
    space(),
    [
      { day: "2026-12-03", start: DAY + 11 * H, end: DAY + 13 * H },
      { day: "2026-12-04", start: DAY + 35 * H, end: DAY + 37 * H },
    ],
    "UTC",
  );
  expect(later?.message).toBe("2026-12-04 该时段已被占用（10:00–12:00）");
  expect(later?.day).toBe("2026-12-04");
  expect(leaks(later)).toBe(false);
});

test("moving the event off the taken slot clears the hint; its own hold never conflicts with itself", () => {
  expect(findSpaceConflict(t, [hold()], space(), [{ start: DAY + 12 * H, end: DAY + 13 * H }], "UTC")).toBeUndefined();
  const own = hold({ id: "ev:did:zu:bob~e1", ref: "did:zu:bob~e1", eventHold: true });
  expect(findSpaceConflict(t, [own], space(), [{ start: DAY + 11 * H, end: DAY + 13 * H }], "UTC", "did:zu:bob~e1")).toBeUndefined();
});

test("the day's schedule shows the times taken and how they stand, with nothing private in it", () => {
  const day = buildDaySchedule(
    space(),
    [hold(), hold({ id: "x~h2", start: DAY + 15 * H, end: DAY + 16 * H, standing: "wait" })],
    DAY + 11 * H,
    DAY + 13 * H,
    "UTC",
  );
  expect(day?.items.map((i) => [i.timeText, i.pending, i.conflicting])).toEqual([
    ["10:00–12:00", false, true],
    ["15:00–16:00", true, false],
  ]);
  for (const item of day?.items ?? [])
    expect(Object.keys(item).sort()).toEqual(["conflicting", "end", "id", "leftPct", "pending", "start", "timeText", "widthPct"]);
  expect(leaks(day)).toBe(false);
});

test("a space that needs approval says so before the event is saved; one booked directly says nothing", () => {
  expect(spaceRuleHint(t, space("review"))).toBe("该空间需空间管理员审批，审批前活动仍可保存并在城内分享");
  expect(spaceRuleHint(t, space("open"))).toBe("该空间需空间管理员审批，审批前活动仍可保存并在城内分享");
  expect(spaceRuleHint(t, space("direct"))).toBeUndefined();
  expect(spaceRuleHint(t, undefined)).toBeUndefined();
});

test("with 空间 not on this device the form offers no spaces and no holds", () => {
  const city: EvCity = {
    id: "did:zu:city",
    name: "测试城",
    loaded: true,
    members: new Set(),
    member: true,
    reviewer: false,
    spaces: [space()],
    spaceHolds: [hold()],
  };
  expect(hintsOf([], "did:zu:me", city).spaces).toHaveLength(1);
  const off = hintsOf([], "did:zu:me", city, undefined, false);
  expect(off.spaces).toBeUndefined();
  expect(off.spaceHolds).toBeUndefined();
  expect(off.common).toEqual([]);
});
