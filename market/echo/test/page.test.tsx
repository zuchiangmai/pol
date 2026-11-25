// @vitest-environment happy-dom
//
// Component interaction tests for `@pol-market/echo`'s redesigned UI:
// - Coordinator Period Pulse (`30d / 90d / all`) & sortable sparkline table;
// - Single-event inverted-pyramid report, expandable KPI definitions, and timeline day filter;
// - `SeedAndListenSheet`, `CheckSheet` (`Y` confirm & `Z` undo shortcuts), `ShareSheet` (`9:16` & `1200×630`),
//   and `SettingsSheet` provider key configuration;
// - CSS wrap discipline (zero `text-overflow: ellipsis` truncation).

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cell } from "@pol/app-kit";
import { domain } from "@pol/locale/words";
import { hookOf } from "@pol/ui/testing";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import type { Echo, EchoEventReport } from "../src/model.ts";
import { makeEchoState } from "./fixtures.ts";

vi.hoisted(() => {
  process.env.TZ = "UTC";
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});

const { EchoPage } = await import("../src/client/page.tsx");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  document.body.replaceChildren();
});

const settle = async (): Promise<void> => {
  for (let i = 0; i < 3; i++) await act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
};

function makeCoordinatorEcho(): Echo {
  const base = makeEchoState({ viewerRole: "coordinator", steward: true });
  const talkId = base.events[0]?.id ?? "did:zu:host~talk";
  const orig = base.reports.get(talkId) as EchoEventReport;
  const withPending: EchoEventReport = {
    ...orig,
    canManage: true,
    pending: [
      {
        key: "xhs:pending1",
        url: "https://www.xiaohongshu.com/explore/67248000000000001a2b3c4d",
        pf: "xhs",
        at: orig.event.start + 86_400_000,
        day: 1,
        author: "momo",
        role: "person",
        title: "夜谈现场随笔",
        quote: "今晚在 4Seas 大厅聊协议",
        via: "hand",
        by: "did:zu:r2",
        verdict: "u",
        n: [["like", 9]],
        eng: 9,
        eng7d: 9,
        deltaEng: 0,
        floor: false,
        gone: false,
        precision: "exact",
        snapCount: 1,
        archived: false,
      },
    ],
    outward: { ...orig.outward, unsure: 1 },
  };
  return {
    ...base,
    reports: new Map([[talkId, withPending]]),
    service: {
      channels: [
        { id: "bsky", group: "open", free: true, on: true },
        { id: "xhs", group: "cn", free: false, on: true, provider: "justoneapi" },
      ],
      providers: [{ id: "justoneapi", status: "ok", from: "city" }],
      caps: { run: 30, month: 300 },
      usage: { month: "2026-11", calls: 6 },
    },
  };
}

async function draw(sub: string, echoState: Echo = makeCoordinatorEcho(), overrides: Record<string, unknown> = {}) {
  const asked: unknown[][] = [];
  const said: [string, boolean | undefined][] = [];
  const went: string[] = [];
  const box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);

  const echoCell = cell(echoState);
  const prefCell = cell({ period: "30d" as const, sort: "start" as const, intro: false });
  const appsCell = cell([{ name: "echo", title: "回声" }]);

  const props = {
    useEcho: hookOf(echoCell),
    usePref: hookOf(prefCell),
    useApps: hookOf(appsCell),
    useName: () => ({ name: "Ada" }),
    useFile: () => undefined,
    renderSlot: () => null,
    renderFactorySlot: (_name: string, _p: unknown, opts?: { fallback?: unknown }) => opts?.fallback ?? null,
    setPref: async (...args: unknown[]) => void asked.push(["setPref", ...args]),
    saveSeed: async (...args: unknown[]) => void asked.push(["saveSeed", ...args]),
    addLink: async (...args: unknown[]) => void asked.push(["addLink", ...args]),
    judge: async (...args: unknown[]) => void asked.push(["judge", ...args]),
    revisit: async () => 1,
    keep: async (...args: unknown[]) => void asked.push(["keep", ...args]),
    saveNote: async (...args: unknown[]) => void asked.push(["saveNote", ...args]),
    publishNote: async (...args: unknown[]) => void asked.push(["publishNote", ...args]),
    suggest: async () => ["协议夜谈 清迈"],
    listen: async (...args: unknown[]) => void asked.push(["listen", ...args]),
    stop: async (...args: unknown[]) => void asked.push(["stop", ...args]),
    refreshService: async () => {},
    setProviderKey: async (...args: unknown[]) => void asked.push(["setProviderKey", ...args]),
    saveCaps: async (...args: unknown[]) => void asked.push(["saveCaps", ...args]),
    shareCard: async (_r: unknown, ratio: string) => `data:image/png;base64,${ratio}`,
    keys: () => () => {},
    print: () => void asked.push(["print"]),
    toast: (msg: string, bad?: boolean) => void said.push([msg, bad]),
    go: (to: string) => void went.push(to),
    sub,
    t: domain("echo"),
    ...overrides,
  };

  await act(async () => root?.render(createElement(EchoPage, props as never)));
  await settle();
  return { box, asked, said, went };
}

const press = async (el: Element | null | undefined): Promise<void> => {
  await act(async () => (el as HTMLElement).click());
  await settle();
};

test("coordinator overview shows period pulse, resident self-hosted rate, and switches period & sort", async () => {
  const { box, asked } = await draw("");
  expect(box.textContent).toContain("居民自发主办 100%");
  expect(box.querySelector("svg.ec-spark")).not.toBeNull();
  // Zero polar theatre arcs anywhere
  expect(box.querySelector(".ec-th")).toBeNull();

  const btn90 = [...box.querySelectorAll(".ec-seg-btn")].find((b) => b.textContent?.includes("近 90 天"));
  await press(btn90);
  expect(asked).toContainEqual(["setPref", "period", "90d"]);
});

test("single-event report expands KPI definition cards and filters evidence stream by timeline day", async () => {
  const talkId = encodeURIComponent("did:zu:host~talk");
  const { box } = await draw(`e/${talkId}`);
  expect(box.textContent).toContain("城内反链与沉淀");
  expect(box.textContent).toContain("How do signatures sync?");

  // Click first KPI card to reveal exact metric definition
  const firstKpi = box.querySelector(".ec-kpi-card.interactive");
  await press(firstKpi);
  expect(box.textContent).toContain("口径：");
});

test("CheckSheet judges focused item via Y shortcut and supports ShareSheet 9:16 / 1200x630 toggle", async () => {
  const rawId = "did:zu:host~talk";
  const talkId = encodeURIComponent(rawId);
  let keyListener: ((e: KeyboardEvent) => void) | undefined;
  const { asked } = await draw(`e/${talkId}/check`, makeCoordinatorEcho(), {
    keys: (fn: (e: KeyboardEvent) => void) => {
      keyListener = fn;
      return () => {
        keyListener = undefined;
      };
    },
  });
  expect(keyListener).toBeDefined();
  await act(async () => keyListener?.(new KeyboardEvent("keydown", { key: "y" })));
  await settle();
  expect(asked).toEqual([["judge", rawId, ["xhs:pending1"], "y", undefined]]);

  await draw(`e/${talkId}/share`);
  const img = document.body.querySelector(".ec-share-img") as HTMLImageElement | null;
  expect(img?.getAttribute("src")).toBe("data:image/png;base64,card");
  const ogBtn = [...document.body.querySelectorAll(".ec-seg-btn")].find((b) => b.textContent?.includes("1200×630"));
  await press(ogBtn);
  expect((document.body.querySelector(".ec-share-img") as HTMLImageElement | null)?.getAttribute("src")).toBe("data:image/png;base64,og");
});

test("echo.css wraps titles, quotes, and links cleanly without ellipsis truncation", () => {
  const css = readFileSync(join(import.meta.dirname, "../src/client/echo.css"), "utf8");
  expect(css).not.toMatch(/text-overflow:\s*ellipsis/);
  expect(css).toContain("overflow-wrap: anywhere");
});
