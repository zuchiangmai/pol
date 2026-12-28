import { ArchiveCredits, archiveCreatorKey, manuscriptProblems, recapBlockId } from "@pol/app-kit";
import { failure, start } from "@pol/app-kit/testing";
import type { DemosMessageBlock, DemosThreadState } from "@pol/contract/svc/demos";
import { blobRef, type ValueMap } from "@pol/zu";
import { expect, test } from "vitest";
import { draftAgentCredit } from "../src/archive-recap.ts";
import { projectChat, selectedDraft } from "../src/chat.ts";
import * as demos from "../src/index.ts";
import type { DemosModel } from "../src/model.ts";
import { createPeerCommandBus, type PeerBusServices } from "./peer-bus.ts";
import { makeWireMessage } from "./test-entries.ts";

const me = "did:zu:reviewer";
const city = "did:zu:city";
const now = 1_000_000;
const event = `${city}~event`;
const slides = `${city}~slides`;
const photo = `${city}~stage`;
const audio = `${city}~take`;
const photoBytes = Uint8Array.from(
  Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAADUlEQVR4nGP4z8DAwAAABQAB/6P8sQAAAABJRU5ErkJggg==", "base64"),
);
const slideBytes = Uint8Array.from(
  Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAACCAIAAAD91JpzAAAADUlEQVR4nGNgYGD4DwAAggEA/8b6XwAAAABJRU5ErkJggg==", "base64"),
);
const photoCid = blobRef(photoBytes, "image/png").ref.toString();
const slideCid = blobRef(slideBytes, "image/png").ref.toString();
const source = {
  id: "ab".repeat(16),
  event,
  from: [audio, slides, photo],
  durationMs: 90_000,
  presentation: "deck-cid",
  slideCount: 5,
  transcript: "caption-cid",
  audio: "part-2",
  recordingParts: [
    { cid: "part-1", offset: 0 },
    { cid: "part-2", offset: 50000 },
  ],
  parts: [{ cid: "part-2", mime: "audio/wav", offset: 50_000 }],
  reviewOnly: true,
  pictures: [
    { ref: photo, cid: photoCid, mime: "image/png", size: photoBytes.length },
    { ref: slides, cid: slideCid, mime: "image/png", size: slideBytes.length, slide: 3 },
  ],
};
const item = (edition: string, blocks: readonly object[]) => ({
  id: edition,
  kind: "post_article",
  title: edition === "story" ? "How clocks drift" : "Recording",
  summary: "Summary",
  createdAt: now - 1,
  body: JSON.stringify({ edition, lead: "An experiment.", blocks }),
});
const story = item("story", [
  { kind: "image", cid: photoCid, cover: true },
  { kind: "heading", text: "Measuring time", timeLabel: "0:24", slide: 2 },
  { kind: "paragraph", text: "  Light   and darkness.", marks: [[2, 7]], links: [{ start: 14, end: 22, href: "https://example.org/sky" }] },
  { kind: "image", cid: slideCid, caption: "A real chart", slide: 3 },
  { kind: "quote", timeLabel: "0:47", text: "One more day." },
]);
const manuscript = item("manuscript", [{ kind: "paragraph", text: "Good morning", timeLabel: "0:02" }]);
const deliverables = [manuscript, story];
const request = { job: "demo-job", deliverableId: "story", lang: "en" };

interface MockThreadSnap {
  readonly thread: {
    readonly threadId: string;
    readonly botId: string;
    readonly ownerDid: string;
    readonly title: string;
    readonly state: DemosThreadState;
    readonly tokens: number;
    readonly artifactCount: number;
    readonly origin?: {
      readonly kind: "chat" | "routine" | "event";
      readonly routineId?: string;
      readonly triggerJson?: string;
      readonly verified: boolean;
    };
    readonly error?: string;
    readonly errorKind?: string;
    readonly createdAt: number;
    readonly updatedAt: number;
  };
  readonly messages: readonly ReturnType<typeof makeWireMessage>[];
  readonly cursor: number;
  readonly hasMoreBefore: boolean;
  readonly queued: readonly never[];
  readonly deliverables: readonly Record<string, unknown>[];
}

function makeThreadSnap(opts: {
  readonly threadId?: string;
  readonly botId?: string;
  readonly ownerDid?: string;
  readonly title?: string;
  readonly state?: DemosThreadState;
  readonly tokens?: number;
  readonly origin?: MockThreadSnap["thread"]["origin"];
  readonly error?: string;
  readonly deliverables?: readonly Record<string, unknown>[];
  readonly messages?: readonly ReturnType<typeof makeWireMessage>[];
  readonly createdAt?: number;
  readonly updatedAt?: number;
}): MockThreadSnap {
  const threadId = opts.threadId ?? request.job;
  const delivs = opts.deliverables ?? deliverables;
  const createdAt = opts.createdAt ?? now - 5;
  const updatedAt = opts.updatedAt ?? now - 1;
  const messages =
    opts.messages ??
    delivs.map((d, i) =>
      makeWireMessage({
        threadId,
        seq: i + 1,
        role: "bot",
        at: Number(d.createdAt ?? updatedAt),
        blocks: [
          {
            kind: "artifact",
            artifactId: String(d.id),
            name: String(d.title ?? d.id),
            version: 1,
            mime: "application/json",
            artifactKind: String(d.kind ?? "post_article"),
            description: String(d.summary ?? ""),
            sizeBytes: String(d.body ?? "").length,
          },
        ],
      }),
    );
  return {
    thread: {
      threadId,
      botId: opts.botId ?? "content",
      ownerDid: opts.ownerDid ?? me,
      title: opts.title ?? "How clocks drift",
      state: opts.state ?? "idle",
      tokens: opts.tokens ?? 123,
      artifactCount: delivs.length,
      ...(opts.origin ? { origin: opts.origin } : {}),
      ...(opts.error !== undefined ? { error: opts.error } : {}),
      createdAt,
      updatedAt,
    },
    messages,
    cursor: Number(messages.at(-1)?.eventSeq ?? 0),
    hasMoreBefore: false,
    queued: [],
    deliverables: delivs,
  };
}

const remote = makeThreadSnap({
  origin: { kind: "routine", triggerJson: JSON.stringify({ manual: true, recap: source }), verified: true },
});

const expectedWork = `recap-${recapBlockId(`${event}\0${audio}`).slice(0, 32)}`;
const expectedId = recapBlockId(`work:${expectedWork}`);
const code = expectedId.slice(0, 10);
const archived = {
  id: expectedId,
  code,
  channelId: recapBlockId(event),
  created: true,
  articleCreated: true,
  pending: true,
  delivery: { state: "verifying", total: 3, body: expect.stringMatching(/^baf/), images: [photoCid, slideCid], waiting: [], failed: [] },
  lang: "en",
  sections: 1,
  href: `/archive/b/${code}?article=en`,
};

async function readStoredArticleJson(device: ReturnType<typeof start>, cid: string) {
  const bytes = await device.ctx.files.read(cid);
  if (!bytes) throw new Error(`Missing stored article JSON: ${cid}`);
  return JSON.parse(new TextDecoder().decode(bytes));
}

async function setup(plugins?: string[], initial: MockThreadSnap = remote, who = me) {
  const calls: { app: string; command: string; args: Readonly<Record<string, unknown>>; confirmed: boolean; cached: boolean }[] = [];
  let current: MockThreadSnap | undefined = initial;
  let peer: PeerBusServices | undefined;
  const device = start(demos, {
    city,
    me: who,
    residents: [who],
    roles: ["coordinator"],
    now,
    services: {
      demos: async (call): Promise<ValueMap> => {
        if (call === "settings-get") return { key: "ok" };
        if (call === "threads-get") {
          if (!current) throw new Error("Offline");
          return current as unknown as ValueMap;
        }
        if (call === "threads-list") return { threads: [] };
        if (call === "bots-list") return { bots: [] };
        if (call === "routines-list") return { routines: [] };
        return {};
      },
    },
    commandBus: createPeerCommandBus(() => peer!, {
      onInvoke(app, command, args = {}, options) {
        calls.push({ app, command, args, confirmed: options?.confirmed === true, cached: !!options?.idempotencyKey });
      },
    }),
  });
  peer = device.ctx;
  await device.ctx.files.put(photoBytes, "image/png");
  await device.ctx.files.put(slideBytes, "image/png");
  device.seed(city, { type: "city/role", key: "office", to: city, at: now - 100, body: { who, kind: "coordinator", ok: true } });
  await device.settle();
  const ops = device.model<DemosModel>("demos").commands;
  await ops.saveBot.run({ id: "content", name: "Studio", plugins: plugins ?? ["archive"] });
  const view = await ops.open.run({ job: request.job });
  expect(view.ok && view.data.deliverables.length).toBe(initial.deliverables.length);
  return {
    ops,
    device,
    calls,
    change: (value: MockThreadSnap | undefined) => {
      current = value;
    },
  };
}

test("archiveRecap writes a standalone Recap arc/article without calling archive.composeArticle", async () => {
  const { ops, calls, device } = await setup();
  expect(ops.archiveRecap.confirm).toBe(true);
  expect(await ops.archiveRecap.run(request)).toEqual({ ok: true, data: archived });
  expect(calls).toEqual([
    expect.objectContaining({
      app: "archive",
      command: "saveRecap",
      confirmed: true,
    }),
  ]);
  const records = device.records("arc/article");
  expect(records).toHaveLength(1);
  const savedRecord = records[0];
  expect(savedRecord?.header.key).toBe(`${expectedWork}:en`);
  expect(savedRecord?.body).toMatchObject({
    kind: "recap",
    work: expectedWork,
    title: story.title,
    about: "An experiment.",
    event,
    from: [audio, slides, photo, `${me}~${expectedWork}-fig-3`],
    pages: 5,
    lang: "en",
  });
  expect(savedRecord?.body?.deck).toBeUndefined();
  expect(savedRecord?.body?.agent).toEqual([{ name: "Demos", roleName: "Drafting" }]);
  expect(savedRecord?.body?.creator).toBeUndefined();
  expect(savedRecord?.body?.contributor).toBeUndefined();
  const storedJson = await readStoredArticleJson(device, String(savedRecord?.body?.file));
  expect(storedJson).toMatchObject({
    lang: "en",
    title: story.title,
    lead: "An experiment.",
    sections: [
      {
        title: "Measuring time",
        t: 24000,
        slide: 2,
        paragraphs: [
          { text: "Light and darkness.", marks: [[0, 5]], links: [{ start: 10, end: 18, href: "https://example.org/sky" }] },
          { kind: "figure", slide: 3, text: "A real chart" },
          { kind: "quote", text: "One more day.", t: 47000 },
        ],
      },
    ],
  });
  expect(device.records("arc/item")).toHaveLength(0);
  device.dispose();
});

test("archiveRecap accepts a signer opt-in only, never attribution supplied by an action", async () => {
  const { ops, device } = await setup();
  const forged = { ...request, agent: [{ name: "Other", roleName: "Drafting" }], contributor: [{ did: city }] };
  expect((await ops.archiveRecap.run(forged)).ok).toBe(false);
  expect((await ops.archiveRecap.run({ ...request, editedWithAgent: true })).ok).toBe(false);
  expect(device.records("arc/article")).toHaveLength(0);
  device.dispose();
});

test("an identical Recap retry preserves withdrawn credits, and explicit re-crediting retains Archive corrections", async () => {
  const editor = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
  const { ops, device } = await setup(undefined, { ...remote, thread: { ...remote.thread, ownerDid: editor } }, editor);
  const collaborate = { ...request, editedWithAgent: true };
  expect((await ops.archiveRecap.run(collaborate)).ok).toBe(true);
  const first = device.records("arc/article")[0];
  if (!first) throw new Error("Missing published Recap");
  expect(first.body?.agent).toEqual([{ name: "Demos", roleName: "Drafting", with: [editor] }]);
  device.tick(100);
  const credits = {
    creator: [{ name: "Corrected speaker", roleName: "Speaker" }],
    translator: [{ did: "did:web:translator.example" }],
    creditText: "Translated for the workshop.",
    agent: [{ name: "Translation assistant", roleName: "Translating", with: ["did:web:translator.example"] }],
  };
  const key = archiveCreatorKey(`${editor}~${first.header.key}`, true);
  device.seed(editor, { type: ArchiveCredits.type, key, to: city, at: now + 100, body: { credits } });
  await device.settle();
  device.tick(100);
  const retry = await ops.archiveRecap.run(request);
  expect(retry.ok && !retry.data.created).toBe(true);
  expect(device.records("arc/article")[0]?.cid.toString()).toBe(first.cid.toString());
  device.tick(100);
  expect((await ops.archiveRecap.run(collaborate)).ok).toBe(true);
  expect(device.records("arc/article")[0]?.body).toMatchObject({
    ...credits,
    contributor: [{ did: editor, roleName: "Editor" }],
    agent: [...credits.agent, { name: "Demos", roleName: "Drafting", with: [editor] }],
  });
  device.dispose();
});

test("a revised manuscript keeps a corrected speaker and a real contributor without crediting the signer", async () => {
  const { ops, device } = await setup();
  const key = expectedWork + ":en";
  const credits = { creator: [{ name: "Alice", roleName: "Speaker" }], contributor: [{ name: "Bob", roleName: "Editor" }] };
  device.seed(me, {
    type: "arc/article",
    key,
    to: city,
    at: now - 500,
    body: { kind: "recap", work: expectedWork, event, lang: "en", title: "Prior", file: "prior", size: 200 },
  });
  device.seed(me, { type: ArchiveCredits.type, key: archiveCreatorKey(me + "~" + key, true), to: city, at: now - 400, body: { credits } });
  await device.settle();
  expect((await ops.archiveRecap.run(request)).ok).toBe(true);
  expect(device.records("arc/article")[0]?.body).toMatchObject(credits);
  device.dispose();
});

test("a cached draft, withdrawn or unverified work, changed body, mismatched owner, extra draft or stale source cannot be published", async () => {
  const { ops, device, change } = await setup();
  const { origin: _dropOrigin, ...threadWithoutOrigin } = remote.thread;
  for (const invalid of [
    undefined,
    { ...remote, thread: threadWithoutOrigin },
    { ...remote, thread: { ...remote.thread, ownerDid: city } },
    { ...remote, thread: { ...remote.thread, botId: "another" } },
    { ...remote, thread: { ...remote.thread, state: "stopped" as const } },
    {
      ...remote,
      thread: {
        ...remote.thread,
        origin: { kind: "routine" as const, triggerJson: JSON.stringify({ manual: true, recap: source }), verified: false },
      },
    },
    { ...remote, deliverables: [] },
    { ...remote, deliverables: [story, manuscript, story] },
    { ...remote, deliverables: [manuscript, { ...story, body: story.body.replace("Light", "Nothing") }] },
    {
      ...remote,
      thread: {
        ...remote.thread,
        origin: {
          kind: "routine" as const,
          triggerJson: JSON.stringify({ manual: true, recap: { ...source, event: "other" } }),
          verified: true,
        },
      },
    },
  ]) {
    change(invalid);
    expect((await ops.archiveRecap.run(request)).ok).toBe(false);
  }
  change(remote);
  expect((await ops.archiveRecap.run({ ...request, deliverableId: "manuscript" })).ok).toBe(false);
  expect(device.records("arc/article")).toHaveLength(0);
  expect((await ops.adopt.run({ job: request.job, deliverableId: "story", target: "archive_item" })).ok).toBe(false);
  expect(device.records("arc/item")).toHaveLength(0);
  device.dispose();
});

test("a Bot without Archive cannot publish a Recap to Archive", async () => {
  const { ops, device } = await setup(["post"]);
  expect((await ops.archiveRecap.run(request)).ok).toBe(false);
  expect(device.records("arc/article")).toEqual([]);
  device.dispose();
});

test("archiving a Recap omits legacy subtitle captions from stored arc/article JSON even when historical deliverables carry captions or a verbatim manuscript", async () => {
  const legacyManuscript = {
    ...manuscript,
    body: JSON.stringify({
      edition: "manuscript",
      verbatim: true,
      slideCount: 5,
      cueTimes: [2010, 540, 3610, 320],
      blocks: [
        { kind: "image", cid: slideCid, slide: 3 },
        { kind: "paragraph", timeLabel: "0:02", text: "[0:02] 1 · Good morning.\n[0:02] 2 · Hello." },
      ],
    }),
  };
  const storyWithLegacyCaptions = {
    ...story,
    body: JSON.stringify({
      ...JSON.parse(story.body),
      captions: [
        { t: 2000, d: 500, sp: "1", text: "Good morning." },
        { t: 34000, d: 500, text: "Before the break." },
      ],
    }),
  };
  const { ops, device } = await setup(undefined, {
    ...remote,
    deliverables: [legacyManuscript, storyWithLegacyCaptions],
  });
  expect((await ops.archiveRecap.run(request)).ok).toBe(true);
  const rec = device.records("arc/article")[0];
  const storedJson = await readStoredArticleJson(device, String(rec?.body?.file));
  expect(storedJson).not.toHaveProperty("captions");
  device.dispose();
});

test("the visible headline and summary, first paragraph anchors, images and both audio parts survive a retry", async () => {
  const blocks = [
    { kind: "heading", text: "Light" },
    { kind: "paragraph", timeLabel: "0:05", text: "First interval.", slide: 3 },
    { kind: "image", timeLabel: "0:08", cid: photoCid },
    { kind: "heading", text: "Darkness" },
    { kind: "paragraph", timeLabel: "0:40", text: "Second interval.", slide: 3 },
    { kind: "image", timeLabel: "0:44", cid: slideCid, caption: "Measured values", slide: 3 },
  ];
  const reviewed = {
    ...story,
    title: "Outside heading",
    summary: "Introduction users saw.",
    body: JSON.stringify({ edition: "story", title: "Approved title", blocks }),
  };
  const { ops, device } = await setup(undefined, { ...remote, deliverables: [manuscript, reviewed] });
  const first = await ops.archiveRecap.run(request);
  expect(first.ok && first.data.created).toBe(true);
  const second = await ops.archiveRecap.run(request);
  expect(second.ok && second.data.created).toBe(false);
  const rec = device.records("arc/article")[0];
  const parsed = await readStoredArticleJson(device, String(rec?.body?.file));
  expect(parsed).toMatchObject({
    title: "Approved title",
    lead: reviewed.summary,
    sections: [
      { t: 5000, slide: 3, title: "Light", paragraphs: [{ text: "First interval." }, { t: 8000, photo: recapBlockId(photo) }] },
      { t: 40000, slide: 3, title: "Darkness", paragraphs: [{ text: "Second interval." }, { t: 44000, slide: 3 }] },
    ],
  });
  device.dispose();
});

test("unversioned old drafts remain available to read but cannot be silently applied to new audio", async () => {
  const { recordingParts: _, ...old } = source;
  const { device, ops } = await setup(
    undefined,
    makeThreadSnap({
      origin: { kind: "routine", triggerJson: JSON.stringify({ recap: old }), verified: true },
    }),
  );
  expect((await ops.archiveRecap.run(request)).ok).toBe(false);
  expect(device.records("arc/article")).toHaveLength(0);
  device.dispose();
});

test("a source link is not a substitute for the whole body and a multiline introduction cannot change the headline", async () => {
  const blocks = [
    { kind: "paragraph", timeLabel: "0:05", text: "Actual text." },
    { kind: "image", cid: slideCid, slide: 3 },
    { kind: "paragraph", text: "https://example.org/archive/e/lecture" },
  ];
  for (const lead of ["", "First line.\n# Another title"]) {
    const revised = { ...story, summary: story.title, body: JSON.stringify({ edition: "story", blocks, lead }) };
    const { ops, device } = await setup(undefined, { ...remote, deliverables: [manuscript, revised] });
    const res = await ops.archiveRecap.run(request);
    expect(res.ok).toBe(Boolean(lead));
    if (lead) {
      const rec = device.records("arc/article")[0];
      expect(await readStoredArticleJson(device, String(rec?.body?.file))).toMatchObject({
        title: story.title,
        lead: "First line. # Another title",
        sections: [{ t: 5000 }],
      });
    } else {
      expect(device.records("arc/article")).toHaveLength(0);
    }
    device.dispose();
  }
});

test("slide-less event Recaps save to standalone arc/article without deck, group bilingual editions by work, and link Replay deck when present", async () => {
  const editorDid = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
  const speakerDid = "did:zu:bbbbbbbbbbbbbbbbbbbbbbbb";
  const slidelessSource = {
    id: "cd".repeat(16),
    event: `${speakerDid}~strong-within`,
    from: [`${speakerDid}~audio-only`],
    durationMs: 90_000,
    slideCount: 0,
    transcript: "caption-cid",
    audio: "part-1",
    recordingParts: [{ cid: "part-1", offset: 0 }],
    parts: [{ cid: "part-1", mime: "audio/mp4", offset: 0 }],
    reviewOnly: true,
    pictures: [],
  };
  const enDraft = {
    id: "recap-en",
    kind: "post_article",
    title: "Strength governs metabolic longevity",
    summary: "Resistance training anchors metabolic reserve across aging cohorts.",
    createdAt: now - 2,
    body: JSON.stringify({
      lang: "en",
      lead: "Resistance training anchors metabolic reserve across aging cohorts.",
      blocks: [
        { kind: "heading", level: 2, text: "Muscle mass bounds insulin clearance", timeLabel: "0:12" },
        { kind: "paragraph", text: "Skeletal muscle clears postprandial glucose load in adult cohorts." },
        { kind: "quote", timeLabel: "0:38", text: "Grip strength tracks all-cause survival better than BMI alone." },
      ],
    }),
  };
  const zhDraft = {
    id: "recap-zh",
    kind: "post_article",
    title: "肌力决定代谢储备下限",
    summary: "抗阻训练在衰老队列中维持长期代谢储备。",
    createdAt: now - 1,
    body: JSON.stringify({
      lang: "zh-Hans",
      lead: "抗阻训练在衰老队列中维持长期代谢储备。",
      blocks: [
        { kind: "heading", level: 2, text: "骨骼肌容积决定餐后葡萄糖清除率", timeLabel: "0:12" },
        { kind: "paragraph", text: "成人队列中骨骼肌承担餐后主要的葡萄糖摄取与清除。" },
        { kind: "quote", timeLabel: "0:38", text: "握力对全因生存期的预测力高于单纯体重指数。" },
      ],
    }),
  };
  const slidelessRemote = makeThreadSnap({
    ownerDid: editorDid,
    origin: { kind: "routine", triggerJson: JSON.stringify({ manual: true, recap: slidelessSource }), verified: true },
    deliverables: [enDraft, zhDraft],
  });
  const { ops, device } = await setup(undefined, slidelessRemote, editorDid);
  device.seed(speakerDid, {
    type: "ev/event",
    key: "strong-within",
    to: city,
    at: now - 500,
    body: {
      title: "Strong From Within",
      start: now - 400,
      end: now - 200,
      place: "Main Hall",
      about: "Resistance training mechanisms",
      agenda: [{ at: now - 400, title: "Keynote", who: "Dr. Lin", by: speakerDid }],
    },
  });
  await device.settle();

  const wrongLanguage = await ops.archiveRecap.run({ job: request.job, deliverableId: "recap-en", lang: "zh-Hans" });
  expect(wrongLanguage.ok).toBe(false);
  expect(device.records("arc/article")).toHaveLength(0);
  const savedEn = await ops.archiveRecap.run({ job: request.job, deliverableId: "recap-en", lang: "en", editedWithAgent: true });
  expect(savedEn.ok).toBe(true);
  const retried = await ops.archiveRecap.run({ job: request.job, deliverableId: "recap-en", lang: "en" });
  expect(retried.ok && !retried.data.created).toBe(true);
  const savedZh = await ops.archiveRecap.run({ job: request.job, deliverableId: "recap-zh", lang: "zh-Hans" });
  expect(savedZh.ok).toBe(true);

  const slidelessRecords = device.records("arc/article");
  expect(slidelessRecords).toHaveLength(2);
  const enRec = slidelessRecords.find((r) => r.body?.lang === "en");
  const zhRec = slidelessRecords.find((r) => r.body?.lang === "zh-Hans");
  expect(enRec?.body?.work).toBeDefined();
  expect(enRec?.body?.work).toBe(zhRec?.body?.work);
  expect(enRec?.body?.kind).toBe("recap");
  expect(enRec?.body?.deck).toBeUndefined();
  expect(enRec?.body?.slides).toBeUndefined();
  expect(enRec?.body?.pages).toBeUndefined();
  expect(enRec?.body?.creator).toEqual([{ did: speakerDid, name: "Dr. Lin", roleName: "Speaker" }]);
  expect(zhRec?.body?.creator).toEqual(enRec?.body?.creator);
  expect(enRec?.body?.contributor).toEqual([{ did: editorDid, roleName: "Editor" }]);
  expect(enRec?.body?.agent).toEqual([{ name: "Demos", roleName: "Drafting", with: [editorDid] }]);
  expect(zhRec?.body?.agent).toEqual([{ name: "Demos", roleName: "Drafting" }]);
  expect(zhRec?.body?.contributor).toBeUndefined();
  expect(JSON.stringify(enRec?.body?.creator)).not.toContain("Compiler");
  device.dispose();

  const pairedRemote = {
    ...remote,
    thread: { ...remote.thread, ownerDid: editorDid },
  };
  const paired = await setup(undefined, pairedRemote, editorDid);
  paired.device.seed(city, {
    type: "arc/deck",
    key: "slides",
    to: city,
    at: now - 300,
    body: {
      event,
      take: audio,
      title: "Clocks Replay",
      pages: 5,
      files: [{ cid: "deck-cid", type: "application/pdf", size: 2048, name: "clocks.pptx.pdf" }],
    },
  });
  await paired.device.settle();
  const savedPaired = await paired.ops.archiveRecap.run(request);
  expect(savedPaired.ok).toBe(true);
  const pairedRec = paired.device.records("arc/article")[0];
  expect(pairedRec?.body).not.toHaveProperty("deck");
  expect(pairedRec?.body).toMatchObject({
    kind: "recap",
    work: expectedWork,
    pages: 5,
    slides: { cid: "deck-cid", type: "application/pdf", size: 2048, name: "clocks.pptx.pdf" },
    agent: [{ name: "Demos", roleName: "Drafting" }],
  });
  expect(pairedRec?.body).not.toHaveProperty("creator");
  expect(pairedRec?.body?.contributor).toBeUndefined();
  paired.device.dispose();
});

test("a conversation opens its writing job in the background and only a confirmed personal Post import counts as saved", async () => {
  const calls: unknown[] = [];
  const parent = makeThreadSnap({
    threadId: "parent",
    botId: "demos",
    ownerDid: me,
    title: "Write it",
    deliverables: [],
    messages: [makeWireMessage({ threadId: "parent", seq: 1, role: "user", at: now - 10, blocks: [{ kind: "text", text: "Write it" }] })],
    createdAt: now - 10,
    updatedAt: now,
  });
  const child = makeThreadSnap({
    threadId: request.job,
    botId: "demos",
    ownerDid: me,
    title: "How clocks drift",
    origin: { kind: "routine", triggerJson: JSON.stringify({ parentJob: "parent", manual: true, recap: source }), verified: true },
    deliverables: [story],
    messages: [
      makeWireMessage({
        threadId: request.job,
        seq: 1,
        role: "user",
        at: now - 4,
        blocks: [{ kind: "text", text: "Private editorial brief" }],
      }),
      makeWireMessage({
        threadId: request.job,
        seq: 2,
        role: "bot",
        at: now - 1,
        blocks: [
          {
            kind: "artifact",
            artifactId: story.id,
            name: story.title,
            version: 1,
            mime: "application/json",
            artifactKind: story.kind,
            description: story.summary,
            sizeBytes: story.body.length,
          },
        ],
      }),
    ],
    createdAt: now - 5,
    updatedAt: now - 1,
  });
  let readback = false;
  let authorized = true;
  const device = start(demos, {
    city,
    me,
    roles: ["coordinator"],
    now,
    services: {
      demos: async (call, args): Promise<ValueMap> => {
        if (call === "settings-get") {
          if (!authorized) throw failure("deny");
          return { key: "ok" };
        }
        if (call === "threads-get") return (args.threadId === "parent" ? parent : child) as unknown as ValueMap;
        if (call === "threads-list") return { threads: [parent.thread, child.thread] } as unknown as ValueMap;
        if (call === "bots-list") return { bots: [] };
        if (call === "routines-list") return { routines: [] };
        return {};
      },
    },
    commandBus: {
      async listApps() {
        return [];
      },
      async describeApp() {
        return undefined;
      },
      async invoke(app, command, args) {
        calls.push([app, command, args]);
        return { ok: true as const, data: readback ? { draftId: "my-draft" } : {} };
      },
    },
  });
  try {
    const model = device.model<DemosModel>("demos");
    const ops = model.commands;
    const article = () => model.sources.state.getSnapshot().libraryTasks.find((t) => t.job === request.job);
    await ops.open.run({ job: "parent" });
    await device.settle();
    expect(calls).toEqual([["post", "syncRecaps", { job: request.job, wait: true }]]);
    expect(article()?.postDraftId).toBeUndefined();
    expect(model.sources.state.getSnapshot().active?.job).toBe("parent");
    const current = model.sources.state.getSnapshot();
    expect(
      projectChat(current.active, current.libraryTasks)
        .rows.filter((row) => row.turn.kind === "deliverable")
        .map((row) => row.task.job),
    ).toEqual([request.job]);
    expect(selectedDraft(current.active, article(), { job: request.job, deliverableId: story.id })?.title).toBe(story.title);
    await ops.configure.run({ disabledPlugins: ["post"] });
    await ops.configure.run({ refresh: true });
    await device.settle();
    expect(calls).toHaveLength(1);
    await ops.configure.run({ disabledPlugins: ["archive"] });
    await device.settle();
    expect(calls).toHaveLength(1);
    await ops.configure.run({ disabledPlugins: [] });
    await device.settle();
    expect(calls).toHaveLength(2);
    expect(article()?.postDraftId).toBeUndefined();
    authorized = false;
    device.as(me, []);
    await device.settle();
    expect(article()).toBeUndefined();
    readback = true;
    authorized = true;
    device.as(me, ["coordinator"]);
    await device.settle();
    await device.settle();
    expect(article()?.postDraftId).toBe("my-draft");
    await ops.configure.run({ refresh: true });
    await device.settle();
    expect(calls).toHaveLength(3);
    expect(article()?.postDraftId).toBe("my-draft");
    await ops.configure.run({ disabledPlugins: ["post"] });
    await ops.open.run({ job: request.job });
    await device.settle();
    expect(calls).toHaveLength(3);
    expect(device.records("demos/receipt")).toHaveLength(0);
  } finally {
    device.dispose();
  }
});

test("foreground chat Recap preserves captions, figures, Speaker and agent credits, and separate Replay action prompts", async () => {
  const { isRecapDeliverable, recapSourceFor } = await import("../src/client/shared.ts");
  const { materialRequest } = await import("../src/client/event-message.tsx");
  const { deliverableToMarkdown } = await import("../src/model.ts");

  const t = ((k: string) => k) as import("../src/client/shared.ts").DemosTranslator;
  expect(materialRequest("create", t)).toContain("draft an independent 7:2:1 Recap");
  expect(materialRequest("create", t)).not.toContain("Pair slides and audio as a Replay");
  expect(materialRequest("replay", t)).toContain("propose creating a Replay");

  const png1x1 = Uint8Array.from(
    Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC", "base64"),
  );
  const editorDid = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
  const speakerDid = "did:zu:bbbbbbbbbbbbbbbbbbbbbbbb";
  const fgJobId = "fg-chat-job";
  let fgRemote = makeThreadSnap({
    threadId: fgJobId,
    botId: "content",
    ownerDid: editorDid,
    title: "整理这场活动并配现场图",
    tokens: 200,
    deliverables: [],
    messages: [
      makeWireMessage({
        threadId: fgJobId,
        seq: 1,
        role: "user",
        at: now - 10,
        blocks: [{ kind: "text", text: "整理这场活动并配现场图" }],
      }),
    ],
    createdAt: now - 10,
    updatedAt: now - 1,
  });

  let fgPeer: PeerBusServices | undefined;
  const device = start(demos, {
    city,
    me: editorDid,
    residents: [editorDid, speakerDid],
    roles: ["coordinator"],
    now,
    services: {
      demos: async (call): Promise<ValueMap> => {
        if (call === "settings-get") return { key: "ok" };
        if (call === "threads-get") return fgRemote as unknown as ValueMap;
        if (call === "threads-list") return { threads: [] };
        if (call === "bots-list") return { bots: [] };
        if (call === "routines-list") return { routines: [] };
        return {};
      },
    },
    commandBus: createPeerCommandBus(() => fgPeer!),
  });
  fgPeer = device.ctx;

  try {
    device.seed(city, {
      type: "ev/event",
      key: "event",
      to: city,
      at: now - 500,
      body: {
        title: "Clocks Talk",
        start: now - 400,
        end: now - 200,
        place: "Hall",
        tz: "UTC",
        about: "",
        agenda: [{ at: now - 400, title: "Keynote", who: "Dr. Lin", by: speakerDid }],
      },
    });
    const coverPhotoBlob = await device.ctx.files.put(
      Uint8Array.from(
        Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAADUlEQVR4nGP4z8DAwAAABQAB/6P8sQAAAABJRU5ErkJggg==", "base64"),
      ),
      "image/png",
    );
    const photoBlob = await device.ctx.files.put(png1x1, "image/png");
    const slideFigBlob = await device.ctx.files.put(
      Uint8Array.from(
        Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAACCAIAAAD91JpzAAAADUlEQVR4nGNgYGD4DwAAggEA/8b6XwAAAABJRU5ErkJggg==", "base64"),
      ),
      "image/png",
    );
    const deckPdfBlob = { cid: "deck-pdf-cid", size: 2048 };
    const coverRef = `${city}~cover-stage`;

    device.seed(city, {
      type: "arc/file",
      key: "cover-stage",
      to: city,
      at: now - 355,
      body: {
        event,
        kind: "image",
        title: "Cover Photo",
        w: 2,
        h: 1,
        file: { cid: coverPhotoBlob.cid, type: "image/png", size: coverPhotoBlob.size, name: "DSC000.png", blob: coverPhotoBlob.ref },
      },
    });

    device.seed(city, {
      type: "arc/file",
      key: "stage",
      to: city,
      at: now - 350,
      body: {
        event,
        kind: "image",
        title: "Room Photo",
        w: 1,
        h: 1,
        file: { cid: photoBlob.cid, type: "image/png", size: photoBlob.size, name: "DSC001.png", blob: photoBlob.ref },
      },
    });
    device.seed(city, {
      type: "arc/file",
      key: "slides",
      to: city,
      at: now - 340,
      body: {
        event,
        kind: "file",
        title: "Clocks Slides",
        file: { cid: deckPdfBlob.cid, type: "application/pdf", size: deckPdfBlob.size, name: "clocks.pptx.pdf" },
      },
    });

    const fgSource = {
      id: "cd".repeat(16),
      event,
      recording: audio,
      from: [audio, slides, coverRef, photo],
      durationMs: 90_000,
      presentation: deckPdfBlob.cid,
      presentationFile: { cid: deckPdfBlob.cid, mime: "application/pdf", size: deckPdfBlob.size, name: "clocks.pptx.pdf" },
      slideCount: 7,
      transcript: "caption-cid",
      pictures: [
        { ref: coverRef, cid: coverPhotoBlob.cid, mime: "image/png", size: coverPhotoBlob.size },
        { ref: photo, cid: photoBlob.cid, mime: "image/png", size: photoBlob.size },
      ],
    };

    const fgRecapDeliverable = {
      id: "dlv_fg_recap",
      kind: "post_article" as const,
      title: "时钟漂移与相位锁定边界",
      summary: "现场整理稿",
      createdAt: now - 2,
      blobs: [
        { path: "inputs/visual-1.png", cid: coverPhotoBlob.cid, mime: "image/png", size: coverPhotoBlob.size, alt: "活动封面" },
        { path: "inputs/visual-2.png", cid: photoBlob.cid, mime: "image/png", size: photoBlob.size, alt: "活动现场" },
        { path: "work/deck/slide-004.png", cid: slideFigBlob.cid, mime: "image/png", size: slideFigBlob.size },
      ],
      body: JSON.stringify({
        workKind: "recap",
        eventRef: event,
        lang: "zh-Hans",
        slideCount: 7,
        subtitle: "两组时钟的温漂差异",
        lead: "相位锁定取决于温漂补偿。",
        recap: fgSource,
        blocks: [
          {
            kind: "image",
            cid: coverPhotoBlob.cid,
            mime: "image/png",
            size: coverPhotoBlob.size,
            cover: true,
            caption: "Should be stripped",
          },
          { kind: "heading", level: 2, text: "温漂补偿机制" },
          { kind: "paragraph", text: "实验对比了两组晶振。" },
          {
            kind: "image",
            cid: slideFigBlob.cid,
            mime: "image/png",
            size: slideFigBlob.size,
            slide: 4,
            alt: "两条曲线",
            caption: "图 4：温漂曲线",
          },
          { kind: "image", cid: photoBlob.cid, mime: "image/png", size: photoBlob.size },
        ],
      }),
    };

    const fgEssayDeliverable = {
      id: "dlv_fg_essay",
      kind: "post_article" as const,
      title: "时间计量的哲学随笔",
      summary: "独立原创文章",
      createdAt: now - 1,
      blobs: [],
      body: JSON.stringify({
        workKind: "article",
        lang: "zh-Hans",
        lead: "一篇不绑定任何活动的原创文章。",
        blocks: [{ kind: "paragraph", text: "独立随笔正文。" }],
      }),
    };

    const rawTranscriptRecap = {
      id: "dlv_raw_recap",
      kind: "post_article" as const,
      title: "无活动粘贴逐字稿整理",
      summary: "纯逐字稿整理",
      createdAt: now - 1,
      blobs: [],
      body: JSON.stringify({
        workKind: "recap",
        speakers: ["Dr. Lin"],
        lang: "zh-Hans",
        lead: "粘贴逐字稿的核心论点。",
        blocks: [{ kind: "paragraph", text: "核心机制段落。" }],
      }),
    };

    fgRemote = makeThreadSnap({
      threadId: fgJobId,
      botId: "content",
      ownerDid: editorDid,
      title: "整理这场活动并配现场图",
      tokens: 200,
      deliverables: [fgRecapDeliverable, fgEssayDeliverable, rawTranscriptRecap],
      messages: [
        makeWireMessage({
          threadId: fgJobId,
          seq: 1,
          role: "user",
          at: now - 10,
          blocks: [{ kind: "text", text: "整理这场活动并配现场图" }],
        }),
        makeWireMessage({
          threadId: fgJobId,
          seq: 2,
          role: "bot",
          at: now - 2,
          blocks: [
            {
              kind: "artifact",
              artifactId: fgRecapDeliverable.id,
              name: fgRecapDeliverable.title,
              version: 1,
              mime: "application/json",
              artifactKind: fgRecapDeliverable.kind,
              description: fgRecapDeliverable.summary,
              sizeBytes: fgRecapDeliverable.body.length,
            },
          ],
        }),
      ],
      createdAt: now - 10,
      updatedAt: now - 1,
    });
    await device.settle();

    const model = device.model<DemosModel>("demos");
    await model.commands.saveBot.run({ id: "content", name: "Content", plugins: ["archive", "post"] });
    const opened = await model.commands.open.run({ job: fgJobId });
    expect(opened.ok).toBe(true);
    const taskDetail =
      model.sources.state.getSnapshot().libraryTasks.find((t) => t.job === fgJobId) ?? model.sources.state.getSnapshot().active;

    expect(isRecapDeliverable(fgRecapDeliverable, taskDetail)).toBe(true);
    expect(isRecapDeliverable(fgEssayDeliverable, taskDetail)).toBe(false);
    expect(isRecapDeliverable(rawTranscriptRecap, taskDetail)).toBe(true);
    expect(recapSourceFor(taskDetail, fgRecapDeliverable)?.slideCount).toBe(7);
    expect(recapSourceFor(taskDetail, fgEssayDeliverable)).toBeUndefined();

    const revMd = deliverableToMarkdown(fgRecapDeliverable, { frontmatter: true });
    expect(revMd).toContain('lang: "zh-Hans"');
    expect(revMd).toContain('subtitle: "两组时钟的温漂差异"');
    expect(revMd).toContain("workKind: recap");
    expect(revMd).toContain(`eventRef: ${JSON.stringify(event)}`);
    expect(deliverableToMarkdown(fgEssayDeliverable, { frontmatter: true })).not.toContain("workKind:");

    const archivedFg = await model.commands.archiveRecap.run({
      job: fgJobId,
      deliverableId: fgRecapDeliverable.id,
      lang: "zh-Hans",
    });
    expect(archivedFg.ok).toBe(true);

    const artRecs = device.records("arc/article");
    expect(artRecs).toHaveLength(1);
    expect(artRecs[0]?.body).not.toHaveProperty("deck");
    expect(artRecs[0]?.body).toMatchObject({
      kind: "recap",
      event,
      pages: 7,
      slides: { cid: deckPdfBlob.cid, type: "application/pdf", size: deckPdfBlob.size, name: "clocks.pptx.pdf" },
      creator: [{ name: "Dr. Lin", roleName: "Speaker" }],
      agent: [{ name: "Demos", roleName: "Drafting" }],
    });
    const figFiles = device.records("arc/file").filter((r) => r.header.key.endsWith("-fig-4"));
    expect(figFiles).toHaveLength(1);
    expect(figFiles[0]?.body?.event).toBeUndefined();

    const storedMs = await readStoredArticleJson(device, String(artRecs[0]?.body?.file));
    expect(storedMs).toMatchObject({ subtitle: "两组时钟的温漂差异", lead: "相位锁定取决于温漂补偿。" });
    const figParas = storedMs.sections[0].paragraphs.filter((p: { kind?: string }) => p.kind === "figure");
    expect(figParas).toEqual([
      { t: 0, kind: "figure", slide: 4, text: "图 4：温漂曲线", alt: "两条曲线", cid: slideFigBlob.cid, mime: "image/png", w: 1, h: 2 },
      { t: 0, kind: "figure", photo: recapBlockId(photo), text: "", cid: photoBlob.cid, mime: "image/png", w: 1, h: 1 },
    ]);

    const adoptedDraft = await model.commands.adopt.run({
      job: fgJobId,
      deliverableId: fgRecapDeliverable.id,
      target: "post_draft",
    });
    expect(adoptedDraft.ok).toBe(true);
    const postDrafts = await device.ctx.data.read("post/draft");
    expect(postDrafts[0]?.value).toMatchObject({
      subtitle: "两组时钟的温漂差异",
      workKind: "recap",
      event,
      creator: [{ name: "Dr. Lin", roleName: "Speaker" }],
      agent: [{ name: "Demos", roleName: "Drafting" }],
    });
    const adoptedRecapBlocks = (postDrafts[0]?.value as { blocks?: { kind?: string; slide?: number; caption?: string }[] })?.blocks ?? [];
    expect(adoptedRecapBlocks.find((b) => b.kind === "image" && !b.slide)?.caption).toBeUndefined();
    expect(adoptedRecapBlocks.find((b) => b.kind === "image" && b.slide === 4)?.caption).toBe("图 4：温漂曲线");

    const adoptedEssayDraft = await model.commands.adopt.run({
      job: fgJobId,
      deliverableId: fgEssayDeliverable.id,
      target: "post_draft",
    });
    expect(adoptedEssayDraft.ok).toBe(true);
    const allPostDrafts = await device.ctx.data.read("post/draft");
    expect(allPostDrafts.find((d) => (d.value as { title?: string })?.title === "时间计量的哲学随笔")?.value).toMatchObject({
      workKind: "article",
    });

    const adoptedRawRecap = await model.commands.adopt.run({
      job: fgJobId,
      deliverableId: rawTranscriptRecap.id,
      target: "archive_item",
    });
    expect(adoptedRawRecap.ok).toBe(true);
    const rawArtRec = device.records("arc/article").find((r) => r.body?.title === "无活动粘贴逐字稿整理");
    expect(rawArtRec?.body).toMatchObject({
      kind: "recap",
      creator: [{ name: "Dr. Lin", roleName: "Speaker" }],
      agent: [{ name: "Demos", roleName: "Drafting" }],
    });

    const adoptedEssay = await model.commands.adopt.run({
      job: fgJobId,
      deliverableId: fgEssayDeliverable.id,
      target: "archive_item",
    });
    expect(adoptedEssay.ok).toBe(true);
    const essayArtRec = device.records("arc/article").find((r) => r.body?.title === "时间计量的哲学随笔");
    expect(essayArtRec?.body).toMatchObject({
      kind: "article",
      creator: [{ did: expect.any(String), roleName: "Author" }],
    });
  } finally {
    device.dispose();
  }
});

test("the agent operator and model come from an exact delivery, never from draft text or the most recent model", () => {
  const owner = "did:web:city.example";
  const draft = { ...story, body: JSON.stringify({ ...JSON.parse(story.body), model: "forged", botOwner: owner }) };
  const delivery = { kind: "deliverable", data: JSON.stringify({ ...draft, botOwner: owner, model: "writer-2" }) };
  const task = { owner, events: [delivery] };
  expect(draftAgentCredit(task, draft, owner)).toEqual({
    name: "Demos",
    roleName: "Drafting",
    operator: { type: "Organization", did: owner },
    model: "writer-2",
  });
  expect(draftAgentCredit({ ...task, owner: "did:web:someone.example" }, draft, owner)).not.toHaveProperty("operator");
  expect(draftAgentCredit(task, story, owner)).toEqual({ name: "Demos", roleName: "Drafting" });
  expect(draftAgentCredit({ owner, events: [] }, draft, owner)).toEqual({ name: "Demos", roleName: "Drafting" });
});

test("an unsolicited city assignment imports once without taking over a host's first conversation", async () => {
  const calls: unknown[] = [];
  const assignment = makeThreadSnap({
    threadId: request.job,
    botId: "demos",
    ownerDid: me,
    title: "Prepare a Recap",
    origin: {
      kind: "routine",
      triggerJson: JSON.stringify({
        cityEditorial: true,
        manual: false,
        article: { language: "en", subtitleLanguages: [] },
        recap: source,
      }),
      verified: true,
    },
    deliverables: [story],
    messages: [
      makeWireMessage({
        threadId: request.job,
        seq: 1,
        role: "bot",
        at: now - 2,
        blocks: [
          {
            kind: "artifact",
            artifactId: story.id,
            name: story.title,
            version: 1,
            mime: "application/json",
            artifactKind: story.kind,
            description: story.summary,
            sizeBytes: story.body.length,
          },
        ],
      }),
    ],
    createdAt: now - 5,
    updatedAt: now - 1,
  });
  const device = start(demos, {
    city,
    me,
    roles: ["coordinator"],
    now,
    services: {
      demos: async (call): Promise<ValueMap> => {
        if (call === "settings-get") return { key: "ok" };
        if (call === "threads-get") return assignment as unknown as ValueMap;
        if (call === "threads-list") return { threads: [assignment.thread] } as unknown as ValueMap;
        if (call === "bots-list") return { bots: [] };
        if (call === "routines-list") return { routines: [] };
        return {};
      },
    },
    commandBus: {
      async listApps() {
        return [];
      },
      async describeApp() {
        return undefined;
      },
      async invoke(app, command, args) {
        calls.push([app, command, args]);
        return { ok: true as const, data: { draftId: "recap-verified-en" } };
      },
    },
  });
  try {
    const model = device.model<DemosModel>("demos");
    await device.settle();
    await model.commands.configure.run({ refresh: true });
    await device.settle();
    const view = model.sources.state.getSnapshot();
    expect(calls.filter((c) => Array.isArray(c) && c[1] === "syncRecaps")).toEqual([
      ["post", "syncRecaps", { job: request.job, wait: true }],
    ]);
    expect(view.libraryTasks.find((task) => task.job === request.job)?.postDraftId).toBe("recap-verified-en");
    expect(view.active?.job).not.toBe(request.job);
    const chat = projectChat(view.active, view.libraryTasks, { owner: me, bot: "demos" });
    expect(chat.rows.map((row) => row.turn.kind)).toEqual(["deliverable"]);
    expect(device.records("arc/article")).toHaveLength(0);
  } finally {
    device.dispose();
  }
});

test("followUp child Recap failures produce zero status rows in projectChat, while standalone Recap failures keep status and resume with disabledPlugins or custom bot.plugins", async () => {
  const parentJob = "chat-parent";
  const followUpChildJob = "recap-child-followup";
  const standaloneJob = "recap-standalone";
  const sendCalls: unknown[] = [];

  const parentSnap = makeThreadSnap({
    threadId: parentJob,
    botId: "content",
    ownerDid: me,
    title: "Draft the talk recap",
    tokens: 40,
    deliverables: [],
    messages: [
      makeWireMessage({
        threadId: parentJob,
        seq: 1,
        role: "user",
        at: now - 10,
        blocks: [{ kind: "text", text: "Draft the talk recap" }],
      }),
      makeWireMessage({
        threadId: parentJob,
        seq: 2,
        role: "bot",
        at: now - 8,
        blocks: [{ kind: "text", text: "Started drafting." }],
      }),
      makeWireMessage({
        threadId: parentJob,
        seq: 3,
        role: "bot",
        at: now - 3,
        blocks: [{ kind: "text", text: "Drafting failed. Reply to retry." }],
      }),
    ],
    createdAt: now - 10,
    updatedAt: now - 3,
  });

  const followUpChildSnap = makeThreadSnap({
    threadId: followUpChildJob,
    botId: "content",
    ownerDid: me,
    title: "Internal recap brief",
    state: "failed",
    tokens: 0,
    error: "OpenRouter failed (400)",
    origin: {
      kind: "routine",
      triggerJson: JSON.stringify({
        parentJob,
        manual: true,
        followUp: true,
        recap: source,
        article: { language: "en", subtitleLanguages: [] },
      }),
      verified: false,
    },
    deliverables: [],
    messages: [
      makeWireMessage({
        threadId: followUpChildJob,
        seq: 1,
        role: "user",
        at: now - 9,
        blocks: [{ kind: "text", text: "Internal recap brief" }],
      }),
      makeWireMessage({
        threadId: followUpChildJob,
        seq: 2,
        role: "bot",
        at: now - 6,
        blocks: [{ kind: "error", summary: "First failure" } as DemosMessageBlock],
      }),
      makeWireMessage({
        threadId: followUpChildJob,
        seq: 3,
        role: "bot",
        at: now - 5,
        blocks: [{ kind: "error", summary: "OpenRouter failed (400)" } as DemosMessageBlock],
      }),
    ],
    createdAt: now - 9,
    updatedAt: now - 5,
  });

  const standaloneSnap = makeThreadSnap({
    threadId: standaloneJob,
    botId: "content",
    ownerDid: me,
    title: "Prepare one event article",
    state: "failed",
    tokens: 0,
    error: "The assistant took too long to connect. Try again.",
    origin: {
      kind: "routine",
      triggerJson: JSON.stringify({
        manual: true,
        followUp: false,
        recap: source,
        article: { language: "en", subtitleLanguages: [] },
      }),
      verified: false,
    },
    deliverables: [],
    messages: [
      makeWireMessage({
        threadId: standaloneJob,
        seq: 1,
        role: "user",
        at: now - 7,
        blocks: [{ kind: "text", text: "Prepare one event article" }],
      }),
      makeWireMessage({
        threadId: standaloneJob,
        seq: 2,
        role: "bot",
        at: now - 2,
        blocks: [{ kind: "error", summary: "The assistant took too long to connect. Try again." } as DemosMessageBlock],
      }),
    ],
    createdAt: now - 7,
    updatedAt: now - 2,
  });

  const device = start(demos, {
    city,
    me,
    residents: [me],
    roles: ["coordinator"],
    now,
    services: {
      demos: async (call, input): Promise<ValueMap> => {
        if (call === "settings-get") return { key: "ok" };
        if (call === "threads-list") return { threads: [] };
        if (call === "bots-list") return { bots: [] };
        if (call === "routines-list") return { routines: [] };
        if (call === "threads-get") {
          if (input.threadId === parentJob) return parentSnap as unknown as ValueMap;
          if (input.threadId === followUpChildJob) return followUpChildSnap as unknown as ValueMap;
          if (input.threadId === standaloneJob) return standaloneSnap as unknown as ValueMap;
        }
        if (call === "threads-send") {
          sendCalls.push(input);
          return { threadId: String(input.threadId), state: "running" };
        }
        return {};
      },
    },
  });
  device.seed(city, { type: "city/role", key: "office", to: city, at: now - 100, body: { who: me, kind: "coordinator", ok: true } });
  try {
    await device.settle();
    const model = device.model<DemosModel>("demos");
    await model.commands.saveBot.run({ id: "content", name: "Studio", plugins: ["archive", "post"] });
    await model.commands.configure.run({ disabledPlugins: ["spaces"] });
    await model.commands.open.run({ job: followUpChildJob });
    await model.commands.open.run({ job: parentJob });
    await device.settle();

    const snap = model.sources.state.getSnapshot();
    const followUpChat = projectChat(
      snap.libraryTasks.find((t) => t.job === parentJob),
      snap.libraryTasks.filter((t) => t.job === parentJob || t.job === followUpChildJob),
    );
    expect(followUpChat.rows.filter((row) => row.turn.kind === "status")).toEqual([]);
    expect(followUpChat.rows.flatMap((row) => (row.turn.kind === "assistant" ? [row.turn.text] : []))).toEqual([
      "Started drafting.",
      "Drafting failed. Reply to retry.",
    ]);

    const openedStandalone = await model.commands.open.run({ job: standaloneJob });
    expect(openedStandalone).toMatchObject({ ok: true, data: { resumeSeq: 2 } });
    const standaloneTask = model.sources.state.getSnapshot().libraryTasks.find((t) => t.job === standaloneJob);
    const standaloneChat = projectChat(standaloneTask, standaloneTask ? [standaloneTask] : []);
    expect(standaloneChat.rows.filter((row) => row.turn.kind === "status")).toHaveLength(1);

    const resumed = await model.commands.resume.run({ job: standaloneJob, seq: 2 });
    expect(resumed).toEqual({ ok: true, data: { job: standaloneJob, state: "running" } });
    expect(sendCalls).toEqual([
      { requestId: expect.any(String), threadId: standaloneJob, owner: me, bot: "content", text: "/resume 2", soul: "" },
    ]);
  } finally {
    device.dispose();
  }
});

test("manuscriptProblems keeps strict lead and section-heading bounds for Recap while relaxing them for standalone Articles", () => {
  const noLeadOrHeading = {
    title: "Essay Without Lead",
    sections: [
      {
        t: 0,
        slide: 0,
        paragraphs: [{ t: 0, text: "Opening paragraph directly under title." }],
      },
    ],
  };
  const recapProblems = manuscriptProblems(noLeadOrHeading, { pages: 5, durMs: 60_000 });
  expect(recapProblems.some((p) => p.includes("has no introduction"))).toBe(true);
  expect(recapProblems.some((p) => p.includes("has no title"))).toBe(true);
  expect(manuscriptProblems(noLeadOrHeading, { pages: 0, durMs: 0, standalone: true } as Parameters<typeof manuscriptProblems>[1])).toEqual(
    [],
  );
});
