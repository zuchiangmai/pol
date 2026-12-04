// @vitest-environment happy-dom

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cell, type Source } from "@pol/app-kit";
import { readSafeFrom, withFrom } from "@pol/contract/routes";
import { domain } from "@pol/locale/words";
import type { CityNow } from "@pol/ui";
import { hookOf, standardKit } from "@pol/ui/testing";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import type { SignInReturn } from "../src/client/sign-in.ts";
import type { PostDraft, PostSnapshot, PublishOutcome, ReplyEntry, SetAccountGrantInput } from "../src/model.ts";

vi.hoisted(() => {
  process.env.TZ = "UTC";
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { PostPage } = await import("../src/client/page.tsx");

const NOW = Date.UTC(2026, 10, 25, 8, 0, 0);

const SAMPLE: PostSnapshot = {
  now: NOW,
  zoneMinutes: 0,
  me: "did:zu:kant",
  aiAvailable: true,
  platforms: [
    {
      platform: "x",
      available: true,
      known: true,
      connected: true,
      broken: false,
      authKind: "oauth",
      handle: "kant_zu",
      queued: 0,
      accounts: [{ platform: "x", id: "x-kant_zu", handle: "kant_zu", name: "Kant", owner: "me", broken: false }],
    },
    {
      platform: "ins",
      available: true,
      known: true,
      connected: true,
      broken: false,
      authKind: "oauth",
      handle: "kant.studio",
      queued: 0,
      accounts: [{ platform: "ins", id: "ins-kant.studio", handle: "kant.studio", name: "Kant", owner: "me", broken: false }],
    },
    { platform: "fb", available: true, known: true, connected: false, broken: false, authKind: "oauth", queued: 0, accounts: [] },
    { platform: "bsky", available: true, known: true, connected: false, broken: false, authKind: "password", queued: 0, accounts: [] },
    { platform: "farcaster", available: true, known: true, connected: false, broken: false, authKind: "signer", queued: 0, accounts: [] },
  ],
  slotTimes: ["12:00", "17:00"],
  drafts: [
    {
      id: "draft-1",
      segments: [
        { id: "s1", text: "为什么我们把签名钥匙留在浏览器本机，而不是托管给服务器？", media: [] },
        { id: "s2", text: "一次排好连帖与 4:5 轮播卡片，直接同步发往四个社交平台。", media: [] },
      ],
      targets: [
        { platform: "x", owner: "me", account: "x-kant_zu" },
        { platform: "ins", owner: "me", account: "ins-kant.studio" },
      ],
      channel: "zuzalu",
      insDark: false,
      insTheme: "paper",
      insCover: true,
      insFrame: "matte",
      xNumbered: true,
      caption: "",
      tag: "协议思考",
      pinned: true,
      updatedAt: NOW,
    },
  ],
  posted: [
    {
      key: "n1",
      cid: "bafy-note-1",
      by: "did:zu:kant",
      at: NOW - 3_600_000,
      pending: true,
      segments: ["上一条多端同步发布的连帖记录"],
      media: [],
      receipts: [{ platform: "bsky", id: "at://1", url: "https://bsky.app/profile/kant.bsky.social/post/1" }],
    },
  ],
  replies: [
    {
      uid: "bsky:r1",
      platform: "bsky",
      id: "r1",
      postId: "p1",
      authorName: "Lin Zhou",
      authorHandle: "@linzhou.bsky.social",
      text: "关掉网页以后定时排期也能准点发出吗？",
      at: NOW - 600_000,
    },
  ],
  loadingReplies: false,
};

afterEach(() => document.body.replaceChildren());

const lines = (html: string): string =>
  `${html
    .replace(/\b(id|for|form|aria-controls|aria-labelledby|aria-describedby)="([^"]*(?:radix-|_r_|«)[^"]*)"/g, '$1="…"')
    .replace(/></g, ">\n<")}\n`;

const screensDir = join(import.meta.dirname, "screens");
const checkOrWriteScreen = (name: string, html: string): void => {
  if (process.env.UPDATE_SCREENS === "1") {
    writeFileSync(join(screensDir, `${name}.html`), html, "utf8");
  }
  expect(html).toBe(readFileSync(join(screensDir, `${name}.html`), "utf8"));
};

async function draw(
  steps: ((box: HTMLElement) => void)[] = [],
  snapshot: PostSnapshot = SAMPLE,
  opts?: {
    readonly sub?: string;
    readonly roles?: readonly string[];
    readonly resident?: boolean;
    readonly city?: Source<CityNow>;
    readonly signIn?: SignInReturn;
    readonly search?: string;
    readonly publish?: PublishOutcome;
  },
) {
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  const published: string[] = [];
  const savedDrafts: PostDraft[] = [];
  const importedFromRefs: { refs: readonly string[]; eventRef?: string }[] = [];
  const connected: { platform: string; handle?: string; secret?: string; owner?: string }[] = [];
  const authStarted: { platform: string; owner?: string }[] = [];
  const disconnected: { platform: string; owner?: string; id?: string; holder?: string }[] = [];
  const grantSaved: SetAccountGrantInput[] = [];
  const grantRevoked: { platform: string; owner: string; id: string; holder?: string }[] = [];
  const t = domain("post");
  const tSocial = domain("pol-services");
  const signIn = cell<SignInReturn | null>(opts?.signIn ?? null);
  const refreshed: number[] = [];
  const toasts: string[] = [];
  const went: string[] = [];
  const eventDrafts: { event: string; mode: string; refs: readonly string[] }[] = [];
  const seen: string[] = [];

  await act(async () =>
    root.render(
      <PostPage
        {...standardKit({
          go: (to: string) => {
            went.push(to);
          },
          toast: (message: string) => {
            toasts.push(message);
          },
          useApps: hookOf([{ id: "p", name: "post", title: "发布", publisher: "pol", enabled: true }]),
          useCity: hookOf(
            opts?.city ?? {
              did: "did:zu:city",
              name: "zuchiangmai.com",
              loaded: true,
              resident: opts?.resident ?? true,
              roles: opts?.roles ?? [],
            },
          ),
        })}
        sub={opts?.sub ?? ""}
        useStudio={hookOf(cell(snapshot))}
        useNames={hookOf(cell({ of: (did: string) => did.slice(-4) }))}
        useSignIn={hookOf(signIn)}
        clearSignIn={() => signIn.set(null)}
        createDraft={async () => "draft-new"}
        saveDraft={async (d) => {
          savedDrafts.push(d);
        }}
        duplicateDraft={async () => "draft-copy"}
        deleteDraft={async () => {}}
        togglePinDraft={async () => {}}
        setSlotTimes={async () => {}}
        attachFile={async () => ({ cid: "bafy1", mime: "image/jpeg", origin: "local" })}
        saveCroppedMedia={async () => ({ cid: "bafy-crop", mime: "image/jpeg", origin: "local" })}
        makeWaveCard={async (w) => ({
          cid: "bafy-wave-card",
          mime: "image/jpeg",
          origin: "archive",
          ...(w.fromRef ? { fromRef: w.fromRef } : {}),
        })}
        publishNow={async (d) => {
          published.push(d.id);
          return opts?.publish ?? { sentCount: d.targets.length, errors: [], results: [] };
        }}
        scheduleAt={async () => ({ sentCount: 1, errors: [] })}
        unscheduleDraft={async () => {}}
        takeDownNote={async () => {}}
        refreshConnections={async () => {
          refreshed.push(1);
        }}
        startPlatformAuth={async (platform, owner) => {
          authStarted.push({ platform, ...(owner ? { owner } : {}) });
          return { kind: "oauth", url: "https://example.com/oauth" };
        }}
        connectPlatform={async (platform, input) => {
          connected.push({
            platform,
            ...(input.handle ? { handle: input.handle } : {}),
            ...(input.secret ? { secret: input.secret } : {}),
            ...(input.owner ? { owner: input.owner } : {}),
          });
        }}
        disconnectPlatform={async (platform, account) => {
          disconnected.push({
            platform,
            ...(account ? { owner: account.owner, id: account.id, ...(account.holder ? { holder: account.holder } : {}) } : {}),
          });
        }}
        setAccountGrant={async (input) => {
          grantSaved.push(input);
        }}
        revokeAccountGrant={async (account) => {
          grantRevoked.push({
            platform: account.platform,
            owner: account.owner,
            id: account.id,
            ...(account.holder ? { holder: account.holder } : {}),
          });
        }}
        openExternal={() => {}}
        tSocial={(s, v) => tSocial(s, v)}
        refreshReplies={async () => {}}
        sendReply={async () => {}}
        markRepliesSeen={async (uids) => {
          seen.push(...uids);
        }}
        polishSegment={async () => "润色文本"}
        copyLink={async () => true}
        loadTapeQuotes={async () => [
          { timeMs: 252_000, timeLabel: "04:12", speaker: "Vitalik", text: "公共记忆归城邦，私人草稿归个人 Pod。", marked: true },
        ]}
        updateMaterialPrefs={async () => {}}
        createEventDraft={async (event, mode, refs) => {
          eventDrafts.push({ event, mode, refs });
          return "draft-1";
        }}
        backTo={(fallback) => readSafeFrom(opts?.search ?? "", fallback)}
        createDraftFromRefs={async (refs, eventRef) => {
          importedFromRefs.push({ refs, ...(eventRef ? { eventRef } : {}) });
          return "draft-1";
        }}
        splitTextToSegments={async (_, text) => [text.slice(0, 20), text.slice(20) || "第二段"]}
        t={(s, v) => t(s, v)}
      />,
    ),
  );

  for (const step of steps) await act(async () => step(box));
  return {
    box,
    root,
    published,
    connected,
    authStarted,
    disconnected,
    grantSaved,
    grantRevoked,
    savedDrafts,
    importedFromRefs,
    refreshed,
    signIn,
    toasts,
    went,
    eventDrafts,
    seen,
  };
}

test("post write screen matches kept HTML and uses two-step publish confirmation", async () => {
  const { box, root, published } = await draw();
  checkOrWriteScreen("write", lines(box.innerHTML));
  expect(box.textContent).not.toContain("园地");

  const pubBtn = box.querySelector(".ps-btn-pub") as HTMLButtonElement;
  expect(pubBtn.textContent).toBe("发布");
  await act(async () => pubBtn.click());
  expect(published).toEqual([]);
  expect(pubBtn.textContent).toBe("确认发往 2 处");
  expect([...pubBtn.classList].filter((name) => !name.startsWith("ps-"))).toEqual([]);
  await act(async () => pubBtn.click());
  expect(published).toEqual(["draft-1"]);
  act(() => root.unmount());
});

test("post Instagram 4:5 carousel preview screen matches kept HTML", async () => {
  const { box, root } = await draw([
    (b) => {
      const insTab = [...b.querySelectorAll(".ps-tab")].find((el) => el.textContent?.includes("Ins 4:5")) as HTMLElement;
      insTab.click();
    },
  ]);
  checkOrWriteScreen("ins", lines(box.innerHTML));
  act(() => root.unmount());
});

test("post two-week Plan calendar screen matches kept HTML", async () => {
  const { box, root } = await draw([
    (b) => {
      const planBtn = [...b.querySelectorAll(".ps-nav-btn")].find((el) => el.textContent?.includes("排期")) as HTMLElement;
      planBtn.click();
    },
  ]);
  checkOrWriteScreen("plan", lines(box.innerHTML));
  act(() => root.unmount());
});

test("post unified Replies screen matches kept HTML", async () => {
  const { box, root } = await draw([
    (b) => {
      const replyBtn = [...b.querySelectorAll(".ps-nav-btn")].find((el) => el.textContent?.includes("回复")) as HTMLElement;
      replyBtn.click();
    },
  ]);
  checkOrWriteScreen("reply", lines(box.innerHTML));
  act(() => root.unmount());
});

test("post surfaces X, Instagram, Facebook, Threads, Bluesky, and Farcaster directly without Garden and opens 6-platform connection Sheet", async () => {
  const { box, root } = await draw([
    (b) => {
      const acctBtn = b.querySelector(".ps-acct-connect") as HTMLButtonElement;
      acctBtn.click();
    },
  ]);
  const destPillsText = [...box.querySelectorAll(".ps-dest-pill")].map((el) => el.textContent).join(" ");
  expect(destPillsText).toContain("X");
  expect(destPillsText).toContain("Instagram");
  expect(destPillsText).toContain("Facebook");
  expect(destPillsText).toContain("Bluesky");
  expect(destPillsText).toContain("Farcaster");
  expect(destPillsText).not.toContain("园地");

  expect(document.body.textContent).toContain("绑定社交平台账号");
  const connTabs = [...document.body.querySelectorAll(".ps-conn-tab")].map((el) => el.textContent?.trim());
  expect(connTabs).toEqual(["X", "Instagram", "Facebook", "Threads", "Bluesky", "Farcaster"]);
  expect(document.body.textContent).toContain("连接你管理的 Facebook 公共主页后");

  const bskyTab = [...document.body.querySelectorAll(".ps-conn-tab")].find((el) =>
    el.textContent?.includes("Bluesky"),
  ) as HTMLButtonElement;
  await act(async () => bskyTab.click());
  expect(document.body.textContent).toContain("打开 Bluesky 设置生成应用专用密码");

  const fcTab = [...document.body.querySelectorAll(".ps-conn-tab")].find((el) =>
    el.textContent?.includes("Farcaster"),
  ) as HTMLButtonElement;
  await act(async () => fcTab.click());
  expect(document.body.textContent).toContain("打开 Neynar 控制台获取 Signer");
  act(() => root.unmount());
});

test("post topbar exposes only direct Schedule and Publish actions without jump-out gimmicks", async () => {
  const { box, root } = await draw([
    (b) => {
      const xTab = [...b.querySelectorAll(".ps-comp-tab")].find((el) => el.textContent?.includes("X")) as HTMLButtonElement;
      xTab.click();
    },
  ]);
  expect(box.textContent).not.toContain("免绑号");
  expect(box.textContent).not.toContain("X 直达");
  expect(box.textContent).not.toContain("Ins 图包");
  expect(box.textContent).toContain("为什么我们把签名钥匙留在浏览器本机，而不是托管给服务器？ (1/2)");
  act(() => root.unmount());
});

test("post Posted tab opens published post receipt view with external links", async () => {
  const { box, root } = await draw([
    (b) => {
      const postedTab = [...b.querySelectorAll(".ps-seg-btn")].find((el) => el.textContent === "已发") as HTMLButtonElement;
      postedTab.click();
    },
    (b) => {
      const noteRow = b.querySelector(".ps-rail-scroll .ps-draft-select") as HTMLButtonElement;
      noteRow.click();
    },
  ]);
  expect(box.querySelector(".frame.ps-shell")).not.toBeNull();
  expect(box.textContent).toContain("已发布记录");
  expect(box.textContent).toContain("上一条多端同步发布的连帖记录");
  expect(box.textContent).toContain("复制为新草稿");
  act(() => root.unmount());
});

test("post renders dedicated Bluesky and Farcaster previews and displays arbitrary custom schedule times in Queue & Plan", async () => {
  const customRunAt = Date.UTC(2026, 10, 25, 15, 23, 0);
  const farRunAt = Date.UTC(2026, 11, 20, 9, 45, 0);
  const snapWithAll: PostSnapshot = {
    ...SAMPLE,
    platforms: [
      {
        platform: "x",
        available: true,
        known: true,
        connected: true,
        broken: false,
        authKind: "oauth",
        handle: "kant_zu",
        queued: 1,
        accounts: [{ platform: "x", id: "x-kant_zu", handle: "kant_zu", name: "Kant", owner: "me", broken: false }],
      },
      {
        platform: "ins",
        available: true,
        known: true,
        connected: true,
        broken: false,
        authKind: "oauth",
        handle: "kant.studio",
        queued: 1,
        accounts: [{ platform: "ins", id: "ins-kant.studio", handle: "kant.studio", name: "Kant", owner: "me", broken: false }],
      },
      {
        platform: "fb",
        available: true,
        known: true,
        connected: true,
        broken: false,
        authKind: "oauth",
        handle: "zuchiangmai",
        name: "Zu Chiang Mai",
        queued: 1,
        accounts: [{ platform: "fb", id: "fb-zuchiangmai", handle: "zuchiangmai", name: "Zu Chiang Mai", owner: "me", broken: false }],
      },
      {
        platform: "bsky",
        available: true,
        known: true,
        connected: true,
        broken: false,
        authKind: "password",
        handle: "kant.bsky.social",
        queued: 1,
        accounts: [{ platform: "bsky", id: "bsky-kant.bsky.social", handle: "kant.bsky.social", name: "Kant", owner: "me", broken: false }],
      },
      {
        platform: "farcaster",
        available: true,
        known: true,
        connected: true,
        broken: false,
        authKind: "signer",
        handle: "kant.eth",
        queued: 1,
        accounts: [{ platform: "farcaster", id: "farcaster-kant.eth", handle: "kant.eth", name: "Kant", owner: "me", broken: false }],
      },
    ],
    drafts: [
      ...SAMPLE.drafts.map((d) => ({
        ...d,
        segments: [{ id: "s1", text: "阅读全文 https://zuchiangmai.com/post", media: [] }],
        targets: [
          { platform: "x", owner: "me", account: "x-kant_zu" },
          { platform: "ins", owner: "me", account: "ins-kant.studio" },
          { platform: "bsky", owner: "me", account: "bsky-kant.bsky.social" },
          { platform: "farcaster", owner: "me", account: "farcaster-kant.eth" },
        ] as const,
      })),
      {
        id: "sched-custom",
        segments: [{ id: "sc1", text: "下午三点二十三分的自定义排期内容", media: [] }],
        targets: [{ platform: "x", owner: "me", account: "x-kant_zu" }],
        channel: "zuzalu",
        insDark: false,
        insTheme: "paper",
        insCover: true,
        insFrame: "matte",
        xNumbered: false,
        caption: "",
        tag: "",
        pinned: false,
        updatedAt: NOW,
        scheduledAt: customRunAt,
      },
      {
        id: "sched-beyond",
        segments: [{ id: "sb1", text: "下个月二十号的远期预告", media: [] }],
        targets: [{ platform: "x", owner: "me", account: "x-kant_zu" }],
        channel: "zuzalu",
        insDark: false,
        insTheme: "paper",
        insCover: true,
        insFrame: "matte",
        xNumbered: false,
        caption: "",
        tag: "",
        pinned: false,
        updatedAt: NOW,
        scheduledAt: farRunAt,
      },
    ],
  };

  const { box, root } = await draw([], snapWithAll);
  const compTabs = [...box.querySelectorAll(".ps-comp-tab")].map((el) => el.textContent);
  expect(compTabs).toEqual(["素材库", "X", "Ins 4:5", "Facebook", "Threads", "Bluesky", "Farcaster"]);

  const fbTab = [...box.querySelectorAll(".ps-comp-tab")].find((el) => el.textContent === "Facebook") as HTMLButtonElement;
  await act(async () => fbTab.click());
  expect(box.textContent).toContain("各段合并为一篇公共主页帖子");
  expect(box.textContent).toContain("Zu Chiang Mai");
  expect(box.textContent).toContain("zuchiangmai.com");

  const bskyTab = [...box.querySelectorAll(".ps-comp-tab")].find((el) => el.textContent === "Bluesky") as HTMLButtonElement;
  await act(async () => bskyTab.click());
  expect(box.textContent).toContain("单段上限 300 字");
  expect(box.textContent).toContain("zuchiangmai.com");

  const fcTab = [...box.querySelectorAll(".ps-comp-tab")].find((el) => el.textContent === "Farcaster") as HTMLButtonElement;
  await act(async () => fcTab.click());
  expect(box.textContent).toContain("/zuzalu");
  expect(box.textContent).toContain("/320B");

  const queueTab = [...box.querySelectorAll(".ps-seg-btn")].find((el) => el.textContent === "队列") as HTMLButtonElement;
  await act(async () => queueTab.click());
  expect(box.textContent).toContain("15:23");
  expect(box.textContent).toContain("下午三点二十三分的自定义排期内容");
  expect(box.textContent).toContain("下个月二十号的远期预告");

  const planBtn = [...box.querySelectorAll(".ps-nav-btn")].find((el) => el.textContent?.includes("排期")) as HTMLButtonElement;
  await act(async () => planBtn.click());
  expect(box.textContent).toContain("15:23 · 下午三点二十三分的自定义排期内容");
  expect(box.textContent).toContain("更远日期排期");
  expect(box.textContent).toContain("下个月二十号的远期预告");
  act(() => root.unmount());
});

test("post Material Studio bridges City Archive quotes/wave-cards, event tag filtering, and own private Archive items", async () => {
  const snapWithMaterials: PostSnapshot = {
    ...SAMPLE,
    channels: [{ id: "did:zu:host~ev/2026/open", kind: "event", title: "清迈共居开幕圆桌", at: NOW, tags: ["共居", "治理"] }],
    archiveMaterials: [
      {
        id: "did:zu:bob~a1",
        ref: "did:zu:bob~a1",
        source: "archive",
        kind: "audio",
        title: "开幕圆桌全场录音",
        excerpt: "主权设备与公共记忆的对谈",
        authorDid: "did:zu:bob",
        channelRef: "did:zu:host~ev/2026/open",
        channelTitle: "清迈共居开幕圆桌",
        eventRef: "did:zu:host~ev/2026/open",
        eventStart: NOW - 10_000,
        tags: ["共居", "治理"],
        tapeWave: "36958472",
        at: NOW - 10_000,
      },
      {
        id: "did:zu:bob~p1",
        ref: "did:zu:bob~p1",
        source: "archive",
        kind: "image",
        title: "圆桌现场合照",
        excerpt: "山脚院子灯火",
        cid: "bafy-arc-photo",
        mime: "image/jpeg",
        authorDid: "did:zu:bob",
        channelRef: "did:zu:host~ev/2026/open",
        channelTitle: "清迈共居开幕圆桌",
        eventRef: "did:zu:host~ev/2026/open",
        eventStart: NOW - 8_000,
        tags: ["共居"],
        at: NOW - 8_000,
      },
    ],
    privateMaterials: [
      {
        id: "priv:did:zu:kant~n1",
        ref: "did:zu:kant~n1",
        source: "private",
        kind: "text",
        title: "深夜未公开灵感",
        excerpt: "仅自己可见的档案馆不公开手记",
        fullText: "仅自己可见的档案馆不公开手记",
        tags: ["治理"],
        at: NOW - 5_000,
      },
    ],
  };

  const { box, root, savedDrafts, importedFromRefs } = await draw(
    [
      (b) => {
        const matTab = [...b.querySelectorAll(".ps-comp-tab")].find((el) => el.textContent === "素材库") as HTMLButtonElement;
        matTab.click();
      },
    ],
    snapWithMaterials,
    { sub: "from-event/did:zu:host~ev/2026/open|did:zu:bob~p1" },
  );

  expect(importedFromRefs).toEqual([{ refs: ["did:zu:bob~p1"], eventRef: "did:zu:host~ev/2026/open" }]);
  expect(box.textContent).toContain("开幕圆桌全场录音");
  expect(box.textContent).toContain("#共居");
  expect(box.textContent).toContain("#治理");

  const govChip = [...box.querySelectorAll(".ui-mp-chip.tag")].find((el) => el.textContent === "#治理") as HTMLButtonElement;
  await act(async () => govChip.click());
  expect(box.textContent).toContain("开幕圆桌全场录音");
  expect(box.textContent).not.toContain("圆桌现场合照");
  await act(async () => govChip.click());

  const expandBtn = [...box.querySelectorAll(".ps-mat-btn")].find((el) =>
    el.textContent?.includes("展开金句与时间轴"),
  ) as HTMLButtonElement;
  await act(async () => expandBtn.click());
  expect(box.textContent).toContain("[04:12]");
  expect(box.textContent).toContain("公共记忆归城邦，私人草稿归个人 Pod。");

  const waveBtn = [...box.querySelectorAll(".ps-mat-btn")].find((el) => el.textContent?.includes("生成声波卡")) as HTMLButtonElement;
  await act(async () => waveBtn.click());
  expect(savedDrafts.at(-1)?.event).toBe("did:zu:host~ev/2026/open");
  expect(savedDrafts.at(-1)?.segments[0]?.media[0]?.cid).toBe("bafy-wave-card");

  const privTab = [...box.querySelectorAll(".ui-mp-src")].find((el) => el.textContent?.includes("不公开素材")) as HTMLButtonElement;
  await act(async () => privTab.click());
  expect(box.textContent).toContain("仅显示你在档案馆设为「仅自己可见」的私人素材");
  expect(box.textContent).toContain("深夜未公开灵感");

  const insertPrivBtn = [...box.querySelectorAll(".ui-mp-card")]
    .find((c) => c.textContent?.includes("深夜未公开灵感"))
    ?.querySelector(".ps-mat-btn") as HTMLButtonElement;
  await act(async () => insertPrivBtn.click());
  expect(savedDrafts.at(-1)?.segments[0]?.text).toContain("仅自己可见的档案馆不公开手记");

  act(() => root.unmount());
});

const CITY_X = { platform: "x", id: "x-zuchiangmai", handle: "zuchiangmai", name: "Zu Chiang Mai", owner: "city", broken: false } as const;
const ACCOUNTS: PostSnapshot = {
  ...SAMPLE,
  platforms: SAMPLE.platforms.map((p) => (p.platform === "x" ? { ...p, accounts: [...p.accounts, CITY_X] } : p)),
  drafts: [
    {
      ...(SAMPLE.drafts[0] as PostDraft),
      targets: [
        { platform: "x", owner: "me", account: "x-kant_zu" },
        { platform: "x", owner: "city", account: "x-zuchiangmai" },
      ],
      scheduledAt: NOW - 600_000,
      outcomes: [
        { platform: "x", owner: "me", account: "x-kant_zu", state: "partial", sent: 1, total: 2, error: "x rate limit reached (429)" },
        { platform: "x", owner: "city", account: "x-zuchiangmai", state: "missed" },
      ],
    },
  ],
};

const dialog = (): HTMLElement => document.body.querySelector('[role="dialog"]') as HTMLElement;

const openSheet = (b: HTMLElement): void => (b.querySelector(".ps-acct-connect") as HTMLButtonElement).click();
const pickTab = (label: string) => (): void => {
  const tab = [...document.body.querySelectorAll(".ps-conn-tab")].find((el) => el.textContent?.includes(label)) as HTMLButtonElement;
  tab.click();
};

test("the target row separates own and delegated accounts, marks city and delegated, and shows stopped schedule", async () => {
  const { box, root, savedDrafts, published } = await draw([], ACCOUNTS);
  checkOrWriteScreen("accounts", lines(box.innerHTML));
  const groups = [...box.querySelectorAll(".ps-dest-group")];
  expect(groups.map((g) => g.querySelector(".ps-dest-label")?.textContent)).toEqual(["我的账号", "授权代管账号"]);
  const ownChips = [...(groups[0]?.querySelectorAll(".ps-dest-pill") ?? [])].map((el) => el.textContent);
  const delegatedChips = [...(groups[1]?.querySelectorAll(".ps-dest-pill") ?? [])].map((el) => el.textContent);
  expect(ownChips.slice(0, 2)).toEqual(["✓X · @kant_zu", "○Instagram · @kant.studio"]);
  expect(delegatedChips).toEqual(["✓X · @zuchiangmai城"]);
  expect(box.textContent).toContain("已发出 1/2 条后中断");
  expect(box.querySelector(".ps-stopped-why")?.textContent).toBe("平台的回答：「x rate limit reached (429)」");
  expect(box.textContent).toContain("已过时间");

  const cityChip = [...box.querySelectorAll(".ps-dest-pill")].find((el) => el.textContent?.includes("@zuchiangmai")) as HTMLButtonElement;
  await act(async () => cityChip.click());
  expect(savedDrafts.at(-1)?.targets).toEqual([{ platform: "x", owner: "me", account: "x-kant_zu" }]);

  expect([...box.querySelectorAll(".ps-tool-link")].some((el) => el.textContent === "重新提交")).toBe(false);
  const sendNow = [...box.querySelectorAll(".ps-tool-link")].find((el) => el.textContent === "立即发出") as HTMLButtonElement;
  await act(async () => sendNow.click());
  expect(published).toEqual(["draft-1"]);

  const queueTab = [...box.querySelectorAll(".ps-seg-btn")].find((el) => el.textContent === "队列") as HTMLButtonElement;
  await act(async () => queueTab.click());
  expect(box.querySelector(".ps-slot-stopped")?.textContent).toBe("中途中断");
  act(() => root.unmount());
});

test("a coordinator's sheet manages personal grants in Post while delegating city account management to Embassy", async () => {
  const withResidents: PostSnapshot = {
    ...ACCOUNTS,
    residents: ["did:zu:kant", "did:zu:sael"],
    holders: { coordinator: ["did:zu:kant"], curator: ["did:zu:sael"] },
    grants: [
      {
        key: "x~did_czu_ckant~x-kant_zu",
        cid: "bafy-g1",
        by: "did:zu:kant",
        at: NOW,
        pending: false,
        platform: "x",
        holder: "did:zu:kant",
        account: "x-kant_zu",
        shared: true,
        members: ["did:zu:sael"],
        roles: [],
      },
    ],
    platforms: ACCOUNTS.platforms.map((p) =>
      p.platform === "x" ? { ...p, accounts: p.accounts.map((a) => (a.id === "x-kant_zu" ? { ...a, shared: true } : a)) } : p,
    ),
  };
  const { root, authStarted, grantSaved, grantRevoked, went } = await draw([openSheet, pickTab("X")], withResidents, {
    roles: ["coordinator"],
  });
  checkOrWriteScreen("connect", lines(dialog().outerHTML));
  expect(document.body.querySelector(".ps-conn-owner")).toBeNull();
  expect(dialog().textContent).toContain("城邦组织账号统一在大使馆绑定与分配权限");
  const rows = [...document.body.querySelectorAll(".ps-conn-row")].map((el) => el.textContent);
  expect(rows).toEqual(["@kant_zu已共享共享授权断开连接", "@zuchiangmai城去大使馆管理"]);
  expect(document.body.querySelector('input[type="password"]')).toBeNull();
  expect(document.body.textContent).not.toContain("开发者后台");

  expect(document.body.querySelectorAll(".ps-conn-row .ui-button")).toHaveLength(0);
  expect(document.body.querySelectorAll(".ps-conn-row .ps-conn-out")).toHaveLength(1);
  expect(document.body.querySelectorAll(".ps-conn-row .ps-conn-share")).toHaveLength(2);

  const shareBtn = document.body.querySelector(".ps-conn-row .ps-conn-share") as HTMLButtonElement;
  await act(async () => shareBtn.click());
  const panel = document.body.querySelector(".ps-share-panel") as HTMLElement;
  expect(panel.textContent).toContain("标记为城邦 / 团队共享账号");
  expect(panel.textContent).toContain("sael");
  const curatorBox = [...panel.querySelectorAll("label")]
    .find((l) => l.textContent?.includes("策展人"))
    ?.querySelector("input") as HTMLInputElement;
  await act(async () => curatorBox.click());
  const didInput = panel.querySelector('input[placeholder="did:zu:..."]') as HTMLInputElement;
  const didSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  await act(async () => {
    didSetter?.call(didInput, "did:zu:alice99");
    didInput.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const addBtn = panel.querySelector(".ps-share-did-add") as HTMLButtonElement;
  await act(async () => addBtn.click());
  const saveGrantBtn = panel.querySelector(".ps-conn-share-save") as HTMLButtonElement;
  await act(async () => saveGrantBtn.click());
  expect(grantSaved).toEqual([
    expect.objectContaining({
      platform: "x",
      owner: "me",
      account: "x-kant_zu",
      shared: true,
      members: ["did:zu:sael", "did:zu:alice99"],
      roles: ["curator"],
    }),
  ]);

  await act(async () => (document.body.querySelector(".ps-conn-row .ps-conn-share") as HTMLButtonElement).click());
  const revokeBtn = [...document.body.querySelectorAll(".ps-share-actions button")].find((b) =>
    b.textContent?.includes("撤销全部授权"),
  ) as HTMLButtonElement;
  await act(async () => revokeBtn.click());
  expect(grantRevoked).toEqual([expect.objectContaining({ platform: "x", owner: "me", id: "x-kant_zu" })]);

  const authBtn = [...document.body.querySelectorAll("button")].find((el) => el.textContent?.includes("官方页面授权")) as HTMLButtonElement;
  await act(async () => authBtn.click());
  expect(authStarted).toEqual([{ platform: "x", owner: "me" }]);

  const embassyBtn = [...document.body.querySelectorAll(".ps-conn-row")][1]?.querySelector(".ps-conn-share") as HTMLButtonElement;
  await act(async () => embassyBtn.click());
  expect(went).toEqual(["/embassy/foundations"]);
  act(() => root.unmount());
});

test("a resident cannot manage city or delegated accounts and sees clear separation and holder read-only badge", async () => {
  const delegatedSnap: PostSnapshot = {
    ...ACCOUNTS,
    platforms: ACCOUNTS.platforms.map((p) =>
      p.platform === "x"
        ? {
            ...p,
            accounts: [
              ...p.accounts,
              {
                platform: "x",
                id: "x-long",
                handle: "longevity_org",
                name: "Longevity",
                owner: "delegated",
                holder: "did:zu:ada1",
                broken: false,
              },
            ],
          }
        : p,
    ),
  };
  const { box, root } = await draw([openSheet, pickTab("X")], delegatedSnap);
  expect(box.textContent).toContain("X · @longevity_org");
  expect(box.textContent).toContain("代管");
  expect(document.body.querySelector(".ps-conn-owner")).toBeNull();
  const subheads = [...document.body.querySelectorAll(".ps-conn-subhead")].map((el) => el.textContent);
  expect(subheads).toEqual(["我的账号", "授权代管账号"]);
  const rows = [...document.body.querySelectorAll(".ps-conn-row")].map((el) => el.textContent);
  expect(rows).toEqual(["@kant_zu共享授权断开连接", "@zuchiangmai城代管只读", "@longevity_org代管持有人：ada1代管只读"]);
  act(() => root.unmount());
});

test("X and Instagram need the city's application: not set up or not offered, the sheet says so and offers nothing", async () => {
  const notSetUp: PostSnapshot = {
    ...SAMPLE,
    platforms: SAMPLE.platforms.map((p) =>
      p.platform === "x" || p.platform === "fb"
        ? { ...p, authKind: "password", accounts: [], connected: false }
        : p.platform === "ins"
          ? { ...p, known: false }
          : p,
    ),
  };
  const { root } = await draw([openSheet, pickTab("X")], notSetUp, { roles: ["coordinator"] });
  checkOrWriteScreen("connect-not-open", lines(dialog().outerHTML));
  expect(dialog().textContent).toContain("本城还没有开通 X：需要协调者先在大使馆配好这个平台的应用密钥。");
  const noOffer = (): void => {
    expect(document.body.querySelector('input[type="password"]')).toBeNull();
    expect([...document.body.querySelectorAll("button")].some((el) => el.textContent?.includes("官方页面授权"))).toBe(false);
    expect([...document.body.querySelectorAll("button")].some((el) => el.textContent === "保存连接")).toBe(false);
    expect(document.body.querySelector(".ps-conn-owner")).toBeNull();
  };
  noOffer();

  await act(async () => pickTab("Facebook")());
  expect(dialog().textContent).toContain("本城还没有开通 Facebook：需要协调者先在大使馆配好这个平台的应用密钥。");
  noOffer();

  await act(async () => pickTab("Instagram")());
  expect([...document.body.querySelectorAll("button")].some((el) => el.textContent?.includes("官方页面授权"))).toBe(true);
  act(() => root.unmount());

  const offline: PostSnapshot = {
    ...SAMPLE,
    platforms: SAMPLE.platforms.map((p) => (p.platform === "x" ? { ...p, available: false, known: false, accounts: [] } : p)),
  };
  const asked = [
    [{}, "本城还没有打开「社交发布」。请协调者在大使馆打开后，再来这里连接 X 账号。"],
    [{ roles: ["coordinator"] }, "本城还没有打开「社交发布」。在大使馆「服务与密钥」的「主机服务」里打开后，就能在这里连接 X 账号。"],
    [{ resident: false }, "成为本城居民后，才能在这里连接 X 账号。"],
    [{ resident: false, roles: ["coordinator"] }, "成为本城居民后，才能在这里连接 X 账号。"],
  ] as const;
  for (const [who, line] of asked) {
    const next = await draw([openSheet, pickTab("X")], offline, who);
    expect(dialog().querySelector(".ps-conn-off")?.textContent).toBe(line);
    noOffer();
    act(() => next.root.unmount());
  }
});

test("opening the sheet reads the platforms again, and a reading that did not get through keeps the accounts and says why", async () => {
  const late: PostSnapshot = {
    ...ACCOUNTS,
    platforms: ACCOUNTS.platforms.map((p) => (p.platform === "x" ? { ...p, trouble: "timeout" } : p)),
  };
  const { root, refreshed } = await draw([openSheet, pickTab("X")], late);
  expect(refreshed.length).toBeGreaterThan(0);
  const rows = [...document.body.querySelectorAll(".ps-conn-row")].map((el) => el.textContent);
  expect(rows).toEqual(["@kant_zu共享授权断开连接", "@zuchiangmai城代管只读"]);
  expect(dialog().querySelector(".ps-conn-off")?.textContent).toBe(
    "本城的主机这次没有及时回答 X 的连接状态，稍后打开这里会再读一次。下面是上次读到的账号。",
  );
  expect([...document.body.querySelectorAll("button")].some((el) => el.textContent?.includes("官方页面授权"))).toBe(true);
  act(() => root.unmount());
});

test("coming back from a platform's sign-in, the page says how it went and takes it off the address", async () => {
  const ok = await draw([], SAMPLE, { signIn: { platform: "x", connected: true, reason: "" } });
  expect(ok.toasts).toEqual(["已连接 X"]);
  expect(ok.signIn.getSnapshot()).toBeNull();
  expect(document.body.querySelector("[role='dialog']")).toBeNull();
  act(() => ok.root.unmount());

  const no = await draw([], SAMPLE, { signIn: { platform: "x", connected: false, reason: "denied" } });
  expect(no.toasts).toEqual(["你在 X 上没有同意授权，账号没有连接。"]);
  expect(dialog().textContent).toContain("官方页面授权");
  expect(dialog().textContent).toContain("你在 X 上没有同意授权");
  act(() => no.root.unmount());

  const noFbPage = await draw([], SAMPLE, { signIn: { platform: "fb", connected: false, reason: "no_fb_page" } });
  expect(noFbPage.toasts).toEqual([
    "没有选中可发帖的 Facebook 公共主页。Meta 只支持绑定公共主页（不支持个人号），请先创建主页并在授权弹窗中勾选。",
  ]);
  expect(dialog().textContent).toContain("没有选中可发帖的 Facebook 公共主页");
  act(() => noFbPage.root.unmount());

  const noIg = await draw([], SAMPLE, { signIn: { platform: "ins", connected: false, reason: "no_ig_account" } });
  expect(noIg.toasts).toEqual(["没有选中可发帖的 Instagram 专业账号。请先转为创作者或企业号，并在授权弹窗中勾选要连接的账号。"]);
  expect(dialog().textContent).toContain("没有选中可发帖的 Instagram 专业账号");
  act(() => noIg.root.unmount());

  const old = await draw([], SAMPLE, { signIn: { connected: false, reason: "expired" } });
  expect(old.toasts).toEqual(["这次授权没有完成，请再连接一次。"]);
  act(() => old.root.unmount());
});

test("Bluesky keeps its app-password form, flat, and connects as the person", async () => {
  const { root, connected } = await draw([openSheet, pickTab("Bluesky")]);
  expect(document.body.querySelector("details")).toBeNull();
  expect(document.body.textContent).toContain("PDS 地址（可选）");
  expect(document.body.querySelector('input[type="password"]')).not.toBeNull();
  act(() => root.unmount());
  expect(connected).toEqual([]);
});

test("a draft that stopped midway when sent now, with no schedule, still says where it stopped and offers to send the rest", async () => {
  const stopped: PostSnapshot = {
    ...SAMPLE,
    drafts: [
      {
        ...(SAMPLE.drafts[0] as PostDraft),
        outcomes: [
          { platform: "x", owner: "me", account: "x-kant_zu", state: "partial", sent: 1, total: 2, error: "x rate limit reached (429)" },
        ],
      },
    ],
  };
  const { box, root, published } = await draw([], stopped);
  const notice = box.querySelector(".ps-banner.stopped");
  expect(notice?.textContent).toContain("已发出 1/2 条后中断");
  expect([...(notice?.querySelectorAll("button") ?? [])].map((el) => el.textContent)).toEqual(["立即发出"]);
  expect(box.querySelector(".ps-banner.sched")).toBeNull();
  const sendNow = notice?.querySelector("button") as HTMLButtonElement;
  await act(async () => sendNow.click());
  expect(published).toEqual(["draft-1"]);
  act(() => root.unmount());
});

test("in a closed city drafts and posts stay but nothing is published, scheduled or taken down; reopened, the entries are back", async () => {
  const open: CityNow = { did: "did:zu:city", name: "zuchiangmai.com", loaded: true, resident: true, roles: [] };
  const city = cell<CityNow>({ ...open, closed: NOW - 86_400_000 });
  const buttons = (b: HTMLElement): (string | null)[] => [...b.querySelectorAll("button")].map((el) => el.textContent);
  const { box, root, published } = await draw([], ACCOUNTS, { city });
  expect(box.querySelector(".ps-btn-pub")).toBeNull();
  expect(box.querySelector(".ps-btn-sched")).toBeNull();
  expect(box.textContent).toContain("这座城已关闭，不能再发布。");
  expect(box.querySelector("textarea")).not.toBeNull();
  expect(box.textContent).toContain("已发出 1/2 条后中断");
  expect(buttons(box)).not.toContain("立即发出");
  expect(buttons(box)).not.toContain("重新提交");
  expect(buttons(box)).not.toContain("改时间");
  const queueTab = [...box.querySelectorAll(".ps-seg-btn")].find((el) => el.textContent === "队列") as HTMLButtonElement;
  await act(async () => queueTab.click());
  expect(buttons(box)).not.toContain("填入");
  expect(buttons(box).some((x) => x?.includes("新建"))).toBe(true);
  const postedTab = [...box.querySelectorAll(".ps-seg-btn")].find((el) => el.textContent === "已发") as HTMLButtonElement;
  await act(async () => postedTab.click());
  await act(async () => (box.querySelector(".ps-rail-scroll .ps-draft-select") as HTMLButtonElement).click());
  expect(box.textContent).toContain("已发布记录");
  expect(box.textContent).toContain("这座城已关闭，不能再撤下。");
  expect(buttons(box)).toContain("复制为新草稿");
  expect(buttons(box)).not.toContain("撤下");
  expect(published).toEqual([]);

  act(() => city.set(open));
  expect(buttons(box)).toContain("撤下");
  expect(box.textContent).not.toContain("这座城已关闭");
  await act(async () => (box.querySelector('[aria-label="返回写作"]') as HTMLButtonElement).click());
  expect(box.querySelector(".ps-btn-pub")).not.toBeNull();
  expect(box.querySelector(".ps-btn-sched")).not.toBeNull();
  expect(buttons(box)).toContain("立即发出");
  act(() => root.unmount());
});

test("deep links open connect sheet or select target draft, connected return refreshes accounts, and numbered X overflow blocks publish", async () => {
  const baseDraft = SAMPLE.drafts[0];
  if (!baseDraft) throw new Error("missing sample draft");
  const secondDraft: PostDraft = {
    ...baseDraft,
    id: "draft-2",
    segments: [
      { id: "d2-s1", text: "字".repeat(138), media: [] },
      { id: "d2-s2", text: "第二段短句", media: [] },
    ],
    xNumbered: true,
    pinned: false,
  };
  const snapWithTwo: PostSnapshot = {
    ...SAMPLE,
    drafts: [baseDraft, secondDraft],
  };

  const first = await draw([], snapWithTwo, {
    signIn: { connected: true, platform: "x", reason: "", draftId: "draft-2" },
  });
  expect(first.refreshed.length).toBeGreaterThanOrEqual(1);
  expect(first.toasts).toContain("已连接 X");
  expect(first.box.querySelector("textarea")?.value).toBe("字".repeat(138));

  const pubBtn = first.box.querySelector(".ps-btn-pub") as HTMLButtonElement;
  await act(async () => pubBtn.click());
  expect(first.toasts).toContain("有段落超出 X 字数上限，请精简或点击按句拆成连帖");
  expect(first.published).toEqual([]);
  act(() => first.root.unmount());

  const second = await draw([], SAMPLE, {
    signIn: { connected: false, reason: "", openConnect: "bsky" },
  });
  const activeTab = document.querySelector('.ps-conn-tab[aria-selected="true"]');
  expect(activeTab?.textContent).toContain("Bluesky");
  act(() => second.root.unmount());
});

const TALK = "did:zu:host~talk";
const backButton = (box: HTMLElement): HTMLButtonElement | undefined =>
  box.querySelector<HTMLButtonElement>(".v2bar button[aria-label^='返回']") ?? undefined;

test("an event's draft address makes the event's draft and stays on 发布 with the way back to the event", async () => {
  const from = `/events/${TALK}/manage`;
  const { box, root, eventDrafts, went } = await draw([], SAMPLE, {
    sub: `from-event/${TALK}|did:zu:bob~notes|recap`,
    search: `?from=${encodeURIComponent(from)}`,
  });
  await vi.waitFor(() => expect(eventDrafts).toEqual([{ event: TALK, mode: "recap", refs: ["did:zu:bob~notes"] }]));
  await vi.waitFor(() => expect(went).toContain(withFrom("/post", from)));
  const back = backButton(box);
  expect(back?.getAttribute("aria-label")).toBe("返回");
  await act(async () => back?.click());
  expect(went.at(-1)).toBe(from);
  act(() => root.unmount());
});

test("an unsafe ?from= is never followed: 发布 goes back to the desktop instead", async () => {
  for (const bad of ["//evil.com", "https://evil.com", "javascript:alert(1)", "/\\evil.com", "/%2F%2Fevil.com", "/events\u0000x"]) {
    const { box, root, went } = await draw([], SAMPLE, { sub: `from-event/${TALK}||promote`, search: `?from=${encodeURIComponent(bad)}` });
    await vi.waitFor(() => expect(went).toContain("/post"));
    expect(went.some((w) => w.includes("evil") || w.includes("javascript"))).toBe(false);
    const back = backButton(box);
    expect(back?.getAttribute("aria-label"), bad).toBe("返回桌面");
    await act(async () => back?.click());
    expect(went.at(-1)).toBe("/");
    act(() => root.unmount());
  }
});

test("a send that reached only some accounts lists each one, sent or not and why", async () => {
  const { box, root, published } = await draw([], SAMPLE, {
    publish: {
      sentCount: 1,
      errors: ["Instagram @kant.studio: rate limited"],
      results: [
        { platform: "x", label: "X @kant_zu", ok: true, url: "https://x.com/kant_zu/status/1" },
        { platform: "ins", label: "Instagram @kant.studio", ok: false, error: "rate limited" },
      ],
    },
  });
  const pubBtn = box.querySelector(".ps-btn-pub") as HTMLButtonElement;
  await act(async () => pubBtn.click());
  await act(async () => pubBtn.click());
  expect(published).toEqual(["draft-1"]);
  const panel = box.querySelector(".ps-sent");
  expect(panel?.getAttribute("role")).toBe("status");
  const rows = [...(panel?.querySelectorAll("li") ?? [])];
  expect(rows.map((r) => r.hasAttribute("data-ok"))).toEqual([true, false]);
  expect(rows[0]?.textContent).toContain("X @kant_zu");
  expect(rows[0]?.querySelector("a")?.getAttribute("href")).toBe("https://x.com/kant_zu/status/1");
  expect(rows[1]?.textContent).toContain("Instagram @kant.studio");
  expect(rows[1]?.textContent).toContain("rate limited");
  const close = panel?.querySelector<HTMLButtonElement>(".ps-sent-x");
  await act(async () => close?.click());
  expect(box.querySelector(".ps-sent")).toBeNull();
  act(() => root.unmount());
});

const cityAccount = (platform: "x" | "ins", id: string, handle: string, broken = false) =>
  ({ platform, id, handle, name: handle, owner: "city", broken }) as const;

const WITH_ENTITIES: PostSnapshot = {
  ...SAMPLE,
  platforms: SAMPLE.platforms.map((p) =>
    p.platform === "x"
      ? { ...p, accounts: [...p.accounts, cityAccount("x", "x-4seas", "4seas"), cityAccount("x", "x-long", "4seas_longevity")] }
      : p.platform === "ins"
        ? { ...p, accounts: [...p.accounts, cityAccount("ins", "ins-4seas", "4seas.city", true)] }
        : p,
  ),
  drafts: [
    ...SAMPLE.drafts,
    {
      ...(SAMPLE.drafts[0] as PostDraft),
      id: "draft-long",
      segments: [{ id: "l1", text: "本周六下午 3 点，长寿小组第二次读书会。", media: [] }],
      targets: [{ platform: "x", owner: "city", account: "x-long" }],
      tag: "",
      pinned: false,
    },
  ],
  replies: [
    ...SAMPLE.replies,
    {
      uid: "x:r9",
      platform: "x",
      owner: "city",
      account: "x-long",
      id: "r9",
      postId: "p9",
      authorName: "Mo",
      authorHandle: "@mo",
      text: "读书会还能报名吗？",
      at: NOW - 300_000,
    },
  ],
  entities: [
    {
      key: "e-4seas",
      name: "4seas",
      since: NOW - 10_000,
      accounts: [
        { platform: "x", account: "x-4seas" },
        { platform: "ins", account: "ins-4seas" },
      ],
      by: "did:zu:ada",
      at: NOW,
      pending: false,
    },
    {
      key: "e-long",
      name: "Longevity",
      since: NOW,
      accounts: [{ platform: "x", account: "x-long" }],
      by: "did:zu:ada",
      at: NOW,
      pending: false,
    },
  ],
};

test("post with entities shows the peer entity column, and choosing one narrows drafts, replies, and accounts to it", async () => {
  const { box, root } = await draw([], WITH_ENTITIES);
  checkOrWriteScreen("entities", lines(box.innerHTML));
  const scopes = [...box.querySelectorAll(".ps-entities .ps-scope")];
  expect(scopes.map((b) => b.querySelector(".ps-scope-name")?.textContent)).toEqual(["全部", "我的账号", "4seas", "Longevity"]);
  expect(scopes[2]?.querySelector(".ps-scope-broken")).not.toBeNull();
  expect(scopes[3]?.querySelector(".ps-scope-count")?.textContent).toBe("1");
  expect(scopes[0]?.getAttribute("aria-pressed")).toBe("true");
  expect(box.querySelector('[data-entity-dest="e-4seas"]')?.textContent).toContain("4seas");

  await act(async () => (scopes[3] as HTMLButtonElement).click());
  expect(box.querySelector(".ps-entities .ps-scope.on .ps-scope-name")?.textContent).toBe("Longevity");
  const dest = box.querySelector(".ps-dest-bar") as HTMLElement;
  expect(dest.querySelector(".ps-dest-label")?.textContent).toBe("以 Longevity 发布");
  expect([...dest.querySelectorAll(".ps-dest-pill")].map((el) => el.textContent)).toEqual(["✓X · @4seas_longevity城"]);
  expect(box.querySelector(".ps-rail")?.textContent).toContain("长寿小组");
  expect(box.querySelector(".ps-rail")?.textContent).not.toContain("签名钥匙");
  act(() => root.unmount());
});

test("post without entities keeps the column away", async () => {
  const { box, root } = await draw();
  expect(box.querySelector(".ps-entities")).toBeNull();
  act(() => root.unmount());
});

test("an entity's draft that also goes to another account says so instead of hiding it", async () => {
  const mixed: PostSnapshot = {
    ...WITH_ENTITIES,
    drafts: WITH_ENTITIES.drafts.map((d) =>
      d.id === "draft-long" ? { ...d, targets: [...d.targets, { platform: "x", owner: "me", account: "x-kant_zu" }] } : d,
    ),
  };
  const { box, root } = await draw([], mixed);
  const longevity = [...box.querySelectorAll(".ps-entities .ps-scope")].find((b) => b.textContent?.includes("Longevity"));
  await act(async () => (longevity as HTMLButtonElement).click());
  const extra = box.querySelector("[data-dest-elsewhere]") as HTMLElement;
  expect(extra.querySelector(".ps-dest-label")?.textContent).toBe("也发到");
  expect(extra.textContent).toContain("@kant_zu");
  act(() => root.unmount());
});

test("a reply opened in the reply view is marked seen, and the reply count leaves out seen ones", async () => {
  const twoReplies: PostSnapshot = {
    ...SAMPLE,
    replies: [
      { ...(SAMPLE.replies[0] as ReplyEntry), uid: "bsky:r1", seenAt: NOW - 1000 },
      { ...(SAMPLE.replies[0] as ReplyEntry), uid: "bsky:r2", id: "r2", text: "第二条" },
    ],
  };
  const { box, root, seen } = await draw([], twoReplies);
  const replyNav = [...box.querySelectorAll(".ps-nav-btn")].find((el) => el.textContent?.includes("回复")) as HTMLElement;
  expect(replyNav.textContent).toContain("1");
  await act(async () => replyNav.click());
  expect(seen).toEqual([]);
  const second = [...box.querySelectorAll(".ps-draft-item .ps-pop-item")].find((el) =>
    el.parentElement?.textContent?.includes("第二条"),
  ) as HTMLButtonElement;
  await act(async () => second.click());
  expect(seen).toEqual(["bsky:r2"]);
  act(() => root.unmount());
});
