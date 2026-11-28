// Compartment model and order-invariant unit tests for `@pol-market/post`:
// verifies `checkUnit` order-invariance, offline local-first writing (`pending: true`
// while offline, settled once back online), draft lifecycle, schedule slots,
// multi-platform cross-posting, AI polish, and unified replies.

import { checkUnit } from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import type { ValueMap } from "@pol/zu";
import { utf8 } from "@pol/zu";
import { expect, test } from "vitest";
import * as postApp from "../src/index.ts";
import { postMaterialsUnit } from "../src/materials.ts";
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
    targets: [
      { platform: "x", owner: "me", account: "id-x" },
      { platform: "ins", owner: "me", account: "id-ins" },
      { platform: "bsky", owner: "me", account: "id-bsky" },
      { platform: "farcaster", owner: "me", account: "id-farcaster" },
    ],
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

test("postMaterialsUnit passes checkUnit and bridges Archive channels, audio transcript quotes, and offline Personal Pod clips", async () => {
  const BOB = "did:zu:bob";
  const device = start(postApp, { me: ADA, now: NOW, residents: [ADA, BOB] });
  device.office("coordinator", [BOB]);

  // Seed transcript blob in host file store + JPEG photo via sandboxed files.put
  const transcriptBytes = utf8(
    JSON.stringify({
      segs: [
        { t: 125_000, d: 8_000, sp: "S1", text: "本地优先意味着即使节点离线，居民依然保有自己的创作与签名钥匙。" },
        { t: 260_000, d: 7_000, sp: "S2", text: "档案馆把公共现场留给整座城，而个人 Pod 守护尚未公开的手记。" },
      ],
    }),
  );
  const textCid = "bafkreitranscriptdemo0001";
  device.files.set(textCid, { bytes: transcriptBytes, type: "application/json", state: "sent" });
  const { cid: photoCid } = await device.ctx.files.put(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]), "image/jpeg");

  device.seed(BOB, {
    type: "ev/event",
    key: "ev/2026/open",
    to: CITY,
    at: NOW - 50_000,
    body: { title: "清迈共居开幕圆桌", start: NOW - 40_000, end: NOW - 36_000, place: "山脚小院", about: "开幕共居对谈" },
  });
  device.seed(BOB, {
    type: "arc/file",
    key: "p1",
    to: CITY,
    at: NOW - 30_000,
    body: {
      kind: "image",
      title: "圆桌现场合照",
      about: "圆桌现场满座瞬间",
      file: { cid: photoCid, type: "image/jpeg", size: 4 },
      event: `${BOB}~ev/2026/open`,
    },
  });
  device.seed(ADA, {
    type: "tape/take",
    key: "take-1",
    to: CITY,
    at: NOW - 25_000,
    body: {
      event: `${BOB}~ev/2026/open`,
      title: "开幕圆桌全场录音",
      start: NOW - 39_000,
      speakers: [
        { sp: "S1", name: "Vitalik" },
        { sp: "S2", name: "Ada" },
      ],
      marks: [{ at: 125_500, text: "金句" }],
      text: { file: textCid, size: transcriptBytes.length },
    },
  });
  device.seed(ADA, {
    type: "arc/item",
    key: "priv-1",
    to: CITY,
    at: NOW - 20_000,
    body: { kind: "note", title: "我的未公开随笔", text: "先记在自己这边，整理好再发推。", private: true },
  });
  device.seed(BOB, {
    type: "notice/post",
    key: "unrel",
    to: CITY,
    at: NOW - 10_000,
    body: { text: "unrelated" },
  });
  await device.settle();

  const all = await device.ctx.store.query({ to: CITY });
  const matUnit = postMaterialsUnit(CITY);
  const relevant = all.filter((r) => r.header.type !== "notice/post");
  const unrelated = all.filter((r) => r.header.type === "notice/post");
  checkUnit(matUnit, relevant, unrelated);

  const model = device.model<PostModel>("post");
  let snap = model.sources.studio.getSnapshot();
  expect(snap.channels?.map((c) => c.title)).toContain("清迈共居开幕圆桌");
  expect(snap.archiveMaterials?.length).toBe(2);
  // Private archive note belongs only to Personal Pod vault, never public archive list
  expect(snap.podVaultMaterials?.some((m) => m.title === "我的未公开随笔")).toBe(true);

  // Extract timestamped quotes from transcript blob
  const quotes = await model.loadTapeQuotes(`arc:${ADA}~take-1`);
  expect(quotes).toHaveLength(2);
  expect(quotes[0]?.marked).toBe(true);
  expect(quotes[0]?.timeLabel).toBe("02:05");
  expect(quotes[0]?.speaker).toBe("Vitalik");

  // Reverse handoff: createDraftFromRefs binds event & zero-copy attaches photo CID
  const importedId = await model.createDraftFromRefs([`${BOB}~p1`, `${ADA}~take-1`]);
  snap = model.sources.studio.getSnapshot();
  const imported = snap.drafts.find((d) => d.id === importedId);
  expect(imported?.event).toBe(`${BOB}~ev/2026/open`);
  expect(imported?.from).toEqual([`${BOB}~p1`, `${ADA}~take-1`]);
  expect(imported?.segments[0]?.media[0]?.cid).toBe(photoCid);
  expect(imported?.segments[0]?.media[0]?.origin).toBe("archive");

  // Offline Personal Pod clip & device upload saved to Pod
  device.online(false);
  const clipId = await model.savePodClip({ title: "深夜灵感", text: "离线锁在本机 Pod 的连帖草稿素材" });
  await model.uploadMedia(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]), "image/jpeg", "桌面快照.jpg", {
    saveToPod: true,
    title: "桌面快照",
  });
  snap = model.sources.studio.getSnapshot();
  expect(snap.podVaultMaterials?.some((m) => m.id === clipId)).toBe(true);
  expect(snap.podVaultMaterials?.some((m) => m.title === "桌面快照")).toBe(true);

  await model.removePodClip(clipId);
  expect(model.sources.studio.getSnapshot().podVaultMaterials?.some((m) => m.id === clipId)).toBe(false);
});

test("stages local image bytes to host before X publish and schedule, attaches BlobRef to post/note, and blocks over-limit numbered X threads", async () => {
  const staged = new Map<string, Uint8Array>();
  const publishedCalls: ValueMap[] = [];
  const scheduledCalls: ValueMap[] = [];

  const device = start(postApp, {
    me: ADA,
    now: NOW,
    services: {
      x: async (call: string, input: ValueMap): Promise<ValueMap> => {
        if (call === "state") {
          return {
            on: true,
            broken: false,
            authKind: "oauth",
            queued: 0,
            account: { id: "x-1", handle: "ada_x", name: "Ada" },
            accounts: [{ id: "x-1", handle: "ada_x", name: "Ada", owner: "me", broken: false }],
          };
        }
        if (call === "upload") {
          const bytes = input.bytes as Uint8Array;
          const kept = await device.ctx.files.put(bytes, String(input.mime));
          staged.set(kept.cid, bytes);
          return { cid: kept.cid };
        }
        if (call === "publish") {
          for (const p of input.posts as { media?: { cid: string }[] }[]) {
            for (const m of p.media ?? []) {
              if (!staged.has(m.cid)) throw new Error(`missing media blob ${m.cid}`);
            }
          }
          publishedCalls.push(input);
          return { items: [{ id: "tw-100", url: "https://x.com/ada_x/status/100" }] };
        }
        if (call === "schedule") {
          for (const p of input.posts as { media?: { cid: string }[] }[]) {
            for (const m of p.media ?? []) {
              if (!staged.has(m.cid)) throw new Error(`missing media blob ${m.cid}`);
            }
          }
          scheduledCalls.push(input);
          return { id: String(input.id), runAt: Number(input.runAt) };
        }
        if (call === "queue") return { jobs: [] };
        return {};
      },
    },
  });

  const model = device.model<PostModel>("post");
  await device.settle();
  await model.refreshConnections();

  const overId = await model.createDraft(["字".repeat(138), "第二条"]);
  const overDraft = model.sources.studio.getSnapshot().drafts.find((d) => d.id === overId);
  if (!overDraft) throw new Error("missing overDraft");
  await model.saveDraft({ ...overDraft, xNumbered: true });
  await expect(model.publishDraft({ draftId: overId })).rejects.toThrow("超出 X 字数上限");
  await expect(model.scheduleDraft({ draftId: overId, runAt: NOW + 60_000 })).rejects.toThrow("超出 X 字数上限");
  expect(publishedCalls).toHaveLength(0);
  expect(scheduledCalls).toHaveLength(0);

  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x99]);
  const media = await model.uploadMedia(png, "image/png", "Test chart");
  const imgDraftId = await model.createDraft("带图推文端到端验证");
  const imgDraft = model.sources.studio.getSnapshot().drafts.find((d) => d.id === imgDraftId);
  if (!imgDraft) throw new Error("missing imgDraft");
  await model.saveDraft({
    ...imgDraft,
    segments: [{ id: "s1", text: "带图推文端到端验证", media: [media] }],
  });

  const schedId = await model.duplicateDraft(imgDraftId);
  staged.clear();
  const schedRes = await model.scheduleDraft({ draftId: schedId, runAt: NOW + 120_000 });
  expect(schedRes).toEqual({ sentCount: 1, errors: [] });
  expect(staged.has(media.cid)).toBe(true);

  staged.clear();
  const pubRes = await model.publishDraft({ draftId: imgDraftId });
  expect(pubRes).toEqual({ sentCount: 1, errors: [] });
  expect(staged.has(media.cid)).toBe(true);
  await device.settle();

  const written = device.records("post/note")[0]?.body as { media?: { cid: string; blob?: { $type: string } }[] } | undefined;
  expect(written?.media?.[0]?.cid).toBe(media.cid);
  expect(written?.media?.[0]?.blob?.$type).toBe("blob");
});
