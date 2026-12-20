import { start } from "@pol/app-kit/testing";
import { afterEach, expect, test, vi } from "vitest";
import { attachZuPostBridge, buildZuPostCityPayload, mapDraftForZuPost, openDraftInZuPost } from "../src/client/zupost-bridge.ts";
import * as postApp from "../src/index.ts";
import type { MaterialItem, PostDraft, PostModel, PostSnapshot } from "../src/model.ts";

const viewerDid = "did:zu:ada";
const cityDid = "did:zu:city";
const event = "did:zu:host~event";
const from = ["did:zu:host~recording", "did:zu:host~slides"];
const origin = "https://example.com";
const now = Date.UTC(2026, 10, 26);
const photo = {
  cid: "photo",
  mime: "image/webp",
  alt: "Audience",
  origin: "pod",
  fromRef: "did:zu:ada~photo",
  size: 200,
  width: 100,
  height: 80,
} satisfies NonNullable<PostDraft["blocks"]>[number]["media"];
const story: PostDraft = {
  id: "recap-09fea-story",
  format: "article",
  event,
  from,
  blocks: [
    { id: "h", kind: "heading", level: 2, text: "Opening", html: "<strong>Opening</strong>" },
    { id: "p", kind: "paragraph", text: "First." },
    {
      id: "i",
      kind: "image",
      media: photo,
      gallery: [photo, { cid: "slide", mime: "image/jpeg" }],
      width: "wide",
      caption: "Hall",
      slide: 3,
    },
    { id: "q", kind: "quote", text: "Again.", cite: "Speaker", timeLabel: "01:02" },
    { id: "d", kind: "divider" },
    { id: "r", kind: "image", media: photo, width: "column" },
  ],
  segments: [],
  targets: [],
  channel: "",
  insDark: false,
  insTheme: "paper",
  insCover: false,
  insFrame: "matte",
  xNumbered: false,
  caption: "",
  tag: "",
  pinned: false,
  updatedAt: now,
};
const manuscript: PostDraft = {
  ...story,
  id: "recap-09fea-manuscript",
  title: "Full talk",
  blocks: [{ id: "t", kind: "paragraph", text: "Full transcript" }],
};
const snap: PostSnapshot = {
  now,
  cityDid,
  me: viewerDid,
  zoneMinutes: 0,
  aiAvailable: true,
  platforms: [],
  slotTimes: [],
  drafts: [story, manuscript],
  posted: [],
  replies: [],
  loadingReplies: false,
};

afterEach(() => vi.unstubAllGlobals());

test("ordinary articles retain ordered figures, repeated placements, metadata and no raw HTML", () => {
  const draft = mapDraftForZuPost({ ...story, id: "other" });
  expect(draft.plainText).toBe("Opening\n\nFirst.\n\nAgain.");
  expect(draft.articleBlocks).toEqual([
    { kind: "heading", level: 2, text: "Opening" },
    { kind: "paragraph", text: "First." },
    { kind: "image", assetCids: ["photo", "slide"], width: "wide", caption: "Hall", slide: 3 },
    { kind: "quote", text: "Again.", cite: "Speaker" },
    { kind: "divider" },
    { kind: "image", assetCids: ["photo"], width: "column" },
  ]);
  expect(draft.assets).toHaveLength(2);
  expect(draft.assets?.[0]).toMatchObject(photo);
  expect(draft).not.toHaveProperty("edition");
});

test("the handoff distinguishes a source transcript from a legacy edited transcript and never labels article drafts as replay", () => {
  const source = { ...manuscript, transcriptSlides: 79 };
  expect(mapDraftForZuPost(source)).toMatchObject({ edition: "manuscript", transcriptSlides: 79, workKind: "recap" });
  expect(mapDraftForZuPost(manuscript)).toMatchObject({ edition: "manuscript", workKind: "transcript" });
  expect(mapDraftForZuPost(manuscript)).not.toHaveProperty("transcriptSlides");
  expect(mapDraftForZuPost({ ...story, transcriptSlides: 79 })).toMatchObject({ workKind: "recap" });
  expect(mapDraftForZuPost({ ...story, transcriptSlides: 79 })).not.toHaveProperty("transcriptSlides");
  const { event: _ev, ...standaloneWithoutEvent } = story;
  expect(mapDraftForZuPost({ ...standaloneWithoutEvent, id: "demos-standalone", transcriptSlides: 12 })).toMatchObject({
    workKind: "article",
  });
});

test("paired articles survive the city feed and opening an edited manuscript directly", () => {
  expect(buildZuPostCityPayload(snap).drafts).toMatchObject([
    { id: story.id, edition: "story", pairedDraftId: manuscript.id },
    { id: manuscript.id, edition: "manuscript", pairedDraftId: story.id },
  ]);
  const postMessage = vi.fn();
  vi.stubGlobal("window", { location: { origin }, postMessage });
  openDraftInZuPost({ ...manuscript, title: "Latest title" }, snap.drafts);
  expect(postMessage.mock.calls[0]?.[0]).toMatchObject({
    type: "ZUPOST_OPEN_STUDIO",
    draftId: manuscript.id,
    draft: { id: manuscript.id, title: "Latest title", pairedDraftId: story.id },
    drafts: [
      { id: manuscript.id, title: "Latest title", pairedDraftId: story.id },
      { id: story.id, pairedDraftId: manuscript.id },
    ],
  });
});

test("an unrelated or unavailable manuscript cannot be paired by event alone", () => {
  for (const altered of [
    { ...manuscript, id: "recap-123-manuscript" },
    { ...manuscript, event: "other" },
    { ...manuscript, from: from.slice(0, 1) },
    { ...manuscript, withdrawn: true },
  ]) {
    const payload = buildZuPostCityPayload({ ...snap, drafts: [story, altered] });
    expect(payload.drafts).toContainEqual(expect.objectContaining({ id: story.id, edition: "story" }));
    expect(payload.drafts).not.toContainEqual(expect.objectContaining({ pairedDraftId: expect.anything() }));
  }
});

function material(key: string, deck: boolean, author = viewerDid): MaterialItem {
  const ref = `${author}~${key}`;
  return {
    id: `arc:${ref}`,
    ref,
    source: "archive",
    kind: deck ? "file" : "text",
    workKind: deck ? "replay" : "text",
    title: key,
    excerpt: "Talk summary.\n\nDetails.",
    eventRef: event,
    tags: [],
    at: now,
    authorDid: author,
    ...(deck
      ? {
          fileCid: "pdf",
          fileMime: "application/pdf",
          deck: {
            key,
            pages: 2,
            files: [{ cid: "pdf", type: "application/pdf", size: 1200 }],
            articles: [{ lang: "", cid: "article", size: 40 }],
          },
        }
      : {}),
  };
}

function archive(...archiveMaterials: MaterialItem[]) {
  const sections = [1, 2].map((slide) => ({ slide, t: slide * 1000, paragraphs: [{ t: 0, text: `Page ${slide}` }] }));
  return buildZuPostCityPayload(
    { ...snap, drafts: [], archiveMaterials },
    undefined,
    undefined,
    new Map([["article", { lang: "", sections }]]),
  );
}

test("document files are never slide images and absent slides do not shift the page index", () => {
  const deck = material("slides", true);
  const doc = archive(deck);
  expect(doc.materials).toMatchObject([{ docAsset: { cid: "pdf", mime: "application/pdf" } }]);
  expect(doc.materials).not.toHaveProperty("0.asset");
  expect(doc.drafts).toMatchObject([{ origin: "archive-deck", mediaCount: 0, deckSections: [{ text: "Page 1" }, { text: "Page 2" }] }]);
  expect(doc.drafts).not.toHaveProperty("0.deckSections.0.imageCid");
  expect(doc.drafts).not.toHaveProperty("0.assetCids");
  if (!deck.deck) throw new Error("Expected deck");
  const { fileMime: _mime, ...withoutType } = deck;
  const sparse = archive(withoutType);
  expect(sparse.materials).not.toHaveProperty("0.asset");
  expect(sparse.materials).not.toHaveProperty("0.thumbCid");
  const images = archive({
    ...deck,
    fileCid: "slide2",
    fileMime: "image/jpeg",
    deck: {
      ...deck.deck,
      files: [
        { cid: "", type: "image/jpeg", size: 0 },
        { cid: "slide2", type: "image/jpeg", size: 60 },
      ],
    },
  });
  expect(images.materials).not.toHaveProperty("0.docAsset");
  expect(images.drafts).not.toHaveProperty("0.deckSections.0.imageCid");
  expect(images.drafts).toHaveProperty("0.deckSections.1.imageCid", "slide2");
  expect(images.drafts).toHaveProperty("0.assetCids", ["slide2"]);
});

test("each speaker window pairs with its own manuscript, independent of order", () => {
  const a = material("venue-deck-1", true),
    b = material("venue-deck-2", true);
  const x = material("venue-note-1", false),
    y = material("venue-note-2", false);
  expect(archive(b, x, a, y).drafts).toMatchObject([
    { id: b.ref, pairedDraftId: y.ref },
    { id: x.ref, pairedDraftId: a.ref },
    { id: a.ref, pairedDraftId: x.ref },
    { id: y.ref, pairedDraftId: b.ref },
  ]);
  for (const peer of [y, { ...x, eventRef: "elsewhere" }, material("venue-note-1", false, cityDid), { ...x, authorDid: cityDid }]) {
    expect(archive(a, peer).drafts).not.toContainEqual(expect.objectContaining({ pairedDraftId: expect.anything() }));
  }
});

test("legacy pairing requires exactly one deck and one article", () => {
  const d = material("slides", true),
    n = material("notes", false);
  expect(archive(d, n).drafts).toMatchObject([{ pairedDraftId: n.ref }, { pairedDraftId: d.ref }]);
  expect(archive(d, n, material("extra", false)).drafts).not.toContainEqual(expect.objectContaining({ pairedDraftId: expect.anything() }));
});

test("photos remain in the archive picker when the speaker is ambiguous", () => {
  const image: MaterialItem = { ...material("photo", false), kind: "image", workKind: "photo", cid: "image", mime: "image/jpeg" };
  const a = { ...material("venue-note-1", false), cid: "cover", mime: "image/jpeg" };
  const b = material("venue-note-2", false);
  expect(archive(a, image).drafts).toMatchObject([{ assetCids: ["cover", "image"] }]);
  const grouped = archive(a, b, image);
  expect(grouped.drafts).toMatchObject([{ assetCids: ["cover"] }, { mediaCount: 0 }]);
  expect(grouped.materials).toContainEqual(expect.objectContaining({ id: image.id }));
});

test("the extension can read a source SVG with its original bytes, type and filename", async () => {
  const postMessage = vi.fn();
  const target = Object.assign(new EventTarget(), { location: { origin, host: "example.com" }, postMessage });
  vi.stubGlobal("window", target);
  const mime = "image/svg+xml";
  const svg = "<svg></svg>";
  const draft: PostDraft = { ...story, blocks: [{ kind: "image", id: "slide", media: { cid: "figure", mime } }] };
  const detach = attachZuPostBridge(
    () => ({ ...snap, drafts: [draft] }),
    () => () => {},
    {
      readFile: async () => new TextEncoder().encode(svg),
      loadTapeQuotes: async () => [],
      upsertReceipt: async () => ({ noteKey: "unused", receiptCount: 0 }),
    },
  );
  try {
    expect(postMessage.mock.calls[0]?.[0].payload.drafts[0].assets[0]).toMatchObject({
      cid: "figure",
      mime,
      name: "media.svg",
      source: { url: "/.well-known/rasl/figure" },
    });
    target.dispatchEvent(
      Object.assign(new Event("message"), {
        origin,
        source: target,
        data: { channel: "zupost-city-bridge", direction: "from-extension", type: "ZUPOST_READ_BLOB", reqId: "svg", cid: "figure", mime },
      }),
    );
    await Promise.resolve();
    expect(postMessage.mock.lastCall?.[0]).toMatchObject({ ok: true, data: { mime, bytesBase64: btoa(svg) } });
  } finally {
    detach();
  }
});

const receipt = {
  cityDid,
  viewerDid,
  event,
  from,
  noteKey: "zupost-stable",
  draftId: story.id,
  platform: "substack",
  url: "https://example.com/p/report",
  title: "Event report",
  text: "Report excerpt",
  archiveDraft: false,
};

test("receipt RPC checks the viewer, city and draft event before sending an update", async () => {
  const postMessage = vi.fn();
  const target = Object.assign(new EventTarget(), { location: { origin, host: "example.com" }, postMessage });
  vi.stubGlobal("window", target);
  let current = snap;
  const upsertReceipt = vi.fn(async () => ({ noteKey: receipt.noteKey, receiptCount: 1 }));
  const detach = attachZuPostBridge(
    () => current,
    () => () => {},
    {
      upsertReceipt,
      readFile: async () => undefined,
      loadTapeQuotes: async () => [],
    },
  );
  const send = (payload: unknown) =>
    target.dispatchEvent(
      Object.assign(new Event("message"), {
        origin,
        source: target,
        data: { channel: "zupost-city-bridge", direction: "from-extension", type: "ZUPOST_UPSERT_RECEIPT", reqId: "req", payload },
      }),
    );
  try {
    expect(postMessage.mock.calls[0]?.[0]).toMatchObject({ payload: { session: { cityDid, viewerDid } } });
    for (const mismatch of [
      { cityHost: "other.example.com" },
      { viewerDid: "did:zu:other" },
      { cityDid: "did:zu:elsewhere" },
      { event: "other" },
      { cityDid: null },
      { creator: [{ did: "did:seat:invalid" }] },
    ]) {
      send({ ...receipt, ...mismatch });
      expect(postMessage.mock.lastCall?.[0]).toMatchObject({ type: "ZUPOST_RPC_RESULT", ok: false });
    }
    current = { ...snap, cityDid: "" };
    send(receipt);
    current = { ...snap, me: null };
    send(receipt);
    expect(upsertReceipt).not.toHaveBeenCalled();
    current = { ...snap, drafts: [] };
    send({ ...receipt, cityHost: "example.com" });
    expect(upsertReceipt).toHaveBeenCalledWith(receipt);
    await Promise.resolve();
    expect(postMessage.mock.lastCall?.[0]).toMatchObject({ ok: true, data: { noteKey: receipt.noteKey, receiptCount: 1 } });
    send({ platform: "x", url: "https://example.com/p/legacy" });
    expect(upsertReceipt).toHaveBeenCalledTimes(2);
    const credits = { creator: [{ name: "Studio" }], creditText: "Published by the team." };
    send({ ...receipt, from: undefined, fromRefs: receipt.from, ...credits });
    expect(upsertReceipt).toHaveBeenCalledWith({ ...receipt, ...credits });
  } finally {
    detach();
  }
});

test("receipt writes check the actual identity, remain idempotent without a draft, and refuse another event", async () => {
  const dev = start(postApp, { me: viewerDid, city: cityDid, residents: [viewerDid], now });
  try {
    const model = dev.model<PostModel>("post");
    const save = model.commands.upsertReceipt.run;
    expect(buildZuPostCityPayload(model.sources.studio.getSnapshot()).session).toMatchObject({ cityDid, viewerDid });
    for (const mismatch of [{ viewerDid: "did:zu:other" }, { cityDid: "did:zu:elsewhere" }]) {
      expect((await save({ ...receipt, ...mismatch })).ok).toBe(false);
    }
    expect(dev.records("post/note")).toHaveLength(0);
    const first = await save(receipt);
    expect(first).toMatchObject({ ok: true, data: { noteKey: receipt.noteKey, receiptCount: 1 } });
    const stored = model.sources.studio.getSnapshot().posted[0];
    expect(stored).toMatchObject({ event, from, segments: [receipt.text] });
    expect(await save(receipt)).toEqual(first);
    expect((await save({ ...receipt, event: "did:zu:host~other" })).ok).toBe(false);
    expect(model.sources.studio.getSnapshot().posted).toEqual([stored]);
  } finally {
    dev.dispose();
  }
});

test("two concurrent platforms append to the same note without losing a receipt", async () => {
  const dev = start(postApp, { me: viewerDid, city: cityDid, residents: [viewerDid], now });
  try {
    const model = dev.model<PostModel>("post");
    const save = model.commands.upsertReceipt.run;
    const other = { ...receipt, platform: "linkedin", url: "https://example.com/p/other" };
    const saved = await Promise.all([save(receipt), save(other)]);
    expect(saved.every((s) => s.ok)).toBe(true);
    expect(model.sources.studio.getSnapshot().posted).toMatchObject([
      {
        key: receipt.noteKey,
        receipts: expect.arrayContaining([expect.objectContaining({ url: receipt.url }), expect.objectContaining({ url: other.url })]),
      },
    ]);
  } finally {
    dev.dispose();
  }
});

test("an extension must recheck the current personal draft after the editor opens", () => {
  const postMessage = vi.fn();
  const target = Object.assign(new EventTarget(), { location: { origin, host: "example.com" }, postMessage });
  vi.stubGlobal("window", target);
  const draft = { ...story, id: "recap-" + "a".repeat(32) + "-en", lang: "en" };
  const grant = { id: draft.id, bot: "writer", source: "rule", revision: "123", received: now };
  let current: PostSnapshot = { ...snap, drafts: [draft], readyForFill: [grant] };
  const detach = attachZuPostBridge(
    () => current,
    () => () => {},
    {
      readFile: async () => undefined,
      loadTapeQuotes: async () => [],
      upsertReceipt: async () => ({ noteKey: "unused", receiptCount: 0 }),
    },
  );
  const check = (patch: object = {}) => {
    target.dispatchEvent(
      Object.assign(new Event("message"), {
        origin,
        source: target,
        data: {
          channel: "zupost-city-bridge",
          direction: "from-extension",
          type: "ZUPOST_CHECK_DRAFT",
          reqId: "check",
          viewerDid,
          cityDid,
          draftId: draft.id,
          revision: "123",
          ...patch,
        },
      }),
    );
    return postMessage.mock.lastCall?.[0];
  };
  try {
    expect(check()).toMatchObject({
      ok: true,
      data: { owner: "me", entityId: "me:" + viewerDid, autoFill: { bot: "writer", revision: "123" } },
    });
    for (const patch of [{ revision: "old" }, { cityDid: "other" }, { viewerDid: "other" }, { draftId: "unknown" }])
      expect(check(patch)).toMatchObject({ ok: false });
    const initial = current;
    for (const change of [
      { drafts: [{ ...draft, withdrawn: true }] },
      { drafts: [{ ...draft, submitted: true }] },
      { drafts: [{ ...draft, scheduledAt: now }] },
      { readyForFill: [] },
      { revisions: [{ job: "job", base: "123", proposed: draft }] },
    ]) {
      current = { ...initial, ...change };
      expect(check()).toMatchObject({ ok: false });
      expect(check()).not.toHaveProperty("data");
    }
  } finally {
    detach();
  }
});

test("Recap transfer carries its short subtitle separately from an unabridged lead", () => {
  const lead = "Long lead. ".repeat(90).trim();
  const creator = [{ name: "Speaker One", roleName: "Speaker" }];
  const input = { ...story, title: "Speaker One on Two clocks", subtitle: "Finding the drift", lead, creator };
  expect(mapDraftForZuPost(input)).toMatchObject({ title: input.title, subtitle: input.subtitle, lead, creator });
  expect(mapDraftForZuPost({ ...input, workKind: "article" }).title).toBe(input.title);
});

test("an account pins one revision of the same work, even after edits to another language", async () => {
  const calls: string[] = [];
  const targets = [
    { platform: "x", owner: "me", account: "notes" },
    { platform: "x", owner: "me", account: "news" },
  ] as const;
  const dev = start(postApp, {
    me: viewerDid,
    city: cityDid,
    residents: [viewerDid],
    roles: ["coordinator"],
    now,
    services: {
      x: async (call: string) => {
        if (call !== "state" && call !== "queue") calls.push(call);
        return {
          on: true,
          broken: false,
          authKind: "oauth",
          queued: 0,
          accounts: targets.map(({ owner, account }) => ({ owner, id: account, name: account, handle: account, broken: false })),
        };
      },
    },
  });
  try {
    const deck = `${viewerDid}~bilingual`;
    dev.seed(viewerDid, {
      type: "arc/deck",
      key: "bilingual",
      to: cityDid,
      at: now - 10,
      body: { title: "Two versions", pages: 1, files: [{ cid: "slides", type: "application/pdf", size: 400 }] },
    });
    for (const lang of ["en", "zh-Hans"]) {
      const cid = `book-${lang}`;
      const bytes = new TextEncoder().encode(
        JSON.stringify({
          title: `Saved ${lang}`,
          lang,
          ...(lang === "zh-Hans" ? { lead: "本版导语" } : {}),
          sections: [{ slide: 1, t: 0, paragraphs: [{ t: 0, text: `Body ${lang}` }] }],
        }),
      );
      dev.files.set(cid, { bytes, type: "application/json", state: "sent" });
      dev.seed(viewerDid, {
        type: "arc/article",
        key: cid,
        to: cityDid,
        at: now - 5,
        body: { deck, lang, file: cid, size: bytes.byteLength, ...(lang === "zh-Hans" ? { about: "共享的中文摘要" } : {}) },
      });
    }
    await dev.settle();
    const model = dev.model<PostModel>("post");
    const cmds = model.commands;
    await cmds.refreshConnections.run({});
    const importEdition = async (preferredLang: string) => {
      const result = await cmds.createFromDeck.run({ itemId: `arc:deck:${deck}`, format: "article", preferredLang, targets });
      if (!result.ok) throw new Error(result.error.messageKey);
      const show = await cmds.show.run({ id: result.data.id });
      if (!show.ok) throw new Error(show.error.messageKey);
      return show.data;
    };
    expect(await cmds.accounts.run({ platform: "x" })).toMatchObject({
      ok: true,
      data: { platforms: [{ accounts: targets.map(() => ({ entityIds: [`me:${viewerDid}`] })) }] },
    });
    const base = await importEdition("zh-Hans");
    const peer = await importEdition("en");
    expect(base.lead).toBe("本版导语");
    expect(peer.lead).toBe("");
    expect(peer.editionIds).toEqual([peer.id, base.id]);
    expect(peer.editionSource).toBe(`deck:${deck}`);
    const request = {
      id: base.id,
      updatedAt: base.updatedAt,
      targetEditions: [
        { ...targets[0], handle: "notes", draftId: peer.id, lang: "en", updatedAt: peer.updatedAt },
        { ...targets[1], handle: "news", draftId: base.id, lang: "zh-Hans", updatedAt: base.updatedAt },
      ],
    };
    const result = await cmds.prepareEditions.run(request);
    if (!result.ok) throw new Error(result.error.messageKey);
    expect(result.data.targetEditions).toEqual(request.targetEditions);
    const one = { ...request, entityId: "me:" + viewerDid, targetEditions: [request.targetEditions[0]!] };
    const before = model.sources.studio.getSnapshot().drafts;
    const reviewed = await cmds.prepareEditions.run(one);
    expect(reviewed).toMatchObject({
      ok: true,
      data: { targetEditions: one.targetEditions, drafts: [{ id: base.id, targets: [targets[0]] }, { id: peer.id }] },
    });
    expect(await cmds.prepareEditions.run({ ...one, targetEditions: [{ ...one.targetEditions[0]!, account: "unbound" }] })).toMatchObject({
      ok: false,
    });
    expect(model.sources.studio.getSnapshot().drafts).toEqual(before);
    const page = await cmds.prepareEditions.run({ ...request, limit: 1 });
    if (!page.ok) throw new Error(page.error.messageKey);
    expect(page.data).toMatchObject({
      editionIds: [base.id],
      drafts: [{ id: base.id }],
      targetEditions: [request.targetEditions[1]],
      nextCursor: base.id,
    });
    const last = await cmds.prepareEditions.run({ ...request, limit: 1, cursor: page.data.nextCursor ?? "" });
    if (!last.ok) throw new Error(last.error.messageKey);
    expect(last.data).toMatchObject({ editionIds: [peer.id], drafts: [{ id: peer.id }], targetEditions: [request.targetEditions[0]] });
    expect(last.data).not.toHaveProperty("nextCursor");
    const together = request.targetEditions.map((row) => ({ ...row, draftId: base.id, lang: "zh-Hans", updatedAt: base.updatedAt }));
    expect(await cmds.prepareEditions.run({ ...request, limit: 1, targetEditions: together })).toMatchObject({
      ok: true,
      data: { targetEditions: together },
    });
    expect(result.data).toMatchObject({ owner: "me", entityId: `me:${viewerDid}` });
    const mapped = buildZuPostCityPayload(model.sources.studio.getSnapshot()).drafts.find((d) => d.id === base.id);
    expect(mapped).toMatchObject({ owner: "me", entityId: `me:${viewerDid}`, targets });
    expect(await cmds.prepareEditions.run({ ...request, entityId: "city:main" })).toMatchObject({ ok: false });
    const postMessage = vi.fn();
    vi.stubGlobal("window", { location: { origin }, postMessage });
    expect(openDraftInZuPost(base, result.data.drafts, result.data.targetEditions, result.data)).toBe(false);
    expect(postMessage).not.toHaveBeenCalled();
    vi.stubGlobal("document", { documentElement: { dataset: { zupostEditions: "1" } } });
    expect(openDraftInZuPost(base, result.data.drafts, result.data.targetEditions, result.data)).toBe(true);
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "ZUPOST_OPEN_STUDIO",
        draft: expect.objectContaining({
          id: base.id,
          entityId: `me:${viewerDid}`,
          owner: "me",
          targets,
          editionIds: [base.id, peer.id],
          targetEditions: request.targetEditions,
        }),
        drafts: [
          expect.objectContaining({ id: base.id, lang: "zh-Hans", lead: "本版导语" }),
          expect.objectContaining({ id: peer.id, lang: "en", lead: "", entityId: `me:${viewerDid}`, owner: "me" }),
        ],
      }),
      origin,
    );
    vi.unstubAllGlobals();
    const [first] = request.targetEditions;
    if (!first) throw new Error("Missing choice");
    for (const targetEditions of [
      [first, first],
      [{ ...first, owner: "city" as const }],
      [{ ...first, handle: "changed" }],
      [{ ...first, holder: "other" }],
      [{ ...first, lang: "fr" }],
      [{ ...first, draftId: "another" }],
      [{ ...first, updatedAt: 0 }],
    ])
      expect(await cmds.prepareEditions.run({ ...request, targetEditions })).toMatchObject({ ok: false, error: { code: "invalid" } });
    expect(await cmds.update.run({ id: peer.id, title: "Revised" })).toMatchObject({ ok: true });
    expect(await cmds.prepareEditions.run(request)).toMatchObject({ ok: false, error: { code: "invalid" } });
    expect(await cmds.prepareEditions.run({ ...request, limit: 1 })).toMatchObject({ ok: false, error: { code: "invalid" } });
    expect(result.data.drafts.find((d) => d.id === peer.id)?.title).toBe(peer.title);
    expect(calls).toEqual([]);
  } finally {
    dev.dispose();
  }
});

test("language and event do not turn an independent article into a Recap or connect unrelated editions", () => {
  const local = { ...story, id: "article-en", lang: "en", editionSource: from[0] ?? "", workKind: "article" as const };
  const peers = [
    { ...local, id: "article-fr", lang: "fr" },
    { ...local, id: "other", lang: "fr", editionSource: from[1] ?? "" },
    { ...local, id: "recap-09fea-en", lang: "en", workKind: "recap" as const },
    { ...local, id: "another", lang: "it", withdrawn: true },
  ];
  const mapped = mapDraftForZuPost(local, new Map(peers.map((d) => [d.id, d])));
  expect(mapped).toMatchObject({ workKind: "article", lang: "en", editionIds: [local.id, "article-fr"] });
  expect(mapped).not.toHaveProperty("pairedDraftId");
  expect(mapDraftForZuPost({ ...story, id: "independent", lang: "en" }).workKind).toBe("article");
});

test("language previews reuse article reads and batch the completed versions without extra writes", async () => {
  const postMessage = vi.fn();
  vi.stubGlobal("window", Object.assign(new EventTarget(), { location: { origin }, postMessage }));
  const source: MaterialItem = {
    ...material("round", false),
    workKind: "recap",
    article: {
      workKey: "round",
      kind: "recap",
      pages: 0,
      articles: ["en", "zh"].map((lang) => ({ lang, cid: lang, size: 40 })),
    },
  };
  const readFile = vi.fn(async (lang: string) =>
    new TextEncoder().encode(
      JSON.stringify({
        lang,
        title: lang + " title",
        lead: lang + " lead",
        sections: [{ paragraphs: [{ text: "First" }] }],
      }),
    ),
  );
  const previews = vi.fn();
  let current: PostSnapshot = { ...snap, drafts: [], archiveMaterials: [source] };
  let refresh = () => {};
  const detach = attachZuPostBridge(
    () => current,
    (fn) => {
      refresh = fn;
      return () => {};
    },
    { readFile, loadTapeQuotes: async () => [], upsertReceipt: async () => ({ noteKey: "unused", receiptCount: 0 }) },
    { onArticlePreviews: previews },
  );
  try {
    await vi.waitFor(() => expect(postMessage).toHaveBeenCalledTimes(2));
    expect(readFile).toHaveBeenCalledTimes(2);
    expect(previews).toHaveBeenCalledTimes(1);
    expect(previews.mock.calls[0]?.[0]).toEqual(
      new Map(["en", "zh"].map((lang) => [lang, { lang, title: lang + " title", lead: lang + " lead" }])),
    );
    current = { ...snap, archiveMaterials: [] };
    refresh();
    expect(previews).toHaveBeenLastCalledWith(new Map());
    current = { ...snap, archiveMaterials: [source] };
    refresh();
    expect(previews.mock.calls.at(-1)?.[0].size).toBe(2);
    expect(readFile).toHaveBeenCalledTimes(2);
    current = { ...current, me: null };
    refresh();
    expect(previews).toHaveBeenLastCalledWith(new Map());
  } finally {
    detach();
  }
});
