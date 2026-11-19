// @vitest-environment happy-dom
//
// 睡眠's page as the device draws it: V0.2's view, given what the app hands
// over, shows the nights kept on this device and the residents' shares, and
// its actions reach the app.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { SleepApi, SleepNight, SleepShare, SleepSpan } from "@pol/app-kit/views/sleep";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import type { ViewOs } from "../../src/os.ts";
import { views } from "../../src/views/sleep/index.ts";

// The tests read V0.2's source words: the person here writes Simplified Chinese.
vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

// React's test helper: updates inside act() are drawn before it returns.
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];
function cleanup(): void {
  for (const root of roots.splice(0)) act(() => root.unmount());
  document.body.replaceChildren();
}

afterEach(cleanup);

const settle = async (): Promise<void> => {
  await act(async () => {
    for (let i = 0; i < 3; i++) await new Promise<void>((resolve) => setTimeout(resolve, 20));
  });
};

/** The shell's side, as far as this view asks: the city the person lives in, and where `go` was asked to lead. */
function shell(): ViewOs & { readonly went: string[] } {
  const went: string[] = [];
  const city = { id: "did:zu:city", name: "测试城", member: true };
  const os = {
    app: "sleep",
    manifest: { id: "sleep", name: "睡眠", reads: [], frame: "own" },
    me: () => ({ id: "did:zu:me", name: "" }),
    name: (did: string) => `…${did.slice(-6)}`,
    who: (did: string) => did,
    seat: () => null,
    file: async () => undefined,
    title: () => "睡眠",
    toast: () => {},
    go: (path: string) => void went.push(path),
    sheet: () => () => {},
    onBatch: () => () => {},
    versionOf: () => 0,
    city: { now: () => city, ready: () => true, on: () => () => {} },
    circle: { on: () => () => {} },
    went,
  };
  return os as unknown as ViewOs & { readonly went: string[] };
}

/** Draws 睡眠's page at `sub`, loaded as the shell loads it. */
async function draw(api: SleepApi, sub = "", os = shell()): Promise<HTMLElement> {
  const entry = views.sleep;
  if (!entry) throw new Error("no sleep view");
  const Page = await entry.load();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  act(() => root.render(<Page os={os} api={api as never} sub={sub} renderSlot={(() => null) as never} />));
  await settle();
  return container;
}

const HOUR = 3_600_000;

/** A night of `hours` asleep, waking at 07:00 UTC on `day`, in light sleep throughout. */
function night(day: string, hours: number): SleepNight {
  const e = Date.parse(`${day}T07:00:00Z`);
  const minutes = hours * 60;
  return {
    day,
    s: e - hours * HOUR,
    e,
    off: 0,
    src: "Watch",
    asleep: minutes,
    awake: 0,
    light: minutes,
    deep: 0,
    rem: 0,
    eff: 0.95,
    mid: 180 - minutes / 2,
    segs: [[0, minutes, 1]],
  };
}

/** The app's side, kept in memory: three nights, one neighbour's share in the city. */
function app() {
  const listeners = new Set<() => void>();
  const nights = new Map([night("2026-11-16", 8), night("2026-11-17", 7.5), night("2026-11-18", 6)].map((n) => [n.day, n]));
  const shared: [SleepSpan, string][] = [];
  const feed: SleepShare[] = [
    {
      id: "did:zu:neighbour~2026-11-18",
      by: "did:zu:neighbour",
      at: Date.UTC(2026, 10, 18, 8),
      body: { span: "night", day: "2026-11-18", score: 88, hours: 7.5, regular: 90 },
      says: [{ id: "did:zu:me~c1", by: "did:zu:me", at: Date.UTC(2026, 10, 18, 9), body: { text: "早睡早起" }, pending: true }],
      pending: false,
    },
  ];
  const api: SleepApi = {
    me: "did:zu:me",
    nights: () => nights,
    loaded: () => true,
    broken: () => false,
    meta: () => ({ at: Date.UTC(2026, 10, 18, 9), kind: "apple", n: 3 }),
    watch(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    feed: (city) => (city === "did:zu:city" ? feed : []),
    keep: async () => 0,
    wipe: async () => {},
    async share(span, day) {
      shared.push([span, day]);
      return true;
    },
    say: async () => true,
    off: async () => true,
  };
  return { api, shared };
}

test("V0.2's sleep page shows the last night kept on this device, the week and the import", async () => {
  const box = await draw(app().api);

  expect(box.querySelector(".sl-top h1")?.textContent).toBe("睡眠");
  expect(box.querySelector(".sl-lock")?.textContent).toBe("本机");
  expect(box.querySelector(".sl")?.getAttribute("data-tab")).toBe("me");
  // The last night: 6 hours asleep, its index from length and continuity (no regularity with two nights before).
  expect(box.querySelector(".sl-dur")?.textContent).toBe("6 小时");
  expect(box.querySelector(".sl-dial .n")?.textContent).toBe("76");
  expect(box.querySelector(".sl-span")?.textContent).toBe("01:00 – 07:00");
  // The week: three nights, each a bar; a bar's length is said with its day, in the one way a length is written, and
  // the mean too. No length is a bare number.
  expect(box.querySelector(".sl-cardhead .sl-badge")?.textContent).toBe("92");
  const said = [...box.querySelectorAll(".sl-bar")].map((b) => b.getAttribute("aria-label") ?? "").filter((l) => l.includes("小时"));
  expect(said.map((l) => l.replace(/^.* (?=\d+ 小时)/, ""))).toEqual(["8 小时", "7 小时 30 分", "6 小时"]);
  expect(box.querySelector(".sl-card > .meta")?.textContent).toBe("平均 7 小时 10 分");
  expect(box.querySelector(".sl-preview")?.textContent).toContain("6 小时");
  expect(box.querySelector(".sl-me")?.textContent).not.toMatch(/\d\.\d/);
  expect(box.querySelector(".sl-import button")?.textContent).toBe("导入");
  // Apple's Health app by the name 健康 uses for it.
  expect(box.querySelector(".sl-import .meta")?.textContent).toContain("Apple 健康");
  expect(box.textContent).not.toContain("苹果");

  // A step back to the night before.
  await act(async () => (box.querySelector(".sl-daynav button") as HTMLButtonElement).click());
  expect(box.querySelector(".sl-dur")?.textContent).toBe("7 小时 30 分");
});

test("a stage the night has no minutes of is not listed: no 「快速眼动 0 分」", async () => {
  const { api } = app();
  const nights = new Map(api.nights());
  const last = nights.get("2026-11-18") as SleepNight;
  // 6 hours: 1 deep, 5 light, no REM, no time awake.
  nights.set("2026-11-18", { ...last, deep: 60, light: 300, rem: 0, awake: 0 });
  const box = await draw({ ...api, nights: () => nights });
  expect([...box.querySelectorAll(".sl-stages li")].map((li) => li.textContent)).toEqual(["深睡1 小时", "浅睡5 小时"]);
  expect(box.querySelector(".sl-stages")?.textContent).not.toContain("快速眼动");
  expect(box.querySelector(".sl-stages")?.textContent).not.toContain("0 分");
});

test("with no night kept, the page says so and draws no empty index", async () => {
  const { api } = app();
  const box = await draw({ ...api, nights: () => new Map() });
  expect(box.querySelector(".sl-say-one")?.textContent).toBe("暂无睡眠数据");
  expect(box.querySelector(".sl-dial")).toBeNull();
  expect(box.querySelector(".sl-hero")?.textContent).not.toContain("指数");
});

test("sharing a night reaches the app; V0.2's links move within the app", async () => {
  const { api, shared } = app();
  const os = shell();
  const box = await draw(api, "", os);

  const share = box.querySelector(".sl-share .btn.primary") as HTMLButtonElement;
  expect(share.textContent).toBe("分享");
  expect(box.querySelector(".sl-to")?.textContent).toBe("发送至「测试城」");
  await act(async () => share.click());
  await settle();
  expect(shared).toEqual([["night", "2026-11-18"]]);

  // The 城内 tab is V0.2's link /sleep/city: it moves within the app and does not load a page.
  const tab = [...box.querySelectorAll(".sl-tabs a")].find((a) => a.textContent === "城内") as HTMLAnchorElement;
  const click = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 });
  act(() => void tab.dispatchEvent(click));
  expect(click.defaultPrevented).toBe(true);
  expect(os.went).toEqual(["sleep/city"]);
});

test("the city tab lists the residents' shares and opens one with its comments", async () => {
  const { api } = app();
  const box = await draw(api, "city");
  expect(box.querySelector(".sl")?.getAttribute("data-tab")).toBe("city");
  const row = box.querySelector(".sl-feed .sl-row") as HTMLElement;
  expect(row.querySelector(".sl-badge")?.textContent).toBe("88");
  // A share's hours (to the half hour) are written as a night's length is.
  expect(row.textContent).toContain("7 小时 30 分 · 规律 90");
  expect(row.getAttribute("href")).toBe("/sleep/s/did:zu:neighbour~2026-11-18");
  cleanup();

  const detail = await draw(api, "s/did:zu:neighbour~2026-11-18");
  expect(detail.querySelector(".sl-dcard h2")?.textContent).toBe("…ghbour");
  expect(detail.querySelector(".sl-stats")?.textContent).toContain("7 小时 30 分");
  expect(detail.querySelector(".sl-say p")?.textContent).toBe("早睡早起");
  // Written here and not yet kept by the city: the comment says so.
  expect(detail.querySelector(".sl-say .unsent")).not.toBeNull();
});

test("with nothing shared in the city, the page is one column with the city's note under the person's own", async () => {
  const { api } = app();
  // A share in the city: wide, the city has its own column.
  const shared = await draw(api);
  expect(shared.querySelector(".sl")?.hasAttribute("data-quiet")).toBe(false);
  cleanup();

  // Nothing shared: quiet, and the note is still there, in the city's part.
  const none = await draw({ ...api, feed: () => [] });
  expect(none.querySelector(".sl")?.hasAttribute("data-quiet")).toBe(true);
  expect(none.querySelector(".sl-city .empty")?.textContent).toBe("城内暂无分享");
  cleanup();

  // A share opened is never quiet.
  const opened = await draw(api, "s/did:zu:neighbour~2026-11-18");
  expect(opened.querySelector(".sl")?.hasAttribute("data-quiet")).toBe(false);

  // Wide and quiet, sleep.css puts 我 and 城内 in one column, one under the other; and no line is cut short.
  const css = readFileSync(join(import.meta.dirname, "../../src/views/sleep/sleep.css"), "utf8");
  expect(css).toMatch(/\.sl\[data-quiet\] \{ grid-template-columns: minmax\(0, 1fr\);[^}]*grid-template-areas: "top" "me" "city";/);
  expect(css).not.toMatch(/text-overflow:\s*ellipsis/);
});
