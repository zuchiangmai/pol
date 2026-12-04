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

const { BulletinCard } = await import("../src/client/card.tsx");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const DAY = Date.UTC(2026, 11, 4);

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
  act(() => root?.render(<BulletinCard {...standardKit()} size={size} useBoard={hookOf(cell(board))} t={domain("bulletin")} />));
  return box;
}

const NOTICES = [
  notice("3", "周五停水", DAY + 3_600_000),
  notice("2", "厨房轮值表已更新", DAY),
  notice("1", "欢迎新居民", DAY - 86_400_000),
];

test("the small card says the newest notice and when it was posted, and leads to the board", () => {
  const box = draw(boardOf(NOTICES));
  expect(box.querySelector(".dc-body")?.textContent).toBe("周五停水");
  expect(box.querySelector(".dc-kicker")?.textContent).toBe(fmt.stamp(DAY + 3_600_000));
  expect(box.querySelector(".dc-lead")?.getAttribute("href")).toBe("/bulletin");
  expect(box.querySelector(".dc-rows")).toBeNull();
  expect(box.querySelector(".dc")?.hasAttribute("data-tinted")).toBe(false);
});

test("a wider card lists the two notices before the newest", () => {
  const box = draw(boardOf([...NOTICES, notice("0", "更早的", DAY - 2 * 86_400_000)]), "medium");
  expect(box.querySelector(".dc")?.hasAttribute("data-split")).toBe(true);
  expect([...box.querySelectorAll(".dc-row-title")].map((row) => row.textContent)).toEqual(["厨房轮值表已更新", "欢迎新居民"]);
});

test("with no notice the card says so; before the board is read it says nothing", () => {
  const none = draw(boardOf([]));
  expect(none.querySelector(".dc-meta")?.textContent).toBe("暂无告示");
  act(() => root?.unmount());
  const unread = draw(boardOf([], { loaded: false }));
  expect(unread.querySelector(".dc-meta")).toBeNull();
});
