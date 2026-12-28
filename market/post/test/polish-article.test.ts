import { buildDeckChapters, cell, type ServiceDirectorySnapshot } from "@pol/app-kit";
import { type FakeService, failure, start } from "@pol/app-kit/testing";
import { expect, test } from "vitest";
import { articleToRichHtml, articleToXArticlePayload, normalizePolishedArticleDeliverable } from "../src/article.ts";
import { blocksToTiptapDoc } from "../src/client/article-doc.ts";
import * as postApp from "../src/index.ts";
import { ARTICLE_BLOCK_LIMIT, type PostDraft, type PostModel } from "../src/model.ts";
import { drivePost } from "./cmd-driver.ts";

const NOW = Date.UTC(2026, 11, 10, 10, 0, 0);
const ADA = "did:zu:ada";

test("article polishing prefers verified paragraph emphasis to arbitrary HTML and rejects lossy input", () => {
  const polish = (text: string) =>
    normalizePolishedArticleDeliverable({
      rawBody: { blocks: [{ kind: "paragraph", text, marks: [[8, 13]], html: "<b>Replaced</b>" }] },
      fallbackTitle: "Comparison",
      fallbackLead: "Introduction",
      originalCover: undefined,
      candidates: [],
      now: NOW,
    });
  const text = "Compare A & B < C.";
  expect(polish(text)?.blocks[0]).toMatchObject({ text, html: "Compare <strong>A &amp; B</strong> &lt; C." });
  expect(polish("Too short")).toBeUndefined();
  expect(polish("&".repeat(3000))).toBeUndefined();
});

test("article polishing keeps the cover once without truncating the final source link", () => {
  const media = { cid: "bafkcover", mime: "image/png" };
  const inline = { cid: "bafkfigure", mime: "image/png" };
  const polish = (count: number) =>
    normalizePolishedArticleDeliverable({
      originalCover: { id: "cover", kind: "image", media, cover: true },
      candidates: [
        { role: "photo", media, label: "Cover" },
        { role: "figure", media: inline, label: "Chart" },
      ],
      rawBody: {
        blocks: [
          { kind: "image", cid: media.cid },
          { kind: "image", cid: inline.cid, alt: "A chart of the last six months" },
          ...Array.from({ length: count }, (_, i) => ({ kind: "paragraph", text: `Detail ${i}` })),
          { kind: "paragraph", text: "https://example.org/archive/e/session" },
        ],
      },
      fallbackTitle: "Body",
      now: NOW,
    });
  const result = polish(ARTICLE_BLOCK_LIMIT - 3);
  expect(result?.blocks).toHaveLength(ARTICLE_BLOCK_LIMIT);
  const figure = result?.blocks.find((b) => b.media?.cid === inline.cid);
  expect(figure?.media?.alt).toBe("A chart of the last six months");
  expect(figure?.caption).toBeFalsy();
  expect(result?.blocks.at(-1)?.text).toBe("https://example.org/archive/e/session");
  expect(result?.blocks.filter((b) => b.media?.cid === media.cid)).toHaveLength(1);
  expect(polish(ARTICLE_BLOCK_LIMIT - 2)).toBeUndefined();
});

test("buildDeckChapters strips repeated slide running headers and pre-talk mic-check openers", () => {
  const slideTexts = new Map<number, string>([
    [1, "AXIA WELLNESS | SLEEP WEEK / 10 DEC\nSleep, Cognitive Performance & Memory"],
    [2, "AXIA WELLNESS | SLEEP WEEK / 10 DEC\n1 / 20\nTwo Interacting Sleep Processes"],
    [3, "AXIA WELLNESS | SLEEP WEEK / 10 DEC\n2 / 20\nMemory Consolidation Across NREM and REM"],
    [4, "AXIA WELLNESS | SLEEP WEEK / 10 DEC"],
  ]);

  const chapters = buildDeckChapters({
    title: "Sleep & Cognition",
    pages: 4,
    slideTexts,
    flips: [
      { t: 0, page: 1 },
      { t: 60_000, page: 2 },
      { t: 120_000, page: 3 },
      { t: 180_000, page: 4 },
    ],
    transcript: {
      segs: [
        { t: 1_000, d: 3_000, sp: "S1", text: "Yeah, can you hear me? Sleep actively sharpens executive reasoning." },
        { t: 65_000, d: 4_000, sp: "S1", text: "Adenosine pressure builds from waking moment one." },
        { t: 125_000, d: 4_000, sp: "S1", text: "Slow-wave sleep replays hippocampal traces into cortex." },
        { t: 185_000, d: 4_000, sp: "S1", text: "Yeah. Morning sunlight anchors circadian phase within thirty minutes." },
      ],
    },
  });

  expect(chapters.map((c) => c.heading)).toEqual([
    "Sleep, Cognitive Performance & Memory",
    "Two Interacting Sleep Processes",
    "Memory Consolidation Across NREM and REM",
    "Morning sunlight anchors circadian phase within",
  ]);
});

test("post.polishArticle dispatches svc.demos via threads-send and synthesizes publication-ready rich blocks and hook tweet", async () => {
  let capturedSendArgs: Record<string, unknown> | undefined;
  const capturedGetArgs: unknown[] = [];
  const calledOps: string[] = [];
  let clarification: unknown;

  const agentSvc: FakeService = async (call, args) => {
    calledOps.push(call);
    if (call === "threads-send") {
      capturedSendArgs = args as Record<string, unknown>;
      return {
        threadId: "thr_write_1",
        state: "running",
      };
    }
    if (call === "threads-answer") {
      clarification = args;
      return { threadId: "thr_write_1", state: "running" };
    }
    if (call === "threads-get") {
      capturedGetArgs.push(args);
      if (!clarification)
        return {
          thread: {
            threadId: "thr_write_1",
            botId: "demos",
            ownerDid: ADA,
            title: "Polish article",
            state: "waiting_input",
            tokens: 1200,
            artifactCount: 0,
            createdAt: NOW,
            updatedAt: NOW + 500,
          },
          messages: [
            {
              seq: 1,
              eventSeq: 1,
              messageId: "msg_thr_write_1_1",
              threadId: "thr_write_1",
              role: "bot",
              createdAt: NOW + 500,
              blocksJson: JSON.stringify([{ kind: "question", questionId: "q_form", prompt: "Confirm tone?", status: "pending" }]),
            },
          ],
          cursor: 1,
          hasMoreBefore: false,
          queued: [],
        };
      return {
        thread: {
          threadId: "thr_write_1",
          botId: "demos",
          ownerDid: ADA,
          title: "Polish article",
          state: "idle",
          tokens: 6800,
          artifactCount: 1,
          createdAt: NOW,
          updatedAt: NOW + 1000,
        },
        messages: [],
        cursor: 2,
        hasMoreBefore: false,
        queued: [],
        deliverables: [
          {
            id: "dlv_sleep_1",
            kind: "post_article",
            title: "Dr. Melody Crisp on Sleep and Thinking: Why Rest Sharpens the Mind",
            summary: "11-section flagship editorial recap",
            createdAt: NOW + 1000,
            body: JSON.stringify({
              title: "Dr. Melody Crisp on Sleep and Thinking: Why Rest Sharpens the Mind",
              lead: "Sleep is an active cognitive upgrade that consolidates memory, clears metabolic waste, and stabilizes judgment.",
              hookTweet:
                "Most founders treat sleep as lost work hours — Dr. Melody Crisp (@melody-crisp) explains why deep rest is your sharpest cognitive multiplier.\n\nFull archive: https://zuchiangmai.com/archive/e/sleep-cognition",
              blocks: [
                {
                  kind: "image",
                  cid: "bafkreistagephoto1",
                  width: "wide",
                  caption: "Dr. Melody Crisp speaking at Longevity Month Sleep Week.",
                },
                {
                  kind: "paragraph",
                  text: "Part of Longevity Month at ZuChiangMai.\n\n- **Date:** December 10, 2026\n- **Venue:** Main Hall, Chiang Mai\n- **Speaker:** Dr. Melody Crisp ([@melody-crisp](https://zuchiangmai.com/@melody-crisp))",
                },
                {
                  kind: "heading",
                  text: "Contents",
                },
                {
                  kind: "paragraph",
                  text: "- **01** Why Sleep Drives Executive Function\n- **02** Two-Process Architecture & Adenosine",
                },
                {
                  kind: "heading",
                  text: "01 Why Sleep Drives Executive Function",
                },
                {
                  kind: "paragraph",
                  text: "**Prefrontal cortex resilience depends on uninterrupted slow-wave and REM cycles.** Crisp opened by contrasting subjective fatigue adaptation against objective reaction-time collapse.\n\n- **Working Memory:** Drops 38% after four nights of six-hour restriction.\n- **Emotional Regulation:** Amygdala reactivity surges without REM recalibration.",
                },
                {
                  kind: "image",
                  slide: 13,
                  caption: "Two-process circadian and homeostatic model.",
                },
                {
                  kind: "paragraph",
                  text: "*This recap is for informational purposes only and does not constitute medical advice.*",
                },
              ],
            }),
          },
        ],
      };
    }
    return {};
  };

  const device = start(postApp, { me: ADA, now: NOW, services: { demos: agentSvc } });
  const model = drivePost(device.model<PostModel>("post"));
  await device.settle();

  expect(model.sources.studio.getSnapshot().aiAvailable).toBe(true);

  const draftId = await model.createDraft("Initial rough transcript");
  const baseDraft = model.sources.studio.getSnapshot().drafts.find((d) => d.id === draftId)!;
  const rawDraft: PostDraft = {
    ...baseDraft,
    format: "article",
    title: "AXIA WELLNESS | SLEEP WEEK / 10 DEC",
    blocks: [
      {
        id: "img_cover",
        cover: true,
        kind: "image",
        media: { cid: "bafkreistagephoto1", mime: "image/jpeg", alt: "Stage photo" },
      },
      {
        id: "img_s13",
        kind: "image",
        slide: 13,
        media: { cid: "bafkreislide13diagram", mime: "image/jpeg", alt: "Slide 13" },
      },
      {
        id: "p_raw",
        kind: "paragraph",
        slide: 1,
        text: "Yeah, I actually worked this part of the play... Welcome to Sleep Week.",
        html: "Yeah, I actually <strong>worked</strong> this part of the play... Welcome to Sleep Week.",
      },
    ],
  };
  await model.saveDraft(rawDraft);

  const res = await model.polishArticle(draftId);
  expect(res.title).toBe("Dr. Melody Crisp on Sleep and Thinking: Why Rest Sharpens the Mind");

  expect(capturedSendArgs?.text).toContain("existing draft");
  expect(capturedSendArgs?.inlineAttachments).toEqual([
    expect.objectContaining({ name: "manuscript.md", text: expect.stringContaining("actually **worked** this") }),
  ]);
  expect(capturedSendArgs?.text).not.toMatch(/third-person|speaker bio|flagship conference|\[Speaker\] on/i);
  expect(JSON.stringify(clarification)).not.toMatch(/third-person|conference recap/i);
  expect(capturedGetArgs).toEqual([
    { threadId: "thr_write_1", limit: 1 },
    { threadId: "thr_write_1", limit: 1 },
  ]);
  expect(calledOps).not.toContain("start");
  expect(calledOps).not.toContain("view");
  expect(calledOps).not.toContain("get");

  const polished = model.sources.studio.getSnapshot().drafts.find((d) => d.id === draftId)!;
  expect(polished.title).toBe("Dr. Melody Crisp on Sleep and Thinking: Why Rest Sharpens the Mind");
  expect(polished.blocks?.filter((block) => block.cover).map((block) => block.media?.cid)).toEqual(["bafkreistagephoto1"]);
  expect(polished.segments[0]?.text).toContain("Most founders treat sleep as lost work hours");
  expect(polished.segments[0]?.media[0]?.cid).toBe("bafkreistagephoto1");

  const listBlocks = (polished.blocks ?? []).filter((b) => b.html?.startsWith("<ul>"));
  expect(listBlocks.length).toBeGreaterThanOrEqual(3);
  expect(listBlocks[0]?.html).toContain("<strong>Date:</strong>");
  expect(listBlocks[0]?.html).toContain('<a href="https://zuchiangmai.com/@melody-crisp">@melody-crisp</a>');

  const slide13Fig = (polished.blocks ?? []).find((b) => b.kind === "image" && b.slide === 13);
  expect(slide13Fig?.media?.cid).toBe("bafkreislide13diagram");

  const disclaimerBlock = polished.blocks?.at(-1);
  expect(disclaimerBlock?.html).toBe("<em>This recap is for informational purposes only and does not constitute medical advice.</em>");

  const tiptapDoc = blocksToTiptapDoc(polished.blocks);
  const nodeTypes = (tiptapDoc.content ?? []).map((n) => n.type);
  expect(nodeTypes).toContain("bulletList");
  expect(nodeTypes).toContain("articleFigure");
  expect(nodeTypes).toContain("heading");

  const xRich = articleToRichHtml(polished, undefined, { mode: "x-articles" });
  expect(xRich.html).toContain("<ul><li><strong>Working Memory:</strong>");
  expect(xRich.html).not.toContain("**Working Memory:**");

  const xPayload = articleToXArticlePayload(polished, { draftOnly: true });
  expect(xPayload.media.map((m) => m.cid)).toEqual(["bafkreistagephoto1", "bafkreislide13diagram"]);
});

test("post.polishArticle falls back to single-pass structured svc.ai when svc.agent is absent", async () => {
  let aiCallCount = 0;
  let request = "";
  const aiSvc: FakeService = async (_, args) => {
    request = JSON.stringify(args);
    aiCallCount += 1;
    return {
      text: JSON.stringify({
        title: "Clean Fallback Editorial Title",
        lead: "Concise thesis lead.",
        hookTweet: "Key takeaway from today's session.",
        blocks: [
          { kind: "heading", text: "01 Core Mechanism" },
          {
            kind: "paragraph",
            text: "**Direct thesis.** Supporting detail.\n\n- **Point A:** Evidence one.\n- **Point B:** Evidence two.",
          },
        ],
      }),
      model: "claude-opus-personal",
      tokens: 900,
      cut: false,
    };
  };

  const device = start(postApp, { me: ADA, now: NOW, services: { ai: aiSvc } });
  const model = drivePost(device.model<PostModel>("post"));
  await device.settle();

  const draftId = await model.createDraft("Paragraph one");
  const baseDraft = model.sources.studio.getSnapshot().drafts.find((d) => d.id === draftId)!;
  await model.saveDraft({
    ...baseDraft,
    format: "article",
    title: "Rough Talk",
    blocks: [
      { id: "original", kind: "image", media: { cid: "bafkoriginal", mime: "image/png" }, caption: "A cycle", cover: true },
      { id: "p1", kind: "paragraph", text: "First spoken paragraph." },
      { id: "p2", kind: "paragraph", text: "Second spoken paragraph." },
      { id: "p3", kind: "paragraph", text: "Third spoken paragraph." },
    ],
  });

  const res = await model.polishArticle(draftId);
  expect(aiCallCount).toBe(1);
  expect(request).toContain("existing draft");
  expect(request).not.toMatch(/third-person|speaker bio|flagship conference|\[Speaker\] on/i);
  expect(res.title).toBe("Clean Fallback Editorial Title");
  const updated = model.sources.studio.getSnapshot().drafts.find((d) => d.id === draftId)!;
  expect(updated.blocks?.some((b) => b.html?.includes("<ul><li><strong>Point A:</strong>"))).toBe(true);
  expect(updated.blocks?.filter((b) => b.cover)).toEqual([
    expect.objectContaining({ caption: "A cycle", media: expect.objectContaining({ cid: "bafkoriginal" }) }),
  ]);
});

async function articleDraft(model: {
  createDraft(text: string): Promise<string>;
  saveDraft(draft: PostDraft): Promise<unknown>;
  sources: PostModel["sources"];
}): Promise<string> {
  const draftId = await model.createDraft("Paragraph one");
  const baseDraft = model.sources.studio.getSnapshot().drafts.find((d) => d.id === draftId)!;
  await model.saveDraft({
    ...baseDraft,
    format: "article",
    title: "Rough Talk",
    blocks: [{ id: "p1", kind: "paragraph", text: "First spoken paragraph." }],
  });
  return draftId;
}

test("post.polishArticle refuses a used-up city allowance instead of calling personal AI", async () => {
  let aiCalls = 0;
  const agentSvc: FakeService = async () => {
    throw failure("full", "the allowance for this period is used up; try again later", "agent", "start");
  };
  const aiSvc: FakeService = async () => {
    aiCalls += 1;
    return { text: "{}", model: "personal", tokens: 1, cut: false };
  };
  const device = start(postApp, { me: ADA, now: NOW, services: { demos: agentSvc, ai: aiSvc } });
  const model = drivePost(device.model<PostModel>("post"));
  await device.settle();
  const draftId = await articleDraft(model);
  await expect(model.polishArticle(draftId)).rejects.toThrow(/Turn on personal AI in Settings/);
  expect(aiCalls).toBe(0);
});

test("post.polishArticle uses an already chosen personal AI source after the city allowance is used up", async () => {
  let aiCalls = 0;
  const agentSvc: FakeService = async () => {
    throw failure("full", "the city's allowance for this period is used up; try again later", "agent", "start");
  };
  const aiSvc: FakeService = async () => {
    aiCalls += 1;
    return {
      text: JSON.stringify({
        title: "Personal Key Recap",
        lead: "Written with the member's own key.",
        blocks: [{ kind: "paragraph", text: "The city allowance was already used up." }],
      }),
      model: "personal-model",
      tokens: 12,
      cut: false,
    };
  };
  const directory = cell<ServiceDirectorySnapshot>({
    phase: "ready",
    directoryMode: "authenticated",
    authState: "authenticated",
    did: ADA,
    city: "did:zu:city",
    ownerEpoch: 0,
    credentialGeneration: 0,
    services: ["demos", "ai"],
    active: { demos: "city", ai: "personal-ai" },
    updatedAt: NOW,
  });
  const device = start(
    {
      ...postApp,
      apply(ctx: Parameters<typeof postApp.apply>[0]) {
        ctx.provide("domain.services", directory);
        postApp.apply(ctx);
      },
    },
    { me: ADA, now: NOW, services: { demos: agentSvc, ai: aiSvc } },
  );
  const model = drivePost(device.model<PostModel>("post"));
  await device.settle();
  const draftId = await articleDraft(model);
  const res = await model.polishArticle(draftId);
  expect(aiCalls).toBe(1);
  expect(res.title).toBe("Personal Key Recap");
});

test("post.polishSegment polls svc.demos via threads-get with limit 1 and reads last bot text block", async () => {
  const calls: Array<{ call: string; args: unknown }> = [];
  let pollCount = 0;
  const agentSvc: FakeService = async (call, args) => {
    calls.push({ call, args });
    if (call === "threads-send") return { threadId: "thr_seg_1", state: "running" };
    if (call === "threads-get") {
      pollCount += 1;
      if (pollCount === 1) {
        return {
          thread: {
            threadId: "thr_seg_1",
            botId: "demos",
            ownerDid: ADA,
            title: "Polish",
            state: "running",
            tokens: 40,
            artifactCount: 0,
            createdAt: NOW,
            updatedAt: NOW + 100,
          },
          messages: [],
          cursor: 1,
          hasMoreBefore: false,
          queued: [],
        };
      }
      return {
        thread: {
          threadId: "thr_seg_1",
          botId: "demos",
          ownerDid: ADA,
          title: "Polish",
          state: "idle",
          tokens: 120,
          artifactCount: 0,
          createdAt: NOW,
          updatedAt: NOW + 200,
        },
        messages: [
          {
            seq: 2,
            eventSeq: 2,
            messageId: "msg_thr_seg_1_2",
            threadId: "thr_seg_1",
            role: "bot",
            createdAt: NOW + 200,
            blocksJson: JSON.stringify([{ kind: "text", text: "  Tightened post copy.  " }]),
          },
        ],
        cursor: 2,
        hasMoreBefore: false,
        queued: [],
      };
    }
    return {};
  };

  const device = start(postApp, { me: ADA, now: NOW, services: { demos: agentSvc } });
  const model = drivePost(device.model<PostModel>("post"));
  await device.settle();
  calls.length = 0;

  await expect(model.polishSegment("Rough draft post text.", "polish")).resolves.toBe("Tightened post copy.");
  expect(calls.map((c) => c.call)).toEqual(["threads-send", "threads-get", "threads-get"]);
  expect(calls.filter((c) => c.call === "threads-get").map((c) => c.args)).toEqual([
    { threadId: "thr_seg_1", limit: 1 },
    { threadId: "thr_seg_1", limit: 1 },
  ]);
});
