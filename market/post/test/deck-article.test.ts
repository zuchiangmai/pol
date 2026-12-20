import { recapBlockId, unwrapOutcome } from "@pol/app-kit";
import { failure, start } from "@pol/app-kit/testing";
import { utf8, type ValueMap } from "@pol/zu";
import { expect, test } from "vitest";
import { articleToRichHtml, articleToThreadSegments } from "../src/article.ts";
import * as postApp from "../src/index.ts";
import type { PostModel } from "../src/model.ts";
import { drivePost, type PostDriver } from "./cmd-driver.ts";

const NOW = Date.UTC(2026, 11, 7, 10, 0, 0);
const CITY = "did:zu:city";
const ADA = "did:zu:ada";

function modelOf(device: ReturnType<typeof start>): PostDriver {
  return drivePost(device.model<PostModel>("post"));
}

test.each([false, true])(
  "an edited manuscript without a lead uses the shared description only for a single edition (bilingual %s)",
  async (bilingual) => {
    const device = start(postApp, { me: ADA, city: CITY, now: NOW, residents: [ADA] });
    try {
      const deck = `${ADA}~editions`;
      device.seed(ADA, {
        type: "arc/deck",
        key: "editions",
        to: CITY,
        at: NOW - 10,
        body: {
          title: "Two clocks",
          about: "Shared description",
          pages: 1,
          files: [{ cid: "slides", type: "application/pdf", size: 400 }],
        },
      });
      for (const lang of bilingual ? ["en", "zh-Hans"] : ["en"]) {
        const file = `edition-${lang}`;
        const bytes = utf8(
          JSON.stringify({
            lang,
            title: "Two clocks",
            sections: [{ slide: 1, t: 0, title: "The difference", paragraphs: [{ t: 0, text: "A few seconds apart." }] }],
          }),
        );
        device.files.set(file, { bytes, type: "application/json", state: "sent" });
        device.seed(ADA, {
          type: "arc/article",
          key: file,
          to: CITY,
          at: NOW - 5,
          body: { deck, lang, file, size: bytes.byteLength },
        });
      }
      await device.settle();
      device.online(false);
      const model = modelOf(device);
      const id = await model.createDraftFromDeck({ itemId: `arc:deck:${deck}`, format: "article", preferredLang: "en", exactLang: true });
      const draft = model.sources.studio.getSnapshot().drafts.find((item) => item.id === id);
      expect(draft?.lead).toBe(bilingual ? "" : "Shared description");
    } finally {
      device.dispose();
    }
  },
);

test("converts Illustrated Deck (with arc/article) offline into article & thread drafts, stages media, and exports watermark-free rich HTML", async () => {
  const uploadedBlobs: { mime: string; size: number }[] = [];
  const xPublished: unknown[] = [];
  const xArticlesReceived: unknown[] = [];

  const device = start(postApp, {
    me: ADA,
    city: CITY,
    now: NOW,
    roles: [],
    services: {
      x: async (call: string, input: ValueMap): Promise<ValueMap> => {
        if (call === "state") {
          return {
            on: true,
            broken: false,
            authKind: "oauth",
            queued: 0,
            account: { id: "x-ada", handle: "ada_notes", name: "Ada" },
          };
        }
        if (call === "upload") {
          const bytes = input.bytes as Uint8Array;
          uploadedBlobs.push({ mime: String(input.mime), size: bytes.byteLength });
          return {};
        }
        if (call === "publish" || call === "savedraft") {
          xPublished.push(input.posts);
          if (input.article) xArticlesReceived.push(input.article);
          const art = input.article as { draftOnly?: boolean } | undefined;
          if (call === "savedraft" && art?.draftOnly) {
            return { items: [{ id: "770", url: "https://x.com/compose/articles/edit/770" }] };
          }
          return { items: [{ id: "tw-long-1", url: "https://x.com/ada_notes/status/9001" }] };
        }
        return {};
      },
    },
  });

  device.seed(CITY, {
    type: "city/role",
    key: "r-ada",
    to: CITY,
    at: NOW - 60_000,
    body: { who: ADA, kind: "resident", ok: true },
  });

  const subtitle = "社区决策中的信息金融";
  const lead = "这场讨论从交易的定价开始，讨论信息如何引导社区决策。".repeat(30);
  const articleBytes = utf8(
    JSON.stringify({
      lang: "zh-Hans",
      subtitle,
      lead,
      sections: [
        {
          slide: 1,
          t: 0,
          paragraphs: [
            { t: 0, text: "预测市场在过去两年证明了价格发现的力量，但大多数流动资金仍停留在短期博弈。" },
            { t: 18_000, text: "当我们把治理提案与公共预算拆成可检验的条件资产，信息金融才真正服务于社区长期决策。" },
          ],
        },
        {
          slide: 2,
          t: 45_000,
          paragraphs: [
            {
              t: 45_000,
              text: "第二个关键转折是本地签名与离线同步：作者在断网环境下先把整场演讲整理成结构化长文，恢复网络后再一键分发到多平台。",
            },
          ],
        },
      ],
    }),
  );
  const articleCid = "bafkreiarticleinfofi0001";
  device.files.set(articleCid, { bytes: articleBytes, type: "application/json", state: "sent" });
  const coverPic = await device.ctx.files.put(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]), "image/jpeg");
  const slide2Pic = await device.ctx.files.put(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0xff, 0xd9]), "image/jpeg");

  device.seed(ADA, {
    type: "arc/deck",
    key: "deck-infofi",
    to: CITY,
    at: NOW - 30_000,
    body: {
      title: "从预测市场到信息金融",
      pages: 12,
      files: [{ cid: "bafkreipdf001", type: "application/pdf", size: 2048, name: "infofi.pdf" }],
      cover: { cid: coverPic.cid, type: "image/jpeg", size: 4, w: 1600, h: 900 },
      about: "探讨条件资产如何改变公共决策与资金配置。",
    },
  });

  device.seed(ADA, {
    type: "arc/article",
    key: "deck-infofi-zh",
    to: CITY,
    at: NOW - 20_000,
    body: {
      deck: `${ADA}~deck-infofi`,
      lang: "zh-Hans",
      file: articleCid,
      size: articleBytes.byteLength,
    },
  });

  await device.settle();
  const model = modelOf(device);
  await model.refreshConnections();
  await device.settle();

  device.online(false);
  const pureReplayId = `arc:${ADA}~deck-infofi`;
  await expect(
    model.createDraftFromDeck({
      itemId: pureReplayId,
      format: "article",
    }),
  ).rejects.toThrow("Select a Recap or Article to import as an article draft.");

  const recapItemId = `arc:deck:${ADA}~deck-infofi`;
  const chapters = await model.loadDeckChapters(recapItemId, "zh-Hans");
  expect(chapters.length).toBe(2);
  expect(chapters[0]).toMatchObject({ articleRef: `${ADA}~deck-infofi-zh` });
  expect(chapters[0]?.slide).toBe(1);
  expect(chapters[1]?.slide).toBe(2);

  const priorIds = model.sources.studio.getSnapshot().drafts.map((d) => d.id);
  await expect(
    model.createDraftFromDeck({ itemId: recapItemId, format: "article", preferredLang: "zh-Hant", exactLang: true }),
  ).rejects.toThrow(/language version/);
  expect(model.sources.studio.getSnapshot().drafts.map((d) => d.id)).toEqual(priorIds);
  const draftId = await model.createDraftFromDeck({
    itemId: recapItemId,
    format: "article",
    preferredLang: "zh",
    slides: [
      { page: 1, media: { cid: coverPic.cid, mime: "image/jpeg", alt: "Slide 1" } },
      { page: 2, media: { cid: slide2Pic.cid, mime: "image/jpeg", alt: "Slide 2" } },
    ],
  });

  const snapOffline = model.sources.studio.getSnapshot();
  const created = snapOffline.drafts.find((d) => d.id === draftId);
  expect(created?.format).toBe("article");
  expect(created?.workKind).toBe("recap");
  expect(created).toMatchObject({ title: "从预测市场到信息金融", subtitle, lead });
  expect(created?.lang).toBe("zh-Hans");
  const edition = { id: draftId, format: "article", workKind: "recap", lang: "zh-Hans" };
  expect(await model.commands.list.run({ query: "信息金融" })).toMatchObject({
    ok: true,
    data: { drafts: [{ ...edition, title: created?.title }] },
  });
  expect(await model.commands.show.run({ id: draftId })).toMatchObject({ ok: true, data: edition });
  expect(created?.from).toEqual([`deck:${ADA}~deck-infofi`, `${ADA}~deck-infofi`, `${ADA}~deck-infofi-zh`]);
  expect((created?.blocks ?? []).filter((b) => b.kind === "image").length).toBe(2);

  const distilled = articleToThreadSegments(created!, NOW);
  expect(distilled.length).toBeGreaterThanOrEqual(2);
  expect(distilled.some((s) => s.media.some((m) => m.cid === coverPic.cid))).toBe(true);
  expect(distilled.some((s) => s.media.some((m) => m.cid === slide2Pic.cid))).toBe(true);

  device.online(true);
  await device.settle();

  const stagedUrls = await model.stageDraftMedia(draftId);
  expect(stagedUrls[coverPic.cid]).toBe(`/.well-known/pol-social/media/${coverPic.cid}.jpg`);
  expect(stagedUrls[slide2Pic.cid]).toBe(`/.well-known/pol-social/media/${slide2Pic.cid}.jpg`);
  expect(uploadedBlobs.length).toBe(2);

  const rich = articleToRichHtml(created!, (m) => `https://zuchiangmai.com${stagedUrls[m.cid]}`);
  expect(rich.html).toContain("<h1>从预测市场到信息金融</h1>");
  expect(rich.html).toContain(`https://zuchiangmai.com/.well-known/pol-social/media/${coverPic.cid}.jpg`);
  expect(rich.html).toContain(`https://zuchiangmai.com/.well-known/pol-social/media/${slide2Pic.cid}.jpg`);
  expect(rich.html).not.toContain("SWIPE");
  expect(rich.html).not.toContain("@ada_notes");

  const pushedDraft = await model.pushXArticleDraft(draftId);
  expect(pushedDraft).toEqual({ id: "770", url: "https://x.com/compose/articles/edit/770", handle: "ada_notes" });
  expect(model.sources.studio.getSnapshot().drafts.some((d) => d.id === draftId)).toBe(true);
  expect(xArticlesReceived[0]).toMatchObject({
    title: "从预测市场到信息金融",
    draftOnly: true,
  });

  const outcome = await model.publishDraft({ draftId });
  expect(outcome.sentCount).toBe(1);
  expect(outcome.errors).toEqual([]);
  expect(xPublished.length).toBe(2);
  expect(xArticlesReceived[1]).toMatchObject({
    title: "从预测市场到信息金融",
  });
  expect((xArticlesReceived[1] as { draftOnly?: boolean }).draftOnly).toBeUndefined();
  const sentBatch = xPublished[1] as { text: string; media?: { cid: string }[] }[];
  expect(sentBatch.length).toBe(1);
  expect(sentBatch[0]?.text.length).toBeGreaterThan(150);
  expect(sentBatch[0]?.media?.map((m) => m.cid)).toEqual([coverPic.cid, slide2Pic.cid]);

  await device.settle();
  const notes = device.records("post/note");
  expect(notes.length).toBe(1);
  expect(notes[0]?.body).toMatchObject({
    from: [`deck:${ADA}~deck-infofi`, `${ADA}~deck-infofi`, `${ADA}~deck-infofi-zh`],
    receipts: [{ platform: "x", id: "tw-long-1", url: "https://x.com/ada_notes/status/9001" }],
  });
});

test("createDraftFromDeck preserves full 7:2:1 Recap manuscript including subheadings, bold marks, quotes, slide figures, and inline event room photos with omitted empty captions", async () => {
  let request = "";
  const device = start(postApp, {
    me: ADA,
    city: CITY,
    now: NOW,
    roles: ["coordinator"],
    services: {
      ai: async (_, args) => {
        request = JSON.stringify(args);
        return {
          text: JSON.stringify({
            title: "A classroom for local-first hardware",
            lead: "Alice explained how community memory survives offline.",
            blocks: [{ kind: "paragraph", text: "The workshop started with a device." }],
          }),
          model: "test",
          tokens: 300,
          cut: false,
        };
      },
    },
  });

  device.seed(CITY, {
    type: "city/role",
    key: "r-ada",
    to: CITY,
    at: NOW - 60_000,
    body: { who: ADA, kind: "resident", ok: true },
  });

  const eventRef = `${ADA}~hall-talk`;
  device.seed(ADA, {
    type: "ev/event",
    key: "hall-talk",
    to: CITY,
    at: NOW - 55_000,
    body: { title: "Hall Talk", start: NOW - 50_000, end: NOW + 3_600_000, tz: "UTC", place: "Main Hall", about: "" },
  });
  device.seed(ADA, {
    type: "ev/review",
    key: eventRef,
    to: CITY,
    at: NOW - 54_000,
    body: { ok: true },
  });

  const roomPic = await device.ctx.files.put(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x11, 0x22, 0xff, 0xd9]), "image/jpeg");
  const slide2Pic = await device.ctx.files.put(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x33, 0x44, 0xff, 0xd9]), "image/jpeg");
  const roomRef = `${ADA}~room-shot`;
  device.seed(ADA, {
    type: "arc/file",
    key: "room-shot",
    to: CITY,
    at: NOW - 45_000,
    body: {
      kind: "image",
      title: "IMG_4821",
      event: eventRef,
      file: { cid: roomPic.cid, type: "image/jpeg", size: 8 },
    },
  });

  const title = "Alice on Sovereign Infrastructure in Practice";
  const subtitle = "A device in the room";
  const lead = "Why local-first hardware anchors community memory. ".repeat(25).trim();
  const creator = [{ name: "Alice", roleName: "Speaker" }];
  const contributor = [{ name: "Bob", roleName: "Editor" }];
  const recapManuscriptBytes = utf8(
    JSON.stringify({
      lang: "en",
      title,
      subtitle,
      lead,
      sections: [
        {
          slide: 1,
          t: 0,
          title: "Architecture in the Room",
          paragraphs: [
            { t: 5_000, kind: "sub", text: "Hardware Roots" },
            { t: 10_000, text: "Key insight from the workshop.", marks: [[4, 11]] },
            { t: 18_000, kind: "figure", photo: recapBlockId(roomRef), text: "", alt: "A reader at the front desk" },
            { t: 32_000, kind: "figure", slide: 2, caption: "Protocol stack on slide two", alt: "A diagram with three layers" },
            { t: 62_000, kind: "quote", text: "Own the keys, share the memory.", cite: "Ada" },
          ],
        },
      ],
    }),
  );
  const recapCid = "bafkreirecapfullmanuscript01";
  device.files.set(recapCid, { bytes: recapManuscriptBytes, type: "application/json", state: "sent" });

  device.seed(ADA, {
    type: "arc/deck",
    key: "deck-room",
    to: CITY,
    at: NOW - 30_000,
    body: {
      event: eventRef,
      title: "Raw Slide Deck Title",
      pages: 3,
      files: [{ cid: "bafkreipdfroom", type: "application/pdf", size: 2048 }],
    },
  });
  device.seed(ADA, {
    type: "arc/article",
    key: "deck-room-en",
    to: CITY,
    at: NOW - 20_000,
    body: {
      deck: `${ADA}~deck-room`,
      event: eventRef,
      lang: "en",
      file: recapCid,
      creator,
      contributor,
      size: recapManuscriptBytes.byteLength,
      from: [roomRef],
    },
  });

  await device.settle();
  const model = modelOf(device);
  const draftId = await model.createDraftFromDeck({
    itemId: `arc:deck:${ADA}~deck-room`,
    format: "article",
    slides: [{ page: 2, media: { cid: slide2Pic.cid, mime: "image/jpeg", alt: "Slide 2" } }],
  });

  const draft = model.sources.studio.getSnapshot().drafts.find((d) => d.id === draftId);
  if (!draft) throw new Error("Missing recap draft");
  const metadata = { title, subtitle, lead, creator, contributor, workKind: "recap", lang: "en" };
  expect(draft).toMatchObject(metadata);
  await unwrapOutcome(model.commands.update.run({ id: draftId, pinned: true }));
  expect(await unwrapOutcome(model.commands.show.run({ id: draftId }))).toMatchObject(metadata);
  const matches = await unwrapOutcome(model.commands.list.run({ query: subtitle }));
  expect(matches.drafts.map((d) => d.id)).toContain(draftId);
  expect(draft.from).toContain(roomRef);

  const blocks = draft.blocks ?? [];
  expect(blocks.map((b) => [b.kind, b.level ?? 0])).toEqual([
    ["heading", 2],
    ["heading", 3],
    ["paragraph", 0],
    ["image", 0],
    ["image", 0],
    ["quote", 0],
  ]);
  expect(blocks[2]?.html).toBe("Key <strong>insight</strong> from the workshop.");
  expect(blocks[2]?.timeLabel).toBeUndefined();
  expect(blocks[3]?.media?.cid).toBe(roomPic.cid);
  expect(blocks[3]?.media?.alt).toBe("A reader at the front desk");
  expect(blocks[3]?.caption).toBeUndefined();
  expect(blocks[3]?.timeLabel).toBeUndefined();
  expect(blocks[4]).toMatchObject({
    kind: "image",
    slide: 2,
    caption: "Protocol stack on slide two",
    media: expect.objectContaining({ cid: slide2Pic.cid, alt: "A diagram with three layers" }),
  });
  expect(blocks[5]).toMatchObject({
    kind: "quote",
    text: "Own the keys, share the memory.",
    cite: "Ada",
  });
  expect(blocks[5]?.timeLabel).toBeUndefined();
  await model.polishArticle(draftId);
  expect(request).toContain("Draft Subtitle: " + subtitle);
  expect(request).toContain("Speaker credits: Alice");
  expect(request).not.toContain("Bob");
  expect(await unwrapOutcome(model.commands.show.run({ id: draftId }))).toMatchObject({
    title: "A classroom for local-first hardware",
    creator,
    contributor,
    subtitle,
  });
  device.dispose();
});

test("falls back automatically from X Long Post to chapter-aligned illustrated X thread when X account lacks Premium long-post tier, and converts decks without arc/article", async () => {
  const xCalls: { text: string; media?: { cid: string }[] }[][] = [];

  const device = start(postApp, {
    me: ADA,
    city: CITY,
    now: NOW,
    roles: [],
    services: {
      x: async (call: string, input: ValueMap): Promise<ValueMap> => {
        if (call === "state") {
          return {
            on: true,
            broken: false,
            authKind: "oauth",
            queued: 0,
            account: { id: "x-std", handle: "ada_free", name: "Ada" },
          };
        }
        if (call === "upload") return {};
        if (call === "publish") {
          const posts = input.posts as { text: string; media?: { cid: string }[] }[];
          xCalls.push(posts);
          if (posts.length === 1 && posts[0]!.text.length > 140) {
            throw failure("bad", "X 403: Tweet needs to be a shorter length (280 characters max)");
          }
          return {
            items: posts.map((_, idx) => ({
              id: `tw-${idx + 1}`,
              url: `https://x.com/ada_free/status/${100 + idx}`,
            })),
          };
        }
        return {};
      },
    },
  });

  device.seed(CITY, {
    type: "city/role",
    key: "r-ada",
    to: CITY,
    at: NOW - 60_000,
    body: { who: ADA, kind: "resident", ok: true },
  });

  const transcriptBytes = utf8(
    JSON.stringify({
      v: 1,
      segs: [
        { t: 0, d: 8_000, sp: "s1", text: "第一页讲为什么我们彻底去掉所有外发卡片上的城市水印与页码标签，让内容回到创作者自己。" },
        { t: 10_000, d: 9_000, sp: "s1", text: "当每一张幻灯片和引用卡片都只呈现纯粹观点时，读者在社交信息流里的注意力反而更高。" },
        {
          t: 40_000,
          d: 9_000,
          sp: "s1",
          text: "第二页展示原位精读框：运营人员点开任意图文稿就能一边翻页、一边划词摘入，或者一键整篇转成长文。",
        },
        { t: 52_000, d: 9_000, sp: "s1", text: "无论是直接通过 API 发布，还是一键复制富文本粘贴进 X Articles 与 Substack，都能顺畅跑通。" },
      ],
    }),
  );
  const transcriptCid = "bafkreitranscripttalk0001";
  device.files.set(transcriptCid, { bytes: transcriptBytes, type: "application/json", state: "sent" });
  const s1Pic = await device.ctx.files.put(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]), "image/jpeg");
  const s2Pic = await device.ctx.files.put(new Uint8Array([0xff, 0xd8, 0xff, 0xe1, 0xff, 0xd9]), "image/jpeg");

  device.seed(ADA, {
    type: "tape/take",
    key: "take-talk",
    to: CITY,
    at: NOW - 50_000,
    body: {
      event: "",
      title: "无水印出版工作流",
      start: NOW - 120_000,
      end: NOW - 50_000,
      parts: [{ n: 0, file: "bafkreiaudio1", size: 1024, t0: 0, dur: 70_000, mime: "audio/webm", lv: "357864" }],
      speakers: [{ sp: "s1", name: "Lin" }],
      text: { file: transcriptCid, size: transcriptBytes.byteLength },
    },
  });

  device.seed(ADA, {
    type: "arc/deck",
    key: "deck-raw",
    to: CITY,
    at: NOW - 40_000,
    body: {
      title: "无水印出版工作流",
      pages: 2,
      files: [{ cid: "bafkreipptx1", type: "application/pdf", size: 4096 }],
      take: `${ADA}~take-talk`,
      cover: { cid: s1Pic.cid, type: "image/jpeg", size: 4, w: 1200, h: 675 },
    },
  });

  device.seed(ADA, {
    type: "arc/flip",
    key: `${ADA}~deck-raw`,
    to: CITY,
    at: NOW - 35_000,
    body: {
      flips: [
        { t: 0, page: 1 },
        { t: 38_000, page: 2 },
      ],
      end: 70_000,
      src: "hand",
    },
  });

  await device.settle();
  const model = modelOf(device);
  await model.refreshConnections();
  await device.settle();

  await expect(
    model.createDraftFromDeck({
      itemId: `arc:${ADA}~deck-raw`,
      format: "article",
    }),
  ).rejects.toThrow("Select a Recap or Article to import as an article draft.");

  const rawRecapBytes = utf8(
    JSON.stringify({
      lang: "zh-Hans",
      sections: [
        {
          slide: 1,
          t: 0,
          paragraphs: [
            { t: 0, text: "第一页讲为什么我们彻底去掉所有外发卡片上的城市水印与页码标签，让内容回到创作者自己。" },
            { t: 10_000, text: "当每一张幻灯片和引用卡片都只呈现纯粹观点时，读者在社交信息流里的注意力反而更高。" },
          ],
        },
        {
          slide: 2,
          t: 40_000,
          paragraphs: [
            { t: 40_000, text: "第二页展示原位精读框：运营人员点开整理稿就能导入完整长文，或者一键拆成连帖。" },
            { t: 52_000, text: "无论是直接通过 API 发布，还是一键复制富文本粘贴进 X Articles 与 Substack，都能顺畅跑通。" },
          ],
        },
      ],
    }),
  );
  const rawRecapCid = "bafkreirecapraw0001";
  device.files.set(rawRecapCid, { bytes: rawRecapBytes, type: "application/json", state: "sent" });
  device.seed(ADA, {
    type: "arc/article",
    key: "deck-raw-zh",
    to: CITY,
    at: NOW - 30_000,
    body: {
      deck: `${ADA}~deck-raw`,
      lang: "zh-Hans",
      file: rawRecapCid,
      size: rawRecapBytes.byteLength,
    },
  });
  await device.settle();

  const draftId = await model.createDraftFromDeck({
    itemId: `arc:deck:${ADA}~deck-raw`,
    format: "article",
    slides: [
      { page: 1, media: { cid: s1Pic.cid, mime: "image/jpeg", alt: "Page 1" } },
      { page: 2, media: { cid: s2Pic.cid, mime: "image/jpeg", alt: "Page 2" } },
    ],
  });

  const outcome = await model.publishDraft({ draftId });
  expect(outcome.sentCount).toBe(0);
  expect(outcome.errors).toHaveLength(1);
  expect(xCalls.length).toBe(1);

  device.seed(ADA, {
    type: "arc/article",
    key: "standalone-essay-zh",
    to: CITY,
    at: NOW - 25_000,
    body: {
      work: "standalone-essay",
      lang: "zh-Hans",
      file: rawRecapCid,
      size: rawRecapBytes.byteLength,
      pages: 2,
      slides: { cid: "bafkreipptx1", type: "application/pdf", size: 4096 },
    },
  });
  await device.settle();
  const essayItem = model.sources.studio.getSnapshot().archiveMaterials?.find((m) => m.workKind === "article");
  if (!essayItem) throw new Error("Missing standalone article material");
  const essayDraftId = await model.createDraftFromDeck({
    itemId: essayItem.id,
    format: "article",
    slides: [
      { page: 1, media: { cid: s1Pic.cid, mime: "image/jpeg", alt: "Page 1" } },
      { page: 2, media: { cid: s2Pic.cid, mime: "image/jpeg", alt: "Page 2" } },
    ],
  });
  const essayOutcome = await model.publishDraft({ draftId: essayDraftId });
  expect(essayOutcome.sentCount).toBe(1);
  expect(essayOutcome.errors).toEqual([]);
  expect(xCalls.length).toBe(3);
  expect(xCalls[1]?.length).toBe(1);
  expect(xCalls[2]?.length ?? 0).toBeGreaterThanOrEqual(2);
  expect(xCalls[2]?.some((p) => p.media?.some((m) => m.cid === s1Pic.cid))).toBe(true);
  expect(xCalls[2]?.some((p) => p.media?.some((m) => m.cid === s2Pic.cid))).toBe(true);

  const manualDraftId = await model.createDraftFromDeck({
    itemId: `arc:deck:${ADA}~deck-raw`,
    format: "article",
  });
  const noteKey = await model.recordManualPublish({
    draftId: manualDraftId,
    platform: "x",
    url: "https://x.com/ada_free/status/777888",
    handle: "ada_free",
  });
  expect(noteKey.length).toBeGreaterThan(0);
  await device.settle();
  expect(device.records("post/note").length).toBe(2);
});

test("Pain, Posture & the Nervous System regression: zero duplicate title/lead, zero triplicated spoken headings/captions, clean X Articles root HTML without <article> wrapper, and AI article polish preserving slide figures", async () => {
  const device = start(postApp, {
    me: ADA,
    city: CITY,
    now: NOW,
    roles: [],
    services: {
      ai: async (call: string, input: ValueMap): Promise<ValueMap> => {
        if (call === "chat") {
          const msgs = input.messages as { content: string }[];
          const prompt = msgs[0]?.content ?? "";
          if (prompt.includes("shallow breathing")) {
            return {
              text: "## Diaphragmatic Breathing\n\nChronic neck and chest breathing overloads accessory muscles around the cervical spine.\n\nShifting back to diaphragmatic respiration restores baseline ribcage mechanics.",
            };
          }
          return {
            text: "## Postural Alignment\n\nWhen the skull drifts forward by every two centimeters, cervical load doubles across the upper trapezius and suboccipital muscles.",
          };
        }
        return {};
      },
    },
  });

  device.seed(CITY, {
    type: "city/role",
    key: "r-ada",
    to: CITY,
    at: NOW - 60_000,
    body: { who: ADA, kind: "resident", ok: true },
  });

  const rawTalkBytes = utf8(
    JSON.stringify({
      v: 1,
      segs: [
        {
          t: 0,
          d: 7_000,
          sp: "s1",
          text: "Next is shallow breathing. Also see this on the title: Breathing from the neck and the shoulders instead of the diaphragm.",
        },
        {
          t: 8_000,
          d: 9_000,
          sp: "s1",
          text: "Thank you.What's your name? Alan. Alan. Thank you for this.",
        },
        {
          t: 40_000,
          d: 10_000,
          sp: "s1",
          text: "So we want the shoulder in the middle of the chest and the back.So here on Alan, his ear is 4 to 5 cm forwards.",
        },
      ],
    }),
  );
  const rawTalkCid = "bafkreipainposturerawtalk";
  device.files.set(rawTalkCid, { bytes: rawTalkBytes, type: "application/json", state: "sent" });
  const p1Pic = await device.ctx.files.put(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]), "image/jpeg");
  const p2Pic = await device.ctx.files.put(new Uint8Array([0xff, 0xd8, 0xff, 0xe1, 0xff, 0xd9]), "image/jpeg");

  device.seed(ADA, {
    type: "tape/take",
    key: "take-posture",
    to: CITY,
    at: NOW - 50_000,
    body: {
      event: "",
      title: "Pain, Posture & the Nervous System",
      start: NOW - 120_000,
      end: NOW - 50_000,
      parts: [{ n: 0, file: "bafkreiaudioposture", size: 1024, t0: 0, dur: 70_000, mime: "audio/webm", lv: "357864" }],
      speakers: [{ sp: "s1", name: "Speaker" }],
      text: { file: rawTalkCid, size: rawTalkBytes.byteLength },
    },
  });

  device.seed(ADA, {
    type: "arc/deck",
    key: "deck-posture",
    to: CITY,
    at: NOW - 40_000,
    body: {
      title: "Pain, Posture & the Nervous System",
      pages: 2,
      files: [{ cid: "bafkreiposturepdf", type: "application/pdf", size: 4096 }],
      take: `${ADA}~take-posture`,
      cover: { cid: p1Pic.cid, type: "image/jpeg", size: 4, w: 1200, h: 675 },
    },
  });

  device.seed(ADA, {
    type: "arc/flip",
    key: `${ADA}~deck-posture`,
    to: CITY,
    at: NOW - 35_000,
    body: {
      flips: [
        { t: 0, page: 1 },
        { t: 38_000, page: 2 },
      ],
      end: 70_000,
      src: "hand",
    },
  });

  const postureRecapBytes = utf8(
    JSON.stringify({
      lang: "en",
      sections: [
        {
          slide: 1,
          t: 0,
          paragraphs: [
            {
              t: 0,
              text: "Next is shallow breathing. Also see this on the title: Breathing from the neck and the shoulders instead of the diaphragm.",
            },
            {
              t: 8_000,
              text: "Thank you.What's your name? Alan. Alan. Thank you for this.",
            },
          ],
        },
        {
          slide: 2,
          t: 40_000,
          paragraphs: [
            {
              t: 40_000,
              text: "So we want the shoulder in the middle of the chest and the back.So here on Alan, his ear is 4 to 5 cm forwards.",
            },
          ],
        },
      ],
    }),
  );
  const postureRecapCid = "bafkreipainposturerecap";
  device.files.set(postureRecapCid, { bytes: postureRecapBytes, type: "application/json", state: "sent" });
  device.seed(ADA, {
    type: "arc/article",
    key: "deck-posture-en",
    to: CITY,
    at: NOW - 30_000,
    body: {
      deck: `${ADA}~deck-posture`,
      lang: "en",
      file: postureRecapCid,
      size: postureRecapBytes.byteLength,
    },
  });

  await device.settle();
  const model = modelOf(device);
  const draftId = await model.createDraftFromDeck({
    itemId: `arc:deck:${ADA}~deck-posture`,
    format: "article",
    slides: [
      { page: 1, media: { cid: p1Pic.cid, mime: "image/jpeg", alt: "Slide 1" } },
      { page: 2, media: { cid: p2Pic.cid, mime: "image/jpeg", alt: "Slide 2" } },
    ],
  });

  const created = model.sources.studio.getSnapshot().drafts.find((d) => d.id === draftId)!;
  expect(created.title).toBe("Pain, Posture & the Nervous System");
  expect(created.lead).toBe("");

  const blocks = created.blocks ?? [];
  expect(blocks.filter((b) => b.kind === "heading")).toEqual([]);
  expect(blocks.filter((b) => b.kind === "quote")).toEqual([]);
  const imageBlocks = blocks.filter((b) => b.kind === "image");
  expect(imageBlocks.length).toBe(2);
  expect(imageBlocks[0]?.caption ?? "").toBe("");
  expect(imageBlocks[1]?.caption ?? "").toBe("");

  const allParaText = blocks
    .filter((b) => b.kind === "paragraph")
    .map((b) => b.text ?? "")
    .join("\n\n");
  expect(allParaText).toContain("Thank you. What's your name?");
  expect(allParaText).toContain("the back. So here on Alan");

  const xRich = articleToRichHtml(created, undefined, { mode: "x-articles" });
  expect(xRich.html).not.toContain("<article>");
  expect(xRich.html).not.toContain("<h1>");
  expect(xRich.html).not.toContain("[Figure");
  expect(xRich.plainText).not.toContain("[Figure");

  const polished = await model.polishSegment(blocks.find((b) => b.kind === "paragraph")!.text!, "article");
  expect(polished).toContain("Diaphragmatic Breathing");
});

test("pushXArticleDraft skips re-uploading host-only slides, bounds timeout retries, and surfaces upstream X refusal detail", async () => {
  const uploadedSizes: number[] = [];
  let publishAttempts = 0;
  let publishMode: "timeout" | "refused" = "timeout";

  const device = start(postApp, {
    me: ADA,
    city: CITY,
    now: NOW,
    roles: [],
    services: {
      x: async (call: string, input: ValueMap): Promise<ValueMap> => {
        if (call === "state") {
          return {
            on: true,
            broken: false,
            authKind: "oauth",
            queued: 0,
            account: { id: "x-ada", handle: "ada_notes", name: "Ada" },
          };
        }
        if (call === "upload") {
          uploadedSizes.push((input.bytes as Uint8Array).byteLength);
          return {};
        }
        if (call === "savedraft") {
          publishAttempts += 1;
          if (publishMode === "timeout") {
            const timeoutErr = Object.assign(new Error("The city’s server didn’t respond in time."), {
              word: "timeout",
              detail: "x/publish: timed out",
            });
            throw timeoutErr;
          }
          const refusedErr = Object.assign(new Error("The city doesn’t accept this entry."), {
            word: "refused",
            detail: "x/publish answered 403: x refused the request: X Premium subscription is required to create Articles.",
          });
          throw refusedErr;
        }
        return {};
      },
    },
  });

  device.seed(CITY, {
    type: "city/role",
    key: "r-ada",
    to: CITY,
    at: NOW - 60_000,
    body: { who: ADA, kind: "resident", ok: true },
  });

  const localSlide = await device.ctx.files.put(new Uint8Array([0xff, 0xd8, 0xff, 0x11]), "image/jpeg");
  const hostOnlySlideCids = Array.from({ length: 10 }, (_, idx) => `bafkreihostslide000${idx}`);

  device.seed(ADA, {
    type: "arc/deck",
    key: "deck-11",
    to: CITY,
    at: NOW - 30_000,
    body: {
      title: "11-Slide Host Deck",
      pages: 11,
      files: [{ cid: "bafkreipdf11", type: "application/pdf", size: 4096 }],
    },
  });

  const deck11RecapBytes = utf8(
    JSON.stringify({
      lang: "en",
      sections: Array.from({ length: 11 }, (_, idx) => ({
        slide: idx + 1,
        t: idx * 5_000,
        paragraphs: [{ t: idx * 5_000, text: `Paragraph for slide ${idx + 1}.` }],
      })),
    }),
  );
  const deck11RecapCid = "bafkreideck11recap";
  device.files.set(deck11RecapCid, { bytes: deck11RecapBytes, type: "application/json", state: "sent" });
  device.seed(ADA, {
    type: "arc/article",
    key: "deck-11-en",
    to: CITY,
    at: NOW - 25_000,
    body: {
      deck: `${ADA}~deck-11`,
      lang: "en",
      file: deck11RecapCid,
      size: deck11RecapBytes.byteLength,
    },
  });

  await device.settle();
  device.online(true);
  await device.settle();

  let fileReadCalls = 0;
  const origRead = device.ctx.files.read.bind(device.ctx.files);
  device.ctx.files.read = async (cid: string) => {
    fileReadCalls += 1;
    return origRead(cid);
  };

  const model = modelOf(device);
  await expect(
    model.createDraftFromDeck({
      itemId: `arc:${ADA}~deck-11`,
      format: "article",
    }),
  ).rejects.toThrow("Select a Recap or Article to import as an article draft.");

  const slides = [
    { page: 1, media: { cid: localSlide.cid, mime: "image/jpeg", alt: "Slide 1" } },
    ...hostOnlySlideCids.map((cid, idx) => ({
      page: idx + 2,
      media: { cid, mime: "image/jpeg", alt: `Slide ${idx + 2}` },
    })),
  ];
  fileReadCalls = 0;
  const draftId = await model.createDraftFromDeck({
    itemId: `arc:deck:${ADA}~deck-11`,
    format: "article",
    slides,
    slideTexts: Object.fromEntries(slides.map((s) => [s.page, `Paragraph for slide ${s.page}.`])),
  });

  fileReadCalls = 0;
  await expect(model.pushXArticleDraft(draftId)).rejects.toThrow("didn’t respond in time");
  expect(fileReadCalls).toBe(1);
  expect(uploadedSizes).toHaveLength(1);
  expect(publishAttempts).toBe(4);

  publishAttempts = 0;
  publishMode = "refused";
  await expect(model.pushXArticleDraft(draftId)).rejects.toThrow("X Premium subscription is required");
  expect(publishAttempts).toBe(1);
});
