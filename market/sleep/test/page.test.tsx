// @vitest-environment happy-dom
//
// 睡眠's page, given made-up sources and actions that say what they were
// asked: what a person does on it reaches the model (share, take back,
// comment, wipe) and the import (a file picked or dropped), and what comes
// back is said at the foot of the page.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cell } from "@pol/app-kit";
import { hookOf, standardKit } from "@pol/ui/testing";
import { domain } from "@pol/ui/words";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Job } from "../src/client/importer.ts";
import type { SleepFace } from "../src/client/page.tsx";
import type { SleepFeed, SleepMine, SleepNight, SleepShare } from "../src/model.ts";
import { dayOf } from "../src/score.ts";
import * as data from "./screens/data.ts";

vi.hoisted(() => {
  process.env.TZ = "UTC";
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});

const { SleepPage } = await import("../src/client/page.tsx");

beforeEach(() => {
  vi.useFakeTimers({ now: data.NOW, toFake: ["Date"] });
});

afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
});

function mine(): SleepMine {
  const nights = new Map(data.NIGHTS.map((n) => [n.day, n as SleepNight]));
  const days = [...nights.keys()];
  return {
    loaded: true,
    broken: false,
    meta: data.META,
    days,
    nights: new Map(days.map((d) => [d, dayOf(nights.get(d) as SleepNight, nights)])),
  };
}

type Actions = Pick<SleepFace, "importFile" | "wipe" | "share" | "say" | "off">;

/** The page at `sub` with the made-up data, its actions `over` (each says what it was asked), and what it said and where it went. */
async function draw(sub = "", over: Partial<Actions> = {}) {
  const asked: unknown[][] = [];
  const toasts: [string, boolean | undefined][] = [];
  const went: string[] = [];
  const note =
    <A extends unknown[], R>(name: string, answer: R) =>
    async (...args: A): Promise<R> => {
      asked.push([name, ...args]);
      return answer;
    };
  const actions: Actions = {
    importFile: note("importFile", 2),
    wipe: note("wipe", undefined),
    share: note("share", true),
    say: note("say", true),
    off: note("off", true),
    ...over,
  };
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  const kit = standardKit({
    useMe: hookOf({ did: data.ME }),
    useCity: hookOf({ did: data.CITY, name: data.CITY_NAME, loaded: true, resident: true, roles: [] }),
    useApps: hookOf([{ id: "s", name: "sleep", title: "睡眠", publisher: "pol", enabled: true }]),
    go: (address: string) => void went.push(address),
    toast: (text: string, bad?: boolean) => void toasts.push([text, bad]),
  });
  const feed: SleepFeed = { city: data.CITY, shares: data.FEED as readonly SleepShare[] };
  await act(async () =>
    root.render(
      <SleepPage
        {...kit}
        sub={sub}
        useMine={hookOf(cell(mine()))}
        useFeed={hookOf(cell(feed))}
        useJob={hookOf(cell<Job | null>(null))}
        {...actions}
        t={domain("sleep")}
      />,
    ),
  );
  return { box, asked, toasts, went };
}

const press = async (box: HTMLElement, selector: string, text?: string): Promise<void> => {
  const found = [...box.querySelectorAll<HTMLElement>(selector)].find((x) => text === undefined || x.textContent === text);
  if (!found) throw new Error(`nothing to press: ${selector} ${text ?? ""}`);
  await act(async () => found.click());
};

test("sharing the night or the week reaches the model; a night shared can be taken back", async () => {
  const { box, asked } = await draw();
  expect(box.querySelector(".sl-to")?.textContent).toBe(`发送至「${data.CITY_NAME}」`);
  await press(box, ".sl-share .btn.primary", "分享");
  await press(box, ".sl-seg button", "本周");
  expect(box.querySelector(".sl-preview")?.textContent).toContain("6 夜");
  await press(box, ".sl-share .btn.primary", "分享");
  // The night before, which the person shared: it is marked so, and taken back by the id the feed shows it under.
  await press(box, ".sl-seg button", "当夜");
  await press(box, ".sl-daynav button");
  expect(box.querySelector(".sl-share .chip.ok")?.textContent).toBe("已分享");
  await press(box, ".sl-share .link.danger", "撤回");
  expect(asked).toEqual([
    ["share", "night", "2026-11-18"],
    ["share", "week", "2026-11-18"],
    ["off", data.MY_SHARE],
  ]);
});

test("what an action throws is said at the foot of the page, as bad news", async () => {
  const { box, toasts } = await draw("", {
    share: async () => {
      throw new Error("仅本城居民可分享");
    },
  });
  await press(box, ".sl-share .btn.primary", "分享");
  expect(toasts).toEqual([["仅本城居民可分享", true]]);
  // The button is not left busy.
  expect((box.querySelector(".sl-share .btn.primary") as HTMLButtonElement).disabled).toBe(false);
});

test("a file picked or dropped is imported; how many nights were new, or why it could not be read, is said", async () => {
  let answer: () => Promise<number | null> = async () => 2;
  const { box, asked, toasts } = await draw("", {
    importFile: async (file) => {
      asked.push(["importFile", file]);
      return answer();
    },
  });
  const input = box.querySelector(".sl-import input[type=file]") as HTMLInputElement;
  const pick = async (file: File): Promise<void> => {
    Object.defineProperty(input, "files", { value: [file], configurable: true });
    await act(async () => void input.dispatchEvent(new Event("change", { bubbles: true })));
  };
  const one = new File(["<?xml"], "export.zip");
  await pick(one);
  answer = async () => 0;
  await pick(new File(["<?xml"], "again.zip"));
  answer = async () => {
    throw new Error("文件中没有睡眠数据");
  };
  await pick(new File(["x"], "steps.xml"));
  // An import already under way: nothing more is said.
  answer = async () => null;
  await pick(new File(["x"], "twice.zip"));
  expect(asked.map(([, f]) => (f as File).name)).toEqual(["export.zip", "again.zip", "steps.xml", "twice.zip"]);
  expect(toasts).toEqual([
    ["已导入 2 夜", undefined],
    ["没有新数据", undefined],
    ["文件中没有睡眠数据", true],
  ]);

  // Dropped on the page: the same.
  answer = async () => 1;
  const frame = box.querySelector(".sl-frame") as HTMLElement;
  const drop = new Event("drop", { bubbles: true, cancelable: true });
  const dropped = new File(["<?xml"], "dropped.xml");
  Object.defineProperty(drop, "dataTransfer", { value: { types: ["Files"], files: [dropped] } });
  await act(async () => void frame.dispatchEvent(drop));
  expect(asked.at(-1)).toEqual(["importFile", dropped]);
  expect(toasts.at(-1)).toEqual(["已导入 1 夜", undefined]);
  expect(box.querySelector(".sl-drop")).toBeNull();
});

test("清除 is asked twice before the nights on this device are forgotten", async () => {
  const { box, asked } = await draw();
  await press(box, ".sl-wipe button", "清除");
  expect(asked).toEqual([]);
  await press(box, ".sl-wipe button", "再次点击以清除");
  expect(asked).toEqual([["wipe"]]);
});

test("a comment is written on a share and the person's own taken back; their own share is taken back and the city's list shown", async () => {
  const { box, asked } = await draw(`s/${data.BOB_SHARE}`);
  const field = box.querySelector(".sl-sayform textarea") as HTMLTextAreaElement;
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
  await act(async () => {
    setter?.call(field, "  也想早睡  ");
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => void field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
  expect(field.value).toBe("");
  await press(box, ".sl-say .sl-x");
  expect(asked).toEqual([
    ["say", data.BOB_SHARE, "  也想早睡  "],
    ["off", `${data.ME}~c2`],
  ]);
  document.body.replaceChildren();

  const mineOpen = await draw(`s/${data.MY_SHARE}`);
  await press(mineOpen.box, ".sl-dcard .link.danger", "撤回");
  expect(mineOpen.asked).toEqual([["off", data.MY_SHARE]]);
  expect(mineOpen.went).toEqual(["/sleep/city"]);
});

test("wide and quiet, the person's part and the city's are one column, one under the other; no line is cut short", () => {
  const css = readFileSync(join(import.meta.dirname, "../src/client/sleep.css"), "utf8");
  expect(css).toMatch(/\.sl\[data-quiet\] \{ grid-template-columns: minmax\(0, 1fr\);[^}]*grid-template-areas: "top" "me" "city";/);
  expect(css).not.toMatch(/text-overflow:\s*ellipsis/);
});
