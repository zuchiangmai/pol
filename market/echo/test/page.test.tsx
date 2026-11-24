// @vitest-environment happy-dom
//
// 回声's page given made-up sources and actions, as its registration would
// give them: what a coordinator does on it reaches the actions (the look, the
// category, a count, what to keep, a verdict by key), what an action throws is
// said, and the share card is shown once drawn. Its block on an event's page
// shows once the event is over.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cell } from "@pol/app-kit";
import { domain } from "@pol/locale/words";
import { hookOf } from "@pol/ui/testing";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Echo } from "../src/model.ts";
import * as data from "./screens/data.ts";
import { echoOf, faceOf, kit } from "./screens/face.ts";

vi.hoisted(() => {
  process.env.TZ = "UTC";
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});

const { EchoPage } = await import("../src/client/page.tsx");
const { EchoBlock } = await import("../src/client/block.tsx");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
beforeEach(() => vi.setSystemTime(data.NOW));
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  vi.useRealTimers();
  document.body.replaceChildren();
});

const settle = async (): Promise<void> => {
  for (let i = 0; i < 3; i++) await act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
};

/** The page at `sub`; what it was asked, what it said, and where it went. */
async function draw(sub: string, echo: Echo = echoOf(), over: object = {}) {
  const asked: unknown[][] = [];
  const said: [string, boolean | undefined][] = [];
  const went: string[] = [];
  const box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);
  const props = {
    ...kit(),
    ...faceOf(echo, "wall", asked),
    toast: (text: string, bad?: boolean) => void said.push([text, bad]),
    go: (to: string) => void went.push(to),
    sub,
    t: domain("echo"),
    ...over,
  };
  await act(async () => root?.render(createElement(EchoPage, props as never)));
  await settle();
  return { box, asked, said, went };
}

const press = async (el: Element | null | undefined): Promise<void> => {
  await act(async () => (el as HTMLElement).click());
  await settle();
};
const type = async (input: HTMLInputElement, text: string): Promise<void> => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
};

test("the look is the person's: 表格 asks the model to keep it", async () => {
  const { box, asked } = await draw("");
  await press([...box.querySelectorAll(".ec-tools .ec-seg button")].find((b) => b.textContent === "表格"));
  expect(asked).toEqual([["setPref", "view", "table"]]);
});

test("a category is written and saved through the model", async () => {
  const { box, asked } = await draw(`e/${data.TALK.id}`);
  await press(box.querySelector(".ec-tag.btn"));
  await type(box.querySelector(".ec-cat input") as HTMLInputElement, " 论坛 ");
  await press(box.querySelector(".ec-cat .ec-btn"));
  expect(asked).toEqual([["setCat", data.TALK.id, "论坛"]]);
});

test("a count asks the model with the plan shown; what it throws is said on the sheet", async () => {
  const { asked, went } = await draw(`e/${data.SALON.id}/listen`, echoOf({ bare: true }), {
    listen: async (...args: unknown[]) => {
      throw new Error(`尚未启用：${args.length}`);
    },
  });
  const sheet = document.body.querySelector(".ui-sheet") as HTMLElement;
  expect(sheet.querySelector(".ui-sheet-title")?.textContent).toBe("开始统计");
  await press(sheet.querySelector(".ec-btn.primary.big"));
  expect(sheet.querySelector(".ec-sheet-f .ec-say.bad")?.textContent).toBe("尚未启用：2");
  expect(asked).toEqual([]);
  expect(went).toEqual([]);

  const ok = await draw(`e/${data.SALON.id}/listen`, echoOf({ bare: true }));
  await press(document.body.querySelectorAll(".ui-sheet .ec-btn.primary.big")[1]);
  expect(ok.asked).toEqual([
    [
      "listen",
      data.SALON.id,
      {
        terms: ["读书会：城与人", "读书会", "城与人"],
        accounts: [],
        links: [],
        queries: [],
        sources: ["hn", "bsky", "masto"],
        cat: "工作坊",
      },
    ],
  ]);
  expect(ok.went).toEqual([`/echo/e/${data.SALON.id}`]);
});

test("links heard are kept in the event's channel, hidden unless 公开 is picked", async () => {
  const { box, asked } = await draw(`e/${data.TALK.id}`);
  const keep = box.querySelector(".ec-keep") as HTMLElement;
  // The first post is in the channel already: not offered again.
  expect([...keep.querySelectorAll(".ec-check .t")].map((x) => x.textContent)).toEqual([
    "一场关于身份的夜谈",
    "明晚见：城邦夜谈",
    "Polis night on identity was great",
  ]);
  await press(keep.querySelector(".ec-keep-go .ec-btn.primary"));
  expect(asked).toEqual([["keep", data.TALK.id, expect.arrayContaining([expect.objectContaining({ id: "h2" })]), true]]);
  expect(asked[0]?.[2]).toHaveLength(3);
});

test("the review judges the row it is on by key", async () => {
  let heard: ((e: KeyboardEvent) => void) | undefined;
  const { asked } = await draw(`e/${data.TALK.id}/check`, echoOf(), {
    keys: (fn: (e: KeyboardEvent) => void) => {
      heard = fn;
      return () => {
        heard = undefined;
      };
    },
  });
  expect(heard).toBeDefined();
  await act(async () => heard?.(new KeyboardEvent("keydown", { key: "y" })));
  await settle();
  expect(asked).toEqual([["verdict", data.TALK.id, ["h4"], "y"]]);
});

test("the share card is shown once drawn, and saved by its link", async () => {
  await draw(`e/${data.TALK.id}/share`, echoOf(), { shareCard: async () => "data:image/png;base64,AAAA" });
  const sheet = document.body.querySelector(".ui-sheet") as HTMLElement;
  expect(sheet.querySelector(".ec-share img")?.getAttribute("src")).toBe("data:image/png;base64,AAAA");
  const save = sheet.querySelector("a.ec-btn.primary");
  expect(save?.getAttribute("href")).toBe("data:image/png;base64,AAAA");
  expect(save?.getAttribute("download")).toBe("回声-城邦夜谈：身份怎么带走.png");
});

test("the block on an event's page shows once the event is over, for a coordinator", async () => {
  const box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);
  const soon = { ...data.TALK, id: `${data.TALK.id}-soon`, start: data.NOW - 60_000, end: data.NOW + 3_600_000, state: "" as const };
  const echo = echoOf();
  const withSoon = {
    ...echo,
    events: [...echo.events, soon],
    theatres: new Map([...echo.theatres, [soon.id, { ...data.theatreOf(soon, false), e: soon }]]),
  };
  const block = (sub: string) =>
    act(async () =>
      root?.render(
        createElement(EchoBlock, { ...kit(), useEcho: hookOf(cell(withSoon as unknown as Echo)), sub, t: domain("echo") } as never),
      ),
    );
  await block(soon.id);
  expect(box.innerHTML).toBe("");
  await block(data.TALK.id);
  expect(box.querySelector(".ec-card-t b")?.textContent).toBe("提及 3 · 互动 1,362");
  expect(box.querySelector(".ec-tag.warn")?.textContent).toBe("待确认 1");
});

test("the table's titles, the authors and the links to keep wrap: no style cuts them with an ellipsis", () => {
  const css = readFileSync(join(import.meta.dirname, "../src/client/echo.css"), "utf8");
  expect(css).not.toMatch(/text-overflow:\s*ellipsis/);
  for (const rule of [".ec-tr b {", ".ec-row .who {", ".ec-check .t {"]) {
    const body = css.slice(css.indexOf(rule), css.indexOf("}", css.indexOf(rule)));
    expect(body).toContain("overflow-wrap: anywhere");
    expect(body).not.toContain("nowrap");
  }
});
