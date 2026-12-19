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
    deleteWatch: async (...args: unknown[]) => void asked.push(["deleteWatch", ...args]),
    saveAccount: async (input: {
      readonly accounts: readonly { readonly pf: string; readonly handle: string }[];
      readonly entityIds?: readonly string[];
      readonly newEntityTitle?: string;
    }) => {
      asked.push(["saveAccount", input]);
      return {
        keys: input.accounts.map((a) => `${a.pf}:${a.handle.toLowerCase()}`),
        entityIds: [...(input.entityIds ?? []), ...(input.newEntityTitle ? ["ent-created"] : [])],
      };
    },
    setAccountEntities: async (input: {
      readonly accountKey: string;
      readonly entityIds: readonly string[];
      readonly newEntityTitle?: string;
    }) => {
      asked.push(["setAccountEntities", input]);
      return {
        key: input.accountKey,
        entityIds: [...input.entityIds, ...(input.newEntityTitle ? ["ent-created"] : [])],
      };
    },
    removeAccount: async (...args: unknown[]) => void asked.push(["removeAccount", ...args]),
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

test("3-tab workbench renders strictly 总览 / 账号 / 已发内容 with zero colloquial clutter, switches metric tabs, and opens single account detail", async () => {
  const { box, went } = await draw("");

  const navLabels = [...box.querySelectorAll(".ec-wb-nav .ec-wb-nav-item")].map((el) => el.querySelector("span")?.textContent);
  expect(navLabels).toEqual(["总览", "账号", "已发内容"]);
  expect(box.textContent).not.toContain("热点话题");
  expect(box.textContent).not.toContain("城内脉搏");
  expect(box.textContent).not.toContain("水评");
  expect(box.textContent).not.toContain("爆款");

  const metricTabs = [...box.querySelectorAll<HTMLButtonElement>(".ec-wb-mtab")];
  expect(metricTabs.map((b) => b.querySelector(".ec-wb-mtab-lbl")?.textContent)).toEqual(["浏览", "收藏", "评论态度", "已发内容"]);
  await press(metricTabs[2]);
  expect(metricTabs[2]?.classList.contains("on")).toBe(true);

  const firstAccRow = box.querySelector<HTMLButtonElement>(".ec-wb-acc-row");
  expect(firstAccRow?.textContent).toContain("@zuchiangmai");
  await press(firstAccRow);
  expect(went).toContain("/echo/accounts/x%3Azuchiangmai");
});

test("the daily stack starts with all platforms and isolates two accounts on the same platform", async () => {
  const original = CREATOR_WATCH.confirmed[0];
  if (!original) throw Error("Missing fixture");
  const handles = [
    { pf: "x", handle: "first" },
    { pf: "x", handle: "second" },
    { pf: "ins", handle: "gallery" },
    { pf: "wx", handle: "news" },
  ];
  const at = Date.UTC(2026, 10, 21);
  const watch: typeof CREATOR_WATCH = {
    ...CREATOR_WATCH,
    handles,
    confirmed: handles.map(({ pf, handle }, i) => ({
      ...original,
      author: handle,
      pf,
      role: "own" as const,
      key: `${pf}:${handle}`,
      url: `https://example.org/${handle}`,
      at,
      views: 10 * (i + 1),
      snaps: [{ at, eng: 0, views: 10 * (i + 1) }],
    })),
  };
  const { box } = await draw("", makeEchoState({ watchReports: new Map([[watch.id, watch]]) }));
  const total = () => box.querySelector(".ec-wb-mtab-big")?.textContent;
  const parts = () => [...box.querySelectorAll(".ec-day-part")].map((el) => [el.getAttribute("data-pf"), el.getAttribute("data-value")]);
  expect(total()).toBe("100");
  expect(parts()).toEqual([
    ["x", "30"],
    ["ins", "30"],
    ["wx", "40"],
  ]);
  await press(box.querySelector<HTMLButtonElement>('.ec-platform[data-pf="x"]') ?? undefined);
  expect(total()).toBe("30");
  const picker = box.querySelector<HTMLSelectElement>(".ec-account-select");
  if (!picker) throw Error("No account picker");
  for (const [key, value] of [
    ["x:first", "10"],
    ["x:second", "20"],
  ] as const) {
    await act(async () => {
      picker.value = key;
      picker.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(total()).toBe(value);
    expect(parts()).toEqual([["x", value]]);
  }
  await press(box.querySelector<HTMLButtonElement>('.ec-platform[data-pf="all"]') ?? undefined);
  expect(total()).toBe("100");
  expect(picker.value).toBe("all");
});

test("undated Instagram posts stay in the content list without being assigned a reporting day", async () => {
  const source = CREATOR_WATCH.confirmed[0];
  if (!source) throw Error("Missing fixture");
  const { at: _, ...original } = source;
  const watch: typeof CREATOR_WATCH = {
    ...CREATOR_WATCH,
    handles: [{ pf: "ins", handle: "gallery" }],
    confirmed: [
      {
        ...original,
        pf: "ins",
        author: "gallery",
        role: "own",
        key: "ins:Undated",
        url: "https://www.instagram.com/p/Undated/",
        title: "Undated post",
        views: 234,
      },
    ],
  };
  const state = makeEchoState({ watchReports: new Map([[watch.id, watch]]) });
  const posts = await draw("posts", state);
  expect(posts.box.querySelector(".ec-wb-table")?.textContent).toContain("Undated post");
  const overview = await draw("", state);
  expect(overview.box.querySelector(".ec-day-part")).toBeNull();
});

test("sync shows each channel's progress, why one was skipped, and what the run found, and the button stays busy while it runs", async () => {
  const base = makeCoordinatorEcho();
  const job = (
    state: "running" | "done",
    channels: { id: string; status: "queued" | "running" | "done" | "skipped"; found: number; why?: string }[],
  ) => ({
    event: CREATOR_WATCH.id,
    state,
    at: 1_000,
    calls: 4,
    max: 30,
    found: 3,
    kept: 0,
    unsure: 0,
    excluded: 0,
    channels,
  });
  const running: Echo = {
    ...base,
    jobs: new Map([
      [
        CREATOR_WATCH.id,
        job("running", [
          { id: "wx", status: "done", found: 2 },
          { id: "x", status: "running", found: 0 },
          { id: "xhs", status: "queued", found: 0 },
        ]),
      ],
    ]),
  };
  const live = await draw("", running);
  const panel = live.box.querySelector(".ec-wb-sync");
  expect(panel?.textContent).toContain("正在检索渠道");
  expect(panel?.textContent).toContain("2 条结果");
  expect(panel?.textContent).toContain("检索中");
  expect(panel?.textContent).toContain("等待中");
  expect(panel?.textContent).toContain("请求 4 / 30");
  const syncBtn = [...live.box.querySelectorAll<HTMLButtonElement>("button.ec-btn")].find((b) => b.textContent === "同步中…");
  expect(syncBtn?.disabled).toBe(true);
  expect(live.box.querySelector(".ec-wb-sync-bar.live")).not.toBeNull();

  const finished: Echo = {
    ...base,
    jobs: new Map([
      [
        CREATOR_WATCH.id,
        job("done", [
          { id: "wx", status: "done", found: 0 },
          { id: "x", status: "skipped", found: 0, why: "no key configured" },
        ]),
      ],
    ]),
  };
  const done = await draw("", finished);
  const doneText = done.box.querySelector(".ec-wb-sync")?.textContent ?? "";
  expect(doneText).toContain("已完成");
  expect(doneText).toContain("已跳过 · 未配置密钥");
  expect(doneText).toContain("没有找到新内容");
  expect(done.box.querySelector(".ec-wb-sync-bar.live")).toBeNull();
  await press([...done.box.querySelectorAll<HTMLButtonElement>(".ec-wb-sync button")].find((b) => b.textContent === "关闭"));
  expect(done.box.querySelector(".ec-wb-sync")).toBeNull();
});

test("empty city renders 3-tab workbench with Add Account CTA, AddAccountSheet creates standalone or entity-linked accounts, and EditAccountSheet links multiple entities", async () => {
  const base = makeCoordinatorEcho();
  const emptyState: Echo = {
    ...base,
    watches: [],
    watchReports: new Map(),
    reports: new Map(),
    accounts: [],
    contents: [],
    topics: [],
    discoveredAccounts: [{ pf: "x", handle: "zuchiangmai", url: "https://x.com/zuchiangmai/status/1" }],
  };

  const { box: emptyOverview } = await draw("", emptyState);
  expect(emptyOverview.textContent).not.toContain("还没有追踪对象。");
  expect(emptyOverview.querySelector(".ec-wb-scope-btn")?.textContent).toContain("0 个实体");
  expect(emptyOverview.querySelector(".ec-wb-scope-btn")?.textContent).toContain("0 个账号");

  const { box: emptyAccounts } = await draw("accounts", emptyState);
  const addAccLink = emptyAccounts.querySelector<HTMLAnchorElement>('a[href="/echo/add-account"]');
  expect(addAccLink?.textContent).toBe("添加账号");
  expect(emptyAccounts.textContent).not.toContain("新建对象");

  const { asked: addStandaloneAsked, went: addStandaloneWent } = await draw("add-account", emptyState);
  const addSheet = document.body.querySelector("[role='dialog']") ?? document.body;
  const discoveredChip = [...addSheet.querySelectorAll<HTMLButtonElement>("button.ec-chip")].find((b) =>
    b.textContent?.includes("@zuchiangmai"),
  );
  expect(discoveredChip).toBeDefined();
  await press(discoveredChip);
  expect(addSheet.textContent).toContain("@zuchiangmai");
  const submitAddBtn = [...addSheet.querySelectorAll<HTMLButtonElement>("button.ec-btn.primary")].find((b) => b.textContent === "添加账号");
  await press(submitAddBtn);
  expect(addStandaloneAsked).toContainEqual([
    "saveAccount",
    {
      accounts: [{ pf: "x", handle: "zuchiangmai", url: "https://x.com/zuchiangmai/status/1" }],
      entityIds: [],
    },
  ]);
  expect(addStandaloneAsked).toContainEqual(["listenWatch", "__accounts__", 30]);
  expect(addStandaloneWent).toContain("/echo/accounts");

  const secondWatch: typeof CREATOR_WATCH = {
    ...CREATOR_WATCH,
    id: "ent-4seas",
    title: "4Seas",
    handles: [{ pf: "x", handle: "4seasdesoc" }],
    confirmed: [],
  };
  const multiEntityState: Echo = {
    ...base,
    watchReports: new Map([
      [CREATOR_WATCH.id, CREATOR_WATCH],
      [secondWatch.id, secondWatch],
    ]),
    accounts: [
      {
        key: "x:zuchiangmai",
        watchId: CREATOR_WATCH.id,
        entityIds: [CREATOR_WATCH.id],
        entityTitles: ["ZuChiangMai"],
        ownerTitle: "ZuChiangMai",
        pf: "x",
        handle: "zuchiangmai",
        sourceKind: "public",
        removable: true,
        postCount: 1,
        views: 1200,
        viewsFloor: false,
        eng: 40,
        replyCount: 0,
        topMetrics: [],
        baselineMultiple: null,
        sentiment: { positive: 0, neutral: 0, negative: 0, total: 0, positivePct: 0, neutralPct: 0, negativePct: 0 },
      },
      {
        key: "x:oauth_acc",
        watchId: CREATOR_WATCH.id,
        entityIds: [CREATOR_WATCH.id],
        entityTitles: ["ZuChiangMai"],
        oauthId: "oauth-1",
        ownerTitle: "ZuChiangMai",
        pf: "x",
        handle: "oauth_acc",
        sourceKind: "post",
        removable: false,
        postCount: 0,
        views: 0,
        viewsFloor: false,
        eng: 0,
        replyCount: 0,
        topMetrics: [],
        baselineMultiple: null,
        sentiment: { positive: 0, neutral: 0, negative: 0, total: 0, positivePct: 0, neutralPct: 0, negativePct: 0 },
      },
    ],
  };

  const { asked: linkAsked, went: linkWent } = await draw("link/x%3Azuchiangmai", multiEntityState);
  const linkSheet = document.body.querySelector("[role='dialog']") ?? document.body;
  const fourSeasChip = [...linkSheet.querySelectorAll<HTMLButtonElement>("button.ec-chip")].find((b) => b.textContent === "4Seas");
  await press(fourSeasChip);
  const newEntChip = [...linkSheet.querySelectorAll<HTMLButtonElement>("button.ec-chip")].find((b) => b.textContent?.includes("新建实体"));
  await press(newEntChip);
  const newEntInput = linkSheet.querySelector<HTMLInputElement>('input[placeholder="实体名称"]');
  if (newEntInput) await fillInput(newEntInput, "ZuMedia");
  const saveLinkBtn = [...linkSheet.querySelectorAll<HTMLButtonElement>("button.ec-btn.primary")].find((b) => b.textContent === "保存");
  await press(saveLinkBtn);
  expect(linkAsked).toContainEqual([
    "setAccountEntities",
    {
      accountKey: "x:zuchiangmai",
      entityIds: [CREATOR_WATCH.id, "ent-4seas"],
      newEntityTitle: "ZuMedia",
    },
  ]);
  expect(linkWent).toContain("/echo/accounts");

  const { asked: remAsked } = await draw("link/x%3Azuchiangmai", multiEntityState);
  const remSheet = document.body.querySelector("[role='dialog']") ?? document.body;
  const remBtn1 = remSheet.querySelector<HTMLButtonElement>("button.ec-btn.warn");
  expect(remBtn1?.textContent).toBe("移除账号");
  await press(remBtn1);
  const remBtn2 = remSheet.querySelector<HTMLButtonElement>("button.ec-btn.warn");
  expect(remBtn2?.textContent).toBe("确认移除");
  await press(remBtn2);
  expect(remAsked).toContainEqual(["removeAccount", "x:zuchiangmai"]);

  await draw("link/x%3Aoauth_acc", multiEntityState);
  const oauthSheet = document.body.querySelector("[role='dialog']") ?? document.body;
  expect(oauthSheet.querySelector("button.ec-btn.warn")).toBeNull();

  const { asked: manualAsked, went } = await draw("new", base);
  const sheet = document.body.querySelector("[role='dialog']") ?? document.body;
  const nameIn = sheet.querySelector<HTMLInputElement>('input[placeholder="ZuChiangMai"]');
  const accIn = sheet.querySelector<HTMLInputElement>('input[placeholder="主页链接或 @账号名"]');
  if (nameIn) await fillInput(nameIn, "4Seas Media");
  if (accIn) await fillInput(accIn, "https://www.xiaohongshu.com/user/profile/4seasmedia");
  const addBtn = [...sheet.querySelectorAll<HTMLButtonElement>("button.ec-btn")].find((b) => b.textContent === "添加");
  await press(addBtn);
  expect(sheet.textContent).toContain("@4seasmedia");

  const saveBtn = [...sheet.querySelectorAll<HTMLButtonElement>("button.ec-btn.primary")].find((b) => b.textContent === "保存");
  await press(saveBtn);

  const savedInput = manualAsked.find((c) => c[0] === "saveWatch")?.[1] as {
    kind: string;
    title: string;
    roleLabel?: string;
    handles?: { pf: string; handle: string }[];
  };
  expect(savedInput?.kind).toBe("creator");
  expect(savedInput?.title).toBe("4Seas Media");
  expect(savedInput?.roleLabel).toBe("Organization");
  expect(savedInput?.handles).toContainEqual(
    expect.objectContaining({
      pf: "xhs",
      handle: "4seasmedia",
      acct: "acct:4seasmedia@xiaohongshu.com",
      url: "https://www.xiaohongshu.com/user/profile/4seasmedia",
    }),
  );
  expect(went).toContain("/echo");
});

test("ProfileForm normalizes Instagram & WeChat __biz URLs, delegates stewards/roles, edits & deletes profiles, and omits People route", async () => {
  const base = makeCoordinatorEcho();
  const stateWithPeople: Echo = {
    ...base,
    residents: [
      { did: "did:zu:alice", name: "Alice Chen", handle: "alice" },
      { did: "did:zu:bob", name: "Bob Builder", handle: "bob" },
    ],
    people: [
      {
        id: "did:zu:bob",
        did: "did:zu:bob",
        name: "Bob Builder",
        handle: "bob",
        resident: true,
        roles: ["resident"],
        identities: [{ pf: "github", handle: "bobbuilder", acct: "acct:bobbuilder@github.com", trust: "self" }],
        ownPostCount: 3,
        replyCount: 5,
        views: 4200,
        eng: 180,
      },
      {
        id: "ext:acct:guest_writer@x.com",
        name: "guest_writer",
        resident: false,
        roles: [],
        identities: [{ pf: "x", handle: "guest_writer", acct: "acct:guest_writer@x.com", trust: "observed" }],
        ownPostCount: 0,
        replyCount: 2,
        views: 0,
        eng: 24,
      },
    ],
  };

  const { asked: createAsked } = await draw("new", stateWithPeople);
  const createSheet = document.body.querySelector("[role='dialog']") ?? document.body;
  const nameIn = createSheet.querySelector<HTMLInputElement>('input[placeholder="ZuChiangMai"]');
  const accIn = createSheet.querySelector<HTMLInputElement>('input[placeholder="主页链接或 @账号名"]');
  const addBtns = () => [...createSheet.querySelectorAll<HTMLButtonElement>("button.ec-btn")].filter((b) => b.textContent === "添加");

  if (nameIn) await fillInput(nameIn, "Longevity Chiang Mai");
  if (accIn) await fillInput(accIn, "https://www.instagram.com/zuzalulongevitycnx/");
  await press(addBtns()[0]);
  if (accIn)
    await fillInput(accIn, "https://mp.weixin.qq.com/s?__biz=Mzg4MDkxMDAyNg==&mid=2247486204&idx=1&sn=7f0534bb0d7eb6ba909633d51bc3ca06");
  await press(addBtns()[0]);

  expect(createSheet.textContent).toContain("@zuzalulongevitycnx");
  expect(createSheet.textContent).toContain("@biz-3880910026");

  const curatorChip = [...createSheet.querySelectorAll<HTMLButtonElement>("button.ec-chip")].find((b) => b.textContent !== "");
  if (curatorChip) await press(curatorChip);

  const saveCreate = [...createSheet.querySelectorAll<HTMLButtonElement>("button.ec-btn.primary")].find((b) => b.textContent === "保存");
  await press(saveCreate);
  const createdCall = createAsked.find((c) => c[0] === "saveWatch")?.[1] as {
    handles?: { pf: string; handle: string; acct?: string; mode?: string }[];
    stewardRoles?: string[];
    domains?: string[];
  };
  expect(createdCall?.handles).toContainEqual(
    expect.objectContaining({
      pf: "ins",
      handle: "zuzalulongevitycnx",
      acct: "acct:zuzalulongevitycnx@instagram.com",
      mode: "auto",
    }),
  );
  expect(createdCall?.handles).toContainEqual(
    expect.objectContaining({
      pf: "wx",
      handle: "biz-3880910026",
      acct: "acct:biz-3880910026@mp.weixin.qq.com",
    }),
  );
  expect(createdCall?.domains).toBeUndefined();
  expect(createdCall?.stewardRoles).toContain("curator");

  const {
    asked: editAsked,
    went: editWent,
    store: editStore,
  } = await draw(`edit/${encodeURIComponent(CREATOR_WATCH.id)}`, stateWithPeople);
  editStore.actions.setScopeId(CREATOR_WATCH.id);
  const editSheet = document.body.querySelector("[role='dialog']") ?? document.body;
  const delBtn1 = editSheet.querySelector<HTMLButtonElement>("button.ec-btn.warn");
  expect(delBtn1).not.toBeNull();
  await press(delBtn1);
  const delBtn2 = editSheet.querySelector<HTMLButtonElement>("button.ec-btn.warn");
  await press(delBtn2);
  expect(editAsked).toContainEqual(["deleteWatch", CREATOR_WATCH.id]);
  expect(editWent).toContain("/echo");

  const { box: peopleBox } = await draw("people", stateWithPeople);
  expect(peopleBox.textContent).not.toContain("Bob Builder");
  expect(peopleBox.textContent).not.toContain("@bobbuilder");
  expect(peopleBox.textContent).not.toContain("@guest_writer");
});

test("account detail hides inline 添加作品 for unlinked residents and allows linked creator or coordinator; closed city hides 渠道设置", async () => {
  const ordinaryResident = makeEchoState({ viewerRole: "resident", steward: false, me: "did:zu:other-resident" });
  const { box: deniedBox } = await draw("accounts/x%3Azuchiangmai", ordinaryResident);
  expect(deniedBox.textContent).toContain("@zuchiangmai");
  expect(deniedBox.querySelector(".ec-wb-inline-link")).toBeNull();

  const boundWatch: typeof CREATOR_WATCH = { ...CREATOR_WATCH, canManage: true, canAddLink: true };
  const boundCreator = makeEchoState({
    viewerRole: "resident",
    steward: false,
    me: "did:zu:zuchiangmai",
    watchReports: new Map([[CREATOR_WATCH.id, boundWatch]]),
  });
  const { box: allowedBox, asked } = await draw("accounts/x%3Azuchiangmai", boundCreator);
  const linkForm = allowedBox.querySelector<HTMLFormElement>(".ec-wb-inline-link");
  expect(linkForm).not.toBeNull();
  const urlIn = linkForm?.querySelector<HTMLInputElement>("input.ec-input");
  if (urlIn) await fillInput(urlIn, "https://x.com/zuchiangmai/status/777");
  await act(async () => {
    linkForm?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
  await settle();
  expect(asked).toContainEqual(["addLink", CREATOR_WATCH.id, "https://x.com/zuchiangmai/status/777", { role: "own" }]);

  const city = cell<CityNow>(CLOSED);
  const { box: closedBox } = await draw("", makeCoordinatorEcho(), {}, city);
  expect(closedBox.querySelector('a[href="/echo/settings"]')).toBeNull();
  await act(async () => city.set(HOME));
  expect(closedBox.querySelector('a[href="/echo/settings"]')).not.toBeNull();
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

test("direct 0-turnout event report omits empty turnout panels cleanly", async () => {
  const residentState = makeEchoState({ me: "did:zu:r9", viewerRole: "resident", steward: false });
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

test("Published Posts and Accounts views support 按单篇 / 按话题 grouping, high-volume pagination, and sheet continuous stepping", async () => {
  const base = makeCoordinatorEcho();
  const bulkPosts = Array.from({ length: 15 }, (_, idx) => ({
    key: `x:bulk_${idx}`,
    watchId: CREATOR_WATCH.id,
    ownerTitle: "ZuChiangMai",
    accountKey: "x:zuchiangmai",
    pf: idx % 2 === 0 ? "x" : "xhs",
    account: idx % 2 === 0 ? "zuchiangmai" : "4Seas清迈",
    title: `Residency Field Note #${idx + 1}`,
    url: `https://x.com/zuchiangmai/status/${1000 + idx}`,
    at: Date.UTC(2026, 10, 1 + idx),
    topicKey: `topic:group_${idx % 3}`,
    topicLabel: `Residency Topic ${(idx % 3) + 1}`,
    views: 5000 + idx * 400,
    viewsFloor: false,
    saves: 120 + idx * 15,
    eng: 200 + idx * 20,
    deltaEng: 40,
    snapCount: 2,
    snaps: [{ at: Date.UTC(2026, 10, 1 + idx), eng: 200, views: 5000 }],
    baselineMultiple: 1.4,
    replyCount: 6,
    replyEng: 80,
    replyAuthors: 6,
    lowSample: false,
    sentiment: { positive: 4, neutral: 1, negative: 1, total: 6, positivePct: 67, neutralPct: 16, negativePct: 17 },
    liveSummary: {
      totalPosts: 6,
      totalAuthors: 6,
      sentiment: { positive: 4, neutral: 1, negative: 1, total: 6, positivePct: 67, neutralPct: 16, negativePct: 17 },
      consensus: "共识清晰",
      viewpoints: [
        {
          id: "vp-1",
          slot: 3 as const,
          title: "Positive endorsement",
          thesis: "Readers highlight concrete takeaways and endorse the core direction.",
          sentiment: "positive" as const,
          count: 4,
          authors: 4,
          sharePct: 67,
          quote: "非常清晰的驻地记录",
          quoteAuthor: "@alice",
          platforms: ["x"],
        },
      ],
      emergingCount: 0,
      emergingSample: null,
      lowSample: false,
    },
    replies: [],
  }));

  let keyListener: ((e: KeyboardEvent) => void) | undefined;
  const { box: postsBox } = await draw(
    "posts",
    { ...base, contents: bulkPosts },
    {
      keys: (fn: (e: KeyboardEvent) => void) => {
        keyListener = fn;
        return () => {
          keyListener = undefined;
        };
      },
    },
  );

  expect(postsBox.textContent).toContain("第 1–12 篇，共 15 篇");
  expect(postsBox.textContent).toContain("有批评 (15)");
  expect(postsBox.textContent).toContain("最多收藏");

  const firstRow = postsBox.querySelector(".ec-followup-row");
  expect(firstRow).not.toBeNull();
  await press(firstRow);
  const sheet = document.body.querySelector(".ec-sheet-wide");
  expect(sheet?.textContent).toContain("1 / 15");
  expect(sheet?.textContent).toContain("Residency Field Note #15");
  expect(sheet?.textContent).toContain("主要观点");

  await act(async () => keyListener?.(new KeyboardEvent("keydown", { key: "ArrowDown" })));
  await settle();
  expect(document.body.querySelector(".ec-sheet-wide")?.textContent).toContain("2 / 15");
  expect(document.body.querySelector(".ec-sheet-wide")?.textContent).toContain("Residency Field Note #14");

  const byTopicBtn = [...postsBox.querySelectorAll<HTMLButtonElement>("button.ec-seg-btn")].find((b) => b.textContent === "按话题");
  await press(byTopicBtn);
  expect(postsBox.textContent).toContain("话题（3）");
  expect(postsBox.textContent).toContain("Residency Topic");

  const { box: accBox, went } = await draw("accounts");
  expect(accBox.textContent).toContain("@zuchiangmai");
  expect(accBox.textContent).toContain("@4Seas清迈");
  const accRow = accBox.querySelector(".ec-acc-row");
  await press(accRow);
  expect(went.some((u) => u.startsWith("/echo/accounts/"))).toBe(true);
});

test("Instagram account detail distinguishes hidden views and saves from likes and comments and passes the selected account", async () => {
  const own = CREATOR_WATCH.confirmed[0];
  if (!own) throw new Error("Missing fixture");
  const { views: _views, ...post } = own;
  const watch: typeof CREATOR_WATCH = {
    ...CREATOR_WATCH,
    handles: [
      { pf: "ins", handle: "first" },
      { pf: "ins", handle: "second" },
    ],
    canAddLink: true,
    confirmed: [
      {
        ...post,
        pf: "ins",
        role: "own",
        key: "ins:Example",
        url: "https://www.instagram.com/p/Example/",
        author: "second",
        n: [
          ["like", 321],
          ["reply", 18],
        ],
        eng: 339,
      },
    ],
  };
  const { box, asked } = await draw("accounts/ins%3Asecond", makeEchoState({ watchReports: new Map([[watch.id, watch]]) }));
  expect(box.querySelector(".ec-wb-mtab-big")?.textContent).toBe("—");
  expect(box.querySelector(".ec-wb-stat-pills")?.textContent).toContain("321");
  expect(box.querySelector(".ec-wb-stat-pills")?.textContent).toContain("18");
  expect(box.querySelector(".ec-wb-svg path")).toBeNull();
  expect(box.textContent).not.toContain("339");
  const form = box.querySelector("form.ec-wb-inline-link");
  const input = form?.querySelector("input");
  if (!input) throw new Error("Missing account form");
  const url = "https://www.instagram.com/reel/Qwerty/";
  await fillInput(input, url);
  await act(async () => {
    form?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
  await settle();
  expect(asked).toContainEqual(["addLink", watch.id, url, { role: "own", accountKey: "ins:second" }]);
});

test("Instagram shows plays, likes and comments independently and reports only this account's latest sync", async () => {
  const original = CREATOR_WATCH.confirmed[0];
  const base = makeCoordinatorEcho();
  if (!original || !base.service) throw Error("Missing fixture");
  const watch: typeof CREATOR_WATCH = {
    ...CREATOR_WATCH,
    handles: [{ pf: "ins", handle: "garden" }],
    confirmed: [
      {
        ...original,
        author: "garden",
        pf: "ins",
        role: "own",
        key: "ins:Example",
        url: "https://www.instagram.com/reel/Example/",
        views: 890,
        n: [
          ["like", 42],
          ["reply", 0],
        ],
        eng: 42,
      },
    ],
  };
  const lastSuccess = Date.UTC(2026, 10, 21, 10, 2);
  const sync = [
    { target: "other-watch", pf: "ins", handle: "garden", lastSuccess, count: 305, coverage: "complete" },
    { target: watch.id, pf: "x", handle: "garden", lastSuccess, count: 203, coverage: "complete" },
    { target: watch.id, pf: "ins", handle: "garden", lastSuccess, count: 12, coverage: "retry" },
  ] as const;
  const refreshService = vi.fn(async () => {});
  const s = makeEchoState({ watchReports: new Map([[watch.id, watch]]), service: { ...base.service, sync } });
  const { box } = await draw("accounts/ins%3Agarden", s, { refreshService });
  expect(box.querySelector(".ec-wb-mtab-lbl")?.textContent).toBe("播放量");
  expect(box.querySelector(".ec-wb-mtab-big")?.textContent).toBe("890");
  const metrics = [...box.querySelectorAll(".ec-followup-row td.num")].map((x) => x.textContent);
  expect(metrics).toEqual(["890", "42", "0"]);
  const mobile = box.querySelector(".ec-wb-mobile-row")?.textContent;
  expect(mobile).toContain("播放量 890");
  expect(mobile).toContain("赞 42");
  expect(mobile).toContain("评论 0");
  expect(refreshService).toHaveBeenCalledOnce();
  const stats = box.querySelector(".ec-wb-sync-summary");
  expect(stats?.querySelector("time")?.getAttribute("datetime")).toBe(new Date(lastSuccess).toISOString());
  expect([...(stats?.querySelectorAll("dd") ?? [])].slice(1).map((d) => d.textContent)).toEqual(["12", "重试中"]);
  await press(box.querySelector(".ec-followup-row"));
  expect(document.body.querySelector(".ec-sheet-wide")?.textContent).toContain("播放量 890");
  const pending = makeEchoState({
    watchReports: s.watchReports,
    service: { ...base.service, sync: [{ ...sync[2], lastSuccess: 0, count: 0, coverage: "pending" }] },
  });
  const next = await draw("accounts/ins%3Agarden", pending);
  expect([...next.box.querySelectorAll(".ec-wb-sync-summary dd")].map((d) => d.textContent)).toEqual(["—", "—", "尚未开始"]);
});

test("Mixed posts retain counters, zeroes and unavailable values without guessing feedback", async () => {
  const source = CREATOR_WATCH.confirmed[0];
  if (!source) throw Error("Missing fixture");
  const original = { ...source, role: "own" as const, author: "gallery" };
  const watch: typeof CREATOR_WATCH = {
    ...CREATOR_WATCH,
    handles: ["ins", "x", "wx"].map((pf) => ({ pf, handle: "gallery" })),
    confirmed: [
      {
        ...original,
        pf: "ins",
        key: "ins:Example",
        url: "https://www.instagram.com/reel/Example/",
        title: "Video",
        views: 782,
        n: [
          ["like", 26],
          ["reply", 3],
        ],
      },
      {
        ...original,
        pf: "x",
        key: "x:123",
        url: "https://x.com/gallery/status/123",
        title: "Update",
        views: 696,
        n: [
          ["like", 4],
          ["reply", 0],
          ["save", 0],
        ],
      },
      { ...original, pf: "wx", key: "wx:article", url: "https://mp.weixin.qq.com/s/article", title: "Article", views: 7, n: [["like", 0]] },
    ],
  };
  const state = makeEchoState({ watchReports: new Map([[watch.id, watch]]) });
  const { box } = await draw("posts", state);
  const rows = [...box.querySelectorAll(".ec-followup-row")];
  const counts = (title: string) =>
    [...(rows.find((row) => row.textContent?.includes(title))?.querySelectorAll("td.num") ?? [])].map((cell) => cell.textContent);
  expect(counts("Video")).toEqual(["782", "26", "3", "—"]);
  expect(counts("Update")).toEqual(["696", "4", "0", "0"]);
  expect(counts("Article")).toEqual(["7", "0", "—", "—"]);
  expect(box.querySelector(".ec-wb-desktop-only")?.textContent).toContain("未获取评论正文");
  expect(box.textContent).not.toContain("有批评 (0)");
  const mobile = [...box.querySelectorAll(".ec-wb-mobile-row")].find((row) => row.textContent?.includes("Update"))?.textContent;
  for (const label of ["浏览 696", "赞 4", "评论 0", "收藏 0"]) expect(mobile).toContain(label);
  await press([...box.querySelectorAll("button")].find((b) => b.textContent === "按话题"));
  expect(box.querySelector(".ec-wb-topic-row")?.textContent).toBeTruthy();
  expect(box.textContent).not.toContain("以赞同为主");
  expect(box.querySelector(".ec-wb-table")?.textContent).toContain("未获取评论正文");
  const overview = await draw("", state);
  expect(overview.box.querySelector(".ec-wb-digest")).toBeNull();
  expect([...overview.box.querySelectorAll(".ec-top-post-row")].map((r) => r.querySelector(".ec-wb-row-title")?.textContent)).toEqual([
    "Video",
    "Update",
    "Article",
  ]);
});

test("Overview Top 5 Posts switches between 最高浏览 / 最多互动 / 最新发布 within active period, opens detail sheet, and jumps to all posts", async () => {
  const base = makeCoordinatorEcho();
  const day = 86_400_000;
  const latestAt = Date.UTC(2026, 11, 19);
  const makePost = (
    idx: number,
    opts: { title: string; ageDays: number; views?: number; likes?: number; replies?: number; saves?: number; pf?: string },
  ) => ({
    key: `${opts.pf ?? "x"}:top_${idx}`,
    watchId: CREATOR_WATCH.id,
    entityIds: [CREATOR_WATCH.id],
    ownerTitle: "ZuChiangMai",
    accountKey: `${opts.pf ?? "x"}:zuchiangmai`,
    pf: opts.pf ?? "x",
    account: "zuchiangmai",
    title: opts.title,
    url: `https://x.com/zuchiangmai/status/${5000 + idx}`,
    at: latestAt - opts.ageDays * day,
    topicKey: "topic:top",
    topicLabel: "Top",
    ...(opts.views !== undefined ? { views: opts.views } : {}),
    viewsFloor: false,
    ...(opts.likes !== undefined ? { likes: opts.likes } : {}),
    ...(opts.replies !== undefined ? { platformReplies: opts.replies } : {}),
    ...(opts.saves !== undefined ? { saves: opts.saves } : {}),
    eng: (opts.likes ?? 0) + (opts.replies ?? 0) + (opts.saves ?? 0),
    deltaEng: 0,
    snapCount: 1,
    snaps: [{ at: latestAt - opts.ageDays * day, eng: 0, ...(opts.views !== undefined ? { views: opts.views } : {}) }],
    baselineMultiple: null,
    replyCount: 0,
    replyEng: 0,
    replyAuthors: 0,
    lowSample: true,
    sentiment: { positive: 0, neutral: 0, negative: 0, total: 0, positivePct: 0, neutralPct: 0, negativePct: 0 },
    liveSummary: {
      totalPosts: 0,
      totalAuthors: 0,
      sentiment: { positive: 0, neutral: 0, negative: 0, total: 0, positivePct: 0, neutralPct: 0, negativePct: 0 },
      consensus: "",
      viewpoints: [],
      emergingCount: 0,
      emergingSample: null,
      lowSample: true,
    },
    replies: [],
  });

  const posts = [
    makePost(1, { title: "Old Viral Outside 30d", ageDays: 45, views: 99_000, likes: 500, replies: 50, saves: 90 }),
    makePost(2, { title: "High Views #1", ageDays: 9, views: 2_034, likes: 20, replies: 2, pf: "ins" }),
    makePost(3, { title: "High Views #2", ageDays: 10, views: 1_842, likes: 9, replies: 0, saves: 2 }),
    makePost(4, { title: "Most Engaged Winner", ageDays: 4, views: 810, likes: 120, replies: 35, saves: 18 }),
    makePost(5, { title: "Fresh Today Post", ageDays: 0, views: 564, likes: 12, replies: 2, saves: 3 }),
    makePost(6, { title: "Mid Post A", ageDays: 2, views: 950, likes: 15, replies: 3 }),
    makePost(7, { title: "Mid Post B", ageDays: 12, views: 400, likes: 5, replies: 1 }),
  ];

  const { box, went } = await draw("", { ...base, contents: posts });
  expect(box.textContent).toContain("表现最佳内容");
  expect(box.textContent).not.toContain("Old Viral Outside 30d");

  const titlesOfTop = () => [...box.querySelectorAll(".ec-top-post-row .ec-wb-row-title")].map((el) => el.textContent);
  expect(titlesOfTop()).toEqual(["High Views #1", "High Views #2", "Mid Post A", "Most Engaged Winner", "Fresh Today Post"]);

  const engagedBtn = [...box.querySelectorAll<HTMLButtonElement>("button.ec-seg-btn")].find((b) => b.textContent === "最多互动");
  await press(engagedBtn);
  expect(titlesOfTop()[0]).toBe("Most Engaged Winner");

  const latestBtn = [...box.querySelectorAll<HTMLButtonElement>("button.ec-seg-btn")].find((b) => b.textContent === "最新发布");
  await press(latestBtn);
  expect(titlesOfTop().slice(0, 3)).toEqual(["Fresh Today Post", "Mid Post A", "Most Engaged Winner"]);

  const sevenDayBtn = [...box.querySelectorAll<HTMLButtonElement>("button.ec-seg-btn")].find((b) => b.textContent === "7 天");
  await press(sevenDayBtn);
  expect(titlesOfTop()).toEqual(["Fresh Today Post", "Mid Post A", "Most Engaged Winner"]);

  await press(box.querySelector(".ec-top-post-row"));
  expect(document.body.querySelector(".ec-sheet-wide")?.textContent).toContain("1 / 3");
  expect(document.body.querySelector(".ec-sheet-wide")?.textContent).toContain("Fresh Today Post");

  const viewAllLink = [...box.querySelectorAll<HTMLAnchorElement>("a.ec-link-subtle")].find((a) => a.textContent?.includes("查看全部"));
  expect(viewAllLink?.textContent).toBe("查看全部 3 条 →");
  await press(viewAllLink);
  expect(went).toContain("/echo/posts");
});

test("One linked comment can be read without presenting a sentiment percentage", async () => {
  const source = CREATOR_WATCH.confirmed[0];
  if (!source) throw Error("Missing fixture");
  const watch: typeof CREATOR_WATCH = {
    ...CREATOR_WATCH,
    handles: [{ pf: "ins", handle: "gallery" }],
    confirmed: [
      {
        ...source,
        pf: "ins",
        role: "own",
        author: "gallery",
        key: "ins:Gallery",
        url: "https://www.instagram.com/reel/Gallery/",
        title: "Exhibition",
        views: 144,
        n: [
          ["like", 3],
          ["reply", 1],
        ],
      },
      {
        ...source,
        pf: "ins",
        role: "person",
        author: "visitor",
        key: "ins:Reply01",
        url: "https://www.instagram.com/reel/Gallery/c/1",
        title: "Great exhibition",
        quote: "Great exhibition",
        replyTo: "ins:Gallery",
        n: [],
      },
    ],
  };
  const state = makeEchoState({ watchReports: new Map([[watch.id, watch]]) });
  const { box } = await draw("accounts", state);
  expect([...box.querySelectorAll(".ec-acc-row td.num")].map((td) => td.textContent)).toEqual(["1", "144", "3", "1", "—"]);
  expect(box.querySelector(".ec-acc-row")?.textContent).toContain("评论样本不足");
  expect(box.querySelector(".ec-acc-row")?.textContent).not.toContain("%");
  const detail = await draw("accounts/ins%3Agallery", state);
  expect(detail.box.querySelector(".ec-followup-row")?.textContent).toContain("评论样本不足");
  expect(detail.box.querySelectorAll(".ec-wb-mtab-big")[1]?.textContent).not.toContain("%");
  await press(detail.box.querySelector(".ec-followup-row"));
  expect(document.body.querySelector(".ec-sheet-wide")?.textContent).toContain("Great exhibition");
});

test("Followers stay scoped to one profile, platform and handle, with dated observations and honest gaps", async () => {
  const base = makeCoordinatorEcho();
  if (!base.service) throw Error("Missing service");
  const watch: typeof CREATOR_WATCH = {
    ...CREATOR_WATCH,
    handles: [
      { pf: "ins", handle: "gallery" },
      { pf: "x", handle: "gallery" },
      { pf: "x", handle: "pending" },
      { pf: "wx", handle: "newsletter" },
    ],
    confirmed: [],
  };
  const at = Date.UTC(2026, 11, 9, 8, 30);
  const history = [
    { at: at - 7 * 86400000, count: 90 },
    { at: at - 6 * 3600000, count: 104 },
    { at, count: 100 },
  ];
  const row = { target: watch.id, pf: "ins", handle: "gallery", at, followers: 100, change: -4, history } as const;
  const audiences = [
    row,
    { ...row, target: "other", followers: 999 },
    { target: watch.id, pf: "x", handle: "gallery", at, followers: 0, history: [{ at, count: 0 }] },
  ] as const;
  const state = makeEchoState({ watchReports: new Map([[watch.id, watch]]), service: { ...base.service, audiences } });
  const refreshService = vi.fn(async () => {});
  const list = await draw("accounts", state, { refreshService });
  expect(refreshService).toHaveBeenCalledOnce();
  const labels = [...list.box.querySelectorAll(".ec-acc-row .ec-audience")].map((el) => el.textContent);
  expect(labels).toHaveLength(4);
  expect(labels.join(" ")).toContain("100");
  expect(labels.join(" ")).toContain("−4");
  expect(labels.join(" ")).not.toContain("999");
  expect(labels.join(" ")).toContain("首次记录");
  expect(labels.join(" ")).toContain("尚未采集");
  expect(labels.join(" ")).toContain("暂不支持");
  expect(list.box.querySelector(".ec-wb-mobile-only")?.textContent).toContain("粉丝数");
  const detail = await draw("accounts/ins%3Agallery", state);
  const panel = detail.box.querySelector(".ec-audience-history");
  expect(panel?.textContent).toContain("较上次");
  expect(panel?.textContent).toContain("−4");
  expect(panel?.textContent).toContain("+10");
  expect(panel?.textContent).toContain("历史不足");
  expect(panel?.querySelector("time")?.getAttribute("datetime")).toBe(new Date(at).toISOString());
  expect(panel?.querySelector("svg")).not.toBeNull();
  const one = await draw("accounts/x%3Agallery", state);
  expect(one.box.querySelector(".ec-audience-history")?.textContent).toContain("首次记录");
  expect(one.box.querySelector(".ec-audience-history svg")).toBeNull();
  const unchanged = {
    ...row,
    change: 0,
    history: [
      { at: at - 12 * 86400000, count: 78 },
      { at: at - 3600000, count: 100 },
      { at, count: 100 },
    ],
  };
  const flat = await draw("accounts/ins%3Agallery", { ...state, service: { ...base.service, audiences: [unchanged] } });
  const net = [...flat.box.querySelectorAll(".ec-audience-history dl div")].map((cell) => cell.querySelector("dd")?.textContent);
  expect(net).toEqual(["100", "±0", "历史不足", "历史不足"]);
  const inaccessible = await draw("accounts/ins%3Agallery", { ...state, service: null, viewerRole: "visitor" });
  expect(inaccessible.box.querySelector(".ec-audience-history")?.textContent).toContain("暂不可用");
});

test("EchoPage renders workbench SectionSkeleton while loaded is false or syncing is true even when city is known", async () => {
  const cold = await draw(
    "accounts",
    makeEchoState({ loaded: false, city: { id: "did:zu:city", name: "Chiang Mai" }, watches: [], events: [], accounts: [] }),
  );
  expect(cold.box.querySelector(".ec-wb-shell")).not.toBeNull();
  expect(cold.box.querySelector(".ui-sec-skel")).not.toBeNull();
  expect(cold.box.textContent).not.toContain("还没有账号");

  const syncing = await draw(
    "accounts",
    makeEchoState({ loaded: true, syncing: true, city: { id: "did:zu:city", name: "Chiang Mai" }, watches: [], events: [], accounts: [] }),
  );
  expect(syncing.box.querySelector(".ec-wb-shell")).not.toBeNull();
  expect(syncing.box.querySelector(".ui-sec-skel")).not.toBeNull();
  expect(syncing.box.textContent).not.toContain("还没有账号");
});
