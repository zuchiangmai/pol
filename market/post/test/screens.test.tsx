// @vitest-environment happy-dom
//
// Screen snapshot and interactive tests for `@pol-market/post`: verifies
// deterministic HTML output across Write, Instagram 4:5 carousel, Plan calendar,
// and Replies screens, plus two-step publish confirmation.

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cell } from "@pol/app-kit";
import { domain } from "@pol/locale/words";
import { hookOf, standardKit } from "@pol/ui/testing";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import { EMPTY_POD_VIEW, type PostPodView } from "../src/client/pod-bridge.ts";
import type { PostDraft, PostSnapshot } from "../src/model.ts";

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
    { platform: "x", available: true, connected: true, broken: false, authKind: "oauth", handle: "kant_zu", queued: 0 },
    { platform: "ins", available: true, connected: true, broken: false, authKind: "oauth", handle: "kant.studio", queued: 0 },
    { platform: "bsky", available: true, connected: false, broken: false, authKind: "password", queued: 0 },
    { platform: "farcaster", available: true, connected: false, broken: false, authKind: "signer", queued: 0 },
  ],
  slotTimes: ["12:00", "17:00"],
  drafts: [
    {
      id: "draft-1",
      segments: [
        { id: "s1", text: "为什么我们把签名钥匙留在浏览器本机，而不是托管给服务器？", media: [] },
        { id: "s2", text: "一次排好连帖与 4:5 轮播卡片，直接同步发往四个社交平台。", media: [] },
      ],
      targets: ["x", "ins"],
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
  opts?: { readonly podView?: PostPodView; readonly sub?: string },
) {
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  const published: string[] = [];
  const savedDrafts: PostDraft[] = [];
  const importedFromRefs: { refs: readonly string[]; eventRef?: string }[] = [];
  const importedPodIds: string[] = [];
  const connected: { platform: string; handle?: string; secret?: string }[] = [];
  const t = domain("post");
  const tSocial = domain("pol-services");

  await act(async () =>
    root.render(
      <PostPage
        {...standardKit({
          useApps: hookOf([{ id: "p", name: "post", title: "发布", publisher: "pol", enabled: true }]),
          useCity: hookOf({ did: "did:zu:city", name: "zuchiangmai.com", loaded: true, resident: true, roles: [] }),
        })}
        sub={opts?.sub ?? ""}
        useStudio={hookOf(cell(snapshot))}
        useNames={hookOf(cell({ of: (did: string) => did.slice(-4) }))}
        usePod={hookOf(cell(opts?.podView ?? EMPTY_POD_VIEW))}
        createDraft={async () => "draft-new"}
        saveDraft={async (d) => {
          savedDrafts.push(d);
        }}
        duplicateDraft={async () => "draft-copy"}
        deleteDraft={async () => {}}
        togglePinDraft={async () => {}}
        setSlotTimes={async () => {}}
        attachFile={async () => ({ cid: "bafy1", mime: "image/jpeg", origin: "local" })}
        makeWaveCard={async (w) => ({
          cid: "bafy-wave-card",
          mime: "image/jpeg",
          origin: "archive",
          ...(w.fromRef ? { fromRef: w.fromRef } : {}),
        })}
        publishNow={async (d) => {
          published.push(d.id);
          return { sentCount: d.targets.length, errors: [] };
        }}
        scheduleAt={async () => {}}
        unscheduleDraft={async () => {}}
        takeDownNote={async () => {}}
        refreshConnections={async () => {}}
        startPlatformAuth={async () => ({ kind: "oauth", url: "https://example.com/oauth" })}
        connectPlatform={async (platform, input) => {
          connected.push({
            platform,
            ...(input.handle ? { handle: input.handle } : {}),
            ...(input.secret ? { secret: input.secret } : {}),
          });
        }}
        disconnectPlatform={async () => {}}
        openExternal={() => {}}
        tSocial={(s, v) => tSocial(s, v)}
        refreshReplies={async () => {}}
        sendReply={async () => {}}
        polishSegment={async () => "润色文本"}
        copyLink={async () => true}
        loadTapeQuotes={async () => [
          { timeMs: 252_000, timeLabel: "04:12", speaker: "Vitalik", text: "公共记忆归城邦，私人草稿归个人 Pod。", marked: true },
        ]}
        updateMaterialPrefs={async () => {}}
        savePodClip={async () => "podclip:new"}
        removePodClip={async () => {}}
        createDraftFromRefs={async (refs, eventRef) => {
          importedFromRefs.push({ refs, ...(eventRef ? { eventRef } : {}) });
          return "draft-1";
        }}
        splitTextToSegments={async (_, text) => [text.slice(0, 20), text.slice(20) || "第二段"]}
        resolvePodEntry={async (entryId) => ({
          title: "清迈驻地随笔",
          text: "在个人 Pod 里写下的第一版手记。",
          media: [{ cid: "bafy-pod-pic", mime: "image/jpeg", origin: "pod", fromRef: entryId }],
          fromRef: entryId,
        })}
        importPodEntryAsDraft={async (entryId) => {
          importedPodIds.push(entryId);
          return "draft-1";
        }}
        t={(s, v) => t(s, v)}
      />,
    ),
  );

  for (const step of steps) await act(async () => step(box));
  return { box, root, published, connected, savedDrafts, importedFromRefs, importedPodIds };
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

test("post surfaces X, Instagram, Bluesky, and Farcaster directly without Garden and opens 4-platform connection Sheet", async () => {
  const { box, root } = await draw([
    (b) => {
      const acctBtn = b.querySelector(".ps-acct-connect") as HTMLButtonElement;
      acctBtn.click();
    },
  ]);
  const destPillsText = [...box.querySelectorAll(".ps-dest-pill")].map((el) => el.textContent).join(" ");
  expect(destPillsText).toContain("X");
  expect(destPillsText).toContain("Instagram");
  expect(destPillsText).toContain("Bluesky");
  expect(destPillsText).toContain("Farcaster");
  expect(destPillsText).not.toContain("园地");

  expect(document.body.textContent).toContain("绑定社交平台账号");
  const connTabs = [...document.body.querySelectorAll(".ps-conn-tab")].map((el) => el.textContent?.trim());
  expect(connTabs).toEqual(["X", "Instagram", "Bluesky", "Farcaster"]);

  // Since X and Instagram are already connected in SAMPLE, openConnect() defaults to the first unconnected platform (Bluesky)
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
  const customRunAt = Date.UTC(2026, 10, 25, 15, 23, 0); // 15:23 UTC — not in preset ["12:00", "17:00"]
  const farRunAt = Date.UTC(2026, 11, 20, 9, 45, 0); // Beyond 14-day grid
  const snapWithAll: PostSnapshot = {
    ...SAMPLE,
    platforms: [
      { platform: "x", available: true, connected: true, broken: false, authKind: "oauth", handle: "kant_zu", queued: 1 },
      { platform: "ins", available: true, connected: true, broken: false, authKind: "oauth", handle: "kant.studio", queued: 1 },
      { platform: "bsky", available: true, connected: true, broken: false, authKind: "password", handle: "kant.bsky.social", queued: 1 },
      { platform: "farcaster", available: true, connected: true, broken: false, authKind: "signer", handle: "kant.eth", queued: 1 },
    ],
    drafts: [
      ...SAMPLE.drafts.map((d) => ({
        ...d,
        segments: [{ id: "s1", text: "阅读全文 https://zuchiangmai.com/post", media: [] }],
        targets: ["x", "ins", "bsky", "farcaster"] as const,
      })),
      {
        id: "sched-custom",
        segments: [{ id: "sc1", text: "下午三点二十三分的自定义排期内容", media: [] }],
        targets: ["x"],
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
        targets: ["x"],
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
  expect(compTabs).toEqual(["素材库", "X", "Ins 4:5", "Bluesky", "Farcaster"]);

  // Switch to Bluesky dedicated preview: shows 300-char meter and link facet card
  const bskyTab = [...box.querySelectorAll(".ps-comp-tab")].find((el) => el.textContent === "Bluesky") as HTMLButtonElement;
  await act(async () => bskyTab.click());
  expect(box.textContent).toContain("单段上限 300 字");
  expect(box.textContent).toContain("zuchiangmai.com");

  // Switch to Farcaster dedicated preview: shows /channel selector and byte meter
  const fcTab = [...box.querySelectorAll(".ps-comp-tab")].find((el) => el.textContent === "Farcaster") as HTMLButtonElement;
  await act(async () => fcTab.click());
  expect(box.textContent).toContain("/zuzalu");
  expect(box.textContent).toContain("/320B");

  // Switch left rail to Queue: custom 15:23 and beyond-14-day scheduled drafts both appear
  const queueTab = [...box.querySelectorAll(".ps-seg-btn")].find((el) => el.textContent === "队列") as HTMLButtonElement;
  await act(async () => queueTab.click());
  expect(box.textContent).toContain("15:23");
  expect(box.textContent).toContain("下午三点二十三分的自定义排期内容");
  expect(box.textContent).toContain("下个月二十号的远期预告");

  // Switch mode to Plan calendar: custom 15:23 appears in today's cell, and beyond-14-day appears in 更远日期排期
  const planBtn = [...box.querySelectorAll(".ps-nav-btn")].find((el) => el.textContent?.includes("排期")) as HTMLButtonElement;
  await act(async () => planBtn.click());
  expect(box.textContent).toContain("15:23 · 下午三点二十三分的自定义排期内容");
  expect(box.textContent).toContain("更远日期排期");
  expect(box.textContent).toContain("下个月二十号的远期预告");
  act(() => root.unmount());
});

test("post Material Studio bridges City Archive quotes/wave-cards, Personal Pod entries, and incoming route handoffs", async () => {
  const snapWithMaterials: PostSnapshot = {
    ...SAMPLE,
    channels: [{ id: "did:zu:host~ev/2026/open", kind: "event", title: "清迈共居开幕圆桌", at: NOW }],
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
        at: NOW - 8_000,
      },
    ],
    podVaultMaterials: [
      {
        id: "podclip:1",
        ref: "pod:clip:1",
        source: "pod",
        kind: "text",
        title: "深夜未公开灵感",
        excerpt: "先锁在自己 Pod 里的思考片段",
        fullText: "先锁在自己 Pod 里的思考片段",
        badge: "私密草稿",
        at: NOW - 5_000,
      },
    ],
  };

  const podView: PostPodView = {
    available: true,
    groups: [{ id: "app:garden", name: "园地", icon: "doc", count: 1, bytes: 512, badge: "" }],
    entries: [
      {
        id: "rec:bafy-pod-1",
        groupId: "app:garden",
        cityDid: "did:zu:city",
        title: "清迈驻地随笔",
        sub: "1 张图片",
        at: NOW - 3_000,
        bytes: 512,
        pending: false,
        badge: "",
      },
    ],
    mediaItems: [],
  };

  const { box, root, savedDrafts, importedFromRefs } = await draw(
    [
      (b) => {
        const matTab = [...b.querySelectorAll(".ps-comp-tab")].find((el) => el.textContent === "素材库") as HTMLButtonElement;
        matTab.click();
      },
    ],
    snapWithMaterials,
    { podView, sub: "from-event/did:zu:host~ev/2026/open|did:zu:bob~p1" },
  );

  expect(importedFromRefs).toEqual([{ refs: ["did:zu:bob~p1"], eventRef: "did:zu:host~ev/2026/open" }]);
  expect(box.textContent).not.toContain("园地");
  expect(box.textContent).toContain("开幕圆桌全场录音");

  // Expand audio transcript quotes and generate a 4:5 waveform card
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

  // Switch to Personal Pod tab: shows privacy guard, vault clip, and live Pod entry (with "园地" sanitized)
  const podTab = [...box.querySelectorAll(".ps-tray-src")].find((el) => el.textContent?.includes("个人 Pod")) as HTMLButtonElement;
  await act(async () => podTab.click());
  expect(box.textContent).not.toContain("园地");
  expect(box.textContent).toContain("调入草稿仍只锁在本机");
  expect(box.textContent).toContain("深夜未公开灵感");
  expect(box.textContent).toContain("清迈驻地随笔");

  const insertPodEntryBtn = [...box.querySelectorAll(".ps-mat-card")]
    .find((c) => c.textContent?.includes("清迈驻地随笔"))
    ?.querySelector(".ps-mat-btn") as HTMLButtonElement;
  await act(async () => insertPodEntryBtn.click());
  expect(savedDrafts.at(-1)?.segments[0]?.media.some((m) => m.cid === "bafy-pod-pic")).toBe(true);

  act(() => root.unmount());
});
