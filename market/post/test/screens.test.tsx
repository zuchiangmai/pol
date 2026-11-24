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
import type { PostSnapshot } from "../src/model.ts";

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
  gardenName: "kant",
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
        { id: "s2", text: "对外发往四个平台的同时，原件永远先签一条记录留在你的园地。", media: [] },
      ],
      targets: ["x", "ins", "garden"],
      channel: "zuzalu",
      insDark: false,
      insTheme: "paper",
      insCover: true,
      insFrame: "matte",
      xNumbered: true,
      xLinkLast: false,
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
      segments: ["上一条离线签下的园地原件"],
      media: [],
      receipts: [{ platform: "bsky", id: "at://1", url: "https://bsky.app/profile/kant.bsky.social/post/1" }],
      gardenSlug: "post-n1",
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

async function draw(steps: ((box: HTMLElement) => void)[] = []) {
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  const published: string[] = [];
  const launchedX: string[] = [];
  const copiedTexts: string[] = [];
  let exportedPacks = 0;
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
        sub=""
        origin="https://zuchiangmai.com"
        useStudio={hookOf(cell(SAMPLE))}
        useNames={hookOf(cell({ of: (did: string) => did.slice(-4) }))}
        createDraft={async () => "draft-new"}
        saveDraft={async () => {}}
        duplicateDraft={async () => "draft-copy"}
        deleteDraft={async () => {}}
        togglePinDraft={async () => {}}
        setSlotTimes={async () => {}}
        attachFile={async () => ({ cid: "bafy1", mime: "image/jpeg" })}
        publishNow={async (d) => {
          published.push(d.id);
          return { sentCount: d.targets.length, errors: [] };
        }}
        scheduleAt={async () => {}}
        exportInsPack={async () => {
          exportedPacks += 1;
          return { mode: "downloaded", count: 2 };
        }}
        launchXIntent={(text) => {
          launchedX.push(text);
        }}
        copyPlain={async (text) => {
          copiedTexts.push(text);
          return true;
        }}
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
        t={(s, v) => t(s, v)}
      />,
    ),
  );

  for (const step of steps) await act(async () => step(box));
  return { box, root, published, launchedX, copiedTexts, getExportedPacks: () => exportedPacks, connected };
}

test("post write screen matches kept HTML and uses two-step publish confirmation", async () => {
  const { box, root, published } = await draw();
  checkOrWriteScreen("write", lines(box.innerHTML));

  const pubBtn = box.querySelector(".ps-btn-pub") as HTMLButtonElement;
  expect(pubBtn.textContent).toBe("发布");
  await act(async () => pubBtn.click());
  expect(published).toEqual([]);
  expect(pubBtn.textContent).toBe("确认发往 3 处");
  await act(async () => pubBtn.click());
  expect(published).toEqual(["draft-1"]);
  act(() => root.unmount());
});

test("post Instagram 4:5 carousel preview screen matches kept HTML", async () => {
  const { box, root } = await draw([
    (b) => {
      const insTab = [...b.querySelectorAll(".ps-tab")].find((el) => el.textContent?.includes("Instagram")) as HTMLElement;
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

test("post left-rail account pill opens the in-app social account connection Sheet with X & Ins primary and Bluesky/Farcaster tucked into secondary fold", async () => {
  const { box, root } = await draw([
    (b) => {
      const acctBtn = b.querySelector(".ps-acct-connect") as HTMLButtonElement;
      acctBtn.click();
    },
  ]);
  const primaryPillsText = [...box.querySelectorAll(".ps-dest-pill")].map((el) => el.textContent).join(" ");
  expect(primaryPillsText).not.toContain("Farcaster");
  expect(primaryPillsText).not.toContain("Bluesky");
  expect(document.body.textContent).toContain("绑定社交平台账号");
  expect(document.body.textContent).toContain("打开 X 开发者后台获取个人访问令牌");

  const primaryTabs = [...document.body.querySelectorAll(".ps-conn-tab")].map((el) => el.textContent);
  expect(primaryTabs).toEqual(["X", "Instagram"]);

  const bskySubTab = [...document.body.querySelectorAll(".ps-conn-subtab")].find((el) =>
    el.textContent?.includes("Bluesky"),
  ) as HTMLButtonElement;
  await act(async () => bskySubTab.click());
  expect(document.body.textContent).toContain("打开 Bluesky 设置生成应用专用密码");
  act(() => root.unmount());
});

test("post zero-API X Thread Launchpad and Ins HD slide-pack export work directly from topbar", async () => {
  const { box, root, launchedX, copiedTexts, getExportedPacks } = await draw();
  const quickBtns = [...box.querySelectorAll(".ps-btn-quick")] as HTMLButtonElement[];
  const xQuick = quickBtns.find((el) => el.textContent?.includes("X 直达")) as HTMLButtonElement;
  const insQuick = quickBtns.find((el) => el.textContent?.includes("Ins 图包")) as HTMLButtonElement;

  await act(async () => insQuick.click());
  expect(getExportedPacks()).toBe(1);

  await act(async () => xQuick.click());
  expect(document.body.textContent).toContain("X 连帖分段发送助手");

  const launchFirst = [...document.body.querySelectorAll(".ps-slot-pill")].find((el) =>
    el.textContent?.includes("打开 X 发首条"),
  ) as HTMLButtonElement;
  await act(async () => launchFirst.click());
  expect(launchedX).toEqual(["为什么我们把签名钥匙留在浏览器本机，而不是托管给服务器？ (1/2)"]);

  const copySecond = [...document.body.querySelectorAll(".ps-slot-pill")].find((el) =>
    el.textContent?.includes("复制本段"),
  ) as HTMLButtonElement;
  await act(async () => copySecond.click());
  expect(copiedTexts).toEqual(["对外发往四个平台的同时，原件永远先签一条记录留在你的园地。 (2/2)"]);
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
  expect(box.textContent).toContain("上一条离线签下的园地原件");
  expect(box.textContent).toContain("复制为新草稿");
  act(() => root.unmount());
});
