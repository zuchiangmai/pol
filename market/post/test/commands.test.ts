import { checkCommandSchemas, checkCommandsOffline, start } from "@pol/app-kit/testing";
import { utf8 } from "@pol/zu";
import { expect, test } from "vitest";
import { postCommands } from "../src/commands.ts";
import * as postApp from "../src/index.ts";
import type { PostModel } from "../src/model.ts";

const NOW = Date.UTC(2026, 10, 26, 14, 0, 0);

test("post commands pass schema and offline dead-host checks on cold start", async () => {
  const dev = start(postApp, {
    me: "did:zu:ada",
    city: "did:zu:city",
    residents: ["did:zu:ada"],
    now: NOW,
    offline: true,
    hangHost: true,
  });
  const model = dev.model<PostModel>("post");

  expect(checkCommandSchemas("post", model.commands)).toEqual([]);
  expect(await checkCommandsOffline("post", model.commands)).toEqual([]);

  const listed = await model.commands.list.run({});
  expect(listed.ok).toBe(true);
  if (listed.ok) {
    expect(listed.data.drafts.length).toBeGreaterThanOrEqual(1);
    expect(listed.data.slotTimes).toEqual(["12:00", "17:00"]);
  }

  const accs = await model.commands.accounts.run({});
  expect(accs.ok).toBe(true);
  if (accs.ok) {
    expect(accs.data.platforms.length).toBe(6);
  }

  dev.dispose();
});

test("cold-start headless post commands handle create, update, uploadMedia, schedule, publish, receipt signing, and exact error codes", async () => {
  const publishedCalls: unknown[] = [];
  const scheduledCalls: unknown[] = [];
  const dev = start(postApp, {
    me: "did:zu:ada",
    city: "did:zu:city",
    residents: ["did:zu:ada"],
    now: NOW,
    services: {
      bsky: async (call, input) => {
        if (call === "state") {
          return {
            on: true,
            broken: false,
            authKind: "password",
            queued: 0,
            accounts: [{ id: "did:plc:ada", handle: "ada.bsky.social", name: "Ada", owner: "me", broken: false }],
          };
        }
        if (call === "queue") return { jobs: [] };
        if (call === "upload") return { ok: true };
        if (call === "schedule") {
          scheduledCalls.push(input);
          return { ok: true };
        }
        if (call === "unschedule") return { ok: true };
        if (call === "publish") {
          publishedCalls.push(input);
          return { items: [{ id: "bsky-post-1", url: "https://bsky.app/profile/ada/post/1" }] };
        }
        return {};
      },
    },
  });
  const model = dev.model<PostModel>("post");
  await model.commands.refreshConnections.run({});

  const missing = await model.commands.show.run({ id: "missing-draft" });
  expect(missing.ok).toBe(false);
  if (!missing.ok) {
    expect(missing.error.code).toBe("not_found");
    expect(missing.error.nextStep).toContain("post.list");
  }

  const badSlots = await model.commands.setSlotTimes.run({ times: ["not-a-time"] });
  expect(badSlots.ok).toBe(false);
  if (!badSlots.ok) expect(badSlots.error.code).toBe("invalid");

  const forbiddenDelegated = await model.commands.disconnect.run({ platform: "bsky", owner: "delegated", id: "did:plc:ada" });
  expect(forbiddenDelegated.ok).toBe(false);
  if (!forbiddenDelegated.ok) expect(forbiddenDelegated.error.code).toBe("forbidden");

  const media = await model.commands.uploadMedia.run({
    bytes: utf8("PNG_BYTES"),
    mime: "image/png",
    alt: "Community banner",
  });
  expect(media.ok).toBe(true);
  if (!media.ok) throw new Error("uploadMedia failed");

  const created = await model.commands.create.run({
    text: "Hello from Zuzalu CLI",
    event: "did:zu:ada~forum",
    creator: [{ name: "Studio" }],
    creditText: "Uploaded by the team.",
    from: ["did:zu:ada~transcript"],
    targets: [{ platform: "bsky", owner: "me", account: "did:plc:ada" }],
  });
  expect(created.ok).toBe(true);
  if (!created.ok) throw new Error("create failed");

  const updated = await model.commands.update.run({
    id: created.data.code,
    segments: [{ id: "seg-1", text: "Hello from Zuzalu CLI", media: [media.data] }],
    tag: "Updates",
  });
  expect(updated.ok).toBe(true);

  const badSchedule = await model.commands.schedule.run({ id: created.data.code, runAt: NOW - 1000 });
  expect(badSchedule.ok).toBe(false);
  if (!badSchedule.ok) expect(badSchedule.error.code).toBe("invalid");

  const scheduled = await model.commands.schedule.run({ id: created.data.code, runAt: NOW + 3_600_000 });
  expect(scheduled.ok).toBe(true);
  expect(scheduledCalls).toHaveLength(1);

  const unscheduled = await model.commands.unschedule.run({ id: created.data.code });
  expect(unscheduled.ok).toBe(true);

  const published = await model.commands.publish.run({ id: created.data.code });
  expect(published.ok).toBe(true);
  if (published.ok) {
    expect(published.data.sentCount).toBe(1);
    expect(published.data.errors).toEqual([]);
  }
  expect(publishedCalls).toHaveLength(1);
  expect(dev.records("post/note")).toHaveLength(1);
  expect(dev.records("post/note")[0]?.body).toMatchObject({
    event: "did:zu:ada~forum",
    creator: [{ name: "Studio" }],
    creditText: "Uploaded by the team.",
    from: ["did:zu:ada~transcript"],
  });

  const afterPublish = await model.commands.list.run({});
  expect(afterPublish.ok).toBe(true);
  if (afterPublish.ok) {
    expect(afterPublish.data.posted).toHaveLength(1);
    const note = afterPublish.data.posted[0];
    if (!note) throw new Error("expected posted note");
    const taken = await model.commands.takeDown.run({ id: note.code });
    expect(taken.ok).toBe(true);
  }
  expect(model.commands.remove.confirm).toBe(true);
  expect(model.commands.takeDown.confirm).toBe(true);

  dev.dispose();
});

test("local post search filters before pagination and finds text beyond the first draft preview", async () => {
  const dev = start(postApp, {
    me: "did:zu:writer",
    city: "did:zu:city",
    residents: ["did:zu:writer"],
    now: NOW,
    offline: true,
    hangHost: true,
  });
  try {
    const { commands } = dev.model<PostModel>("post");
    const long = await commands.create.run({ text: "A".repeat(640) + " Dinner 晚餐" });
    expect(long.ok).toBe(true);
    dev.tick(1000);
    await commands.create.run({ text: "An unrelated note" });
    const result = await commands.list.run({ query: " dinner 晚餐 ", limit: 1 });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.data.me).toBe("did:zu:writer");
      expect(result.data.drafts.map((d) => d.text)).toEqual([expect.stringContaining("Dinner 晚餐")]);
      expect(result.data.nextCursor).toBeUndefined();
    }
  } finally {
    dev.dispose();
  }
});

test("post read commands support cursor pagination across list, show, accounts, quotes, and deck chapters", async () => {
  const dev = start(postApp, {
    me: "did:zu:ada",
    city: "did:zu:city",
    residents: ["did:zu:ada"],
    now: NOW,
    offline: true,
    hangHost: true,
  });
  const model = dev.model<PostModel>("post");
  dev.tick(1000);
  const d1 = await model.commands.create.run({ segments: ["Seg A", "Seg B", "Seg C"] });
  dev.tick(1000);
  const d2 = await model.commands.create.run({ text: "Second draft" });
  dev.tick(1000);
  const d3 = await model.commands.create.run({ text: "Third draft" });
  expect(d1.ok && d2.ok && d3.ok).toBe(true);
  if (!d1.ok) throw new Error("create failed");

  const list1 = await model.commands.list.run({ limit: 1 });
  expect(list1.ok).toBe(true);
  if (list1.ok) {
    expect(list1.data.drafts).toHaveLength(1);
    expect(list1.data.nextCursor).toBe("1");
    const list2 = await model.commands.list.run({ limit: 10, cursor: list1.data.nextCursor ?? "" });
    expect(list2.ok).toBe(true);
    if (list2.ok) {
      expect(list2.data.drafts.length).toBeGreaterThanOrEqual(1);
      expect(list2.data.nextCursor).toBeUndefined();
    }
  }

  const show1 = await model.commands.show.run({ id: d1.data.id, limit: 2 });
  expect(show1.ok).toBe(true);
  if (show1.ok) {
    expect(show1.data.segments).toHaveLength(2);
    expect(show1.data.nextCursor).toBe("2");
    const show2 = await model.commands.show.run({ id: d1.data.id, limit: 2, cursor: show1.data.nextCursor ?? "" });
    expect(show2.ok).toBe(true);
    if (show2.ok) {
      expect(show2.data.segments).toHaveLength(1);
      expect(show2.data.nextCursor).toBeUndefined();
    }
  }

  const acc1 = await model.commands.accounts.run({ limit: 4 });
  expect(acc1.ok).toBe(true);
  if (acc1.ok) {
    expect(acc1.data.platforms).toHaveLength(4);
    expect(acc1.data.nextCursor).toBeTruthy();
    const acc2 = await model.commands.accounts.run({ limit: 4, cursor: acc1.data.nextCursor ?? "" });
    expect(acc2.ok).toBe(true);
    if (acc2.ok) {
      expect(acc2.data.platforms).toHaveLength(2);
      expect(acc2.data.nextCursor).toBeUndefined();
    }
  }
  const snap = model.sources.studio.getSnapshot();
  dev.dispose();

  const stub = postCommands({
    readStudio: async () => snap,
    createDraft: async () => "d1",
    saveDraft: async () => {},
    duplicateDraft: async () => "d2",
    deleteDraft: async () => {},
    togglePinDraft: async () => {},
    setSlotTimes: async () => {},
    uploadMedia: async () => ({ cid: "c", mime: "image/png" }),
    publishDraft: async () => ({ sentCount: 0, errors: [], results: [] }),
    scheduleDraft: async () => ({ sentCount: 0, errors: [] }),
    unscheduleDraft: async () => {},
    takeDownNote: async () => {},
    setCredits: async () => {},
    refreshConnections: async () => {},
    syncRecaps: async () => ({}),
    startPlatformAuth: async () => ({ kind: "none" }),
    connectPlatform: async () => {},
    disconnectPlatform: async () => {},
    setAccountGrant: async () => {},
    revokeAccountGrant: async () => {},
    refreshReplies: async () => {},
    sendReply: async () => {},
    markRepliesSeen: async () => {},
    polishSegment: async (t) => t,
    loadTapeQuotes: async () => [
      { timeMs: 0, timeLabel: "00:00", speaker: "Ada", text: "First", marked: false },
      { timeMs: 1000, timeLabel: "00:01", speaker: "Bob", text: "Second", marked: true },
    ],
    updateMaterialPrefs: async () => {},
    createDraftFromRefs: async () => "d3",
    createEventDraft: async () => "d4",
    splitTextToSegments: async () => [],
    loadDeckChapters: async () => [
      { index: 0, slide: 1, timeMs: 0, timeLabel: "00:00", heading: "Ch1", paragraphs: ["P1"] },
      { index: 1, slide: 2, timeMs: 5000, timeLabel: "00:05", heading: "Ch2", paragraphs: ["P2"] },
    ],
  });

  const q1 = await stub.loadTapeQuotes.run({ itemId: "arc-1", limit: 1 });
  expect(q1.ok).toBe(true);
  if (q1.ok) {
    expect(q1.data.quotes).toHaveLength(1);
    expect(q1.data.nextCursor).toBe("1");
    const q2 = await stub.loadTapeQuotes.run({ itemId: "arc-1", limit: 1, cursor: q1.data.nextCursor ?? "" });
    expect(q2.ok).toBe(true);
    if (q2.ok) {
      expect(q2.data.quotes).toHaveLength(1);
      expect(q2.data.nextCursor).toBeUndefined();
    }
  }

  const ch1 = await stub.loadDeckChapters.run({ itemId: "deck-1", limit: 1 });
  expect(ch1.ok).toBe(true);
  if (ch1.ok) {
    expect(ch1.data.chapters).toHaveLength(1);
    expect(ch1.data.nextCursor).toBe("1");
    const ch2 = await stub.loadDeckChapters.run({ itemId: "deck-1", limit: 1, cursor: ch1.data.nextCursor ?? "" });
    expect(ch2.ok).toBe(true);
    if (ch2.ok) {
      expect(ch2.data.chapters).toHaveLength(1);
      expect(ch2.data.nextCursor).toBeUndefined();
    }
  }
});

test("post.update allows creating new language editions for en-only archive articles and standalone works while keeping source guards", async () => {
  const me = "did:zu:ada";
  const city = "did:zu:city";
  const dev = start(postApp, { me, city, residents: [me], now: NOW, offline: true, hangHost: true });
  try {
    const deck = `${me}~peptides`;
    dev.seed(me, {
      type: "arc/deck",
      key: "peptides",
      to: city,
      at: NOW - 10,
      body: { title: "Peptides Week Field Notes", pages: 1, files: [{ cid: "slides-p", type: "application/pdf", size: 200 }] },
    });
    const bytes = utf8(JSON.stringify({ title: "Peptides Week Field Notes", lang: "en", sections: [] }));
    dev.files.set("book-en", { bytes, type: "application/json", state: "sent" });
    dev.seed(me, {
      type: "arc/article",
      key: "book-en",
      to: city,
      at: NOW - 5,
      body: { deck, lang: "en", file: "book-en", size: bytes.byteLength },
    });
    await dev.settle();
    const model = dev.model<PostModel>("post");
    const cmds = model.commands;

    const imported = await cmds.createFromDeck.run({ itemId: `arc:deck:${deck}`, format: "article", preferredLang: "en" });
    expect(imported.ok).toBe(true);
    if (!imported.ok) throw new Error(imported.error.messageKey);

    const clonedArchive = await cmds.create.run({ format: "article", from: [`deck:${deck}`] });
    expect(clonedArchive.ok).toBe(true);
    if (!clonedArchive.ok) throw new Error(clonedArchive.error.messageKey);
    const savedArchiveZh = await cmds.update.run({
      id: clonedArchive.data.id,
      format: "article",
      title: "肽周田野笔记",
      lang: "zh-Hans",
      editionSource: `deck:${deck}`,
      from: [`deck:${deck}`],
    });
    expect(savedArchiveZh.ok).toBe(true);
    const shownArchiveZh = await cmds.show.run({ id: clonedArchive.data.id });
    expect(shownArchiveZh).toMatchObject({ ok: true, data: { lang: "zh-Hans", editionSource: `deck:${deck}` } });

    const origArt = await cmds.create.run({ format: "article", text: "Standalone article" });
    expect(origArt.ok).toBe(true);
    if (!origArt.ok) throw new Error(origArt.error.messageKey);
    expect(
      await cmds.update.run({ id: origArt.data.id, editionSource: origArt.data.id, lang: "en", from: [origArt.data.id] }),
    ).toMatchObject({ ok: true });
    const cloneArt = await cmds.create.run({ format: "article", from: [origArt.data.id] });
    expect(cloneArt.ok).toBe(true);
    if (!cloneArt.ok) throw new Error(cloneArt.error.messageKey);
    expect(
      await cmds.update.run({ id: cloneArt.data.id, editionSource: origArt.data.id, lang: "zh-Hans", from: [origArt.data.id] }),
    ).toMatchObject({ ok: true });
    expect(await cmds.show.run({ id: cloneArt.data.id })).toMatchObject({
      ok: true,
      data: { lang: "zh-Hans", editionSource: origArt.data.id },
    });

    const origShort = await cmds.create.run({ format: "short", text: "Standalone short post" });
    expect(origShort.ok).toBe(true);
    if (!origShort.ok) throw new Error(origShort.error.messageKey);
    expect(
      await cmds.update.run({ id: origShort.data.id, editionSource: origShort.data.id, lang: "en", from: [origShort.data.id] }),
    ).toMatchObject({ ok: true });
    const cloneShort = await cmds.create.run({ format: "short", from: [origShort.data.id] });
    expect(cloneShort.ok).toBe(true);
    if (!cloneShort.ok) throw new Error(cloneShort.error.messageKey);
    expect(
      await cmds.update.run({ id: cloneShort.data.id, editionSource: origShort.data.id, lang: "zh-Hans", from: [origShort.data.id] }),
    ).toMatchObject({ ok: true });
    expect(await cmds.show.run({ id: cloneShort.data.id })).toMatchObject({
      ok: true,
      data: { lang: "zh-Hans", editionSource: origShort.data.id },
    });

    expect(
      await cmds.update.run({ id: origArt.data.id, editionSource: "missing-source", lang: "ja", from: ["missing-source"] }),
    ).toMatchObject({ ok: false, error: { code: "invalid", field: "editionSource" } });
    expect(
      await cmds.update.run({ id: cloneArt.data.id, editionSource: `deck:${deck}`, lang: "zh-Hans", from: [`deck:${deck}`] }),
    ).toMatchObject({ ok: false, error: { code: "invalid", field: "editionSource" } });
    const detached = await cmds.create.run({ format: "article", from: [] });
    expect(detached.ok).toBe(true);
    if (!detached.ok) throw new Error(detached.error.messageKey);
    expect(await cmds.update.run({ id: detached.data.id, editionSource: origArt.data.id, lang: "fr", from: [] })).toMatchObject({
      ok: false,
      error: { code: "invalid", field: "editionSource" },
    });
    expect(
      await cmds.update.run({ id: cloneArt.data.id, editionSource: origArt.data.id, lang: "bad lang!", from: [origArt.data.id] }),
    ).toMatchObject({ ok: false, error: { code: "invalid", field: "editionSource" } });
  } finally {
    dev.dispose();
  }
});
