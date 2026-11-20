// The desktop's small signals: a tile's state, count and dot.

import { readFileSync } from "node:fs";
import { audienceOf } from "@pol/device";
import { expect, test } from "vitest";
import { storageKeeper } from "../src/shell/installed.ts";
import { failedLine, forSome, hasTile, type OnDesk, tileFor, tileMarks } from "../src/shell/tiles.ts";

test("an app that did not come up is marked 出错, with no count or dot, and its page says why", () => {
  const marks = tileMarks("活动", "did not load", { waiting: 3, label: "", unread: true });
  expect(marks).toEqual({ state: "3", note: "出错", count: undefined, dot: false, label: "活动：出错" });
  expect(failedLine("did not load")).toBe("无法打开：did not load");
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

test("something unseen is a dot when nothing waits; an app that says nothing has a plain tile", () => {
  expect(tileMarks("友人", undefined, { waiting: 0, label: "", unread: true })).toMatchObject({
    count: undefined,
    dot: true,
    label: "友人：有新消息",
  });
  expect(tileMarks("友人", undefined, undefined)).toEqual({ state: undefined, note: "", count: undefined, dot: false, label: "友人" });
});

test("the browser is asked once to keep the storage, when an identity is first here", async () => {
  const asked: string[] = [];
  const keeper = storageKeeper({
    persisted: async () => {
      asked.push("persisted");
      return false;
    },
    persist: async () => {
      asked.push("persist");
      return true;
    },
  });
  keeper.held(false);
  expect(keeper.asked()).toBe(false);
  keeper.held(true);
  keeper.held(true);
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(asked).toEqual(["persisted", "persist"]);
  expect(keeper.asked()).toBe(true);
  // A browser with no such question asks nothing.
  expect(storageKeeper(null).asked()).toBe(true);
});

/** What an app that came with pol says in its package.json about its tile, as the device keeps it once installed. */
function shipped(name: string): OnDesk {
  const pkg = JSON.parse(readFileSync(new URL(`../../../market/${name}/package.json`, import.meta.url), "utf8")) as {
    pol: { for?: unknown; desk?: unknown };
  };
  return { for: audienceOf(pkg.pol.for), desk: pkg.pol.desk !== false };
}

test("the tiles V0.2 drew only for the people who run the city follow the person's office, by what each app's package.json says", () => {
  const who = (resident: boolean, ...roles: string[]) => ({ resident, roles: new Set(roles) });
  const [events, embassy, curate, echo] = ["events", "embassy", "curate", "echo"].map(shipped) as [OnDesk, OnDesk, OnDesk, OnDesk];
  // Everyone has every other app's tile, read or not.
  expect(tileFor(events, undefined)).toBe(true);
  expect(forSome(events)).toBe(false);
  // Until the city has been read, an office's tile is not drawn.
  expect(forSome(embassy)).toBe(true);
  expect(tileFor(embassy, undefined)).toBe(false);
  // 策展: coordinators and curators.
  expect(tileFor(curate, who(true))).toBe(false);
  expect(tileFor(curate, who(true, "curator"))).toBe(true);
  expect(tileFor(curate, who(true, "coordinator"))).toBe(true);
  expect(tileFor(curate, who(true, "inviter"))).toBe(false);
  // 大使馆: coordinators, and an inviter who lives here; 回声: coordinators only.
  expect(tileFor(embassy, who(true, "curator"))).toBe(false);
  expect(tileFor(embassy, who(true, "coordinator"))).toBe(true);
  expect(tileFor(embassy, who(true, "inviter"))).toBe(true);
  expect(tileFor(embassy, who(false, "inviter"))).toBe(false);
  expect(tileFor(echo, who(true, "inviter"))).toBe(false);
  expect(tileFor(echo, who(true, "coordinator"))).toBe(true);
  // An app installed before listings said whom it is for is anyone's, until its listing is read again.
  expect(tileFor({}, who(true))).toBe(true);
  expect(forSome({})).toBe(false);
});

test("the apps V0.2 kept off the desktop say so in their package.json, and have no tile here either", () => {
  expect(["hack", "live", "sola", "tape"].map((name) => hasTile(shipped(name)))).toEqual([false, false, false, false]);
  expect(["events", "archive", "plaza", "health"].map((name) => hasTile(shipped(name)))).toEqual([true, true, true, true]);
  expect(hasTile({})).toBe(true);
});
