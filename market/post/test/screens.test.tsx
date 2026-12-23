// @vitest-environment happy-dom

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cell, type DeckChapter, recapBlockId, type Source, utf8 } from "@pol/app-kit";
import { readSafeFrom, withFrom } from "@pol/contract/routes";
import { appWords, domain } from "@pol/locale/words";
import type { CityNow } from "@pol/ui";
import { hookOf, standardKit } from "@pol/ui/testing";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import { type ArticlePreviews, shelfEntries } from "../src/client/content.ts";
import type { SignInReturn } from "../src/client/sign-in.ts";
import type {
  CreateDeckDraftInput,
  PostDraft,
  PostSnapshot,
  PublishOutcome,
  RecordManualPublishInput,
  ReplyEntry,
  SetAccountGrantInput,
} from "../src/model.ts";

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
  me: "did:zu:ada",
  aiAvailable: true,
  platforms: [
    {
      platform: "x",
      available: true,
      known: true,
      connected: true,
      broken: false,
      authKind: "oauth",
      handle: "ada_zu",
      queued: 0,
      accounts: [{ platform: "x", id: "x-ada", handle: "ada_zu", name: "Ada", owner: "me", broken: false }],
    },
    {
      platform: "ins",
      available: true,
      known: true,
      connected: true,
      broken: false,
      authKind: "oauth",
      handle: "ada.studio",
      queued: 0,
      accounts: [{ platform: "ins", id: "ins-ada", handle: "ada.studio", name: "Ada", owner: "me", broken: false }],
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
        { id: "s1", text: "为什么我们把签名密钥留在浏览器本机，而不是托管给服务器？", media: [] },
        { id: "s2", text: "一次排好连帖与 4:5 轮播卡片，直接同步发往多个社交平台。", media: [] },
      ],
      targets: [
        { platform: "x", owner: "me", account: "x-ada" },
        { platform: "ins", owner: "me", account: "ins-ada" },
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
      by: "did:zu:ada",
      at: NOW - 3_600_000,
      pending: true,
      segments: ["上一条多端同步发布的连帖记录"],
      media: [],
      receipts: [{ platform: "bsky", id: "p1", url: "https://bsky.app/profile/ada.bsky.social/post/p1" }],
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
    readonly appSwitch?: boolean;
    readonly previews?: ArticlePreviews;
    readonly roles?: readonly string[];
    readonly resident?: boolean;
    readonly city?: Source<CityNow>;
    readonly signIn?: SignInReturn;
    readonly search?: string;
    readonly publish?: PublishOutcome;
    readonly deckChapters?: readonly DeckChapter[];
    readonly readMaterialFile?: (cid: string) => Promise<Uint8Array | undefined>;
  },
) {
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  const studioCell = cell(snapshot);
  const published: string[] = [];
  const savedDrafts: PostDraft[] = [];
  const importedFromRefs: { refs: readonly string[]; eventRef?: string }[] = [];
  const connected: { platform: string; handle?: string; secret?: string; owner?: string }[] = [];
  const authStarted: { platform: string; owner?: string }[] = [];
  const disconnected: { platform: string; owner?: string; id?: string; holder?: string }[] = [];
  const grantSaved: SetAccountGrantInput[] = [];
  const grantRevoked: { platform: string; owner: string; id: string; holder?: string }[] = [];
  const deckConversions: CreateDeckDraftInput[] = [];
  const manualReceipts: RecordManualPublishInput[] = [];
  const pushedXDrafts: string[] = [];
  const openedTabs: string[] = [];
  const t = appWords("post");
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
          useFile: (cid) => (cid ? `blob:${cid}` : undefined),
        })}
        {...(opts?.appSwitch
          ? {
              renderFactorySlot: (name, _props, options) =>
                name === "city.switcher" ? (
                  <button type="button" data-test-switch="">
                    Post
                  </button>
                ) : name === "city.status" ? (
                  <span data-test-status="" />
                ) : (
                  (options?.fallback ?? null)
                ),
            }
          : {})}
        sub={opts?.sub ?? "write"}
        useStudio={hookOf(studioCell)}
        useArticlePreviews={hookOf(opts?.previews ?? new Map())}
        useNames={hookOf(cell({ of: (did: string) => did.slice(-3) }))}
        useSignIn={hookOf(signIn)}
        clearSignIn={() => signIn.set(null)}
        createDraft={async (initial) => {
          const id = `draft-new-${studioCell.getSnapshot().drafts.length + 1}`;
          const segs = Array.isArray(initial)
            ? initial.map((tx, idx) => ({ id: `sn-${idx}`, text: tx, media: [] }))
            : [{ id: "sn-0", text: typeof initial === "string" ? initial : "", media: [] }];
          const cur = studioCell.getSnapshot();
          studioCell.set({
            ...cur,
            drafts: [...cur.drafts, { ...(SAMPLE.drafts[0] as PostDraft), id, segments: segs, pinned: false }],
          });
          return id;
        }}
        saveDraft={async (d) => {
          savedDrafts.push(d);
          const cur = studioCell.getSnapshot();
          studioCell.set({
            ...cur,
            drafts: cur.drafts.map((x) => (x.id === d.id ? d : x)),
          });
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
        openExternal={(url) => openedTabs.push(url)}
        openNewTab={(url) => openedTabs.push(url)}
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
        loadDeckChapters={async () =>
          opts?.deckChapters ?? [
            {
              index: 0,
              slide: 1,
              heading: "从公共物品到信息金融",
              paragraphs: ["第一章阐述信息市场如何为公共决策提供真实信号。"],
              timeMs: 0,
              timeLabel: "00:00",
            },
            {
              index: 1,
              slide: 2,
              heading: "清迈共居实验",
              paragraphs: ["第二章记录居民在社区治理中的实践经验。"],
              timeMs: 95_000,
              timeLabel: "01:35",
            },
          ]
        }
        createDraftFromDeck={async (input) => {
          deckConversions.push(input);
          const cur = studioCell.getSnapshot();
          const artDraft: PostDraft = {
            ...(SAMPLE.drafts[0] as PostDraft),
            id: "draft-deck",
            format: input.format,
            title: "从公共物品到信息金融",
            lead: "清迈主题演讲完整图文长文",
            blocks: [
              {
                id: "b-img-1",
                kind: "image",
                slide: 1,
                caption: "第 1 页 · 从公共物品到信息金融",
                media: { cid: "bafkreislide01", mime: "image/jpeg", origin: "archive" },
              },
              { id: "b-h-1", kind: "heading", slide: 1, text: "从公共物品到信息金融" },
              { id: "b-p-1", kind: "paragraph", slide: 1, text: "第一章阐述信息市场如何为公共决策提供真实信号。" },
            ],
            segments: [{ id: "sd-1", text: "从公共物品到信息金融\n\n第一章阐述信息市场如何为公共决策提供真实信号。", media: [] }],
          };
          studioCell.set({ ...cur, drafts: [artDraft, ...cur.drafts] });
          return "draft-deck";
        }}
        stageDraftMedia={async () => ({ bafkreislide01: "/.well-known/pol-social/media/bafkreislide01.jpg" })}
        recordManualPublish={async (input) => {
          manualReceipts.push(input);
          return "manual-1";
        }}
        pushXArticleDraft={async (draftId) => {
          pushedXDrafts.push(draftId);
          return { id: "art-draft-1", url: "https://x.com/compose/articles", handle: "ada_zu" };
        }}
        {...(opts?.readMaterialFile ? { readMaterialFile: opts.readMaterialFile } : {})}
        t={(s, v) => t(s, v)}
      />,
    ),
  );

  for (const step of steps) await act(async () => step(box));
  return {
    box,
    root,
    studioCell,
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
    deckConversions,
    manualReceipts,
    pushedXDrafts,
    openedTabs,
  };
}

test("sent credits link guests by DID even when a name-only credit has the same label", async () => {
  const { box, root } = await draw([], {
    ...SAMPLE,
    posted: SAMPLE.posted.map((entry) => ({
      ...entry,
      pending: false,
      creator: [{ did: "did:web:guest.example", name: "Guest" }, { name: "Guest" }],
    })),
  });
  const sent = [...box.querySelectorAll<HTMLButtonElement>(".ps-nav-btn")].find((b) => b.textContent?.includes("已发"))!;
  await act(async () => sent.click());
  expect(box.querySelectorAll(".ps-sent-credits a")).toHaveLength(1);
  expect(box.querySelector(".ps-sent-credits a")?.getAttribute("href")).toMatch(/^\/@u-/);
  expect(box.querySelector(".ps-sent-credits span")?.textContent).toBe("Guest");
  act(() => root.unmount());
});

test("linking and unlinking an event keeps speakers and publishing credits independent", async () => {
  const event = "did:web:host.example~walk";
  const { box, root, savedDrafts } = await draw([], {
    ...SAMPLE,
    channels: [
      { id: event, kind: "event", title: "Listening walk", at: NOW },
      { id: "did:web:host.example~hidden", kind: "event", title: "Unlisted event", at: NOW, public: false },
    ],
  });
  try {
    const trigger = box.querySelector<HTMLButtonElement>(".ps-link-event");
    expect(trigger).toBeTruthy();
    await act(async () => trigger?.click());
    const items = [...document.querySelectorAll<HTMLButtonElement>(".ui-combo-item")];
    expect(items.map((e) => e.textContent)).toEqual([expect.stringContaining("Listening walk")]);
    await act(async () => items[0]?.click());
    expect(savedDrafts.at(-1)?.event).toBe(event);
    expect(savedDrafts.at(-1)?.creator).toBeUndefined();
    await act(async () => box.querySelector<HTMLButtonElement>(".ps-linked-pill .ps-link-inline")?.click());
    expect(savedDrafts.at(-1)?.event).toBeUndefined();
  } finally {
    act(() => root.unmount());
  }
});

test("post Studio write screen matches kept HTML, shows single primary Publish CTA, and publishes cleanly", async () => {
  const { box, root, published } = await draw();
  checkOrWriteScreen("write", lines(box.innerHTML));
  expect(box.textContent).not.toContain("园地");
  expect(box.textContent).toContain("复制正文");
  const openXLink = box.querySelector<HTMLAnchorElement>('a[href="https://x.com/compose/post"]')!;
  expect(openXLink.getAttribute("target")).toBe("_blank");
  expect(openXLink.getAttribute("rel")).toBe("noopener noreferrer");

  const pubBtn = [...box.querySelectorAll<HTMLButtonElement>(".ps-topbar-right .ps-primary-cta")][0]!;
  expect(pubBtn.textContent).toBe("发布");
  await act(async () => pubBtn.click());
  expect(published).toEqual(["draft-1"]);
  act(() => root.unmount());
});

test("post Instagram watermark-free 4:5 live proof matches kept HTML", async () => {
  const { box, root } = await draw([
    (b) => {
      const insTab = [...b.querySelectorAll(".ps-comp-tab")].find((el) => el.textContent === "Instagram") as HTMLElement;
      insTab.click();
    },
  ]);
  checkOrWriteScreen("ins", lines(box.innerHTML));
  expect(box.textContent).not.toContain("SWIPE");
  act(() => root.unmount());
});

test("post Schedule module matches kept HTML and surfaces custom times & interrupted-thread Resume recovery", async () => {
  const stopped: PostSnapshot = {
    ...SAMPLE,
    drafts: [
      {
        ...(SAMPLE.drafts[0] as PostDraft),
        scheduledAt: NOW + 7_200_000,
        outcomes: [{ platform: "x", owner: "me", account: "x-ada", state: "partial", sent: 1, total: 2, error: "rate limit (429)" }],
      },
    ],
  };
  const { box, root, published } = await draw(
    [
      (b) => {
        const planBtn = [...b.querySelectorAll(".ps-nav-btn")].find((el) => el.textContent?.includes("排期")) as HTMLElement;
        planBtn.click();
      },
    ],
    stopped,
  );
  checkOrWriteScreen("plan", lines(box.innerHTML));
  expect(box.textContent).toContain("连帖中断（已发 1/2）");
  const resumeBtn = [...box.querySelectorAll<HTMLButtonElement>(".ps-recovery-card .ps-primary-cta")][0]!;
  await act(async () => resumeBtn.click());
  expect(published).toEqual(["draft-1"]);
  act(() => root.unmount());
});

test("post Inbox module matches kept HTML, renders ZERO 待回 filter or unread badge, shows Original Post context, and marks seen", async () => {
  const twoReplies: PostSnapshot = {
    ...SAMPLE,
    replies: [
      { ...(SAMPLE.replies[0] as ReplyEntry), uid: "bsky:r1", seenAt: NOW - 1000 },
      { ...(SAMPLE.replies[0] as ReplyEntry), uid: "bsky:r2", id: "r2", text: "第二条评论可以直接回复" },
    ],
  };
  const { box, root, seen } = await draw(
    [
      (b) => {
        const replyBtn = [...b.querySelectorAll(".ps-nav-btn")].find((el) => el.textContent?.includes("互动")) as HTMLElement;
        replyBtn.click();
      },
    ],
    twoReplies,
  );
  checkOrWriteScreen("reply", lines(box.innerHTML));
  expect(box.textContent).not.toContain("待回");
  expect(box.textContent).not.toContain("未读");
  const inboxNav = [...box.querySelectorAll(".ps-nav-btn")].find((el) => el.textContent?.includes("互动"));
  expect(inboxNav?.querySelector(".ps-mod-count")).toBeNull();
  expect(box.textContent).toContain("上一条多端同步发布的连帖记录");

  const second = [...box.querySelectorAll<HTMLButtonElement>(".ps-inbox-item")].find((el) =>
    el.textContent?.includes("第二条评论可以直接回复"),
  )!;
  await act(async () => second.click());
  expect(seen).toContain("bsky:r2");
  act(() => root.unmount());
});

test("a single archived manuscript opens in a new article without inserting raw Markdown into the current draft", async () => {
  const ref = "did:zu:editor~illustrated";
  const { box, root, importedFromRefs, savedDrafts, published, pushedXDrafts } = await draw([], {
    ...SAMPLE,
    archiveMaterials: [
      {
        id: "arc:illustrated",
        ref,
        source: "archive",
        kind: "text",
        workKind: "article",
        title: "Notes on motion",
        excerpt: "Try moving.",
        fullText: "## Movement\n\nTry moving.",
        publication: { lead: "A short guide.", figures: [] },
        tags: [],
        at: NOW,
      },
    ],
  });
  try {
    const add = box.querySelector<HTMLButtonElement>(".ps-hover-add")!;
    await act(async () => add.click());
    expect(importedFromRefs).toEqual([{ refs: [ref] }]);
    await act(async () => box.querySelector<HTMLButtonElement>(".ps-source-hit")!.click());
    await act(async () => box.querySelector<HTMLButtonElement>(".ps-loupe-foot .ps-primary-cta")!.click());
    expect(importedFromRefs).toEqual([{ refs: [ref] }, { refs: [ref] }]);
    expect(savedDrafts).toEqual([]);
    expect(published).toEqual([]);
    expect(pushedXDrafts).toEqual([]);
    expect(box.querySelector(".ps-loupe-mask")).toBeNull();
  } finally {
    act(() => root.unmount());
  }
});

test("Replay opens SourceLoupe for slide inspection without To Article conversion, while Recap imports as Article and supports 1-click Copy & Open X Articles + Record Sent", async () => {
  const snapWithDeck: PostSnapshot = {
    ...SAMPLE,
    archiveMaterials: [
      {
        id: "arc:deck:1",
        ref: "did:zu:bob~deck1",
        source: "archive",
        kind: "file",
        workKind: "replay",
        title: "幻灯片回放原件",
        excerpt: "仅用于逐页查看或单页插入幻灯片",
        cid: "bafkreideckcover",
        mime: "image/jpeg",
        fileCid: "bafkreideckpdf",
        fileMime: "application/pdf",
        tags: ["治理"],
        at: NOW - 5_000,
        deck: {
          key: "deck1",
          pages: 18,
          files: [],
          articles: [{ lang: "zh", cid: "bafkreideckart", size: 512 }],
          pairedRecapId: "arc:deck:did:zu:bob~deck1",
        },
      },
      {
        id: "arc:deck:did:zu:bob~deck1",
        ref: "deck:did:zu:bob~deck1",
        source: "archive",
        kind: "text",
        workKind: "recap",
        title: "从公共物品到信息金融",
        excerpt: "清迈主题演讲完整图文长文",
        cid: "bafkreideckcover",
        mime: "image/jpeg",
        tags: ["治理"],
        at: NOW - 4_000,
        article: {
          workKey: "deck:did:zu:bob~deck1",
          kind: "recap",
          deckRef: "did:zu:bob~deck1",
          pages: 18,
          articles: [{ lang: "zh", cid: "bafkreideckart", size: 512 }],
        },
      },
    ],
  };

  const { box, root, deckConversions, pushedXDrafts, openedTabs, manualReceipts, toasts } = await draw([], snapWithDeck);
  expect(box.textContent).toContain("回放");
  expect(box.textContent).toContain("回顾稿");
  expect(box.textContent).toContain("18 页");

  const cards = [...box.querySelectorAll<HTMLElement>(".ps-source-row")];
  const replayCard = cards.find((c) => c.textContent?.includes("幻灯片回放原件"))!;
  const recapCard = cards.find((c) => c.textContent?.includes("从公共物品到信息金融"))!;
  expect(replayCard.querySelector(".ps-hover-add")?.getAttribute("title")).not.toContain("整篇转长文");
  expect(replayCard.querySelector(".ps-hover-add")?.getAttribute("title")).not.toContain("Import");
  expect(recapCard.querySelector(".ps-hover-add")?.getAttribute("title")).toBe("导入回顾稿");

  await act(async () => replayCard.querySelector<HTMLButtonElement>(".ps-hover-add")!.click());
  expect(deckConversions).toHaveLength(0);
  expect(box.querySelector(".ps-loupe-mask")).not.toBeNull();
  expect(box.querySelectorAll(".ps-loupe-foot button")).toHaveLength(0);

  const mask = box.querySelector<HTMLDivElement>(".ps-loupe-mask")!;
  await act(async () => {
    mask.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  expect(box.querySelector(".ps-loupe-mask")).toBeNull();

  await act(async () => recapCard.querySelector<HTMLButtonElement>(".ps-source-hit")!.click());
  expect(box.querySelector(".ps-loupe-mask")).not.toBeNull();
  expect(box.textContent).toContain("从公共物品到信息金融");
  await vi.waitFor(() => expect(box.textContent).toContain("第一章阐述信息市场如何为公共决策提供真实信号。"));

  const importRecapBtn = [...box.querySelectorAll<HTMLButtonElement>(".ps-loupe-foot .ps-primary-cta")].find((b) =>
    b.textContent?.includes("导入回顾稿"),
  )!;
  expect(importRecapBtn).toBeTruthy();
  await act(async () => importRecapBtn.click());
  expect(deckConversions).toHaveLength(1);
  expect(deckConversions[0]?.itemId).toBe("arc:deck:did:zu:bob~deck1");
  expect(deckConversions[0]?.format).toBe("article");
  expect(toasts).toContain("已导入回顾稿。");
  expect(box.querySelector(".ps-loupe-mask")).toBeNull();

  expect(box.textContent).toContain("推送至 X 草稿箱");
  expect(box.textContent).toContain("复制正文");
  expect(box.textContent).toContain("复制标题");
  expect(box.textContent).toContain("复制图 1");
  const openXArticlesLink = box.querySelector<HTMLAnchorElement>('a[href="https://x.com/compose/articles"]')!;
  expect(openXArticlesLink.getAttribute("target")).toBe("_blank");
  expect(openXArticlesLink.getAttribute("rel")).toBe("noopener noreferrer");

  const pushXDraftBtn = [...box.querySelectorAll<HTMLButtonElement>(".ps-paste-actions .ps-primary-cta")].find((b) =>
    b.textContent?.includes("推送至 X 草稿箱"),
  )!;
  await act(async () => pushXDraftBtn.click());
  expect(pushedXDrafts).toEqual(["draft-deck"]);
  expect(openedTabs).toEqual([]);
  expect(toasts).toContain("已发往 @ada_zu 的 X 草稿箱。");
  expect(pushXDraftBtn.textContent).toContain("已推至 X 草稿箱");

  const copyBodyBtn = [...box.querySelectorAll<HTMLButtonElement>(".ps-paste-actions button")].find((b) =>
    b.textContent?.includes("复制正文"),
  )!;
  await act(async () => copyBodyBtn.click());
  expect(openedTabs).toEqual([]);
  expect(toasts).toContain("已复制文章正文。");
  expect(copyBodyBtn.textContent).toContain("已复制正文");

  const polishBtn = [...box.querySelectorAll<HTMLButtonElement>(".ps-substack-bar button")].find((b) =>
    b.textContent?.includes("润色成文"),
  )!;
  await act(async () => polishBtn.click());
  expect(toasts).toContain("已完成文章润色。");

  const recordToggleBtn = [...box.querySelectorAll<HTMLButtonElement>(".ps-paste-actions .ps-ghost-btn")].find((b) =>
    b.textContent?.includes("登记已发"),
  )!;
  await act(async () => recordToggleBtn.click());

  const receiptInput = box.querySelector<HTMLInputElement>('input[placeholder="https://x.com/…/status/…"]')!;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  await act(async () => {
    setter?.call(receiptInput, "https://x.com/ada_zu/status/1900123456");
    receiptInput.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => {
    receiptInput.closest("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
  expect(manualReceipts).toEqual([
    expect.objectContaining({
      draftId: "draft-deck",
      platform: "x",
      url: "https://x.com/ada_zu/status/1900123456",
    }),
  ]);
  act(() => root.unmount());
});

test("Audio & private Note materials open in Source Loupe, generate watermark-free quote card, and clip into draft", async () => {
  const snapWithMaterials: PostSnapshot = {
    ...SAMPLE,
    channels: [{ id: "did:zu:host~ev/2026/open", kind: "event", title: "清迈共居开幕圆桌", at: NOW, tags: ["共居"] }],
    archiveMaterials: [
      {
        id: "did:zu:bob~a1",
        ref: "did:zu:bob~a1",
        source: "archive",
        kind: "audio",
        workKind: "audio",
        title: "开幕圆桌全场录音",
        excerpt: "主权设备与公共记忆的对谈",
        eventRef: "did:zu:host~ev/2026/open",
        eventTitle: "清迈共居开幕圆桌",
        tags: ["共居"],
        tapeWave: "36958472",
        tapeDurationMs: 312_000,
        at: NOW - 10_000,
      },
    ],
    privateMaterials: [
      {
        id: "priv:did:zu:ada~n1",
        ref: "did:zu:ada~n1",
        source: "private",
        kind: "text",
        workKind: "text",
        title: "深夜私人草稿灵感",
        excerpt: "仅自己可见的档案馆不公开手记",
        fullText: "仅自己可见的档案馆不公开手记",
        tags: [],
        at: NOW - 5_000,
      },
    ],
  };

  const { box, root, savedDrafts } = await draw([], snapWithMaterials, {
    sub: "from-event/did:zu:host~ev/2026/open|did:zu:bob~a1",
  });

  const audioHit = box.querySelector<HTMLButtonElement>(".ps-source-hit")!;
  await act(async () => audioHit.click());
  await vi.waitFor(() => expect(box.textContent).toContain("04:12"));
  expect(box.textContent).toContain("公共记忆归城邦，私人草稿归个人 Pod。");

  const quoteCardBtn = [...box.querySelectorAll<HTMLButtonElement>(".ps-mat-btn")].find((b) => b.textContent === "金句卡")!;
  await act(async () => quoteCardBtn.click());
  expect(savedDrafts.at(-1)?.segments[0]?.media[0]?.cid).toBe("bafy-wave-card");

  const closeLoupe = box.querySelector<HTMLButtonElement>(".ps-loupe-head .ps-ghost-btn")!;
  await act(async () => closeLoupe.click());

  const filterBtn = box.querySelector<HTMLButtonElement>('button[aria-label="筛选"]')!;
  await act(async () => filterBtn.click());
  const privateOpt = [...document.body.querySelectorAll<HTMLButtonElement>(".ps-filter-opt")].find((b) =>
    b.textContent?.includes("私人素材"),
  )!;
  await act(async () => privateOpt.click());
  expect(box.textContent).toContain("深夜私人草稿灵感");
  await act(async () => box.querySelector<HTMLButtonElement>(".ps-hover-add")!.click());
  expect(savedDrafts.at(-1)?.segments.some((s) => s.text.includes("仅自己可见的档案馆不公开手记"))).toBe(true);
  act(() => root.unmount());
});

const CITY_X = { platform: "x", id: "x-zuchiangmai", handle: "zuchiangmai", name: "ZuChiangMai", owner: "city", broken: false } as const;
const ACCOUNTS: PostSnapshot = {
  ...SAMPLE,
  platforms: SAMPLE.platforms.map((p) => (p.platform === "x" ? { ...p, accounts: [...p.accounts, CITY_X] } : p)),
  drafts: [
    {
      ...(SAMPLE.drafts[0] as PostDraft),
      targets: [
        { platform: "x", owner: "me", account: "x-ada" },
        { platform: "x", owner: "city", account: "x-zuchiangmai" },
      ],
      outcomes: [{ platform: "x", owner: "me", account: "x-ada", state: "partial", sent: 1, total: 2, error: "rate limit (429)" }],
    },
  ],
};

test("accounts & Entity Matrix modal match kept HTML and support personal grants, Bluesky app-password, and Embassy handoff", async () => {
  const { box, root, grantSaved, went } = await draw([], ACCOUNTS, { roles: ["coordinator"] });
  checkOrWriteScreen("accounts", lines(box.innerHTML));

  const openMatrixBtn = [...box.querySelectorAll<HTMLButtonElement>(".ps-dest-pill")].find((b) => b.textContent?.includes("账号…"))!;
  await act(async () => openMatrixBtn.click());
  const modal = box.querySelector<HTMLElement>('[role="dialog"]')!;
  checkOrWriteScreen("connect", lines(modal.outerHTML));

  const shareBtn = [...modal.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.includes("共享"))!;
  await act(async () => shareBtn.click());
  expect(grantSaved).toEqual([
    expect.objectContaining({
      platform: "x",
      owner: "me",
      account: "x-ada",
      shared: true,
    }),
  ]);

  const bskyCard = [...modal.querySelectorAll<HTMLElement>(".ps-matrix-card")].find((c) => c.textContent?.includes("Bluesky"))!;
  const bskyConn = bskyCard.querySelector<HTMLButtonElement>(".ps-mat-btn")!;
  await act(async () => bskyConn.click());
  checkOrWriteScreen("connect-not-open", lines(modal.outerHTML));
  expect(modal.querySelector('input[type="password"]')).not.toBeNull();

  const embassyBtn = [...modal.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.includes("大使馆"))!;
  await act(async () => embassyBtn.click());
  expect(went).toContain("/embassy");
  act(() => root.unmount());
});

const cityAccount = (platform: "x" | "ins", id: string, handle: string, broken = false) =>
  ({ platform, id, handle, name: handle, owner: "city", broken }) as const;

const WITH_ENTITIES: PostSnapshot = {
  ...SAMPLE,
  platforms: SAMPLE.platforms.map((p) =>
    p.platform === "x"
      ? { ...p, accounts: [...p.accounts, cityAccount("x", "x-city", "zuchiangmai"), cityAccount("x", "x-long", "zuzalu_longevity")] }
      : p.platform === "ins"
        ? { ...p, accounts: [...p.accounts, cityAccount("ins", "ins-city", "zuchiangmai.city", true)] }
        : p,
  ),
  drafts: [
    ...SAMPLE.drafts,
    {
      ...(SAMPLE.drafts[0] as PostDraft),
      id: "draft-long",
      segments: [{ id: "l1", text: "本周六下午 3 点，长寿小组第二次读书会。", media: [] }],
      targets: [
        { platform: "x", owner: "city", account: "x-long" },
        { platform: "x", owner: "me", account: "x-ada" },
      ],
      tag: "",
      pinned: false,
    },
  ],
  entities: [
    {
      key: "e-city",
      name: "ZuChiangMai",
      since: NOW - 10_000,
      accounts: [
        { platform: "x", account: "x-city" },
        { platform: "ins", account: "ins-city" },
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

test("top Entity Switcher switches between Personal and City Entities and reveals [data-dest-elsewhere] targets", async () => {
  const { box, root } = await draw(
    [
      (b) => {
        b.querySelector<HTMLButtonElement>(".ps-entity-pill")!.click();
      },
    ],
    WITH_ENTITIES,
  );
  checkOrWriteScreen("entities", lines(box.innerHTML));

  const longevityItem = [...box.querySelectorAll<HTMLButtonElement>(".ps-pop-item")].find((b) => b.textContent?.includes("Longevity"))!;
  await act(async () => longevityItem.click());
  expect(box.querySelector(".ps-entity-pill")?.textContent).toContain("Longevity");

  const draftsTab = [...box.querySelectorAll<HTMLButtonElement>(".ps-seg-btn")].find((b) => b.textContent?.startsWith("草稿"))!;
  await act(async () => draftsTab.click());
  const longDraftBtn = [...box.querySelectorAll<HTMLButtonElement>(".ps-draft-item")].find((b) => b.textContent?.includes("长寿小组"))!;
  expect(longDraftBtn.classList.contains("on")).toBe(true);
  await act(async () => longDraftBtn.click());

  const extra = box.querySelector<HTMLElement>("[data-dest-elsewhere]");
  expect(extra?.textContent).toContain("也发到");
  expect(extra?.textContent).toContain("@ada_zu");
  act(() => root.unmount());
});

test("OAuth sign-in return, X overflow block, closed city guard, partial send results, and safe ?from= routing all hold", async () => {
  const ok = await draw([], SAMPLE, { signIn: { platform: "x", connected: true, reason: "" } });
  expect(ok.toasts).toEqual(["已连接 X"]);
  expect(ok.signIn.getSnapshot()).toBeNull();
  act(() => ok.root.unmount());

  const denied = await draw([], SAMPLE, { signIn: { platform: "x", connected: false, reason: "denied" } });
  expect(denied.toasts).toEqual(["你在 X 上没有同意授权，账号没有连接。"]);
  expect(denied.box.querySelector('[role="dialog"]')).not.toBeNull();
  act(() => denied.root.unmount());

  const overDraft: PostDraft = {
    ...(SAMPLE.drafts[0] as PostDraft),
    id: "draft-over",
    segments: [
      { id: "o1", text: "字".repeat(138), media: [] },
      { id: "o2", text: "第二段", media: [] },
    ],
    xNumbered: true,
  };
  const over = await draw([], { ...SAMPLE, drafts: [overDraft] });
  await act(async () => over.box.querySelector<HTMLButtonElement>(".ps-topbar-right .ps-primary-cta")!.click());
  expect(over.toasts).toContain("有段落超出 X 字数上限，请精简或点击按句拆成连帖");
  expect(over.published).toEqual([]);
  act(() => over.root.unmount());

  const openCity: CityNow = { did: "did:zu:city", name: "zuchiangmai.com", loaded: true, resident: true, roles: [] };
  const closedCity = cell<CityNow>({ ...openCity, closed: NOW - 86_400_000 });
  const closedView = await draw([], SAMPLE, { city: closedCity });
  expect(closedView.box.querySelector(".ps-topbar-right .ps-primary-cta")).toBeNull();
  expect(closedView.box.textContent).toContain("这座城已关闭，不能再发布。");
  const sentNav = [...closedView.box.querySelectorAll<HTMLButtonElement>(".ps-nav-btn")].find((b) => b.textContent?.includes("已发"))!;
  await act(async () => sentNav.click());
  expect(closedView.box.textContent).toContain("这座城已关闭，不能再撤下。");
  act(() => closedView.root.unmount());

  const partial = await draw([], SAMPLE, {
    publish: {
      sentCount: 1,
      errors: ["Instagram @ada.studio: rate limited"],
      results: [
        { platform: "x", label: "X @ada_zu", ok: true, url: "https://x.com/ada_zu/status/1" },
        { platform: "ins", label: "Instagram @ada.studio", ok: false, error: "rate limited" },
      ],
    },
  });
  await act(async () => partial.box.querySelector<HTMLButtonElement>(".ps-topbar-right .ps-primary-cta")!.click());
  expect(partial.box.querySelector(".ps-sent")?.textContent).toContain("rate limited");
  act(() => partial.root.unmount());

  const TALK = "did:zu:host~talk";
  const from = `/events/${TALK}/manage`;
  const ev = await draw([], SAMPLE, {
    sub: `from-event/${TALK}|did:zu:bob~notes|recap`,
    search: `?from=${encodeURIComponent(from)}`,
  });
  await vi.waitFor(() => expect(ev.eventDrafts).toEqual([{ event: TALK, mode: "recap", refs: ["did:zu:bob~notes"] }]));
  await vi.waitFor(() => expect(ev.went).toContain(withFrom("/post", from)));
  act(() => ev.root.unmount());

  const unsafe = await draw([], SAMPLE, {
    sub: `from-event/${TALK}||promote`,
    search: `?from=${encodeURIComponent("https://evil.com")}`,
  });
  await vi.waitFor(() => expect(unsafe.went).toContain("/post"));
  expect(unsafe.went.some((w) => w.includes("evil"))).toBe(false);
  act(() => unsafe.root.unmount());
});

test("Substack Article Editor renders borderless Tiptap canvas, toggles Wide figure, inserts Archive materials inline via + tray, and opens side-by-side Source Reader without blocking modal", async () => {
  const articleSnap: PostSnapshot = {
    ...SAMPLE,
    archiveMaterials: [
      {
        id: "arc:photo:1",
        ref: "did:zu:bob~p1",
        source: "archive",
        kind: "image",
        workKind: "photo",
        title: "清迈木亭晨景",
        excerpt: "",
        cid: "bafy-pavilion",
        mime: "image/jpeg",
        tags: [],
        at: NOW - 4_000,
      },
      {
        id: "did:zu:bob~a1",
        ref: "did:zu:bob~a1",
        source: "archive",
        kind: "audio",
        workKind: "audio",
        title: "开幕圆桌全场录音",
        excerpt: "主权设备与公共记忆的对谈",
        tags: [],
        tapeDurationMs: 312_000,
        at: NOW - 10_000,
      },
    ],
  };

  const { box, root, savedDrafts } = await draw([], articleSnap);

  const articleTab = [...box.querySelectorAll<HTMLButtonElement>(".ps-mode-pill")].find((b) => b.textContent === "文章")!;
  await act(async () => articleTab.click());

  expect(box.querySelector(".ps-paper-card")).toBeNull();
  expect(box.querySelector(".ps-substack-sheet")).not.toBeNull();
  expect(box.querySelector(".ps-substack-prose .tiptap")).not.toBeNull();
  expect(box.querySelector(".ps-right-stage")).toBeNull();

  const marginPlus = box.querySelector<HTMLButtonElement>(".ps-margin-plus")!;
  await act(async () => marginPlus.click());
  expect(box.querySelector(".ps-inline-tray")).not.toBeNull();

  const photoCard = box.querySelector<HTMLButtonElement>(".ps-inline-photo")!;
  await act(async () => photoCard.click());
  expect(box.querySelector(".ps-inline-tray")).toBeNull();
  expect(savedDrafts.at(-1)?.blocks?.some((b) => b.kind === "image" && b.media?.cid === "bafy-pavilion")).toBe(true);

  const figEl = box.querySelector<HTMLElement>(".ps-sub-figure")!;
  await act(async () => {
    figEl.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
  });
  const wideBtn = [...box.querySelectorAll<HTMLButtonElement>(".ps-sub-fig-btn")].find((b) => b.textContent?.includes("宽图"));
  if (wideBtn) {
    await act(async () => wideBtn.click());
    expect(box.querySelector(".ps-sub-figure.wide")).not.toBeNull();
  }

  const sourcesToggle = [...box.querySelectorAll<HTMLButtonElement>(".ps-substack-bar .ps-ed-tool")].find((b) =>
    b.textContent?.includes("素材"),
  )!;
  await act(async () => sourcesToggle.click());
  expect(box.querySelector(".ps-ed-side")).not.toBeNull();

  const audioCard = [...box.querySelectorAll<HTMLButtonElement>(".ps-ed-side .ps-source-hit")].find((b) =>
    b.textContent?.includes("开幕圆桌全场录音"),
  )!;
  await act(async () => audioCard.click());
  const loupeModal = box.querySelector<HTMLElement>(".ps-loupe-mask")!;
  expect(loupeModal).not.toBeNull();
  await vi.waitFor(() => expect(loupeModal.textContent).toContain("公共记忆归城邦，私人草稿归个人 Pod。"));

  const modalQuoteBtn = [...loupeModal.querySelectorAll<HTMLButtonElement>(".ps-chapter-blk .ps-mat-btn")].find((b) =>
    b.textContent?.includes("引文"),
  )!;
  await act(async () => modalQuoteBtn.click());
  expect(savedDrafts.at(-1)?.blocks?.some((b) => b.kind === "quote" && b.text?.includes("公共记忆归城邦"))).toBe(true);

  const sideReaderBtn = [...loupeModal.querySelectorAll<HTMLButtonElement>(".ps-loupe-head button")].find((b) =>
    b.textContent?.includes("侧栏对照"),
  )!;
  await act(async () => sideReaderBtn.click());
  expect(box.querySelector(".ps-loupe-mask")).toBeNull();
  expect(box.querySelector(".ps-ref-reader")).not.toBeNull();

  act(() => root.unmount());
});

test("Substack Article Editor inline + Recaps tab imports full Recap manuscript with inline room photos and omitted empty captions instead of 1-line excerpt", async () => {
  const roomRef = "did:zu:bob~room-photo";
  const recapJson = utf8(
    JSON.stringify({
      lang: "en",
      title: "Morning Architecture Recap",
      lead: "Full structured manuscript lead.",
      sections: [
        {
          slide: 1,
          t: 0,
          title: "Pavilion Structure",
          paragraphs: [
            { t: 5_000, kind: "sub", text: "Timber Joinery" },
            { t: 10_000, text: "Key structural insight from the builders.", marks: [[4, 14]] },
            { t: 15_000, kind: "figure", photo: recapBlockId(roomRef), text: "" },
            { t: 25_000, kind: "quote", text: "Local craft outlasts cloud servers.", cite: "Lin" },
          ],
        },
      ],
    }),
  );

  const blankArticleDraft: PostDraft = {
    ...(SAMPLE.drafts[0] as PostDraft),
    id: "draft-blank-article",
    format: "article",
    title: "",
    lead: "",
    blocks: [{ id: "bp-empty", kind: "paragraph", text: "" }],
    segments: [{ id: "seg-empty", text: "", media: [] }],
  };

  const inlineRecapSnap: PostSnapshot = {
    ...SAMPLE,
    drafts: [blankArticleDraft],
    archiveMaterials: [
      {
        id: "arc:room:1",
        ref: roomRef,
        source: "archive",
        kind: "image",
        workKind: "photo",
        manuscriptPhotoId: recapBlockId(roomRef),
        title: "IMG_7788",
        excerpt: "",
        cid: "bafy-room-timber",
        mime: "image/jpeg",
        tags: [],
        at: NOW - 4_000,
      },
      {
        id: "arc:deck:did:zu:bob~timber-talk",
        ref: "deck:did:zu:bob~timber-talk",
        source: "archive",
        kind: "text",
        workKind: "recap",
        title: "Morning Architecture Recap",
        excerpt: "1-sentence excerpt that must not replace the manuscript",
        tags: [],
        at: NOW - 3_000,
        article: {
          workKey: "deck:did:zu:bob~timber-talk",
          kind: "recap",
          pages: 2,
          articles: [{ lang: "en", cid: "bafy-timber-recap-en", size: recapJson.byteLength }],
          from: [roomRef],
        },
      },
    ],
  };

  const { box, root, savedDrafts, toasts } = await draw([], inlineRecapSnap, {
    readMaterialFile: async (cid) => (cid === "bafy-timber-recap-en" ? recapJson : undefined),
  });

  const marginPlus = box.querySelector<HTMLButtonElement>(".ps-margin-plus")!;
  await act(async () => marginPlus.click());
  expect(box.querySelector(".ps-inline-tray")).not.toBeNull();

  const recapsTabBtn = [...box.querySelectorAll<HTMLButtonElement>(".ps-inline-tray-nav .ps-cat-pill")].find(
    (b) => b.textContent === "回顾稿",
  )!;
  await act(async () => recapsTabBtn.click());

  const importBtn = [...box.querySelectorAll<HTMLButtonElement>(".ps-inline-tray-body button")].find(
    (b) => b.textContent === "导入回顾稿",
  )!;
  expect(importBtn).toBeTruthy();
  await act(async () => importBtn.click());

  await vi.waitFor(() => expect(toasts).toContain("已导入回顾稿。"));
  const latest = savedDrafts.at(-1)!;
  expect(latest.title).toBe("Morning Architecture Recap");
  expect(latest.lead).toBe("Full structured manuscript lead.");
  expect(latest.blocks?.some((b) => b.text === "1-sentence excerpt that must not replace the manuscript")).toBe(false);
  expect(latest.blocks?.some((b) => b.kind === "heading" && b.level === 2 && b.text === "Pavilion Structure")).toBe(true);
  expect(latest.blocks?.some((b) => b.kind === "heading" && b.level === 3 && b.text === "Timber Joinery")).toBe(true);
  expect(latest.blocks?.some((b) => b.kind === "paragraph" && b.html?.includes("<strong>structural</strong>"))).toBe(true);
  expect(latest.blocks?.some((b) => b.kind === "quote" && b.cite === "Lin")).toBe(true);
  const roomPhotoBlock = latest.blocks?.find((b) => b.kind === "image" && b.media?.cid === "bafy-room-timber");
  expect(roomPhotoBlock).toBeTruthy();
  expect(roomPhotoBlock?.caption).toBeUndefined();

  act(() => root.unmount());
});

test("coordinators always see City (zuchiangmai.com) and All Accounts scopes even with zero Embassy entities, can manage granular team sharing with two-step disconnect, push directly to X Drafts, and open non-hanging Deck chapters in SourceLoupe", async () => {
  const coordinatorSnap: PostSnapshot = {
    ...SAMPLE,
    entities: [],
    residents: ["did:zu:ada", "did:zu:bob"],
    holders: { coordinator: ["did:zu:ada"], curator: ["did:zu:bob"] },
    replyErrors: { "Facebook @Dev": "cannot reach fb" },
    platforms: SAMPLE.platforms.map((p) =>
      p.platform === "x"
        ? {
            ...p,
            accounts: [...p.accounts, cityAccount("x", "x-city-raw", "zuchiangmai_city")],
          }
        : p,
    ),
    drafts: [
      {
        ...(SAMPLE.drafts[0] as PostDraft),
        id: "draft-stopped",
        event: "ev-1",
        segments: [{ id: "st-1", text: "首发帖含外链 https://zuchiangmai.com/events/1 欢迎参加", media: [] }],
        outcomes: [{ platform: "x", owner: "me", account: "x-ada", state: "partial", sent: 1, total: 2, error: "rate limit" }],
      },
    ],
    archiveMaterials: [
      {
        id: "arc:deck:slow-pdf",
        ref: "did:zu:bob~d1",
        source: "archive",
        kind: "file",
        workKind: "replay",
        title: "Pain, Posture & the Nervous System",
        excerpt: "Physical Stress on the Body",
        cid: "bafy-deck-cover",
        mime: "image/jpeg",
        tags: [],
        at: NOW - 5_000,
        deck: {
          key: "deck-1",
          pages: 15,
          files: [{ cid: "bafy-slow-pdf", type: "application/pdf", name: "slides.pdf", size: 120_000 }],
          articles: [],
        },
      },
    ],
  };

  const { box, root, pushedXDrafts, toasts, savedDrafts, disconnected, grantSaved, published } = await draw([], coordinatorSnap, {
    roles: ["coordinator"],
  });

  expect(box.querySelector(".ps-recovery-card")?.textContent).toContain("rate limit");
  expect(box.querySelector(".ps-linked-pill")?.textContent).toContain("关联活动");
  expect(box.querySelector(".ps-reach-tip")?.textContent).toContain("将链接移至末帖");

  const moveLinkBtn = [...box.querySelectorAll<HTMLButtonElement>(".ps-reach-tip button")][0]!;
  await act(async () => moveLinkBtn.click());
  expect(savedDrafts.at(-1)?.segments).toHaveLength(2);
  expect(savedDrafts.at(-1)?.segments[1]?.text).toContain("https://zuchiangmai.com/events/1");

  const resumeBtn = [...box.querySelectorAll<HTMLButtonElement>(".ps-recovery-card .ps-primary-cta")][0]!;
  await act(async () => resumeBtn.click());
  expect(published).toContain("draft-stopped");

  const entityPill = box.querySelector<HTMLButtonElement>(".ps-entity-pill")!;
  await act(async () => entityPill.click());
  const popItems = [...box.querySelectorAll<HTMLButtonElement>(".ps-pop-item")].map((b) => b.textContent ?? "");
  expect(popItems.some((txt) => txt.includes("全部账号"))).toBe(true);
  expect(popItems.some((txt) => txt.includes("zuchiangmai.com") && txt.includes("城邦"))).toBe(true);

  const cityOpt = [...box.querySelectorAll<HTMLButtonElement>(".ps-pop-item")].find((b) => b.textContent?.includes("zuchiangmai.com"))!;
  await act(async () => cityOpt.click());
  expect(box.querySelector(".ps-entity-pill")?.textContent).toContain("zuchiangmai.com");
  expect(box.textContent).toContain("@zuchiangmai_city");

  const deckCard = [...box.querySelectorAll<HTMLButtonElement>(".ps-source-hit")].find((b) =>
    b.textContent?.includes("Pain, Posture & the Nervous System"),
  )!;
  await act(async () => deckCard.click());
  const loupe = box.querySelector<HTMLElement>(".ps-loupe-mask")!;
  expect(loupe).not.toBeNull();
  await vi.waitFor(() => expect(loupe.textContent).toContain("从公共物品到信息金融"));
  expect(loupe.textContent).not.toContain("正在载入章节");
  const doneLoupe = [...loupe.querySelectorAll<HTMLButtonElement>(".ps-loupe-head button")].find((b) => b.textContent === "完成")!;
  await act(async () => doneLoupe.click());

  const articleTab = [...box.querySelectorAll<HTMLButtonElement>(".ps-mode-pill")].find((b) => b.textContent === "文章")!;
  await act(async () => articleTab.click());
  const sendXDraftBtn = [...box.querySelectorAll<HTMLButtonElement>(".ps-substack-bar button")].find((b) =>
    b.textContent?.includes("推送至 X 草稿箱"),
  )!;
  expect(sendXDraftBtn).not.toBeUndefined();
  await act(async () => sendXDraftBtn.click());
  expect(pushedXDrafts.length).toBe(1);
  expect(toasts.at(-1)).toContain("@ada_zu");

  const openMatrixBtn = () => {
    entityPill.click();
  };
  await act(async () => openMatrixBtn());
  const manageBtn = [...box.querySelectorAll<HTMLButtonElement>(".ps-pop-item")].find((b) => b.textContent?.includes("管理账号"))!;
  await act(async () => manageBtn.click());
  const matrixModal = box.querySelector<HTMLElement>('[role="dialog"]')!;
  const permBtn = [...matrixModal.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.includes("共享权限"))!;
  await act(async () => permBtn.click());
  const savePermBtn = [...matrixModal.querySelectorAll<HTMLButtonElement>(".ps-context-box .ps-primary-cta")][0]!;
  await act(async () => savePermBtn.click());
  expect(grantSaved.length).toBeGreaterThan(0);

  const disconnectBtn = matrixModal.querySelector<HTMLButtonElement>(".ps-ghost-btn.danger")!;
  await act(async () => disconnectBtn.click());
  expect(disconnected).toHaveLength(0);
  const confirmDisconnectBtn = [...matrixModal.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
    b.textContent?.includes("确认解绑"),
  )!;
  await act(async () => confirmDisconnectBtn.click());
  expect(disconnected).toHaveLength(1);

  act(() => root.unmount());
});

test("Post shelf filters Replays, Recaps, Articles and Text without Notes/Decks, shows Post vs Thread and Recap language labels, and normalizes Compiler to Editor", async () => {
  const recapPairId = "recap-0123456789abcdef0123456789abcdef-";
  const baseDraft = SAMPLE.drafts[0] as PostDraft;
  const singlePostDraft: PostDraft = {
    ...baseDraft,
    id: "draft-single-post",
    segments: [{ id: "sp-1", text: "Single short post ready for X and Bluesky.", media: [] }],
    pinned: false,
    creator: [
      { name: "Alice", roleName: "Speaker" },
      { name: "Bob", roleName: "Compiler" },
    ],
  };
  const recapEnDraft: PostDraft = {
    ...baseDraft,
    id: `${recapPairId}en`,
    format: "article",
    lang: "en",
    title: "Governance Recap (EN)",
    lead: "Key takeaways.",
    blocks: [{ id: "re-1", kind: "paragraph", text: "English recap body." }],
    segments: [],
    pinned: false,
  };
  const recapZhDraft: PostDraft = {
    ...baseDraft,
    id: `${recapPairId}zh-Hans`,
    format: "article",
    lang: "zh-Hans",
    title: "治理纪要",
    lead: "核心共识。",
    blocks: [{ id: "rz-1", kind: "paragraph", text: "中文纪要正文。" }],
    segments: [],
    pinned: false,
  };

  const shelfSnap: PostSnapshot = {
    ...SAMPLE,
    drafts: [singlePostDraft, ...SAMPLE.drafts, recapEnDraft, recapZhDraft],
    posted: [
      {
        ...SAMPLE.posted[0]!,
        pending: false,
        creator: [
          { name: "Alice", roleName: "Speaker" },
          { name: "Bob", roleName: "Compiler" },
          { name: "Clara", roleName: "Author" },
        ],
      },
    ],
    archiveMaterials: [
      {
        id: "arc:did:zu:ada~deck-gov",
        ref: "did:zu:ada~deck-gov",
        source: "archive",
        kind: "file",
        workKind: "replay",
        title: "Governance Slides Replay",
        excerpt: "Slide replay",
        fileCid: "bafy-gov-pdf",
        fileMime: "application/pdf",
        tags: [],
        at: NOW - 3_000,
        deck: {
          key: "deck-gov",
          pages: 12,
          files: [{ cid: "bafy-gov-pdf", type: "application/pdf", size: 2048 }],
          articles: [{ lang: "en", cid: "bafy-gov-recap-en", size: 512 }],
          pairedRecapId: "arc:deck:did:zu:ada~deck-gov",
        },
      },
      {
        id: "arc:deck:did:zu:ada~deck-gov",
        ref: "deck:did:zu:ada~deck-gov",
        source: "archive",
        kind: "text",
        workKind: "recap",
        title: "Governance Talk Recap",
        excerpt: "Standalone recap split from deck",
        tags: [],
        at: NOW - 2_500,
        creator: [
          { name: "Alice", roleName: "Speaker" },
          { name: "Bob", roleName: "Compiler" },
        ],
        article: {
          workKey: "did:zu:ada~deck-gov-recap",
          kind: "recap",
          deckRef: "did:zu:ada~deck-gov",
          pages: 0,
          articles: [
            { lang: "en", cid: "bafy-gov-recap-en", size: 512 },
            { lang: "zh-Hans", cid: "bafy-gov-recap-zh", size: 512 },
          ],
        },
      },
      {
        id: "arc:did:zu:clara~essay-1",
        ref: "did:zu:clara~essay-1",
        source: "archive",
        kind: "text",
        workKind: "article",
        title: "Sovereign Local-First Cities",
        excerpt: "Original essay",
        tags: [],
        at: NOW - 2_000,
        creator: [{ name: "Clara", roleName: "Author" }],
        article: {
          workKey: "did:zu:clara~essay-1",
          kind: "article",
          pages: 0,
          articles: [{ lang: "en", cid: "bafy-essay-en", size: 640 }],
        },
      },
      {
        id: "arc:did:zu:bob~txt-1",
        ref: "did:zu:bob~txt-1",
        source: "archive",
        kind: "text",
        workKind: "text",
        title: "Quick Hallway Observation",
        excerpt: "Short plain text snippet",
        fullText: "Short plain text snippet",
        tags: [],
        at: NOW - 1_000,
      },
    ],
  };

  const { box, root, deckConversions } = await draw([], shelfSnap);
  try {
    const pillLabels = [...box.querySelectorAll<HTMLButtonElement>(".ps-shelf-top .ps-cat-pill")].map((b) => b.textContent);
    expect(pillLabels).toContain("回放");
    expect(pillLabels).toContain("回顾稿");
    expect(pillLabels).toContain("文章");
    expect(pillLabels).not.toContain("Decks");
    expect(pillLabels).not.toContain("图文稿");
    expect(pillLabels).not.toContain("Notes");
    expect(pillLabels).not.toContain("手记");

    expect(box.querySelector('[data-preview-kind="post"]')).not.toBeNull();

    const clickCat = async (label: string) => {
      const btn = [...box.querySelectorAll<HTMLButtonElement>(".ps-shelf-top .ps-cat-pill")].find((b) => b.textContent === label)!;
      await act(async () => btn.click());
    };

    await clickCat("回放");
    expect([...box.querySelectorAll(".ps-source-row .ps-row-title")].map((n) => n.textContent)).toEqual(["Governance Slides Replay"]);

    await clickCat("文章");
    expect([...box.querySelectorAll(".ps-source-row .ps-row-title")].map((n) => n.textContent)).toEqual(["Sovereign Local-First Cities"]);

    await clickCat("正文");
    expect([...box.querySelectorAll(".ps-source-row .ps-row-title")].map((n) => n.textContent)).toEqual(["Quick Hallway Observation"]);

    await clickCat("回顾稿");
    expect([...box.querySelectorAll(".ps-source-row .ps-row-title")].map((n) => n.textContent)).toEqual(["Governance Talk Recap"]);
    expect(box.querySelector(".ps-source-row")?.textContent).not.toContain("Compiler");
    expect(box.querySelector(".ps-source-row")?.textContent).toContain("Bob");

    const draftsSeg = [...box.querySelectorAll<HTMLButtonElement>(".ps-seg-btn")].find((b) => b.textContent?.includes("草稿"))!;
    await act(async () => draftsSeg.click());
    const draftTags = [...box.querySelectorAll(".ps-draft-item .ps-kind-tag")].map((n) => n.textContent);
    expect(draftTags.some((label) => label?.includes("回顾稿 · English"))).toBe(true);
    expect(draftTags.some((label) => label?.includes("回顾稿 · 中文"))).toBe(true);
    expect(draftTags.some((label) => label?.includes("Edited"))).toBe(false);

    const multiDraftBtn = [...box.querySelectorAll<HTMLButtonElement>(".ps-draft-item")].find((b) =>
      b.textContent?.includes("为什么我们把签名密钥留在浏览器本机"),
    )!;
    await act(async () => multiDraftBtn.click());
    expect(box.querySelector('[data-preview-kind="thread"]')).not.toBeNull();

    const sourcesSeg = [...box.querySelectorAll<HTMLButtonElement>(".ps-seg-btn")].find((b) => b.textContent?.includes("素材"))!;
    await act(async () => sourcesSeg.click());
    await act(async () => box.querySelector<HTMLButtonElement>(".ps-source-hit")!.click());
    const loupe = box.querySelector<HTMLElement>(".ps-loupe-mask")!;
    expect(loupe.querySelector(".ps-kind-tag")?.textContent).toBe("回顾稿");
    expect(loupe.textContent).toContain("English");
    expect(loupe.textContent).toContain("中文");
    const toArticleBtn = [...loupe.querySelectorAll<HTMLButtonElement>(".ps-loupe-foot .ps-primary-cta")][0]!;
    await act(async () => toArticleBtn.click());
    expect(deckConversions).toHaveLength(1);
    expect(deckConversions[0]?.itemId).toBe("arc:deck:did:zu:ada~deck-gov");

    const sentBtn = [...box.querySelectorAll<HTMLButtonElement>(".ps-nav-btn")].find((b) => b.textContent?.includes("已发"))!;
    await act(async () => sentBtn.click());
    const sentCreditsText = box.querySelector(".ps-sent-credits")?.textContent ?? "";
    expect(sentCreditsText).not.toContain("Compiler");
    expect(sentCreditsText).toContain("Bob");
  } finally {
    act(() => root.unmount());
  }
});

test.each(["preview", "sidebar"])("the PDF stays busy in the %s until the file resolves, even after chapters arrive", async (mode) => {
  let finish = () => {};
  const file = new Promise<Uint8Array | undefined>((resolve) => {
    finish = () => resolve(undefined);
  });
  const read = vi.fn(() => file);
  const { box, root } = await draw(
    [],
    {
      ...SAMPLE,
      drafts: [{ ...SAMPLE.drafts[0]!, format: "article", blocks: [{ id: "p", kind: "paragraph", text: "Text" }] }],
      archiveMaterials: [
        {
          id: "arc:deck:slow",
          ref: "did:zu:bob~deck",
          source: "archive",
          kind: "file",
          workKind: "replay",
          title: "Workshop slides",
          excerpt: "",
          tags: [],
          at: NOW,
          deck: { key: "deck", pages: 2, files: [{ cid: "slow", type: "application/pdf", size: 512 }], articles: [] },
        },
      ],
    },
    { readMaterialFile: read },
  );
  const click = async (selector: string, match: string) => {
    const btn = [...box.querySelectorAll<HTMLButtonElement>(selector)].find((b) => b.textContent?.includes(match));
    expect(btn, match).toBeTruthy();
    await act(async () => btn?.click());
  };
  try {
    await click(".ps-substack-bar .ps-ed-tool", "素材");
    if (mode === "sidebar") await click(".ps-ed-side .ps-cat-pill", domain("post")("Slides"));
    await click(".ps-ed-side .ps-source-hit", "Workshop slides");
    expect(read).toHaveBeenCalledWith("slow");
    const button = box.querySelector<HTMLButtonElement>(
      mode === "sidebar" ? ".ps-ref-stage-bar .accent" : ".ps-loupe-mask button.accent[aria-busy]",
    );
    expect(button?.disabled).toBe(true);
    expect(button?.getAttribute("aria-busy")).toBe("true");
    expect(button?.textContent).toBe(domain("post")("Loading image…"));
    await act(async () => finish());
    expect(button?.getAttribute("aria-busy")).toBe("false");
    expect(button?.textContent).toBe(domain("post")("Slide unavailable."));
    expect(button?.disabled).toBe(true);
  } finally {
    act(() => root.unmount());
  }
});

test("the article picker inserts a page past 24 and never substitutes a deck cover for an unavailable page", async () => {
  const snap: PostSnapshot = {
    ...SAMPLE,
    drafts: [
      {
        ...(SAMPLE.drafts[0] as PostDraft),
        format: "article",
        title: "",
        lead: "",
        blocks: [{ id: "bp-empty", kind: "paragraph", text: "" }],
        segments: [{ id: "seg-empty", text: "", media: [] }],
      },
    ],
    archiveMaterials: [
      {
        id: "arc:deck:1",
        ref: "did:zu:bob~deck1",
        source: "archive",
        kind: "file",
        workKind: "replay",
        title: "Workshop slides",
        excerpt: "",
        cid: "cover",
        mime: "image/png",
        tags: [],
        at: NOW,
        deck: {
          key: "deck1",
          pages: 28,
          files: Array.from({ length: 28 }, (_, i) => ({
            cid: `slide-${i + 1}`,
            name: `Slide ${i + 1}`,
            size: 512,
            type: "image/png",
          })),
          articles: [],
        },
      },
      {
        id: "arc:deck:2",
        ref: "did:zu:bob~deck2",
        source: "archive",
        kind: "file",
        workKind: "replay",
        title: "Missing file",
        excerpt: "",
        cid: "poster",
        mime: "image/png",
        tags: [],
        at: NOW - 1,
        deck: {
          key: "deck2",
          pages: 6,
          files: [{ cid: "missing", name: "missing.pdf", type: "application/pdf", size: 512 }],
          articles: [],
        },
      },
    ],
  };
  const read = vi.fn(async () => undefined);
  const { box, root, savedDrafts } = await draw([], snap, { readMaterialFile: read });
  const click = async (selector: string) => {
    const btn = box.querySelector<HTMLButtonElement>(selector);
    expect(btn, selector).toBeTruthy();
    await act(async () => btn?.click());
  };
  await click(".ps-margin-plus");
  await click(".ps-inline-tray-nav .ps-cat-pill:nth-child(2)");
  await click(".ps-inline-group:nth-child(2) .ps-inline-deck-btn");
  expect(box.querySelector(".ps-inline-slide")).toBeNull();
  await click(".ps-slide-error button");
  expect(read).toHaveBeenCalledTimes(2);
  await click(".ps-inline-group:first-child .ps-inline-deck-btn");
  expect(box.querySelectorAll(".ps-inline-slide")).toHaveLength(6);
  for (let n = 0; n < 4; n++) await click(".ps-inline-pages button:last-child");
  expect(box.querySelectorAll(".ps-inline-slide")).toHaveLength(4);
  await click(".ps-inline-slide:last-child");
  await vi.waitFor(() => expect(savedDrafts.at(-1)?.blocks?.find((b) => b.kind === "image")?.media?.cid).toBe("slide-28"));
  expect(box.querySelector(".ps-inline-tray")).toBeNull();
  act(() => root.unmount());
});

test("Post starts on content and can open a saved edition from its day without creating a duplicate", async () => {
  const source = {
    id: "a1",
    ref: "talk~a1",
    kind: "text",
    source: "archive",
    workKind: "recap",
    title: "A quiet circle",
    excerpt: "One chair",
    eventTitle: "Roundtable",
    eventRef: "talk",
    eventStart: NOW,
    tags: [],
    at: NOW,
    article: { workKey: "a1", kind: "recap", pages: 1, articles: [{ lang: "en", cid: "c1", size: 10 }] },
  } satisfies NonNullable<PostSnapshot["archiveMaterials"]>[number];
  const draft: PostDraft = {
    ...SAMPLE.drafts[0]!,
    title: "My saved version",
    lang: "en",
    editionSource: source.ref,
    from: [source.ref],
    event: "talk",
    workKind: "recap",
    format: "article",
    blocks: [{ id: "b", kind: "paragraph", text: "My notes" }],
  };
  const { editionSource: _editionSource, ...synced } = draft;
  const fromSync = { ...synced, id: "recap-abc-en", from: ["talk~slides", source.ref] };
  expect(shelfEntries([fromSync], [source]).map((row) => row.id)).toEqual(["draft:recap-abc-en"]);
  expect(shelfEntries([{ ...fromSync, lang: "ja" }], [source])).toHaveLength(2);
  expect(shelfEntries([{ ...fromSync, event: "other" }], [source])).toHaveLength(2);
  expect(shelfEntries([fromSync], [source, { ...source, ref: "talk~slides" }])).toHaveLength(3);
  const { box, root, published, savedDrafts, deckConversions } = await draw(
    [],
    { ...SAMPLE, archiveMaterials: [source], drafts: [draft] },
    { sub: "" },
  );
  try {
    expect(box.querySelector(".ps-home")).not.toBeNull();
    expect(box.querySelector(".ps-topbar-right .ps-primary-cta")).toBeNull();
    expect(box.querySelectorAll(".ps-home-nav button")).toHaveLength(3);
    expect(box.querySelectorAll(".ps-home-card")).toHaveLength(1);
    expect(box.querySelector(".ps-home-card")?.textContent).toContain("My saved version");
    await act(async () => box.querySelector<HTMLButtonElement>('[data-section="calendar"]')!.click());
    await act(async () => box.querySelector<HTMLButtonElement>('.ps-month-grid [data-day="2026-11-25"]')!.click());
    await act(async () => box.querySelector<HTMLButtonElement>(".ps-home-card")!.click());
    expect(box.querySelector(".ps-home")).toBeNull();
    expect(box.querySelector(".ps-studio-layout.is-article")).not.toBeNull();
    expect(box.querySelector(".ps-mob-subnav, .ps-ed-distribute, .ps-topbar, .ps-entity-wrap")).toBeNull();
    expect(box.querySelector(".ps-writing-tools")).not.toBeNull();
    await act(async () => box.querySelector<HTMLButtonElement>(".ps-writing-head button")!.click());
    expect(box.querySelector('.ps-home-nav [aria-current="page"]')?.getAttribute("data-section")).toBe("calendar");
    expect(box.querySelector(".ps-month-grid [aria-pressed=true]")?.getAttribute("data-day")).toBe("2026-11-25");
    expect(savedDrafts).toEqual([]);
    expect(deckConversions).toEqual([]);
    expect(published).toEqual([]);
  } finally {
    act(() => root.unmount());
  }
});

test("the content rail uses one host app switcher and changes workspaces independently", async () => {
  const { box, root, savedDrafts, published } = await draw([], WITH_ENTITIES, { sub: "", appSwitch: true });
  try {
    expect(box.querySelectorAll("[data-test-switch]")).toHaveLength(1);
    expect(box.querySelectorAll("[data-test-status]")).toHaveLength(1);
    expect(box.querySelector(".ps-home-brand, .v2bar, .city-line")).toBeNull();
    const select = box.querySelector<HTMLButtonElement>('.ps-home-rail [role="combobox"]')!;
    expect(select).toBeTruthy();
    await act(async () => select.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
    const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((item) => item.textContent === "Longevity");
    expect(option).toBeTruthy();
    await act(async () => option!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
    expect(box.querySelector(".ps-workspace")?.textContent).toBe("Longevity");
    expect(box.querySelectorAll(".ps-home-card")).toHaveLength(1);
    expect(box.querySelector(".ps-home-card")?.textContent).toContain("长寿小组");
    expect(savedDrafts).toEqual([]);
    expect(published).toEqual([]);
  } finally {
    act(() => root.unmount());
  }
});

test("guest editing distinguishes temporary content from persisted drafts and hides empty startup rows", async () => {
  const draft = SAMPLE.drafts[0]!;
  const seed = { ...draft, id: "seed", tag: "", caption: "", pinned: false, segments: [{ id: "seg", text: "", media: [] }] };
  expect(shelfEntries([seed], [])).toEqual([]);
  expect(
    shelfEntries(
      [
        { ...seed, scheduledAt: NOW },
        { ...seed, id: "named", title: "Keep" },
      ],
      [],
    ),
  ).toHaveLength(2);
  for (const me of [null, SAMPLE.me]) {
    const { box, root } = await draw([], { ...SAMPLE, me, drafts: [draft] }, { sub: "" });
    try {
      await act(async () => box.querySelector<HTMLButtonElement>(".ps-home-card")!.click());
      const header = box.querySelector(".ps-writing-head")!;
      expect(header.textContent?.includes(domain("post")("Temporary draft. Refreshing clears it."))).toBe(me === null);
      expect(header.querySelector(".ps-session-status") !== null).toBe(me === null);
    } finally {
      act(() => root.unmount());
    }
  }
});

test("changing from mixed accounts to personal accounts restores linked language choices in place", async () => {
  const { EditionSheet } = await import("../src/client/edition-sheet.tsx");
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  const personal = { platform: "x", account: "x-ada", owner: "me" } as const;
  const delegated = { platform: "x", account: "x-team", owner: "delegated", holder: "did:zu:editor" } as const;
  const personalStatus = SAMPLE.platforms[0]!;
  const status = {
    ...personalStatus,
    accounts: [...personalStatus.accounts, { ...delegated, id: delegated.account, name: "Team", handle: "group", broken: false }],
  };
  const primary: PostDraft = {
    ...SAMPLE.drafts[0]!,
    targets: [],
    workKind: "recap",
    format: "article",
    title: "Document",
    lang: "en",
    event: "event",
    from: ["ref"],
    editionSource: "ref",
    blocks: [{ id: "line", kind: "paragraph", text: "Text" }],
  };
  const translation: PostDraft = { ...primary, id: "translation", lang: "ja", targets: [personal] };
  const snap = { ...SAMPLE, platforms: [status], drafts: [primary, translation] };
  try {
    await act(async () =>
      root.render(
        <EditionSheet
          draft={primary}
          snap={snap}
          platforms={{ x: "X", ins: "Instagram", fb: "Facebook", threads: "Threads", bsky: "Bluesky", farcaster: "Farcaster" }}
          available={[personal, delegated]}
          prepare={async () => {
            throw new Error("Unexpected submit");
          }}
          close={() => {}}
          t={domain("post")}
        />,
      ),
    );
    const boxes = document.querySelectorAll<HTMLInputElement>(".ps-account-choice input");
    const selectors = () => document.querySelectorAll('.ps-edition-row [role="combobox"]').length;
    expect(boxes.length).toBe(2);
    await act(async () => boxes[0]!.click());
    expect(selectors()).toBe(1);
    await act(async () => boxes[1]!.click());
    expect(selectors()).toBe(0);
    await act(async () => boxes[1]!.click());
    expect(selectors()).toBe(1);
  } finally {
    act(() => root.unmount());
    box.remove();
  }
});

test("a legacy extension can open one reviewed article but never a second account or edition", async () => {
  const old = document.documentElement.dataset.zupostExtension;
  const post = vi.spyOn(window, "postMessage").mockImplementation(() => {});
  document.documentElement.dataset.zupostExtension = "installed";
  const article: PostDraft = {
    ...SAMPLE.drafts[0]!,
    format: "article",
    workKind: "article",
    lang: "en",
    event: "talk",
    from: ["ref"],
    editionSource: "ref",
    title: "Only",
    blocks: [{ id: "b", kind: "paragraph", text: "One" }],
    targets: [SAMPLE.drafts[0]!.targets[0]!],
  };
  try {
    for (const drafts of [
      [article],
      [{ ...article, targets: SAMPLE.drafts[0]!.targets }],
      [article, { ...article, id: "ja", lang: "ja" }],
    ]) {
      const { box, root } = await draw([], { ...SAMPLE, drafts }, { sub: "" });
      try {
        await act(async () => box.querySelector<HTMLButtonElement>(".ps-home-card")!.click());
        post.mockClear();
        await act(async () => box.querySelector<HTMLButtonElement>(".ps-writing-head .ps-primary-cta")!.click());
        const outgoing = post.mock.calls.filter(([data]) => data?.type === "ZUPOST_OPEN_STUDIO");
        expect(outgoing.length).toBe(drafts.length === 1 && drafts[0]!.targets.length === 1 ? 1 : 0);
      } finally {
        act(() => root.unmount());
      }
    }
  } finally {
    if (old === undefined) delete document.documentElement.dataset.zupostExtension;
    else document.documentElement.dataset.zupostExtension = old;
    post.mockRestore();
  }
});

test("a failed handoff cannot drop a hidden destination from the saved article", async () => {
  const { EditionSheet } = await import("../src/client/edition-sheet.tsx");
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  const draft = {
    ...SAMPLE.drafts[0]!,
    format: "article" as const,
    title: "Keep",
    blocks: [{ id: "b", kind: "paragraph" as const, text: "Body" }],
  };
  const changed = vi.fn(async () => draft);
  const prepare = vi.fn(async () => {
    throw new Error("Disconnected");
  });
  const props = {
    assign: changed,
    prepare,
    available: [draft.targets[0]!],
    draft,
    snap: { ...SAMPLE, drafts: [draft] },
    platforms: { x: "X", ins: "Instagram", fb: "Facebook", threads: "Threads", bsky: "Bluesky", farcaster: "Farcaster" },
    close: () => {},
    t: domain("post"),
  };
  try {
    await act(async () => root.render(<EditionSheet {...props} />));
    const send = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
      (b) => b.textContent === domain("post")("Open in ZuPost"),
    );
    expect(send).toBeTruthy();
    await act(async () => send!.click());
    expect(prepare).toHaveBeenCalledOnce();
    expect(changed).not.toHaveBeenCalled();
  } finally {
    act(() => root.unmount());
    box.remove();
  }
});

test("a language preview follows the selected manuscript while saved titles stay independent", async () => {
  const source = {
    id: "arc:talk",
    ref: "talk~recap",
    kind: "text",
    source: "archive",
    workKind: "recap",
    title: "Shared event title",
    excerpt: "Shared summary",
    eventRef: "talk",
    tags: [],
    at: NOW,
    article: {
      workKey: "talk",
      kind: "recap",
      pages: 0,
      articles: [
        { lang: "en", cid: "one", size: 10 },
        { lang: "zh-Hans", cid: "two", size: 10 },
        { lang: "ja", cid: "three", size: 10 },
      ],
    },
  } satisfies NonNullable<PostSnapshot["archiveMaterials"]>[number];
  const previews = new Map([
    ["one", { lang: "en", title: "Who joins the circle?", lead: "Leave one chair open." }],
    ["two", { lang: "zh-Hans", title: "谁能入座？", lead: "留一把空椅子。" }],
    ["three", { lang: "en", title: "Mismatched title", lead: "Unrelated" }],
  ]);
  const rows = shelfEntries([], [source], previews);
  expect(rows.map((row) => [row.lang, row.title, row.excerpt])).toEqual([
    ["en", "Who joins the circle?", "Leave one chair open."],
    ["zh-Hans", "谁能入座？", "留一把空椅子。"],
    ["ja", source.title, source.excerpt],
  ]);
  const saved: PostDraft = {
    ...SAMPLE.drafts[0]!,
    format: "article",
    workKind: "recap",
    event: "talk",
    editionSource: source.ref,
    from: [source.ref],
    lang: "en",
    title: "My edit",
    lead: "My introduction",
  };
  expect(shelfEntries([saved], [source], previews).filter((row) => row.lang === "en")).toMatchObject([
    { title: "My edit", excerpt: "My introduction" },
  ]);
  const { box, root, deckConversions, savedDrafts, published } = await draw(
    [],
    { ...SAMPLE, drafts: [], archiveMaterials: [source] },
    { sub: "", previews },
  );
  try {
    const card = () => box.querySelector<HTMLButtonElement>(".ps-home-card")!;
    expect(card().textContent).toContain("谁能入座？");
    await act(async () => box.querySelector<HTMLButtonElement>(".ps-language button")!.click());
    const en = [...document.querySelectorAll<HTMLButtonElement>("button")].find((el) => el.textContent === "English");
    await act(async () => en!.click());
    expect(card().textContent).toContain("Who joins the circle?");
    expect(card().textContent).not.toContain("留一把空椅子。");
    expect(deckConversions).toEqual([]);
    await act(async () => card().click());
    expect(deckConversions).toMatchObject([{ itemId: source.id, preferredLang: "en", exactLang: true }]);
    expect(savedDrafts).toEqual([]);
    expect(published).toEqual([]);
  } finally {
    act(() => root.unmount());
  }
});
