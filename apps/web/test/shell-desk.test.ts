// The desktop's small signals and the way back: a tile's state, count and
// dot, and the bar's back button going where the person came from.

import { expect, test } from "vitest";
import { arriving, back, backTitle, cameFrom, leaving } from "../src/shell/back.ts";
import { storageKeeper } from "../src/shell/installed.ts";
import { failedLine, forOffice, offDesk, tileFor, tileMarks } from "../src/shell/tiles.ts";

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

test("the bar's back button goes back to where the page was opened from, else to the desktop", () => {
  const went: string[] = [];
  const go = (path: string): void => void went.push(`go:${path}`);
  const history = (state: unknown) => ({ state, back: () => void went.push("back") });

  // Opened from another page of the shell: one step back, and it says 返回.
  back(go, history(arriving("/app/abc")));
  expect(went).toEqual(["back"]);
  expect(backTitle(arriving("/app/abc"))).toBe("返回");
  // Opened straight from a link: the desktop.
  back(go, history(null));
  expect(went).toEqual(["back", "go:/"]);
  expect(backTitle(null)).toBe("返回桌面");

  // Leaving a page keeps where it came from, with where it was scrolled to.
  expect(leaving(arriving("/push"), 240)).toEqual({ from: "/push", y: 240 });
  expect(leaving(null, 0)).toEqual({ y: 0 });
  expect(cameFrom({ from: "https://elsewhere.example/" })).toBeUndefined();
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

test("the tiles V0.2 drew only for the people who run the city follow the person's office", () => {
  const who = (resident: boolean, ...roles: string[]) => ({ resident, roles: new Set(roles) });
  // Everyone has every other app's tile, read or not.
  expect(tileFor("events", "pol", undefined)).toBe(true);
  expect(forOffice("events", "pol")).toBe(false);
  // Until the city has been read, an office's tile is not drawn.
  expect(forOffice("embassy", "pol")).toBe(true);
  expect(tileFor("embassy", "pol", undefined)).toBe(false);
  // 策展: coordinators and curators.
  expect(tileFor("curate", "pol", who(true))).toBe(false);
  expect(tileFor("curate", "pol", who(true, "curator"))).toBe(true);
  expect(tileFor("curate", "pol", who(true, "coordinator"))).toBe(true);
  expect(tileFor("curate", "pol", who(true, "inviter"))).toBe(false);
  // 大使馆: coordinators, and an inviter who lives here; 回声: coordinators only.
  expect(tileFor("embassy", "pol", who(true, "curator"))).toBe(false);
  expect(tileFor("embassy", "pol", who(true, "coordinator"))).toBe(true);
  expect(tileFor("embassy", "pol", who(true, "inviter"))).toBe(true);
  expect(tileFor("embassy", "pol", who(false, "inviter"))).toBe(false);
  expect(tileFor("echo", "pol", who(true, "inviter"))).toBe(false);
  expect(tileFor("echo", "pol", who(true, "coordinator"))).toBe(true);
  // A resident's own app that happens to have the name is anyone's.
  expect(tileFor("embassy", "did:zu:someone", who(true))).toBe(true);
  expect(forOffice("embassy", "did:zu:someone")).toBe(false);
});

test("the apps V0.2 kept off the desktop have no tile here either, when they are the ones that came with pol", () => {
  expect(["hack", "live", "sola", "tape"].map((name) => offDesk(name, "pol"))).toEqual([true, true, true, true]);
  expect(["events", "archive", "plaza", "health"].map((name) => offDesk(name, "pol"))).toEqual([false, false, false, false]);
  expect(offDesk("live", "did:zu:someone")).toBe(false);
});
