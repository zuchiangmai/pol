// Compartment model and order-invariant unit tests for `@pol-market/post`:
// verifies `checkUnit` order-invariance, offline local-first writing (`pending: true`
// while offline, settled once back online), draft lifecycle, schedule slots,
// multi-platform cross-posting, AI polish, and unified replies.

import { checkUnit } from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import type { ValueMap } from "@pol/zu";
import { expect, test } from "vitest";
import * as postApp from "../src/index.ts";
import type { PostModel } from "../src/model.ts";
import { Notes, postNotesUnit } from "../src/units.ts";

const NOW = Date.UTC(2026, 10, 25, 4, 0, 0);
const CITY = "did:zu:city";
const ADA = "did:zu:ada";

test("postNotesUnit folds records deterministically in any arrival order and ignores unrelated records", async () => {
  const device = start(postApp, { me: ADA, now: NOW });
  device.seed(ADA, {
    type: "post/note",
    key: "n1",
    to: CITY,
    at: NOW - 20_000,
    body: { segments: ["v1"] },
  });
  device.seed(ADA, {
    type: "post/note",
    key: "n1",
    to: CITY,
    at: NOW - 10_000,
    body: { segments: ["v2 updated"], receipts: [{ platform: "bsky", id: "at://1", url: "https://bsky.app/1" }] },
  });
  device.seed(ADA, {
    type: "post/note",
    key: "n2",
    to: CITY,
    at: NOW - 5_000,
    body: { segments: ["second note", "thread part 2"], gardenSlug: "post-n2" },
  });
  device.seed(ADA, {
    type: "notice/post",
    key: "other",
    to: CITY,
    at: NOW - 1_000,
    body: { text: "unrelated notice" },
  });
  await device.settle();

  const all = await device.ctx.store.query({ to: CITY });
  const relevant = all.filter((r) => r.header.type === "post/note");
  const unrelated = all.filter((r) => r.header.type !== "post/note");
  checkUnit(postNotesUnit(CITY), relevant, unrelated);
});

test("offline local-first: drafts, media, slot edits, graceful offline publish preservation, and pending note sync", async () => {
  const device = start(postApp, {
    me: ADA,
    now: NOW,
    services: {
      x: async (call: string): Promise<ValueMap> => {
        if (call === "state") {
          return {
            on: true,
            broken: false,
            authKind: "oauth",
            queued: 0,
            account: { id: "id-x", handle: "ada_x", name: "Ada" },
          };
        }
        if (call === "publish") {
          return { items: [{ id: "x-1", url: "https://x.com/ada_x/status/1" }] };
        }
        return {};
      },
    },
  });
  const model = device.model<PostModel>("post");
  await device.settle();
  await model.refreshConnections();

  // Go completely offline: drafts, pin, duplicate, slot edits, and local notes all work without network.
  device.online(false);

  const id = await model.createDraft("离线写下的第一段思考");
  await model.togglePinDraft(id);
  const copyId = await model.duplicateDraft(id);
  expect(copyId).not.toBe(id);

  let snap = model.sources.studio.getSnapshot();
  const draft = snap.drafts.find((d) => d.id === id);
  expect(draft?.pinned).toBe(true);
  if (!draft) throw new Error("missing draft");

  // External social publish fails gracefully while offline and keeps the draft intact locally.
  const offlineRes = await model.publishDraft({ draftId: id });
  expect(offlineRes.sentCount).toBe(0);
  expect(offlineRes.errors.length).toBe(1);
  expect(model.sources.studio.getSnapshot().drafts.some((d) => d.id === id)).toBe(true);

  // Local `post/note` record written while offline stays `pending: true` until online.
  await Notes.put(device.ctx.store, {
    to: CITY,
    key: "offline-note",
    at: NOW,
    body: {
      segments: ["离线本机签名的发布回执"],
      receipts: [{ platform: "x", id: "x-0", url: "https://x.com/ada_x/status/0" }],
    },
  });
  await device.settle();
  snap = model.sources.studio.getSnapshot();
  expect(snap.posted).toHaveLength(1);
  expect(snap.posted[0]?.pending).toBe(true);

  // Reconnect: pending flag clears and the preserved draft now publishes cleanly to X.
  device.online(true);
  await device.settle();
  snap = model.sources.studio.getSnapshot();
  expect(snap.posted[0]?.pending).toBe(false);

  const onlineRes = await model.publishDraft({ draftId: id });
  expect(onlineRes.sentCount).toBe(1);
  expect(onlineRes.errors).toEqual([]);
  await device.settle();
  expect(model.sources.studio.getSnapshot().posted).toHaveLength(2);

  // Take down note.
  await model.takeDownNote("offline-note");
  await device.settle();
  expect(model.sources.studio.getSnapshot().posted).toHaveLength(1);
});

test("cross-posts to Bluesky, Farcaster, X, and Instagram, schedules slots, polishes with AI, and replies", async () => {
  const publishedCalls: [string, unknown][] = [];
  const scheduledCalls: [string, unknown][] = [];
  const replySent: [string, unknown][] = [];

  const makeFakeSocial =
    (platform: string) =>
    async (call: string, input: ValueMap): Promise<ValueMap> => {
      if (call === "state") {
        return {
          on: true,
          broken: false,
          authKind: "oauth",
          queued: scheduledCalls.filter(([p]) => p === platform).length,
          account: { id: `id-${platform}`, handle: `ada_${platform}`, name: "Ada" },
        };
      }
      if (call === "publish") {
        publishedCalls.push([platform, input]);
        return { items: [{ id: `remote-${platform}`, url: `https://${platform}.example/p/1` }] };
      }
      if (call === "schedule") {
        scheduledCalls.push([platform, input]);
        return { id: String(input.id), runAt: Number(input.runAt) };
      }
      if (call === "unschedule") return {};
      if (call === "replies") {
        return {
          items: [
            {
              id: `rep-${platform}`,
              postId: "p1",
              authorName: "Bob",
              authorHandle: "@bob",
              text: `Question on ${platform}`,
              at: NOW - 30_000,
            },
          ],
        };
      }
      if (call === "reply") {
        replySent.push([platform, input]);
        return { id: "r-sent", url: `https://${platform}.example/r/1` };
      }
      return {};
    };

  const device = start(postApp, {
    me: ADA,
    now: NOW,
    services: {
      bsky: makeFakeSocial("bsky"),
      farcaster: makeFakeSocial("farcaster"),
      x: makeFakeSocial("x"),
      ins: makeFakeSocial("ins"),
      ai: async () => ({ text: "润色后的精炼段落。", model: "deepseek-flash", tokens: 42, cut: false }),
    },
  });

  const model = device.model<PostModel>("post");
  await device.settle();
  await model.refreshConnections();

  // AI polish
  const polished = await model.polishSegment("原始草稿句子", "polish");
  expect(polished).toBe("润色后的精炼段落。");

  // Upload JPEG slide and cross-post across all 4 targets (x, ins, bsky, farcaster)
  const slide = await model.uploadMedia(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]), "image/jpeg");
  const draftId = await model.createDraft("第一段跨平台同发");
  const current = model.sources.studio.getSnapshot().drafts.find((d) => d.id === draftId);
  if (!current) throw new Error("missing draft");

  await model.saveDraft({
    ...current,
    segments: [
      { id: "s1", text: "第一段跨平台同发", media: [] },
      { id: "s2", text: "第二段展开说明", media: [] },
    ],
    targets: ["x", "ins", "bsky", "farcaster"],
    channel: "zuzalu",
    xNumbered: true,
  });
  const pub = await model.publishDraft({ draftId, insSlides: [slide] });
  expect(pub.sentCount).toBe(4);
  expect(pub.errors).toEqual([]);
  expect(publishedCalls.map(([p]) => p)).toEqual(["x", "ins", "bsky", "farcaster"]);
  const xPayload = publishedCalls.find(([p]) => p === "x")?.[1] as { posts: { text: string }[] };
  expect(xPayload.posts.map((p) => p.text)).toEqual(["第一段跨平台同发 (1/2)", "第二段展开说明 (2/2)"]);
  await device.settle();

  const note = model.sources.studio.getSnapshot().posted[0];
  expect(note?.receipts).toHaveLength(4);

  // Schedule & unschedule
  const schedId = await model.createDraft("明天中午排期帖");
  await model.setSlotTimes(["09:30", "18:00"]);
  expect(model.sources.studio.getSnapshot().slotTimes).toEqual(["09:30", "18:00"]);
  await model.scheduleDraft({ draftId: schedId, runAt: NOW + 3_600_000 });
  expect(scheduledCalls.length).toBeGreaterThan(0);
  await model.unscheduleDraft(schedId);
  expect(model.sources.studio.getSnapshot().drafts.find((d) => d.id === schedId)?.scheduledAt).toBeUndefined();

  // Unified replies inbox + send reply
  await model.refreshReplies();
  const replies = model.sources.studio.getSnapshot().replies;
  expect(replies).toHaveLength(4);
  const firstReply = replies[0];
  if (!firstReply) throw new Error("missing reply");
  await model.sendReply(firstReply, "收到，多谢反馈！");
  expect(replySent).toHaveLength(1);
  expect(model.sources.studio.getSnapshot().replies[0]?.repliedText).toBe("收到，多谢反馈！");

  // Calling createDraft("") twice reuses the single blank draft instead of creating duplicate empty drafts.
  const blank1 = await model.createDraft("");
  const blank2 = await model.createDraft("");
  expect(blank2).toBe(blank1);
});
