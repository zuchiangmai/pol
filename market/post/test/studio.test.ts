import { checkUnit } from "@pol/app-kit";
import { failure, start } from "@pol/app-kit/testing";
import type { ValueMap } from "@pol/zu";
import { blobRef, utf8 } from "@pol/zu";
import { expect, test, vi } from "vitest";
import * as postApp from "../src/index.ts";
import { postMaterialsUnit } from "../src/materials.ts";
import type { PostModel } from "../src/model.ts";
import type { PostCtx } from "../src/studio.ts";
import { Notes, postNotesUnit } from "../src/units.ts";
import { drivePost } from "./cmd-driver.ts";

const NOW = Date.UTC(2026, 10, 25, 4, 0, 0);
const CITY = "did:zu:city";
const ADA = "did:zu:ada";

test("a short-lived command runtime can unload Post while the initial draft is being saved", async () => {
  let closeStore: (() => void) | undefined;
  const device = start(
    {
      ...postApp,
      apply(ctx: PostCtx) {
        vi.spyOn(ctx.data, "write").mockImplementationOnce(
          () =>
            new Promise<void>((_, reject) => {
              closeStore = () => reject(new Error("database is not open"));
            }),
        );
        postApp.apply(ctx);
      },
    },
    { me: ADA, now: NOW },
  );
  const studio = drivePost(device.model<PostModel>("post"));
  await vi.waitFor(() => expect(closeStore).toBeDefined());
  const refresh = studio.refreshConnections();
  device.dispose();
  closeStore?.();
  await expect(refresh).resolves.toBeUndefined();
  expect(studio.sources.studio.getSnapshot().drafts).toHaveLength(0);
});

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
    body: {
      segments: ["v2 updated"],
      receipts: [
        { platform: "bsky", id: "at://1", url: "https://bsky.app/1" },
        { platform: "fb", id: "page_1", url: "https://www.facebook.com/page/posts/1" },
      ],
    },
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
      fb: async (call: string): Promise<ValueMap> => {
        if (call === "state") {
          return {
            on: true,
            broken: false,
            authKind: "oauth",
            viaCityApp: true,
            queued: 0,
            account: { id: "page-fb", handle: "zuchiangmai", name: "Zuzalu Chiangmai" },
            accounts: [{ id: "page-fb", handle: "zuchiangmai", name: "Zuzalu Chiangmai", owner: "me", broken: false }],
          };
        }
        if (call === "publish") {
          return { items: [{ id: "fb-1", url: "https://www.facebook.com/zuchiangmai/posts/1" }] };
        }
        return {};
      },
    },
  });
  const model = drivePost(device.model<PostModel>("post"));
  await device.settle();
  await model.refreshConnections();

  device.online(false);
  expect(model.sources.studio.getSnapshot().platforms.find((p) => p.platform === "fb")?.accounts[0]?.handle).toBe("zuchiangmai");

  const id = await model.createDraft("离线写下的第一段思考");
  await model.togglePinDraft(id);
  const copyId = await model.duplicateDraft(id);
  expect(copyId).not.toBe(id);

  let snap = model.sources.studio.getSnapshot();
  const draft = snap.drafts.find((d) => d.id === id);
  expect(draft?.pinned).toBe(true);
  if (!draft) throw new Error("missing draft");

  const offlineRes = await model.publishDraft({ draftId: id });
  expect(offlineRes.sentCount).toBe(0);
  expect(offlineRes.errors.length).toBe(2);
  expect(model.sources.studio.getSnapshot().drafts.some((d) => d.id === id)).toBe(true);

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

  device.online(true);
  await device.settle();
  snap = model.sources.studio.getSnapshot();
  expect(snap.posted[0]?.pending).toBe(false);

  const onlineRes = await model.publishDraft({ draftId: id });
  expect(onlineRes.sentCount).toBe(2);
  expect(onlineRes.errors).toEqual([]);
  await device.settle();
  expect(model.sources.studio.getSnapshot().posted).toHaveLength(2);

  await model.takeDownNote("offline-note");
  await device.settle();
  expect(model.sources.studio.getSnapshot().posted).toHaveLength(1);
});

test("cross-posts to Bluesky, Farcaster, X, Instagram, and Facebook, schedules slots, polishes with AI, and replies", async () => {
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
      fb: makeFakeSocial("fb"),
      ai: async () => ({ text: "润色后的精炼段落。", model: "deepseek-flash", tokens: 42, cut: false }),
    },
  });

  const model = drivePost(device.model<PostModel>("post"));
  await device.settle();
  await model.refreshConnections();

  const polished = await model.polishSegment("原始草稿句子", "polish");
  expect(polished).toBe("润色后的精炼段落。");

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
      { platform: "fb", owner: "me", account: "id-fb" },
      { platform: "bsky", owner: "me", account: "id-bsky" },
      { platform: "farcaster", owner: "me", account: "id-farcaster" },
    ],
    channel: "zuzalu",
    xNumbered: true,
  });
  const pub = await model.publishDraft({ draftId, insSlides: [slide] });
  expect(pub.sentCount).toBe(5);
  expect(pub.errors).toEqual([]);
  expect(publishedCalls.map(([p]) => p)).toEqual(["x", "ins", "fb", "bsky", "farcaster"]);
  const xPayload = publishedCalls.find(([p]) => p === "x")?.[1] as { posts: { text: string }[] };
  expect(xPayload.posts.map((p) => p.text)).toEqual(["第一段跨平台同发 (1/2)", "第二段展开说明 (2/2)"]);
  await device.settle();

  const note = model.sources.studio.getSnapshot().posted[0];
  expect(note?.receipts).toHaveLength(5);

  const schedId = await model.createDraft("明天中午排期帖");
  await model.setSlotTimes(["09:30", "18:00"]);
  expect(model.sources.studio.getSnapshot().slotTimes).toEqual(["09:30", "18:00"]);
  await model.scheduleDraft({ draftId: schedId, runAt: NOW + 3_600_000 });
  expect(scheduledCalls.length).toBeGreaterThan(0);
  await model.unscheduleDraft(schedId);
  expect(model.sources.studio.getSnapshot().drafts.find((d) => d.id === schedId)?.scheduledAt).toBeUndefined();

  await model.refreshReplies();
  const replies = model.sources.studio.getSnapshot().replies;
  expect(replies).toHaveLength(5);
  const firstReply = replies[0];
  if (!firstReply) throw new Error("missing reply");
  await model.sendReply(firstReply, "收到，多谢反馈！");
  expect(replySent).toHaveLength(1);
  expect(model.sources.studio.getSnapshot().replies[0]?.repliedText).toBe("收到，多谢反馈！");

  const blank1 = await model.createDraft("");
  const blank2 = await model.createDraft("");
  expect(blank2).toBe(blank1);
});

test("postMaterialsUnit passes checkUnit and bridges Archive channels, event tags, audio transcript quotes, and own private Archive items", async () => {
  const BOB = "did:zu:bob";
  const device = start(postApp, { me: ADA, now: NOW, residents: [ADA, BOB] });
  device.office("coordinator", [BOB]);

  const transcriptBytes = utf8(
    JSON.stringify({
      segs: [
        { t: 125_000, d: 8_000, sp: "S1", text: "本地优先意味着即使节点离线，居民依然保有自己的创作与签名钥匙。" },
        { t: 260_000, d: 7_000, sp: "S2", text: "档案馆把公共现场留给整座城，而不公开素材只对作者自己可见。" },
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
    body: {
      title: "清迈共居开幕圆桌",
      start: NOW - 40_000,
      end: NOW - 36_000,
      place: "山脚小院",
      about: "开幕共居对谈",
      tags: ["共居", "治理"],
    },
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
    body: {
      kind: "note",
      title: "我的未公开随笔",
      text: "先记在自己这边，整理好再发推。",
      event: `${BOB}~ev/2026/open`,
      private: true,
    },
  });
  device.seed(BOB, {
    type: "arc/item",
    key: "bob-priv",
    to: CITY,
    at: NOW - 18_000,
    body: { kind: "note", title: "他人私密随笔", text: "不应暴露", private: true },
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

  const model = drivePost(device.model<PostModel>("post"));
  let snap = model.sources.studio.getSnapshot();
  expect(snap.channels?.map((c) => c.title)).toContain("清迈共居开幕圆桌");
  expect(snap.archiveMaterials?.length).toBe(2);
  expect(snap.archiveMaterials?.[0]?.tags).toEqual(["共居", "治理"]);
  expect(snap.privateMaterials?.map((m) => m.title)).toEqual(["我的未公开随笔"]);
  expect(snap.privateMaterials?.[0]?.tags).toEqual(["共居", "治理"]);
  expect(snap.archiveMaterials?.some((m) => m.title === "我的未公开随笔")).toBe(false);
  expect(snap.privateMaterials?.some((m) => m.title === "他人私密随笔")).toBe(false);

  const quotes = await model.loadTapeQuotes(`arc:${ADA}~take-1`);
  expect(quotes).toHaveLength(2);
  expect(quotes[0]?.marked).toBe(true);
  expect(quotes[0]?.timeLabel).toBe("02:05");
  expect(quotes[0]?.speaker).toBe("Vitalik");

  const importedId = await model.createDraftFromRefs([`${BOB}~p1`, `${ADA}~take-1`]);
  snap = model.sources.studio.getSnapshot();
  const imported = snap.drafts.find((d) => d.id === importedId);
  expect(imported?.event).toBe(`${BOB}~ev/2026/open`);
  expect(imported?.from).toEqual([`${BOB}~p1`, `${ADA}~take-1`]);
  expect(imported?.segments[0]?.media[0]?.cid).toBe(photoCid);
  expect(imported?.segments[0]?.media[0]?.origin).toBe("archive");

  device.online(false);
  const uploaded = await model.uploadMedia(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]), "image/jpeg", "桌面快照.jpg");
  expect(uploaded.origin).toBe("local");
  expect(model.sources.studio.getSnapshot().privateMaterials?.map((m) => m.title)).toEqual(["我的未公开随笔"]);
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

  const model = drivePost(device.model<PostModel>("post"));
  await device.settle();
  await model.refreshConnections();

  const overId = await model.createDraft(["字".repeat(138), "第二条"]);
  const overDraft = model.sources.studio.getSnapshot().drafts.find((d) => d.id === overId);
  if (!overDraft) throw new Error("missing overDraft");
  await model.saveDraft({ ...overDraft, xNumbered: true });
  await expect(model.publishDraft({ draftId: overId })).rejects.toThrow("over X’s character limit");
  await expect(model.scheduleDraft({ draftId: overId, runAt: NOW + 60_000 })).rejects.toThrow("over X’s character limit");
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
  expect(pubRes).toMatchObject({ sentCount: 1, errors: [] });
  expect(staged.has(media.cid)).toBe(true);
  await device.settle();

  const written = device.records("post/note")[0]?.body as { media?: { cid: string; blob?: { $type: string } }[] } | undefined;
  expect(written?.media?.[0]?.cid).toBe(media.cid);
  expect(written?.media?.[0]?.blob?.$type).toBe("blob");
});

test("sends deterministic idempotency keys on publishDraft and sendReply so retries after a dropped response do not double-post", async () => {
  const publishIds: string[] = [];
  const replyIds: string[] = [];
  const hostPublishReceipts = new Map<string, { items: { id: string; url: string }[] }>();
  const hostReplyReceipts = new Map<string, { id: string; url: string }>();
  let externalPostsSent = 0;
  let externalRepliesSent = 0;
  let dropNextPublish = true;
  let dropNextReply = true;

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
        if (call === "queue") return { jobs: [] };
        if (call === "replies") {
          return {
            items: [
              {
                id: "rep-1",
                postId: "tw-0",
                authorName: "Bob",
                authorHandle: "@bob",
                text: "How does retry work?",
                at: NOW - 10_000,
              },
            ],
          };
        }
        if (call === "publish") {
          const reqId = typeof input.id === "string" ? input.id : "";
          publishIds.push(reqId);
          let out = reqId ? hostPublishReceipts.get(reqId) : undefined;
          if (!out) {
            externalPostsSent += 1;
            out = { items: [{ id: `tw-${externalPostsSent}`, url: `https://x.com/ada_x/status/${externalPostsSent}` }] };
            if (reqId) hostPublishReceipts.set(reqId, out);
          }
          if (dropNextPublish) {
            dropNextPublish = false;
            throw new Error("network timeout");
          }
          return out;
        }
        if (call === "reply") {
          const reqId = typeof input.id === "string" ? input.id : "";
          replyIds.push(reqId);
          let out = reqId ? hostReplyReceipts.get(reqId) : undefined;
          if (!out) {
            externalRepliesSent += 1;
            out = { id: `r-${externalRepliesSent}`, url: `https://x.com/ada_x/status/r-${externalRepliesSent}` };
            if (reqId) hostReplyReceipts.set(reqId, out);
          }
          if (dropNextReply) {
            dropNextReply = false;
            throw new Error("network timeout");
          }
          return out;
        }
        return {};
      },
    },
  });

  const model = drivePost(device.model<PostModel>("post"));
  await device.settle();
  await model.refreshConnections();

  const draftId = await model.createDraft("第一次发布但响应在半路丢包");
  const firstAttempt = await model.publishDraft({ draftId });
  expect(firstAttempt.sentCount).toBe(0);
  expect(firstAttempt.errors[0]).toContain("network timeout");
  expect(publishIds[0]?.length).toBeGreaterThan(0);
  expect(publishIds[0]?.length).toBeLessThanOrEqual(128);

  const retryAttempt = await model.publishDraft({ draftId });
  expect(retryAttempt).toMatchObject({ sentCount: 1, errors: [] });
  expect(publishIds).toHaveLength(2);
  expect(publishIds[1]).toBe(publishIds[0]);
  expect(externalPostsSent).toBe(1);

  const editedDraftId = await model.createDraft("修改后的全新正文");
  const secondPost = await model.publishDraft({ draftId: editedDraftId });
  expect(secondPost).toMatchObject({ sentCount: 1, errors: [] });
  expect(publishIds[2]).not.toBe(publishIds[0]);
  expect(externalPostsSent).toBe(2);

  await model.refreshReplies();
  const entry = model.sources.studio.getSnapshot().replies[0];
  if (!entry) throw new Error("missing reply entry");

  await expect(model.sendReply(entry, "本地优先，断线重发不会重复回复。")).rejects.toThrow("network timeout");
  expect(replyIds[0]?.length).toBeGreaterThan(0);
  expect(replyIds[0]?.length).toBeLessThanOrEqual(128);

  await model.sendReply(entry, "本地优先，断线重发不会重复回复。");
  expect(replyIds).toHaveLength(2);
  expect(replyIds[1]).toBe(replyIds[0]);
  expect(externalRepliesSent).toBe(1);

  await model.sendReply(entry, "再补充第二条不同的回复。");
  expect(replyIds[2]).not.toBe(replyIds[0]);
  expect(externalRepliesSent).toBe(2);
});

test("polishSegment and splitTextToSegments send language-preserving English prompts without hardcoded Han text", async () => {
  const prompts: string[] = [];
  const device = start(postApp, {
    me: ADA,
    now: NOW,
    services: {
      ai: async (_call, rawInput) => {
        const input = rawInput as ValueMap;
        const messages = Array.isArray(input.messages) ? (input.messages as ValueMap[]) : [];
        const first = messages[0];
        prompts.push(typeof first?.content === "string" ? first.content : "");
        if (prompts.length === 3) {
          return { text: "First segment\n---\nSecond segment\n---\nThird segment", model: "deepseek-flash", tokens: 60, cut: false };
        }
        return { text: "Polished English segment.", model: "deepseek-flash", tokens: 24, cut: false };
      },
    },
  });

  const model = drivePost(device.model<PostModel>("post"));
  await device.settle();

  await expect(model.polishSegment("Draft social post in English.", "polish")).resolves.toBe("Polished English segment.");
  await expect(model.polishSegment("Opening thread thought.", "continue")).resolves.toBe("Polished English segment.");
  const segments = await model.splitTextToSegments("Open Workshop Notes", "Long English workshop summary ready for splitting.");
  expect(segments).toEqual(["First segment", "Second segment", "Third segment"]);
  expect(prompts).toHaveLength(3);
  for (const prompt of prompts) {
    expect(/[\u3400-\u9fff\uf900-\ufaff]/.test(prompt)).toBe(false);
    expect(prompt.toLowerCase()).toContain("language");
  }
});

function slowHost(answerOnAsk: number) {
  const seen = { publishIds: [] as string[], replyIds: [] as string[], postsSent: 0, repliesSent: 0 };
  const x = async (call: string, input: ValueMap): Promise<ValueMap> => {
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
    if (call === "queue") return { jobs: [] };
    if (call === "replies") {
      return { items: [{ id: "rep-1", postId: "tw-0", authorName: "Bob", authorHandle: "@bob", text: "Is it out?", at: NOW - 10_000 }] };
    }
    if (call === "publish") {
      seen.publishIds.push(String(input.id));
      if (new Set(seen.publishIds).size === seen.publishIds.length) seen.postsSent += 1;
      if (seen.publishIds.length < answerOnAsk) throw failure("timeout", "x/publish: the operation was aborted", "x", "publish");
      return { items: [{ id: "tw-1", url: "https://x.com/ada_x/status/1" }] };
    }
    if (call === "reply") {
      seen.replyIds.push(String(input.id));
      if (new Set(seen.replyIds).size === seen.replyIds.length) seen.repliesSent += 1;
      if (seen.replyIds.length < answerOnAsk) throw failure("timeout", "x/reply: the operation was aborted", "x", "reply");
      return { id: "r-1", url: "https://x.com/ada_x/status/r-1" };
    }
    return {};
  };
  return { seen, x };
}

test("a publish the host answers later than the device waits is asked for again under the same id and reported as sent once", async () => {
  const host = slowHost(3);
  const device = start(postApp, { me: ADA, now: NOW, services: { x: host.x } });
  const model = drivePost(device.model<PostModel>("post"));
  await device.settle();
  await model.refreshConnections();

  const draftId = await model.createDraft("主机要十几秒才发完的一条");
  const res = await model.publishDraft({ draftId });

  expect(res).toMatchObject({ sentCount: 1, errors: [] });
  expect(res.results).toEqual([{ platform: "x", label: "X @ada_x", ok: true, url: "https://x.com/ada_x/status/1" }]);
  expect(host.seen.publishIds).toHaveLength(3);
  expect(new Set(host.seen.publishIds).size).toBe(1);
  expect(host.seen.postsSent).toBe(1);
  expect(model.sources.studio.getSnapshot().drafts.flatMap((d) => d.segments.map((s) => s.text))).not.toContain("主机要十几秒才发完的一条");
});

test("a publish that never answers stops asking, keeps the draft, and does not say the post was not sent", async () => {
  const host = slowHost(Number.POSITIVE_INFINITY);
  const device = start(postApp, { me: ADA, now: NOW, services: { x: host.x } });
  const model = drivePost(device.model<PostModel>("post"));
  await device.settle();
  await model.refreshConnections();

  const draftId = await model.createDraft("主机一直没有回答的一条");
  const res = await model.publishDraft({ draftId });

  expect(res.sentCount).toBe(0);
  expect(res.results).toEqual([{ platform: "x", label: "X @ada_x", ok: false, error: "timeout" }]);
  expect(host.seen.publishIds.length).toBeGreaterThan(1);
  expect(host.seen.publishIds.length).toBeLessThanOrEqual(20);
  expect(new Set(host.seen.publishIds).size).toBe(1);
  expect(model.sources.studio.getSnapshot().drafts.flatMap((d) => d.segments.map((s) => s.text))).toContain("主机一直没有回答的一条");
});

test("a reply the host answers later than the device waits is asked for again under the same id", async () => {
  const host = slowHost(2);
  const device = start(postApp, { me: ADA, now: NOW, services: { x: host.x } });
  const model = drivePost(device.model<PostModel>("post"));
  await device.settle();
  await model.refreshConnections();
  await model.refreshReplies();
  const entry = model.sources.studio.getSnapshot().replies[0];
  if (!entry) throw new Error("missing reply entry");

  await model.sendReply(entry, "已经发出了。");

  expect(host.seen.replyIds).toHaveLength(2);
  expect(new Set(host.seen.replyIds).size).toBe(1);
  expect(host.seen.repliesSent).toBe(1);
});

test("stagePostsMedia stages host-held Archive media by CID with zero local reads or byte reuploads and falls back to byte upload on not-found", async () => {
  const archiveVideo = new Uint8Array(64);
  archiveVideo.set([0, 0, 0, 0x10, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d], 0);
  const archiveCid = blobRef(archiveVideo, "video/mp4").ref.toString();

  const uploadInputs: ValueMap[] = [];
  const hostHeld = new Set<string>([archiveCid]);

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
          uploadInputs.push(input);
          if (input.bytes === undefined) {
            const cid = String(input.cid ?? "");
            if (hostHeld.has(cid)) return { cid };
            throw failure("not-found", "blob is not on host yet", "x", "upload");
          }
          const bytes = input.bytes as Uint8Array;
          const cid = blobRef(bytes, String(input.mime)).ref.toString();
          hostHeld.add(cid);
          return { cid };
        }
        if (call === "publish") {
          return { items: [{ id: "tw-zero-1", url: "https://x.com/ada_x/status/zero-1" }] };
        }
        if (call === "queue") return { jobs: [] };
        return {};
      },
    },
  });

  const model = drivePost(device.model<PostModel>("post"));
  await device.settle();
  await model.refreshConnections();

  const readSpy = vi.spyOn(device.ctx.files, "read");
  const arcDraftId = await model.createDraft("Archive video post without reupload");
  const arcDraft = model.sources.studio.getSnapshot().drafts.find((d) => d.id === arcDraftId);
  if (!arcDraft) throw new Error("missing arcDraft");
  await model.saveDraft({
    ...arcDraft,
    segments: [
      {
        id: "s1",
        text: "Archive video post without reupload",
        media: [
          {
            cid: archiveCid,
            mime: "video/mp4",
            origin: "archive",
            durationMs: 12_000,
            width: 1080,
            height: 1920,
            size: 38_000_000,
          },
        ],
      },
    ],
  });

  const arcPub = await model.publishDraft({ draftId: arcDraftId });
  expect(arcPub).toMatchObject({ sentCount: 1, errors: [] });
  expect(uploadInputs).toEqual([{ cid: archiveCid, mime: "video/mp4" }]);
  expect(readSpy).not.toHaveBeenCalled();

  uploadInputs.length = 0;
  const localPng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x55]);
  const localAtt = await model.uploadMedia(localPng, "image/png", "Offline local chart");
  const localDraftId = await model.createDraft("Local unsynced image fallback");
  const localDraft = model.sources.studio.getSnapshot().drafts.find((d) => d.id === localDraftId);
  if (!localDraft) throw new Error("missing localDraft");
  await model.saveDraft({
    ...localDraft,
    segments: [{ id: "s1", text: "Local unsynced image fallback", media: [localAtt] }],
  });

  const localPub = await model.publishDraft({ draftId: localDraftId });
  expect(localPub).toMatchObject({ sentCount: 1, errors: [] });
  expect(uploadInputs).toHaveLength(2);
  expect(uploadInputs[0]).toEqual({ cid: localAtt.cid, mime: "image/png" });
  expect(uploadInputs[1]?.bytes).toEqual(localPng);
  readSpy.mockRestore();
});

test("empty articles are reused only for the same workspace and never after a subtitle edit", async () => {
  const device = start(postApp, { me: ADA, now: NOW });
  try {
    await device.settle();
    const model = device.model<PostModel>("post");
    const city = [{ platform: "x", owner: "city", account: "group" }] as const;
    const make = async (targets?: typeof city) => {
      const result = await model.commands.create.run({ format: "article", ...(targets ? { targets } : {}) });
      if (!result.ok) throw new Error(result.error.messageKey);
      return result.data.id;
    };
    const first = await make(city);
    const personal = await make();
    expect(personal).not.toBe(first);
    expect(await make(city)).toBe(first);
    expect(model.sources.studio.getSnapshot().drafts.find((d) => d.id === first)?.targets).toEqual(city);
    expect((await model.commands.update.run({ id: personal, subtitle: "One line" })).ok).toBe(true);
    expect(await make()).not.toBe(personal);
    expect(model.sources.studio.getSnapshot().drafts.find((d) => d.id === personal)?.subtitle).toBe("One line");
  } finally {
    device.dispose();
  }
});
