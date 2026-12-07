// @vitest-environment happy-dom

import { cell } from "@pol/app-kit";
import { domain } from "@pol/locale/words";
import { fmt } from "@pol/ui/helpers";
import { hookOf, standardKit } from "@pol/ui/testing";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import type { Board, BoardNotice } from "../src/model.ts";

vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

const { BulletinCard, BulletinQuick, latestOf, recentNotices } = await import("../src/client/card.tsx");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const DAY = Date.UTC(2026, 11, 4);
const NOW = DAY + 5 * 3_600_000;

const notice = (key: string, text: string, at: number): BoardNotice => ({
  id: `did:zu:ada~${key}`,
  by: "did:zu:ada",
  at,
  body: { text },
  pending: false,
});

const boardOf = (notices: readonly BoardNotice[], over: Partial<Board> = {}): Board => ({
  city: { id: "did:zu:city", name: "测试城" },
  can: false,
  residents: 3,
  notices,
  programs: [],
  today: { from: DAY, to: DAY + 86_400_000, events: [], joined: 0, posted: notices.length },
  ...over,
});

let root: Root | undefined;
afterEach(() => {
  if (root) act(() => root?.unmount());
  root = undefined;
  document.body.replaceChildren();
});

function draw(board: Board, size: "small" | "medium" | "large" = "small"): HTMLElement {
  const box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);
  act(() =>
    root?.render(
      <BulletinCard
        {...standardKit()}
        size={size}
        mark={{ icon: "p-board", ground: "p-board" }}
        name="最新公告"
        useBoard={hookOf(cell(board))}
        useNow={hookOf(cell(NOW))}
        t={domain("bulletin")}
      />,
    ),
  );
  return box;
}

const NOTICES = [
  notice("3", "周五停水", DAY + 3_600_000),
  notice("2", "厨房轮值表已更新", DAY),
  notice("1", "欢迎新居民", DAY - 86_400_000),
];

test("最新公告 picks the newest notice and counts the others", () => {
  expect(latestOf(NOTICES)).toEqual({ lead: NOTICES[0], more: 2 });
  expect(latestOf([])).toEqual({ lead: undefined, more: 0 });
});

test("the widget heads itself, says the newest notice large, and under it how long ago and how many more", () => {
  const box = draw(boardOf(NOTICES), "medium");
  expect(box.querySelector(".dc-head-title")?.textContent).toBe("最新公告");
  expect(box.querySelector(".dc-head-name")?.getAttribute("href")).toBe("/bulletin");
  expect(box.querySelector(".bb-w-text")?.textContent).toBe("周五停水");
  expect(box.querySelector(".bb-w-lead")?.getAttribute("href")).toBe("/bulletin");
  expect(box.querySelector(".bb-w-foot")?.textContent).toBe(
    `${fmt.ago(DAY + 3_600_000, NOW)} · ${domain("bulletin")("{n} more", { n: 2 })}`,
  );
});

test("with one notice the foot says only its age", () => {
  const box = draw(boardOf(NOTICES.slice(0, 1)), "medium");
  expect(box.querySelector(".bb-w-foot")?.textContent).toBe(fmt.ago(DAY + 3_600_000, NOW));
});

test("with no notice the widget says so; before the board is read it says nothing", () => {
  const none = draw(boardOf([]));
  expect(none.querySelector(".bb-w-none")?.textContent).toBe("暂无告示");
  expect(none.querySelector(".bb-w-foot")).toBeNull();
  expect(none.querySelector(".bb-w-pin")).toBeNull();
  act(() => root?.unmount());
  const unread = draw(boardOf([], { loaded: false }));
  expect(unread.querySelector(".bb-w-none")).toBeNull();
  expect(unread.querySelector(".dc-head")).not.toBeNull();
});

test("shows the Pinned tag chip when a notice exists and BulletinQuick displays up to 5 notices with Open Bulletin jump", () => {
  const withPin = draw(boardOf(NOTICES), "medium");
  expect(withPin.querySelector(".bb-w-pin")?.textContent).toBe("置顶");
  act(() => root?.unmount());

  const sixNotices = [
    ...NOTICES,
    notice("4", "四号告示", DAY - 2 * 86_400_000),
    notice("5", "五号告示", DAY - 3 * 86_400_000),
    notice("6", "六号告示", DAY - 4 * 86_400_000),
  ];
  expect(recentNotices(sixNotices)).toHaveLength(5);

  const visited: string[] = [];
  const box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);
  act(() =>
    root?.render(
      <BulletinQuick
        {...standardKit()}
        mark={{ icon: "p-heroes", ground: "p-heroes" }}
        name="最新公告"
        close={() => {}}
        go={(href) => visited.push(href)}
        useBoard={hookOf(cell(boardOf(sixNotices)))}
        useNow={hookOf(cell(NOW))}
        t={domain("bulletin")}
      />,
    ),
  );
  expect(box.querySelectorAll(".bb-q-item")).toHaveLength(5);
  expect(box.querySelector(".bb-q-item[data-pinned] .bb-q-body")?.textContent).toBe("周五停水");
  const openBtn = box.querySelector(".bb-q-open") as HTMLButtonElement;
  expect(openBtn.textContent).toBe("打开布告栏 ↗");
  act(() => openBtn.click());
  expect(visited).toEqual(["/bulletin"]);
});
