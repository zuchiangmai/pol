import { readFileSync } from "node:fs";
import { audienceOf } from "@pol/contract/market";
import { expect, test } from "vitest";
import { forSome, hasTile, listedApps, type OnDesk, tileFor, tileMarks } from "../src/app-look.ts";

test("an app that did not come up is marked 出错, with no count or dot", () => {
  const marks = tileMarks("活动", "did not load", { waiting: 3, label: "", unread: true });
  expect(marks).toEqual({ state: "3", note: "出错", count: undefined, dot: false, label: "活动：出错" });
});

test("what waits is a red count; the app's own line replaces the spoken count", () => {
  expect(tileMarks("策展", undefined, { waiting: 4, label: "", unread: false })).toEqual({
    state: undefined,
    note: "",
    count: "4",
    dot: false,
    label: "策展：4 项待处理",
  });
  expect(tileMarks("策展", undefined, { waiting: 33, label: "33 场待审核", unread: true })).toMatchObject({
    note: "33 场待审核",
    count: "33",
    dot: false,
    label: "策展：33 场待审核：有新消息",
  });
  expect(tileMarks("策展", undefined, { waiting: 120, label: "", unread: false }).count).toBe("99+");
});

test("an app's line is in source words with {n}; the desktop fills in the count and says it in the app's own words", () => {
  expect(tileMarks("策展", undefined, { waiting: 3, label: "{n} 场待审核", unread: false }, "curate")).toMatchObject({
    note: "3 场待审核",
    count: "3",
    label: "策展：3 场待审核",
  });
  expect(tileMarks("活动", undefined, { waiting: 2, label: "2 人待审批", unread: false }, "events").note).toBe("2 人待审批");
});

test("something unseen is a dot when nothing waits; an app that says nothing has a plain tile", () => {
  expect(tileMarks("友人", undefined, { waiting: 0, label: "", unread: true })).toMatchObject({
    count: undefined,
    dot: true,
    label: "友人：有新消息",
  });
  expect(tileMarks("友人", undefined, undefined)).toEqual({ state: undefined, note: "", count: undefined, dot: false, label: "友人" });
});

function shipped(name: string): OnDesk {
  const pkg = JSON.parse(readFileSync(new URL(`../../../../market/${name}/package.json`, import.meta.url), "utf8")) as {
    pol: { for?: unknown; desk?: unknown };
  };
  return { for: audienceOf(pkg.pol.for), desk: pkg.pol.desk !== false };
}

test("the tiles V0.2 drew only for the people who run the city follow the person's office, by what each app's package.json says", () => {
  const who = (resident: boolean, ...roles: string[]) => ({ resident, roles: new Set(roles) });
  const [events, embassy, curate, echo] = ["events", "embassy", "curate", "echo"].map(shipped) as [OnDesk, OnDesk, OnDesk, OnDesk];
  expect(tileFor(events, undefined)).toBe(true);
  expect(forSome(events)).toBe(false);
  expect(forSome(embassy)).toBe(true);
  expect(tileFor(embassy, undefined)).toBe(false);
  expect(tileFor(curate, who(true))).toBe(false);
  expect(tileFor(curate, who(true, "curator"))).toBe(true);
  expect(tileFor(curate, who(true, "coordinator"))).toBe(true);
  expect(tileFor(curate, who(true, "inviter"))).toBe(false);
  expect(tileFor(embassy, who(true, "curator"))).toBe(false);
  expect(tileFor(embassy, who(true, "coordinator"))).toBe(true);
  expect(tileFor(embassy, who(true, "inviter"))).toBe(true);
  expect(tileFor(embassy, who(false, "inviter"))).toBe(false);
  expect(forSome(echo)).toBe(false);
  expect(tileFor(echo, undefined)).toBe(true);
  expect(tileFor(echo, who(true, "inviter"))).toBe(true);
  expect(tileFor(echo, who(true, "coordinator"))).toBe(true);
  expect(tileFor({}, who(true))).toBe(true);
  expect(forSome({})).toBe(false);
});

test("the apps V0.2 kept off the desktop say so in their package.json, and have no tile here either", () => {
  expect(["live", "sola", "health"].map((name) => hasTile(shipped(name)))).toEqual([false, false, false]);
  expect(["events", "archive", "plaza"].map((name) => hasTile(shipped(name)))).toEqual([true, true, true]);
  expect(hasTile({})).toBe(true);
});

test("the library is in the order of what each app is called, and a search keeps those with it in their title or name", () => {
  const apps = [
    { title: "Plaza", name: "plaza" },
    { title: "archive", name: "archive" },
    { title: "Events", name: "events" },
  ];
  expect(listedApps(apps, "").map((app) => app.name)).toEqual(["archive", "events", "plaza"]);
  expect(listedApps(apps, "  EV ").map((app) => app.name)).toEqual(["events"]);
  expect(listedApps(apps, "a").map((app) => app.name)).toEqual(["archive", "plaza"]);
  expect(listedApps([{ title: "活动", name: "events" }], "event").map((app) => app.name)).toEqual(["events"]);
  expect(listedApps(apps, "none")).toEqual([]);
});
