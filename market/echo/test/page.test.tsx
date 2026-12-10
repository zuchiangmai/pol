// @vitest-environment happy-dom

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cell } from "@pol/app-kit";
import { appWords } from "@pol/locale/words";
import type { CityNow } from "@pol/ui";
import { hookOf } from "@pol/ui/testing";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import type { EchoProps } from "../src/client/page.tsx";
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
  if (root) {
    act(() => root?.unmount());
    root = undefined;
    document.body.replaceChildren();
  }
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
    t: appWords("echo"),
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

test("NewWatchSheet imports untracked calendar events, launches one-step discovery for coordinators, parses seed links, and opens rules sheet", async () => {
  const untrackedState: Echo = {
    ...makeCoordinatorEcho(),
    untrackedEvents: [
      {
        id: "did:zu:host~ethcm",
        title: "ETHChiangmai 2026 主舞台",
        start: Date.UTC(2026, 10, 20, 10, 0),
        end: Date.UTC(2026, 10, 20, 18, 0),
        tz: "UTC",
        place: "4Seas Main Hall",
        about: "Public goods summit",
        scope: "",
        speakers: ["Vitalik"],
        canManage: true,
        came: 88,
        registered: 110,
      },
      {
        id: "did:zu:host~secret",
        title: "内部闭门会",
        start: Date.UTC(2026, 10, 21, 10, 0),
        end: null,
        tz: "UTC",
        place: "Room B",
        about: "",
        scope: "link",
        speakers: [],
        canManage: true,
        came: 0,
        registered: 0,
      },
    ],
    residents: [{ did: "did:zu:resident", handle: "ada" }],
  };

  const { asked, went } = await draw("new", untrackedState);
  const sheet = document.body.querySelector(".ec-sheet-wide");
  expect(sheet).not.toBeNull();
  expect(sheet?.textContent).not.toContain("个体");
  expect(sheet?.textContent).toContain("ETHChiangmai 2026 主舞台");
  expect(sheet?.textContent).toContain("私密活动禁搜");

  const importCards = [...(sheet?.querySelectorAll<HTMLButtonElement>(".ec-import-card") ?? [])];
  expect(importCards[1]?.disabled).toBe(true);
  await press(importCards[0]);

  const createAndScanBtn = [...(sheet?.querySelectorAll("button.ec-btn") ?? [])].find((b) => b.textContent?.includes("创建并启动首轮调研"));
  expect(createAndScanBtn).toBeDefined();
  await press(createAndScanBtn);

  expect(asked.some((c) => c[0] === "saveWatch")).toBe(true);
  expect(asked.some((c) => c[0] === "listenWatch" && c[1] === "did:zu:coord~new-watch")).toBe(true);
  expect(went).toContain("/echo/w/ethchiangmai-2026-new-watch");

  const { asked: seedAsked } = await draw("new", makeCoordinatorEcho());
  const seedSheet = document.body.querySelector(".ec-sheet-wide");
  const linkModeBtn = [...(seedSheet?.querySelectorAll("button.ec-seg-btn") ?? [])].find((b) =>
    b.textContent?.includes("粘贴首发链接立项"),
  );
  await press(linkModeBtn);
  const snippetInput = seedSheet?.querySelector<HTMLInputElement>('input[placeholder*="粘贴带链接的分享文案"]');
  expect(snippetInput).not.toBeNull();
  if (snippetInput) {
    await fillInput(
      snippetInput,
      "清迈数字游牧与重建附近对谈实录 https://www.xiaohongshu.com/explore/67248000000000001a2b3c4d 复制后打开【小红书】查看笔记！",
    );
  }
  const extractBtn = [...(seedSheet?.querySelectorAll("button.ec-btn") ?? [])].find((b) => b.textContent?.includes("提取标题与链接"));
  await press(extractBtn);
  expect(seedSheet?.textContent).toContain("已识别 小红书 首发链接");
  const manualCreateBtn = [...(seedSheet?.querySelectorAll("button.ec-btn") ?? [])].find((b) => b.textContent?.includes("仅建单手动贴链"));
  await press(manualCreateBtn);
  expect(seedAsked.some((c) => c[0] === "addLink" && c[1] === "did:zu:coord~new-watch")).toBe(true);

  await draw("rules", untrackedState);
  const rulesSheet = document.body.querySelector(".ec-sheet-wide");
  expect(rulesSheet?.textContent).toContain("不触发不入列");
});

test("ordinary resident NewWatchSheet guards public event creation, builds visual creator handles, and 0-turnout event report omits empty turnout panels", async () => {
  const residentState = makeEchoState({ me: "did:zu:r9", viewerRole: "resident", steward: false });
  const { asked } = await draw("new", residentState);
  const sheet = document.body.querySelector(".ec-sheet-wide");
  expect(sheet?.textContent).toContain("已自动绑定你的当前城邦身份");

  const eventTab = [...(sheet?.querySelectorAll<HTMLButtonElement>(".ec-kind-card") ?? [])][0];
  await press(eventTab);
  expect(sheet?.textContent).toContain("权限规则：普通居民不能直接新建公共事件追踪单");

  const switchCreatorBtn = [...(sheet?.querySelectorAll("button.ec-btn") ?? [])].find((b) => b.textContent?.includes("切换至创作者追踪"));
  await press(switchCreatorBtn);

  const nameInput = sheet?.querySelector<HTMLInputElement>('input[placeholder*="ZuChiangMai"]');
  const handleInput = sheet?.querySelector<HTMLInputElement>('input[placeholder*="个人主页链接"]');
  expect(nameInput).not.toBeNull();
  expect(handleInput).not.toBeNull();
  if (nameInput) await fillInput(nameInput, "Ada Resident");
  if (handleInput) await fillInput(handleInput, "https://x.com/ada_zuzalu");
  const addHandleBtn = [...(sheet?.querySelectorAll("button.ec-btn") ?? [])].find((b) => b.textContent?.includes("+ 添加账号"));
  await press(addHandleBtn);
  expect(sheet?.textContent).toContain("@ada_zuzalu");

  const createBtn = [...(sheet?.querySelectorAll("button.ec-btn.primary") ?? [])][0];
  await press(createBtn);
  const savedInput = asked.find((c) => c[0] === "saveWatch")?.[1] as {
    kind: string;
    did?: string;
    handles?: { pf: string; handle: string }[];
  };
  expect(savedInput?.kind).toBe("creator");
  expect(savedInput?.did).toBe("did:zu:r9");
  expect(savedInput?.handles).toContainEqual({ pf: "x", handle: "ada_zuzalu", url: "https://x.com/ada_zuzalu" });

  const talkId = residentState.events[0]?.id ?? "did:zu:host~talk";
  const orig = residentState.reports.get(talkId) as EchoEventReport;
  const zeroTurnout = { ...orig.turnout, all: 0, came: 0, walk: 0, scan: 0, manual: 0, registered: 0, rate: null, absent: 0, regBins: [] };
  const zeroCity = { ...orig.city, total: 0, retained: false };
  const origWatch = residentState.watchReports.get(talkId);
  const zeroState: Echo = {
    ...residentState,
    reports: new Map([[talkId, { ...orig, turnout: zeroTurnout, city: zeroCity }]]),
    watchReports: new Map(
      origWatch && origWatch.kind === "event" ? [[talkId, { ...origWatch, turnout: zeroTurnout, city: zeroCity }]] : [],
    ),
  };
  const { box } = await draw(`e/${encodeURIComponent(talkId)}`, zeroState);
  expect(box.textContent).not.toContain("报名节奏与到场结构");
  expect(box.textContent).not.toContain("城内反链与沉淀");
  expect(box.textContent).not.toContain("到场签到");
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

test("Published Posts, Accounts, and Hot Topics views render follow-up snapshot sheet, independent platform accounts, and Live viewpoints", async () => {
  const { box: postsBox } = await draw("posts");
  expect(postsBox.textContent).toContain("已发内容与后续表现");
  expect(postsBox.textContent).toContain("ZuChiangMai Autumn Residency Open");
  const firstRow = postsBox.querySelector(".ec-followup-row");
  expect(firstRow).not.toBeNull();
  await press(firstRow);
  const followupSheet = document.body.querySelector(".ec-sheet-wide");
  expect(followupSheet?.textContent).toContain("后续流量快照曲线");
  expect(followupSheet?.textContent).toContain("正负向倾向与观点归纳");

  const { box: accBox, went } = await draw("accounts");
  expect(accBox.textContent).toContain("独立平台账号");
  expect(accBox.textContent).toContain("@zuchiangmai");
  expect(accBox.textContent).toContain("@4Seas清迈");
  const accRow = accBox.querySelector(".ec-acc-row");
  await press(accRow);
  expect(went.some((u) => u.startsWith("/echo/accounts/"))).toBe(true);

  const { box: topicsBox } = await draw("topics");
  expect(topicsBox.textContent).toContain("正负向倾向与观点归纳");
  expect(topicsBox.textContent).toContain("正向");
});
