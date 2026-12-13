import { checkCommandSchemas, checkCommandsOffline, start } from "@pol/app-kit/testing";
import { utf8 } from "@pol/zu";
import { expect, test } from "vitest";
import { podcastCommands } from "../src/commands.ts";
import * as podcastApp from "../src/index.ts";
import type { PodcastDomainSnapshot, PodcastModel } from "../src/model.ts";

const NOW = Date.UTC(2026, 10, 26, 10, 0, 0);

test("podcast commands pass schema and offline dead-host checks and expose read-only domain.podcast", async () => {
  const dev = start(podcastApp, {
    me: "did:zu:ada",
    city: "did:zu:city",
    residents: ["did:zu:ada"],
    now: NOW,
    offline: true,
    hangHost: true,
  });
  const model = dev.model<PodcastModel>("podcast");
  expect(checkCommandSchemas("podcast", model.commands)).toEqual([]);
  expect(await checkCommandsOffline("podcast", model.commands)).toEqual([]);

  const dom = (dev.ctx as unknown as Record<string, unknown>)["domain.podcast"] as
    | { readonly studio: { getSnapshot(): PodcastDomainSnapshot } }
    | undefined;
  expect(dom).toBeDefined();
  expect(dom?.studio.getSnapshot().drafts).toEqual([]);

  dev.dispose();
});

test("podcast.update accepts either pause setting on a new draft and preserves the other setting", async () => {
  const dev = start(podcastApp, { me: "did:zu:owner", city: "did:zu:city", now: NOW, offline: true });
  try {
    const { commands, sources } = dev.model<PodcastModel>("podcast");
    for (const patch of [{ pauseMinMs: 2000 }, { pauseKeepMs: 300 }]) {
      const draft = await commands.create.run({ title: "Pauses" });
      if (!draft.ok) throw new Error("Could not create a draft");
      const id = draft.data.id;
      expect(await commands.update.run({ id, ...patch })).toMatchObject({ ok: true });
      const rule = () => sources.studio.getSnapshot().drafts.find((d) => d.id === id)?.pauseRule;
      expect(rule()).toEqual({ minMs: patch.pauseMinMs ?? 1500, keepMs: patch.pauseKeepMs ?? 600 });
      expect(await commands.update.run({ id, pauseKeepMs: 300 })).toMatchObject({ ok: true });
      expect(rule()).toEqual({ minMs: patch.pauseMinMs ?? 1500, keepMs: 300 });
      expect(await commands.update.run({ id, pauseKeepMs: 450 })).toMatchObject({ ok: false, error: { field: "pauseKeepMs" } });
      expect(await commands.update.run({ id, pauseMinMs: 1200 })).toMatchObject({ ok: false, error: { field: "pauseMinMs" } });
      expect(await commands.update.run({ id, pauseMinMs: 1000, pauseKeepMs: 1000 })).toMatchObject({ ok: false });
    }
  } finally {
    dev.dispose();
  }
});

test("cold-start headless podcast commands handle create, importAudio, edit, transcript exports, feed export, and exact error codes", async () => {
  const dev = start(podcastApp, {
    me: "did:zu:ada",
    city: "did:zu:city",
    residents: ["did:zu:ada"],
    now: NOW,
    offline: true,
    hangHost: true,
  });
  const model = dev.model<PodcastModel>("podcast");

  const missingShow = await model.commands.show.run({ id: "missing-id" });
  expect(missingShow.ok).toBe(false);
  if (!missingShow.ok) {
    expect(missingShow.error.code).toBe("not_found");
    expect(missingShow.error.nextStep).toContain("podcast.list");
  }

  const badCreate = await model.commands.create.run({ title: "Neg", episodeNumber: -1 });
  expect(badCreate.ok).toBe(false);
  if (!badCreate.ok) expect(badCreate.error.code).toBe("invalid");

  const created = await model.commands.create.run({ title: "Episode One", about: "Opening notes", episodeNumber: 1 });
  expect(created.ok).toBe(true);
  if (!created.ok) throw new Error("create failed");

  const imported = await model.commands.importAudio.run({
    id: created.data.code,
    as: "pieces",
    sounds: [
      {
        name: "intro.wav",
        source: "file",
        bytes: utf8("RIFF_AUDIO_BYTES"),
        mime: "audio/wav",
        durationMs: 12_000,
        peaks: [10, 40, 80],
        cues: [{ atMs: 1000, label: "Kickoff" }],
      },
    ],
  });
  expect(imported.ok).toBe(true);

  const chapterAdded = await model.commands.edit.run({
    id: created.data.code,
    op: "chapter",
    atMs: 5000,
    title: "Deep Dive",
  });
  expect(chapterAdded.ok).toBe(true);

  const badLufs = await model.commands.update.run({ id: created.data.code, exportLufs: -12 });
  expect(badLufs.ok).toBe(false);
  if (!badLufs.ok) expect(badLufs.error.code).toBe("invalid");

  const shown = await model.commands.show.run({ id: created.data.code });
  expect(shown.ok).toBe(true);
  if (shown.ok) {
    expect(shown.data.title).toBe("Episode One");
    expect(shown.data.assets).toHaveLength(1);
    expect(shown.data.chapters.length).toBeGreaterThanOrEqual(2);
  }

  const savedShow = await model.commands.saveShow.run({
    title: "Valley Radio",
    about: "Community conversations",
    author: "Ada",
    feedUrl: "https://pod.zuchiangmai.com/feed.xml",
  });
  expect(savedShow.ok).toBe(true);

  const feed = await model.commands.exportFeed.run({ baseUrl: "https://pod.zuchiangmai.com", draftId: created.data.code });
  expect(feed.ok).toBe(true);
  if (feed.ok) {
    expect(feed.data.feedXml).toContain("<title>Valley Radio</title>");
    expect(feed.data.feedXml).toContain("<title>Episode One</title>");
    expect(feed.data.chaptersJson).toContain("Deep Dive");
  }

  const srt = await model.commands.exportSrt.run({ id: created.data.code });
  expect(srt.ok).toBe(true);
  const vtt = await model.commands.exportVtt.run({ id: created.data.code });
  expect(vtt.ok).toBe(true);
  if (vtt.ok) expect(vtt.data.content).toContain("WEBVTT");

  const binned = await model.commands.bin.run({ id: created.data.code });
  expect(binned.ok).toBe(true);
  const removed = await model.commands.remove.run({ id: created.data.code });
  expect(removed.ok).toBe(true);
  expect(model.commands.remove.confirm).toBe(true);

  const afterRemove = await model.commands.show.run({ id: created.data.id });
  expect(afterRemove.ok).toBe(false);
  if (!afterRemove.ok) expect(afterRemove.error.code).toBe("not_found");

  dev.dispose();
});

test("podcast.bookRoom maps unknown spaceId to not_found and invalid screening answers to invalid with retryable false", async () => {
  const HOUR = 3_600_000;
  const dev = start(podcastApp, {
    me: "did:zu:ada",
    city: "did:zu:city",
    residents: ["did:zu:ada", "did:zu:coord"],
    now: NOW,
    offline: true,
    hangHost: true,
  });
  dev.office("coordinator", ["did:zu:coord"]);
  dev.seed("did:zu:coord", {
    type: "space/item",
    key: "sp-pod",
    to: "did:zu:city",
    at: NOW - 4 * HOUR,
    body: {
      name: "101 Podcast Studio",
      kind: "room",
      rule: "direct",
      screenForm: "space-screen:podcast",
      order: 0,
    },
  });

  const model = dev.model<PodcastModel>("podcast");
  await dev.settle();

  const missingSpace = await model.commands.bookRoom.run({
    spaceId: "sp-does-not-exist",
    start: NOW + HOUR,
    end: NOW + 2 * HOUR,
    title: "Session One",
    answers: { topic: "Topic", background: "Guest" },
  });
  expect(missingSpace.ok).toBe(false);
  if (!missingSpace.ok) {
    expect(missingSpace.error.code).toBe("not_found");
    expect(missingSpace.error.field).toBe("spaceId");
    expect(missingSpace.error.retryable).toBe(false);
  }

  const missingAnswer = await model.commands.bookRoom.run({
    spaceId: "sp-pod",
    start: NOW + HOUR,
    end: NOW + 2 * HOUR,
    title: "Session One",
    answers: { topic: "Topic", background: "" },
  });
  expect(missingAnswer.ok).toBe(false);
  if (!missingAnswer.ok) {
    expect(missingAnswer.error.code).toBe("invalid");
    expect(missingAnswer.error.field).toBe("answers");
    expect(missingAnswer.error.retryable).toBe(false);
  }

  const booked = await model.commands.bookRoom.run({
    spaceId: "sp-pod",
    start: NOW + HOUR,
    end: NOW + 2 * HOUR,
    title: "Session One",
    answers: { topic: "Local-first", background: "Host and guest" },
  });
  expect(booked.ok).toBe(true);
  if (booked.ok) {
    expect(booked.data.holdId).toContain("did:zu:ada~");
    expect(booked.data.entryId).toBeTruthy();
  }

  dev.dispose();
});

test("podcast list, show, and loadTapeQuotes paginate cleanly with limit and cursor", async () => {
  const dev = start(podcastApp, {
    me: "did:zu:ada",
    city: "did:zu:city",
    residents: ["did:zu:ada"],
    now: NOW,
    offline: true,
    hangHost: true,
  });
  const model = dev.model<PodcastModel>("podcast");
  const c1 = await model.commands.create.run({ title: "Ep 1" });
  dev.tick(1000);
  const c2 = await model.commands.create.run({ title: "Ep 2" });
  dev.tick(1000);
  const c3 = await model.commands.create.run({ title: "Ep 3" });
  expect(c1.ok && c2.ok && c3.ok).toBe(true);
  if (!c1.ok) throw new Error("create failed");

  await model.commands.importAudio.run({
    id: c1.data.id,
    as: "pieces",
    sounds: [
      {
        name: "intro.wav",
        source: "file",
        bytes: utf8("RIFF_AUDIO_BYTES"),
        mime: "audio/wav",
        durationMs: 12_000,
        peaks: [10, 40, 80],
        cues: [{ atMs: 1000, label: "Intro" }],
      },
    ],
  });
  await model.commands.edit.run({ id: c1.data.id, op: "chapter", atMs: 5000, title: "Part 2" });

  const p1 = await model.commands.list.run({ limit: 2 });
  expect(p1.ok).toBe(true);
  if (p1.ok) {
    expect(p1.data.drafts).toHaveLength(2);
    expect(p1.data.nextCursor).toBeTruthy();
    const p2 = await model.commands.list.run({ limit: 2, cursor: p1.data.nextCursor ?? "" });
    expect(p2.ok).toBe(true);
    if (p2.ok) {
      expect(p2.data.drafts).toHaveLength(1);
      expect(p2.data.nextCursor).toBeUndefined();
    }
  }

  const s1 = await model.commands.show.run({ id: c1.data.id, limit: 1 });
  expect(s1.ok).toBe(true);
  if (s1.ok) {
    expect(s1.data.chapters).toHaveLength(1);
    expect(s1.data.nextCursor).toBe("1");
    const s2 = await model.commands.show.run({ id: c1.data.id, limit: 1, cursor: s1.data.nextCursor ?? "" });
    expect(s2.ok).toBe(true);
    if (s2.ok) {
      expect(s2.data.chapters).toHaveLength(1);
      expect(s2.data.nextCursor).toBeUndefined();
    }
  }
  const snap = model.sources.studio.getSnapshot();
  dev.dispose();

  const stub = podcastCommands({
    readStudio: async () => snap,
    createDraft: async () => "d1",
    setFields: async () => {},
    edit: async () => {},
    undo: async () => {},
    redo: async () => {},
    bin: async () => {},
    unbin: async () => {},
    deleteDraft: async () => {},
    addSounds: async () => {},
    importTapeTake: async () => {},
    createEventDraft: async () => "d1",
    recordExport: async () => {},
    saveShow: async () => {},
    saveSoundKit: async () => {},
    storeAsset: async () => ({ cid: "c", hash: "h", mime: "audio/mp3", size: 1, path: "p" }),
    loadTapeQuotes: async () => [
      { timeMs: 0, timeLabel: "00:00", speaker: "Ada", text: "One", marked: false },
      { timeMs: 1000, timeLabel: "00:01", speaker: "Bob", text: "Two", marked: true },
      { timeMs: 2000, timeLabel: "00:02", speaker: "Ada", text: "Three", marked: false },
    ],
  });
  const q1 = await stub.loadTapeQuotes.run({ itemId: "item-1", limit: 2 });
  expect(q1.ok).toBe(true);
  if (q1.ok) {
    expect(q1.data.quotes.map((q) => q.text)).toEqual(["One", "Two"]);
    expect(q1.data.nextCursor).toBe("2");
    const q2 = await stub.loadTapeQuotes.run({ itemId: "item-1", limit: 2, cursor: q1.data.nextCursor ?? "" });
    expect(q2.ok).toBe(true);
    if (q2.ok) {
      expect(q2.data.quotes.map((q) => q.text)).toEqual(["Three"]);
      expect(q2.data.nextCursor).toBeUndefined();
    }
  }
});
