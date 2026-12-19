import { start } from "@pol/app-kit/testing";
import { expect, test, vi } from "vitest";
import { attachZuPostBridge, buildZuPostCityPayload, mapDraftForZuPost } from "../src/client/zupost-bridge.ts";
import * as postApp from "../src/index.ts";
import type { PostDraft, PostModel, PostSnapshot } from "../src/model.ts";

const NOW = Date.UTC(2026, 10, 26, 14, 0, 0);

test("upsertReceipt merges multi-platform overseas receipts into one post/note without dropping the draft", async () => {
  const dev = start(postApp, {
    me: "did:zu:ada",
    city: "did:zu:city",
    residents: ["did:zu:ada"],
    now: NOW,
  });
  const model = dev.model<PostModel>("post");

  const created = await model.commands.create.run({
    text: "ZuChiangMai Autumn Recap",
    targets: [],
  });
  expect(created.ok).toBe(true);
  if (!created.ok) throw new Error("create failed");

  const first = await model.commands.upsertReceipt.run({
    draftId: created.data.id,
    platform: "substack",
    url: "https://zuchiangmai.substack.com/p/autumn-recap",
    text: "ZuChiangMai Autumn Recap",
    archiveDraft: false,
  });
  expect(first.ok).toBe(true);
  if (!first.ok) throw new Error("first upsertReceipt failed");
  expect(first.data.receiptCount).toBe(1);

  const second = await model.commands.upsertReceipt.run({
    draftId: created.data.id,
    noteKey: first.data.noteKey,
    platform: "x-article",
    url: "https://x.com/zuchiangmai/article/1001",
    archiveDraft: false,
  });
  expect(second.ok).toBe(true);
  if (!second.ok) throw new Error("second upsertReceipt failed");
  expect(second.data.noteKey).toBe(first.data.noteKey);
  expect(second.data.receiptCount).toBe(2);

  const dup = await model.commands.upsertReceipt.run({
    draftId: created.data.id,
    noteKey: first.data.noteKey,
    platform: "x-article",
    url: "https://x.com/zuchiangmai/article/1001",
    archiveDraft: false,
  });
  expect(dup.ok).toBe(true);
  if (!dup.ok) throw new Error("dup upsertReceipt failed");
  expect(dup.data.receiptCount).toBe(2);

  const stillHasDraft = model.sources.studio
    .getSnapshot()
    .drafts.some((d) => d.id === created.data.id && d.segments.some((s) => s.text.includes("Autumn Recap")));
  expect(stillHasDraft).toBe(true);

  const third = await model.commands.upsertReceipt.run({
    draftId: created.data.id,
    noteKey: first.data.noteKey,
    platform: "linkedin",
    url: "https://www.linkedin.com/feed/update/urn:li:activity:777",
    archiveDraft: true,
  });
  expect(third.ok).toBe(true);
  if (!third.ok) throw new Error("third upsertReceipt failed");
  expect(third.data.receiptCount).toBe(3);

  const draftArchived = !model.sources.studio.getSnapshot().drafts.some((d) => d.segments.some((s) => s.text.includes("Autumn Recap")));
  expect(draftArchived).toBe(true);

  const badChannel = await model.commands.upsertReceipt.run({
    platform: "INVALID CHANNEL!",
    url: "https://example.com/1",
  });
  expect(badChannel.ok).toBe(false);

  expect(dev.records("post/note")).toHaveLength(1);
  dev.dispose();
});

test("buildZuPostCityPayload exports entities, events, real drafts, and posted receipts", async () => {
  const dev = start(postApp, {
    me: "did:zu:ada",
    city: "did:zu:city",
    residents: ["did:zu:ada"],
    now: NOW,
  });
  const model = dev.model<PostModel>("post");

  const created = await model.commands.create.run({
    text: "ZuChiangMai Field Report",
    targets: [],
    creator: [{ name: "Author" }],
    creditText: "Notes by Reporter",
    event: "ev-1",
    from: ["did:zu:ada~article"],
  });
  expect(created.ok).toBe(true);
  if (!created.ok) throw new Error("create failed");

  await model.commands.upsertReceipt.run({
    draftId: created.data.id,
    platform: "substack",
    url: "https://zuchiangmai.substack.com/p/field-report",
    text: "ZuChiangMai Field Report",
    archiveDraft: false,
  });

  const payload = buildZuPostCityPayload(
    model.sources.studio.getSnapshot(),
    {
      loaded: true,
      rows: new Map([
        [
          "ev-1",
          {
            event: "ev-1",
            title: "Longevity Roundtable",
            start: NOW,
            end: NOW + 3_600_000,
            place: "Hall A",
            cancelled: false,
            materials: [],
          },
        ],
      ]),
    },
    "Ada",
  );

  expect(Array.isArray(payload.entities)).toBe(true);
  expect((payload.entities as readonly unknown[]).length).toBeGreaterThanOrEqual(2);
  expect(Array.isArray(payload.events)).toBe(true);
  expect((payload.events as readonly { readonly id: string }[])[0]?.id).toBe("ev-1");
  expect(Array.isArray(payload.drafts)).toBe(true);
  expect((payload.drafts as readonly unknown[]).length).toBe(1);
  expect(Array.isArray(payload.posted)).toBe(true);
  expect((payload.posted as readonly unknown[]).length).toBe(1);
  const credits = { creator: [{ name: "Author" }], creditText: "Notes by Reporter", eventId: "ev-1", fromRefs: ["did:zu:ada~article"] };
  expect(payload.drafts).toMatchObject([credits]);
  expect(payload.posted).toMatchObject([credits]);

  dev.dispose();
});

test("delegated admin accounts propagate expectedHandles for x-article and mapDraftForZuPost includes inline slide assets", async () => {
  const dev = start(postApp, {
    me: "did:zu:bob-admin",
    city: "did:zu:city",
    residents: ["did:zu:bob-admin"],
    now: NOW,
  });
  const model = dev.model<PostModel>("post");
  const created = await model.commands.create.run({
    text: "Summary",
    targets: [],
  });
  expect(created.ok).toBe(true);
  if (!created.ok) throw new Error("create failed");

  const baseSnap = model.sources.studio.getSnapshot();
  const baseDraft = baseSnap.drafts.find((d) => d.id === created.data.id) ?? baseSnap.drafts[0];
  if (!baseDraft) throw new Error("missing draft");

  const sampleDraft: PostDraft = {
    ...baseDraft,
    format: "article",
    title: "90-Day Glucose and ApoB Findings",
    lead: "Longevity Roundtable",
    blocks: [
      { id: "b1", kind: "heading", text: "Why Fasting Lags", media: { cid: "bafkreislide01", mime: "image/jpeg" } },
      { id: "b2", kind: "paragraph", text: "Post-meal recovery slope.", media: { cid: "bafkreislide02", mime: "image/png" } },
    ],
    from: ["archive:deck-90d"],
  };

  const mapped = mapDraftForZuPost(sampleDraft);
  expect(mapped.mediaCount).toBe(2);
  expect(mapped.assets?.map((a) => a.source.url)).toEqual([
    "/.well-known/pol-social/media/bafkreislide01.jpg",
    "/.well-known/pol-social/media/bafkreislide02.png",
  ]);

  const delegatedSnap: PostSnapshot = {
    ...baseSnap,
    platforms: [
      {
        platform: "x",
        available: true,
        known: true,
        connected: true,
        broken: false,
        authKind: "oauth",
        queued: 0,
        accounts: [
          {
            id: "acc-x-city",
            platform: "x",
            name: "ZuChiangMai",
            handle: "zuchiangmai",
            owner: "delegated",
            holder: "did:zu:owner",
            broken: false,
          },
        ],
      },
    ],
    entities: [],
    drafts: [sampleDraft],
  };

  const payload = buildZuPostCityPayload(delegatedSnap, undefined, "Bob");
  const entities = payload.entities as readonly {
    readonly id: string;
    readonly kind: string;
    readonly expectedHandles: Readonly<Record<string, string>>;
  }[];
  const cityEntity = entities.find((e) => e.kind === "city");
  const delegatedEntity = entities.find((e) => e.kind === "delegated");
  expect(cityEntity?.expectedHandles["x-article"]).toBe("zuchiangmai");
  expect(delegatedEntity?.expectedHandles["x-article"]).toBe("zuchiangmai");
  dev.dispose();
});

test("buildZuPostCityPayload preserves deck docAsset alongside cover image and exports all hydrated article languages", () => {
  const dev = start(postApp, {
    me: "did:zu:ada",
    city: "did:zu:city",
    residents: ["did:zu:ada"],
    now: NOW,
  });
  const model = dev.model<PostModel>("post");
  const baseSnap = model.sources.studio.getSnapshot();

  const deckArticles = new Map([
    [
      "cid-art-orig",
      {
        lang: "",
        sections: [{ slide: 1, t: 0, paragraphs: [{ t: 0, text: "Original bilingual insight." }] }],
      },
    ],
    [
      "cid-art-zh",
      {
        lang: "zh",
        sections: [{ slide: 1, t: 0, paragraphs: [{ t: 0, text: "中文整理稿第一段。" }] }],
      },
    ],
    [
      "cid-art-en",
      {
        lang: "en",
        sections: [{ slide: 1, t: 0, paragraphs: [{ t: 0, text: "English polished section one." }] }],
      },
    ],
  ]);

  const snapWithDecks: PostSnapshot = {
    ...baseSnap,
    archiveMaterials: [
      {
        id: "arc:deck-paid",
        ref: "did:zu:ada~deck-paid",
        source: "archive",
        kind: "file",
        workKind: "replay",
        title: "Paid to be right",
        excerpt: "",
        cid: "cid-cover-webp",
        mime: "image/webp",
        posterCid: "cid-cover-webp",
        posterMime: "image/webp",
        fileCid: "cid-paid-14p-pdf",
        fileMime: "application/pdf",
        size: 4_200_000,
        authorDid: "did:zu:ada",
        tags: [],
        at: NOW,
        deck: {
          key: "deck-paid",
          pages: 14,
          files: [{ cid: "cid-paid-14p-pdf", type: "application/pdf", size: 4_200_000, name: "Paid to be right.pdf" }],
          articles: [],
        },
      },
      {
        id: "arc:deck-sleep",
        ref: "did:zu:ada~deck-sleep",
        source: "archive",
        kind: "file",
        workKind: "replay",
        title: "Sleep & Focus",
        excerpt: "Sleep summary",
        cid: "cid-sleep-cover",
        mime: "image/webp",
        posterCid: "cid-sleep-cover",
        posterMime: "image/webp",
        fileCid: "cid-sleep-pdf",
        fileMime: "application/pdf",
        size: 8_000_000,
        authorDid: "did:zu:ada",
        tags: [],
        at: NOW + 1000,
        deck: {
          key: "deck-sleep",
          pages: 20,
          files: [{ cid: "cid-sleep-pdf", type: "application/pdf", size: 8_000_000, name: "sleep.pdf" }],
          articles: [
            { lang: "", cid: "cid-art-orig", size: 1200, by: "did:zu:ada", key: "manuscript" },
            { lang: "zh", cid: "cid-art-zh", size: 1100, by: "did:zu:ada", key: "manuscript-zh" },
            { lang: "en", cid: "cid-art-en", size: 1300 },
          ],
        },
      },
    ],
  };

  const payload = buildZuPostCityPayload(snapWithDecks, undefined, "Ada", deckArticles);
  const materials = payload.materials as readonly {
    readonly id: string;
    readonly kind: string;
    readonly docAsset?: { readonly cid: string; readonly mime: string };
  }[];
  const paidMat = materials.find((m) => m.id === "arc:deck-paid");
  expect(paidMat?.kind).toBe("deck");
  expect(paidMat?.docAsset?.cid).toBe("cid-paid-14p-pdf");
  expect(paidMat?.docAsset?.mime).toBe("application/pdf");

  const drafts = payload.drafts as readonly {
    readonly id: string;
    readonly articleLangs?: readonly string[];
    readonly deckArticles?: Readonly<Record<string, readonly { readonly paragraphs: readonly string[] }[]>>;
  }[];
  const paidDraft = drafts.find((d) => d.id === "did:zu:ada~deck-paid");
  expect(paidDraft).toBeUndefined();

  const sleepDraft = drafts.find((d) => d.id === "did:zu:ada~deck-sleep");
  expect(sleepDraft?.articleLangs).toEqual(["original", "zh", "en"]);
  expect(sleepDraft).toMatchObject({ articleRefs: { zh: "did:zu:ada~manuscript-zh" } });
  expect(sleepDraft).not.toHaveProperty("creator");
  expect(sleepDraft?.deckArticles?.zh?.[0]?.paragraphs[0]).toBe("中文整理稿第一段。");
  expect(sleepDraft?.deckArticles?.en?.[0]?.paragraphs[0]).toBe("English polished section one.");
  dev.dispose();
});

test("attachZuPostBridge refreshes PostDraftStore on ZUPOST_REQUEST_CITY_STATE and syncRecaps updates demos-* drafts in place", async () => {
  const origin = "https://zuchiangmai.com";
  const posted: unknown[] = [];
  const target = new EventTarget();
  const fakeWindow = Object.assign(target, {
    location: { origin },
    postMessage(data: unknown) {
      posted.push(data);
    },
  });
  vi.stubGlobal("window", fakeWindow);

  const dev = start(postApp, {
    me: "did:zu:ada",
    city: "did:zu:city",
    residents: ["did:zu:ada"],
    now: NOW,
  });

  try {
    await dev.settle();
    const model = dev.model<PostModel>("post");
    let refreshCalls = 0;

    const detach = attachZuPostBridge(
      () => model.sources.studio.getSnapshot(),
      (fn) => model.sources.studio.subscribe(fn),
      {
        readFile: async () => undefined,
        upsertReceipt: async () => ({ noteKey: "note-1", receiptCount: 1 }),
        loadTapeQuotes: async () => [],
        refreshDrafts: async () => {
          refreshCalls += 1;
          await model.commands.syncRecaps.run({});
        },
      },
    );

    const draftId = `demos-${"a1".repeat(16)}`;
    await dev.ctx.data.write("post/draft", draftId, {
      id: draftId,
      workKind: "article",
      format: "article",
      lang: "en",
      title: "First Draft Title",
      lead: "First lead",
      blocks: [{ id: "blk-1", kind: "paragraph", text: "First body paragraph." }],
      segments: [{ id: "seg-1", text: "First Draft Title\n\nFirst lead", media: [] }],
      targets: [],
      to: [],
      channel: "zuzalu",
      insDark: false,
      insTheme: "paper",
      insCover: true,
      insFrame: "matte",
      xNumbered: false,
      caption: "First lead",
      tag: "",
      pinned: false,
      updatedAt: NOW + 100,
    });

    posted.length = 0;
    const reqEvent = new Event("message");
    Object.assign(reqEvent, {
      source: fakeWindow,
      origin,
      data: {
        channel: "zupost-city-bridge",
        direction: "from-extension",
        type: "ZUPOST_REQUEST_CITY_STATE",
      },
    });
    fakeWindow.dispatchEvent(reqEvent);

    await vi.waitFor(() => expect(refreshCalls).toBe(1));
    await vi.waitFor(() => {
      const last = posted.at(-1) as { readonly payload?: { readonly drafts?: readonly { readonly id: string; readonly title: string }[] } };
      expect(last?.payload?.drafts?.find((d) => d.id === draftId)?.title).toBe("First Draft Title");
    });

    await dev.ctx.data.write("post/draft", draftId, {
      id: draftId,
      workKind: "article",
      format: "article",
      lang: "en",
      title: "Revised In-Place Title",
      lead: "Revised lead",
      blocks: [{ id: "blk-2", kind: "paragraph", text: "Revised body paragraph." }],
      segments: [{ id: "seg-2", text: "Revised In-Place Title\n\nRevised lead", media: [] }],
      targets: [],
      to: [],
      channel: "zuzalu",
      insDark: false,
      insTheme: "paper",
      insCover: true,
      insFrame: "matte",
      xNumbered: false,
      caption: "Revised lead",
      tag: "",
      pinned: false,
      updatedAt: NOW + 101,
    });

    posted.length = 0;
    await model.commands.syncRecaps.run({});

    await vi.waitFor(() => {
      const last = posted.at(-1) as { readonly payload?: { readonly drafts?: readonly { readonly id: string; readonly title: string }[] } };
      const matching = last?.payload?.drafts?.filter((d) => d.id === draftId) ?? [];
      expect(matching).toHaveLength(1);
      expect(matching[0]?.title).toBe("Revised In-Place Title");
    });

    detach();
  } finally {
    dev.dispose();
    vi.unstubAllGlobals();
  }
});
