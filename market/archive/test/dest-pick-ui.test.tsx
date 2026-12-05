// @vitest-environment happy-dom

import { act } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import * as data from "./screens/data.ts";

vi.hoisted(() => {
  process.env.TZ = "UTC";
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});

const { click, page, type, unmount } = await import("./screens/draw.tsx");

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(data.NOW);
});
afterEach(async () => {
  await unmount();
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

const trigger = (): HTMLElement => document.querySelector(".aa-dest .aa-sel") as HTMLElement;
const pop = (): HTMLElement | null => document.querySelector(".aa-cal");
const rowsOf = (box: HTMLElement) =>
  [...box.querySelectorAll(".ar-cal-ev-list > *")].map((r) =>
    r.tagName === "H4"
      ? `# ${r.textContent}`
      : [
          r.querySelector(".ar-cal-ev-dt")?.textContent ?? "",
          r.querySelector(".ar-cal-ev-nm")?.textContent,
          r.getAttribute("aria-pressed"),
        ],
  );

async function opened(): Promise<HTMLElement> {
  await page(`c/${data.TOPIC}`, {}, (box) => click(box, ".ar-add-b"));
  await act(async () => trigger().click());
  return await vi.waitFor(() => {
    const got = pop();
    if (!got) throw new Error("no calendar yet");
    return got;
  });
}

test("添加至 opens a calendar: the day's events beside it with their start, collections below, and a pick closes it and names the place", async () => {
  const box = await opened();
  expect(trigger().textContent).toBe("城史");
  expect(box.querySelectorAll(".ar-cal-has").length).toBeGreaterThan(0);
  const rows = rowsOf(box);
  const heading = rows.indexOf("# 专题");
  expect(heading).toBeGreaterThan(0);
  const day = rows.slice(0, heading) as string[][];
  expect(day.every(([when]) => /^\d{2}:\d{2}$/.test(when ?? ""))).toBe(true);
  expect(rows.slice(heading + 1)).toContainEqual(["", "城史", "true"]);

  const first = box.querySelector<HTMLElement>(".ar-cal-ev-list .ar-cal-ev-row");
  const name = first?.querySelector(".ar-cal-ev-nm")?.textContent;
  await act(async () => first?.click());
  await vi.waitFor(() => expect(pop()).toBeNull());
  expect(trigger().textContent).toBe(name);
});

test("days without events cannot be picked, and typing finds events of every day by name with their date", async () => {
  const box = await opened();
  const off = box.querySelector<HTMLButtonElement>(".ui-cal-day:not(.ar-cal-has) button");
  expect(off?.disabled).toBe(true);
  const name = box.querySelector(".ar-cal-ev-list .ar-cal-ev-nm")?.textContent ?? "";
  await act(async () => type(box.querySelector(".ar-cal-ev-find input") as HTMLInputElement, name.slice(0, 2)));
  const found = rowsOf(box).filter((r): r is string[] => Array.isArray(r));
  expect(found.length).toBeGreaterThan(0);
  expect(found.every(([, title]) => (title ?? "").includes(name.slice(0, 2)))).toBe(true);
  expect(found.filter(([when]) => when).every(([when]) => /月.*日/.test(when ?? ""))).toBe(true);
});
