// @vitest-environment happy-dom

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cell } from "@pol/app-kit";
import { domain } from "@pol/locale/words";
import type { CityNow } from "@pol/ui";
import { hookOf } from "@pol/ui/testing";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import type { EchoProps } from "../src/client/face.ts";
import type { Echo, EchoEventReport } from "../src/model.ts";
import { CREATOR_WATCH, makeEchoState } from "./fixtures.ts";

vi.hoisted(() => {
  process.env.TZ = "UTC";
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});

const { EchoPage } = await import("../src/client/page.tsx");
const { echoStore } = await import("../src/client/store.ts");

const HOME: CityNow = { did: "did:zu:city", name: "Chiang Mai", loaded: true, resident: true, roles: ["coordinator"] };
const CLOSED: CityNow = { ...HOME, closed: Date.UTC(2026, 10, 1) };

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

async function draw(sub: string, echoState: Echo = makeCoordinatorEcho(), overrides: Partial<EchoProps> = {}, city = cell<CityNow>(HOME)) {
  const asked: unknown[][] = [];
  const said: [string, boolean | undefined][] = [];
  const went: string[] = [];
  const box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);

  const echoCell = cell(echoState);
  const prefCell = cell({ period: "30d" as const, sort: "start" as const, intro: false });
  const appsCell = cell([{ name: "echo", title: "回声", icon: "p-echo", color: "ink", path: "/echo" }]);
  const store = echoStore().create();

  const props = {
    useEcho: hookOf(echoCell),
    usePref: hookOf(prefCell),
    useStore: hookOf(store),
    actions: store.actions,
    useApps: hookOf(appsCell),
    useCity: hookOf(city),
    useName: () => ({ name: "Ada" }),
    useFile: () => undefined,
    renderSlot: () => null,
    renderFactorySlot: (_name: string, _p: object, opts?: { fallback?: ReactNode }) => opts?.fallback ?? null,
    setPref: async (...args: unknown[]) => void asked.push(["setPref", ...args]),
    saveSeed: async (...args: unknown[]) => void asked.push(["saveSeed", ...args]),
    saveWatch: async (...args: unknown[]) => {
      asked.push(["saveWatch", ...args]);
      return "did:zu:coord~new-watch";
    },
    saveEventStructure: async (...args: unknown[]) => void asked.push(["saveEventStructure", ...args]),
    addLink: async (...args: unknown[]) => void asked.push(["addLink", ...args]),
    judge: async (...args: unknown[]) => void asked.push(["judge", ...args]),
    revisit: async () => 1,
    keep: async (...args: unknown[]) => void asked.push(["keep", ...args]),
    saveNote: async (...args: unknown[]) => void asked.push(["saveNote", ...args]),
    publishNote: async (...args: unknown[]) => void asked.push(["publishNote", ...args]),
    suggest: async () => ["协议夜谈 清迈"],
    listen: async (...args: unknown[]) => void asked.push(["listen", ...args]),
    listenWatch: async (...args: unknown[]) => void asked.push(["listenWatch", ...args]),
    stop: async (...args: unknown[]) => void asked.push(["stop", ...args]),
    refreshService: async () => {},
    setProviderKey: async (...args: unknown[]) => void asked.push(["setProviderKey", ...args]),
    saveCaps: async (...args: unknown[]) => void asked.push(["saveCaps", ...args]),
    shareCard: async (_r: EchoEventReport, ratio: string) => `data:image/png;base64,${ratio}`,
    keys: () => () => {},
    print: () => void asked.push(["print"]),
    backTo: (fallback: string) => fallback,
    toast: (msg: string, bad?: boolean) => void said.push([msg, bad]),
    go: (to: string) => void went.push(to),
    sub,
    t: domain("echo"),
    ...overrides,
  } as unknown as EchoProps;

  await act(async () => root?.render(createElement(EchoPage, props)));
  await settle();
  return { box, asked, said, went, store };
}

const press = async (el: Element | null | undefined): Promise<void> => {
  await act(async () => (el as HTMLElement).click());
  await settle();
};

const fillInput = async (el: HTMLInputElement | HTMLTextAreaElement, value: string): Promise<void> => {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
  await act(async () => {
    setter?.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await settle();
};

test("unified workspace tags items strictly as 事件 / 创作者 without 个体, omits topbar 贴入链接, and switches to Creator view", async () => {
  const { box } = await draw("");

  expect(box.textContent).not.toContain("个体");
  const topbar = box.querySelector(".ec-topbar");
  expect(topbar?.textContent).not.toContain("贴入链接");

  const railSegLabels = [...box.querySelectorAll(".ec-rail-seg .ec-seg-btn")].map((b) => b.textContent);
  expect(railSegLabels).toEqual(["全部", "事件", "创作者"]);

  const kindTags = [...box.querySelectorAll(".ec-rail .ec-kind-tag")].map((el) => el.textContent);
  expect(kindTags).toEqual(["事件", "创作者"]);

  const creatorCardBtn = [...box.querySelectorAll(".ec-watch-select")].find((b) => b.textContent?.includes("ZuChiangMai"));
  await press(creatorCardBtn);

  expect(box.querySelector(".ec-stage")?.textContent).toContain("创作者原发");
  expect(box.querySelector(".ec-stage")?.textContent).toContain("外部独立回声");
  expect(box.querySelector(".ec-stage")?.textContent).toContain("回声放大倍数");
  expect(box.querySelector(".ec-stage")?.textContent).toContain("各篇原发作品激起的回响");
  expect(box.querySelector("#post-ledger .ec-add-link")).not.toBeNull();
});

test("creator watch hides inline 贴入链接 for ordinary residents, while allowing the bound did:zu creator and coordinators", async () => {
  const creatorId = encodeURIComponent(CREATOR_WATCH.id);

  const ordinaryResident = makeEchoState({ viewerRole: "resident", steward: false, me: "did:zu:other-resident" });
  const { box: boxDenied } = await draw(`w/${creatorId}`, ordinaryResident);
  expect(boxDenied.querySelector("#post-ledger")).not.toBeNull();
  expect(boxDenied.querySelector("#post-ledger .ec-add-link")).toBeNull();

  const boundCreator = makeEchoState({ viewerRole: "resident", steward: false, me: "did:zu:zuchiangmai" });
  const { box: boxAllowed, asked } = await draw(`w/${creatorId}`, boundCreator);
  const form = boxAllowed.querySelector("#post-ledger .ec-add-link") as HTMLFormElement | null;
  expect(form).not.toBeNull();

  const urlInput = form?.querySelector("input.ec-input") as HTMLInputElement;
  await fillInput(urlInput, "https://x.com/zuchiangmai/status/202");
  await act(async () => {
    form?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
  await settle();
  expect(asked).toContainEqual(["addLink", CREATOR_WATCH.id, "https://x.com/zuchiangmai/status/202", { role: "person" }]);
});

test("event watch renders 这个事的过程, 讨论度, 不同的观点, inline 贴入链接 inside #post-ledger, and saves refined stages", async () => {
  const rawId = "did:zu:host~talk";
  const talkId = encodeURIComponent(rawId);
  const { box, asked } = await draw(`e/${talkId}`);

  expect(box.textContent).toContain("城内反链与沉淀");
  expect(box.textContent).toContain("How do signatures sync?");
  expect(box.textContent).toContain("这个事的过程");
  expect(box.textContent).toContain("讨论度");
  expect(box.textContent).toContain("不同的观点");
  expect(box.textContent).toContain("收录帖子单子");
  expect(box.querySelector("#post-ledger .ec-add-link")).not.toBeNull();

  const firstKpi = box.querySelector(".ec-kpi-card.interactive");
  await press(firstKpi);
  expect(box.textContent).toContain("口径：");

  const editProcessBtn = [...box.querySelectorAll("button.ec-btn")].find((b) => b.textContent === "微调过程");
  expect(editProcessBtn).toBeDefined();
  await press(editProcessBtn);

  const saveProcessBtn = [...box.querySelectorAll("button.ec-btn")].find((b) => b.textContent === "保存过程");
  expect(saveProcessBtn).toBeDefined();
  await press(saveProcessBtn);
  expect(asked.some((call) => call[0] === "saveEventStructure" && call[1] === rawId)).toBe(true);
});

test("pulse overview shows period pulse, resident self-hosted rate, and switches period & sort; closed city hides 渠道与配额 and 待确认", async () => {
  const { box, asked } = await draw("pulse");
  expect(box.textContent).toContain("居民发起 100%");
  expect(box.querySelector("svg.ec-spark")).not.toBeNull();
  expect(box.querySelector(".ec-th")).toBeNull();

  const btn90 = [...box.querySelectorAll(".ec-seg-btn")].find((b) => b.textContent?.includes("近 90 天"));
  await press(btn90);
  expect(asked).toContainEqual(["setPref", "period", "90d"]);

  const city = cell<CityNow>(CLOSED);
  const { box: closedBox } = await draw("pulse", makeCoordinatorEcho(), {}, city);
  expect(closedBox.querySelector('a[href="/echo/settings"]')).toBeNull();
  expect(closedBox.querySelector(".ec-todo-strip")).toBeNull();
  expect(closedBox.querySelector("svg.ec-spark")).not.toBeNull();
  await act(async () => city.set(HOME));
  expect(closedBox.querySelector('a[href="/echo/settings"]')).not.toBeNull();
  expect(closedBox.querySelector(".ec-todo-strip")).not.toBeNull();
});

test("NewWatchSheet offers strictly 事件 and 创作者 without 个体 and creates a watch", async () => {
  const { asked, went } = await draw("new");
  const sheet = document.body.querySelector(".ec-sheet-wide");
  expect(sheet).not.toBeNull();
  expect(sheet?.textContent).not.toContain("个体");

  const segLabels = [...(sheet?.querySelectorAll(".ec-seg-btn") ?? [])].map((b) => b.textContent);
  expect(segLabels).toEqual(["事件", "创作者"]);

  const titleInput = sheet?.querySelector("input.ec-input") as HTMLInputElement;
  await fillInput(titleInput, "Sandbox × 项飙：重建「附近」");
  const createBtn = [...(sheet?.querySelectorAll("button.ec-btn") ?? [])].find((b) => b.textContent === "创建追踪单");
  await press(createBtn);

  expect(asked.some((c) => c[0] === "saveWatch")).toBe(true);
  expect(went).toContain("/echo/w/did%3Azu%3Acoord~new-watch");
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

test("in a closed city an event's report shows its echoes and no way to change them, with one line why; the note kept on this device stays", async () => {
  const talkId = encodeURIComponent("did:zu:host~talk");
  const city = cell<CityNow>(CLOSED);
  const { box } = await draw(`e/${talkId}/check`, makeCoordinatorEcho(), {}, city);
  expect(box.textContent).toContain("Great protocol night!");
  expect(box.textContent).toContain("How do signatures sync?");
  expect(box.querySelector(".ec-report-actions .ec-muted")?.textContent).toBe("这座城已关闭，不能再更改这场活动的回声。");
  const labels = (): string[] => [...box.querySelectorAll(".ec-report-actions > *, .ec-btn-row > *")].map((b) => b.textContent ?? "");
  expect(labels().some((l) => l.startsWith("待确认") || l === "种子与检索" || l === "刷新快照" || l === "公开收入活动档案")).toBe(false);
  expect(labels()).toContain("分享卡");
  expect(labels()).toContain("保存本机草稿");
  expect(box.querySelector(".ec-add-link")).toBeNull();
  expect(box.querySelector(".ec-ev-ops")).toBeNull();
  expect(document.body.querySelector(".ec-sheet-wide")).toBeNull();
  await act(async () => city.set(HOME));
  expect(box.querySelector(".ec-report-actions .ec-muted")).toBeNull();
  expect(box.querySelector(".ec-add-link")).not.toBeNull();
  expect(box.querySelector(".ec-ev-ops")).not.toBeNull();
  expect(labels()).toContain("公开收入活动档案");
  expect(document.body.querySelector(".ec-sheet-wide")).not.toBeNull();
});
