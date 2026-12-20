// @vitest-environment happy-dom

import { cell } from "@pol/app-kit";
import { guarded } from "@pol/boot/sandbox";
import * as locale from "@pol/locale";
import { applyLanguages } from "@pol/locale/words";
import { framed } from "@pol/page-testing";
import * as renderer from "@pol/ui/renderer";
import { hasMainEntry } from "@pol/ui/testing";
import { ViewService } from "@pol/views";
import { Context } from "cordis";
import { afterEach, expect, test, vi } from "vitest";
import * as client from "../src/client/index.ts";
import { postCommands } from "../src/commands.ts";
import type { PostModel, PostSnapshot } from "../src/model.ts";

vi.hoisted(() => {
  globalThis.localStorage?.clear();
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["en"]));
});

let root: Context;
afterEach(async () => {
  await root.fiber.dispose();
  document.body.replaceChildren();
});

const NOW = Date.UTC(2026, 10, 25, 4, 0, 0);

const SNAP: PostSnapshot = {
  now: NOW,
  zoneMinutes: 0,
  me: "did:zu:ada",
  aiAvailable: true,
  platforms: [
    { platform: "x", available: true, known: true, connected: false, broken: false, authKind: "oauth", queued: 0, accounts: [] },
    { platform: "ins", available: true, known: true, connected: false, broken: false, authKind: "oauth", queued: 0, accounts: [] },
    {
      platform: "bsky",
      available: true,
      known: true,
      connected: true,
      broken: false,
      authKind: "password",
      handle: "ada.bsky.social",
      queued: 0,
      accounts: [{ platform: "bsky", id: "did:plc:ada", handle: "ada.bsky.social", name: "Ada", owner: "me", broken: false }],
    },
    { platform: "farcaster", available: true, known: true, connected: false, broken: false, authKind: "signer", queued: 0, accounts: [] },
  ],
  slotTimes: ["12:00", "17:00"],
  drafts: [
    {
      id: "d1",
      segments: [{ id: "s1", text: "Hello decentralized publishing", media: [] }],
      targets: [{ platform: "bsky", owner: "me", account: "did:plc:ada" }],
      channel: "zuzalu",
      insDark: false,
      insTheme: "paper",
      insCover: true,
      insFrame: "matte",
      xNumbered: false,
      caption: "",
      tag: "Essays",
      pinned: true,
      updatedAt: NOW,
    },
  ],
  posted: [],
  replies: [],
  loadingReplies: false,
};

test("post interface plugin registers into main when model arrives and unregisters cleanly on fiber dispose", async () => {
  await applyLanguages(["en"]);
  root = new Context();
  await root.use(ViewService);
  await root.use(renderer);
  await root.use(locale);
  const frame = await framed(root);
  await root.use(client);
  expect(hasMainEntry(root, "post")).toBe(false);

  const replyCalls: ({ readonly force?: boolean } | undefined)[] = [];
  const studioCell = cell(SNAP);
  const recapId = `recap-${"ab".repeat(16)}-`;
  const syncRecaps = vi.fn(async (job?: string, edition?: string) =>
    job === "recap-1" ? { draftId: recapId + (edition ?? "story") } : {},
  );
  const ops = {
    readStudio: async () => studioCell.getSnapshot(),
    createDraft: async () => "d2",
    saveDraft: async () => {},
    duplicateDraft: async () => "d3",
    deleteDraft: async () => {},
    togglePinDraft: async () => {},
    setSlotTimes: async () => {},
    uploadMedia: async () => ({ cid: "bafkreiaaa", mime: "image/jpeg" }),
    publishDraft: async () => {
      throw new Error("请先输入正文内容");
    },
    scheduleDraft: async () => ({ sentCount: 0, errors: [] }),
    unscheduleDraft: async () => {},
    takeDownNote: async () => {},
    setCredits: async () => {},
    refreshConnections: async () => {},
    syncRecaps,
    startPlatformAuth: async () => ({ kind: "oauth", url: "https://example.com/oauth" }),
    connectPlatform: async () => {},
    disconnectPlatform: async () => {},
    setAccountGrant: async () => {},
    revokeAccountGrant: async () => {},
    refreshReplies: async (opts?: { readonly force?: boolean }) => {
      replyCalls.push(opts);
    },
    sendReply: async () => {},
    markRepliesSeen: async () => {},
    polishSegment: async () => "Refined",
    loadTapeQuotes: async () => [],
    updateMaterialPrefs: async () => {},
    createDraftFromRefs: async () => "d4",
    createEventDraft: async () => "d5",
    splitTextToSegments: async (_: string, text: string) => [text],
  };
  const model: PostModel = {
    sources: {
      studio: studioCell,
      tile: cell({ waiting: 0, label: "", unread: false }),
      events: cell({ loaded: true, rows: new Map() }),
    },
    commands: postCommands(ops),
  };

  const app = root.use(guarded({ apply: (c: Context) => void c.provide("model.post", model) }, "post"));
  await app;
  await vi.waitFor(() => expect(hasMainEntry(root, "post")).toBe(true));
  expect(replyCalls).toEqual([{ force: false }]);

  frame.open("post");
  await vi.waitFor(() => expect(frame.box.textContent).toContain("Hello decentralized publishing"));
  expect(frame.box.querySelector(".v2bar")).toBeNull();
  const switcher = frame.box.querySelector<HTMLButtonElement>(".ps-home-rail .city-switch");
  expect(switcher?.getAttribute("title")).toBe("Switch App");
  expect(switcher?.textContent).toContain("Post");
  switcher!.click();
  await vi.waitFor(() => expect(document.querySelector(".city-switch-pop .city-switch-home")).not.toBeNull());
  switcher!.click();
  await vi.waitFor(() => expect(document.querySelector(".city-switch-pop")).toBeNull());
  expect(frame.box.querySelector("[data-home]")).toBeNull();
  expect(frame.box.querySelector(".ps-home")).not.toBeNull();
  frame.box.querySelector<HTMLButtonElement>(".ps-home-card")!.click();
  await vi.waitFor(() => expect(frame.box.querySelector(".ps-writing-head")).not.toBeNull());
  frame.box.querySelector<HTMLButtonElement>(".ps-writing-head button")!.click();
  await vi.waitFor(() => expect(frame.box.querySelector(".ps-home")).not.toBeNull());
  const openStudio = async () => {
    frame.box.querySelector<HTMLButtonElement>('.ps-home-foot [aria-label="Settings"]')!.click();
    await vi.waitFor(() => expect(document.querySelector(".ps-home-menu")).not.toBeNull());
    const studio = [...document.querySelectorAll<HTMLButtonElement>(".ps-home-menu button")].find((b) => b.textContent === "Studio");
    studio!.click();
  };
  await openStudio();
  await vi.waitFor(() => expect(frame.box.textContent).toContain("Sources"));
  expect(frame.box.textContent).toContain("Drafts");
  expect(frame.box.textContent).toContain("Studio");

  const replyNav = [...frame.box.querySelectorAll(".ps-nav-btn")].find((b) => b.textContent?.includes("Inbox")) as HTMLButtonElement;
  replyNav.click();
  await vi.waitFor(() => expect(replyCalls.length).toBe(2));
  expect(replyCalls[1]).toEqual({ force: false });

  const refreshBtn = [...frame.box.querySelectorAll(".ps-slot-pill")].find((b) => b.textContent === "Refresh") as HTMLButtonElement;
  refreshBtn.click();
  await vi.waitFor(() => expect(replyCalls.length).toBe(3));
  expect(replyCalls[2]).toEqual({ force: true });

  const writeNav = [...frame.box.querySelectorAll(".ps-nav-btn")].find((b) => b.textContent?.includes("Studio")) as HTMLButtonElement;
  writeNav.click();
  await vi.waitFor(() => expect(frame.box.querySelector(".ps-seg-btn")).not.toBeNull());

  const draftsTab = [...frame.box.querySelectorAll(".ps-seg-btn")].find((b) => b.textContent?.startsWith("Drafts")) as HTMLButtonElement;
  draftsTab.click();
  await vi.waitFor(() => expect(draftsTab.getAttribute("aria-selected")).toBe("true"));
  frame.open("other");
  await vi.waitFor(() => expect(frame.box.querySelector(".ps-shell")).toBeNull());
  frame.open("post");
  await vi.waitFor(() =>
    expect(
      [...frame.box.querySelectorAll(".ps-seg-btn")].find((b) => b.textContent?.startsWith("Drafts"))?.getAttribute("aria-selected"),
    ).toBe("true"),
  );

  frame.open("other");
  await vi.waitFor(() => expect(frame.box.querySelector(".ps-shell")).toBeNull());
  const original = SNAP.drafts[0];
  if (!original) throw new Error("Missing original fixture");
  const pair = ["story", "manuscript"].map((edition) => ({
    ...original,
    id: recapId + edition,
    format: "article" as const,
    title: edition,
    targets: [],
    event: "did:zu:ada~session",
    from: ["did:zu:ada~take"],
    blocks: [
      { id: "banner", kind: "image" as const, media: { cid: "banner", mime: "image/jpeg" }, cover: true, caption: `${edition} cover` },
      { id: "photo", kind: "image" as const, media: { cid: "photo", mime: "image/jpeg" }, caption: "Opening scene" },
      { id: "source", kind: "quote" as const, text: "Listen here.", timeLabel: "0:14", cite: "Speaker" },
      ...Array.from({ length: 132 }, (_, i) => ({ id: `p${i}`, kind: "paragraph" as const, text: `${edition} paragraph ${i}` })),
    ],
  }));
  studioCell.set({ ...SNAP, recordings: [{ prefix: recapId, ref: "did:zu:ada~take" }], drafts: [...SNAP.drafts, ...pair] });
  frame.open("post", "recap/recap-1");
  await vi.waitFor(() => expect(syncRecaps).toHaveBeenCalledWith("recap-1", undefined, undefined, undefined));
  const partner = () => [...frame.box.querySelectorAll<HTMLButtonElement>(".ps-linked-pill .ps-link-inline")][0];
  await vi.waitFor(() => expect(partner()?.textContent).toBe("Transcript"));
  const sheet = () => frame.box.querySelector(".ps-substack-sheet");
  await vi.waitFor(() => expect(sheet()?.querySelector(".ps-substack-prose")?.textContent).toContain("story paragraph 131"));
  const cue = sheet()?.querySelector('blockquote[data-cite="Speaker"] a');
  expect(cue?.getAttribute("href")).toMatch(/^\/archive\/b\/[^?]+\?t=14$/);
  expect(cue?.textContent).toContain("0:14");
  expect(cue?.getAttribute("contenteditable")).toBe("false");
  expect(sheet()?.querySelector("figure")?.textContent).toContain("story cover");
  expect(sheet()?.querySelector(".ps-substack-prose")?.textContent).not.toContain("story cover");
  expect(frame.box.querySelector(".ps-substack-bar")?.textContent).not.toContain("Thread");
  partner()?.click();
  await vi.waitFor(() => expect(partner()?.textContent).toBe("Recap"));
  await vi.waitFor(() => expect(sheet()?.querySelector(".ps-substack-prose")?.textContent).toContain("manuscript paragraph 131"));
  expect(sheet()?.querySelector("figure")?.textContent).toContain("manuscript cover");
  const distribute = frame.box.querySelector<HTMLButtonElement>(".ps-ed-distribute");
  distribute?.click();
  await vi.waitFor(() =>
    expect([...frame.box.querySelectorAll(".ps-comp-tab")].map((tab) => tab.textContent)).toEqual(["X Articles", "Substack"]),
  );
  expect(frame.box.querySelector(".ps-article-proof")?.textContent).toContain("manuscript paragraph 131");
  expect(frame.box.querySelector(".ps-article-proof")?.textContent?.match(/manuscript cover/g)).toHaveLength(1);
  expect(frame.box.querySelector(".ps-article-proof")?.textContent).toContain("Opening scene");
  frame.open("other");
  await vi.waitFor(() => expect(frame.box.querySelector(".ps-shell")).toBeNull());
  const cards = pair.map((d) =>
    d.id.endsWith("-manuscript")
      ? {
          ...d,
          transcriptSlides: 150,
          blocks: [
            {
              id: "s1",
              kind: "image" as const,
              slide: 1,
              media: { cid: "page-1", mime: "image/png", fromRef: "did:zu:host~deck", origin: "archive" as const },
            },
            ...d.blocks,
          ],
        }
      : d,
  );
  studioCell.set({ ...SNAP, drafts: [...SNAP.drafts, ...cards] });
  frame.open("post", "recap/recap-1/manuscript");
  await vi.waitFor(() => expect(syncRecaps).toHaveBeenCalledWith("recap-1", "manuscript", undefined, undefined));
  const selectedEdition = () => frame.box.querySelector('.ps-linked-pill [aria-current="true"]')?.textContent;
  await vi.waitFor(() => expect(selectedEdition()).toBe("Transcript"));
  expect(partner()?.textContent).toBe("Recap");
  expect(frame.box.querySelector('a[href^="/archive/b/"]')?.textContent).toContain("150");
  partner()?.click();
  await vi.waitFor(() => expect(selectedEdition()).toBe("Recap"));
  expect(partner()?.textContent).toBe("Transcript");
  frame.open("other");
  await vi.waitFor(() => expect(frame.box.querySelector(".ps-shell")).toBeNull());
  await app.dispose();
  await vi.waitFor(() => expect(hasMainEntry(root, "post")).toBe(false));

  const modelWithAudio: PostModel = {
    ...model,
    sources: {
      ...model.sources,
      studio: cell({
        ...SNAP,
        archiveMaterials: [
          {
            id: "arc:tape-en",
            ref: "did:zu:ada~tape-en",
            source: "archive",
            kind: "audio",
            workKind: "audio",
            title: "",
            excerpt: "",
            tags: [],
            at: NOW,
            tapeKey: "tape-en",
            tapeDurationMs: 125_000,
          },
        ],
        privateMaterials: [],
      }),
    },
  };
  const appAudio = root.use(guarded({ apply: (c: Context) => void c.provide("model.post", modelWithAudio) }, "post"));
  await appAudio;
  await vi.waitFor(() => expect(hasMainEntry(root, "post")).toBe(true));
  frame.open("post");
  await vi.waitFor(() => expect(frame.box.querySelector(".ps-home")).not.toBeNull());
  await openStudio();
  await vi.waitFor(() => expect(frame.box.querySelector(".ps-seg-btn")).not.toBeNull());
  const sourcesTab = [...frame.box.querySelectorAll(".ps-seg-btn")].find((b) => b.textContent?.startsWith("Sources")) as HTMLButtonElement;
  sourcesTab.click();
  await vi.waitFor(() => expect(frame.box.querySelector(".ui-mp-card")).not.toBeNull());
  const cardText = frame.box.querySelector(".ui-mp-card")?.textContent ?? "";
  expect(cardText).not.toContain("现场录音");
  expect(cardText).not.toContain("时长");
  expect(cardText).not.toContain("可展开读取逐句转写");
  expect(cardText).toContain("02:05");
  await appAudio.dispose();
  await vi.waitFor(() => expect(hasMainEntry(root, "post")).toBe(false));
});
