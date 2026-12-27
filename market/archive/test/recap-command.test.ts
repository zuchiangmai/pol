import { ArchiveCredits, archiveCreatorKey, readInteraction, recapBlockId } from "@pol/app-kit";
import { checkCommandSchemas, start } from "@pol/app-kit/testing";
import { blobRef } from "@pol/zu";
import { expect, onTestFinished, test } from "vitest";
import * as archive from "../src/index.ts";
import type { ArchiveModel } from "../src/model.ts";
import { buildRecapCreators } from "../src/recap.ts";

const CITY_DID = "did:zu:cccccccccccccccccccccccc";
const COORD_DID = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
const OTHER_COORD_DID = "did:zu:dddddddddddddddddddddddd";
const SPEAKER_DID = "did:zu:bbbbbbbbbbbbbbbbbbbbbbbb";
const NOW = 1_700_000_000;

const PNG_2X1 = Uint8Array.from(
  Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAADUlEQVR4nGP4z8DAwAAABQAB/6P8sQAAAABJRU5ErkJggg==", "base64"),
);
const PNG_1X2 = Uint8Array.from(
  Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAACCAIAAAD91JpzAAAADUlEQVR4nGNgYGD4DwAAggEA/8b6XwAAAABJRU5ErkJggg==", "base64"),
);

test("archive.saveRecap exposes withInteraction metadata, validates command schemas, and enforces speaker-only bylines and editor opt-in", async () => {
  const device = start(archive, {
    city: CITY_DID,
    label: "ZuChiangMai",
    me: COORD_DID,
    residents: [COORD_DID, OTHER_COORD_DID, SPEAKER_DID],
    roles: ["coordinator"],
    now: NOW,
    offline: true,
    hangHost: true,
  });
  onTestFinished(() => device.dispose());
  device.office("coordinator", [COORD_DID, OTHER_COORD_DID]);

  device.seed(CITY_DID, {
    type: "city/role",
    key: "coord-a",
    to: CITY_DID,
    at: NOW - 500,
    body: { who: COORD_DID, kind: "coordinator", ok: true },
  });
  device.seed(CITY_DID, {
    type: "city/role",
    key: "coord-d",
    to: CITY_DID,
    at: NOW - 490,
    body: { who: OTHER_COORD_DID, kind: "coordinator", ok: true },
  });

  const eventRef = `${CITY_DID}~talk-1`;
  const audioRef = `${CITY_DID}~take-1`;
  const coverRef = `${CITY_DID}~cover-1`;

  device.seed(CITY_DID, {
    type: "ev/event",
    key: "talk-1",
    to: CITY_DID,
    at: NOW - 400,
    body: {
      title: "Metabolic Reserve Lecture",
      start: NOW - 350,
      end: NOW - 200,
      place: "Hall A",
      about: "",
      agenda: [{ at: NOW - 350, title: "Keynote", who: "Dr. Lin", by: SPEAKER_DID }],
    },
  });

  const coverKept = await device.ctx.files.put(PNG_2X1, "image/png");
  const slideFigKept = await device.ctx.files.put(PNG_1X2, "image/png");
  device.seed(CITY_DID, {
    type: "arc/file",
    key: "cover-1",
    to: CITY_DID,
    at: NOW - 320,
    body: {
      event: eventRef,
      kind: "image",
      title: "Cover",
      file: { cid: coverKept.cid, type: "image/png", size: coverKept.size, blob: coverKept.ref },
    },
  });

  await device.settle();
  const model = device.model<ArchiveModel>("archive");
  expect(checkCommandSchemas("archive", model.commands)).toEqual([]);
  expect(model.commands.saveRecap.confirm).toBe(true);
  expect(readInteraction(model.commands.saveRecap.args)).toEqual({
    action: "publish",
    previewKind: "editorial",
    submitLabel: "Save to Archive",
    receiptRoute: "{href}",
    receiptLinkLabel: "Open Article",
    editorial: {
      titleField: "title",
      subtitleField: "lead",
      langField: "lang",
    },
    fields: {
      lang: { control: "text", maxLength: 35, label: "Language" },
      title: { control: "text", maxLength: 300, label: "Title" },
      lead: { control: "textarea", maxLength: 4000, label: "Summary" },
      editedWithAgent: { control: "boolean", label: "Credit as Editor" },
      source: { control: "hidden" },
      deliverableId: { control: "hidden" },
      deliverables: { control: "hidden" },
      speakers: { control: "hidden" },
      agent: { control: "hidden" },
    },
  });

  const source = {
    id: "ab".repeat(16),
    event: eventRef,
    recording: audioRef,
    from: [audioRef, coverRef],
    durationMs: 90_000,
    slideCount: 6,
    transcript: "transcript-cid",
    audio: "part-1",
    recordingParts: [{ cid: "part-1", offset: 0 }],
    parts: [{ cid: "part-1", mime: "audio/mp4", offset: 0 }],
    reviewOnly: true,
    pictures: [{ ref: coverRef, cid: coverKept.cid, mime: "image/png", size: coverKept.size }],
  };

  const deliverable = {
    id: "recap-en",
    kind: "post_article" as const,
    title: "Strength governs metabolic reserve",
    summary: "Resistance training anchors insulin clearance.",
    createdAt: NOW - 10,
    blobs: [{ path: "work/deck/slide-003.png", cid: slideFigKept.cid, mime: "image/png", size: slideFigKept.size }],
    body: JSON.stringify({
      lang: "en",
      subtitle: "Cohort glucose clearance bounds",
      lead: "Resistance training anchors insulin clearance across aging cohorts.",
      blocks: [
        { kind: "image", cid: coverKept.cid, mime: "image/png", size: coverKept.size, cover: true },
        { kind: "heading", level: 2, text: "Muscle volume and clearance", timeLabel: "0:15", slide: 3 },
        { kind: "paragraph", text: "Skeletal muscle clears postprandial glucose loads." },
        {
          kind: "image",
          cid: slideFigKept.cid,
          mime: "image/png",
          size: slideFigKept.size,
          slide: 3,
          alt: "Clearance curve",
          caption: "Figure 3: Glucose clearance curve",
        },
      ],
    }),
  };

  const missing = blobRef(PNG_1X2.slice(1), "image/png").ref.toString();
  const draft = {
    ...deliverable,
    blobs: deliverable.blobs.map((b) => ({ ...b, cid: missing })),
    body: deliverable.body.replace(slideFigKept.cid, missing),
  };
  const unavailable = await model.commands.saveRecap.run({
    lang: "en",
    source: JSON.stringify({ recap: source }),
    deliverableId: draft.id,
    deliverables: [draft],
  });
  expect(unavailable.ok).toBe(false);
  expect(device.records("arc/article")).toHaveLength(0);
  expect(device.records("arc/file")).toHaveLength(1);
  const first = await model.commands.saveRecap.run({
    lang: "en",
    source: JSON.stringify({ recap: source }),
    deliverableId: deliverable.id,
    deliverables: [deliverable],
    agent: [{ name: "Demos", roleName: "Drafting", model: "writer-2", operator: { type: "Person", did: COORD_DID } }],
  });
  expect(first.ok).toBe(true);
  if (!first.ok) throw new Error(first.error.messageKey);

  const expectedWork = `recap-${recapBlockId(`${eventRef}\0${audioRef}`).slice(0, 32)}`;
  const expectedCode = recapBlockId(`work:${expectedWork}`).slice(0, 10);
  expect(first.data).toMatchObject({
    code: expectedCode,
    pending: true,
    delivery: {
      state: "uploading",
      total: 3,
      images: [coverKept.cid, slideFigKept.cid],
      waiting: [expect.stringMatching(/^baf/), coverKept.cid, slideFigKept.cid],
      failed: [],
    },
    href: `/archive/b/${expectedCode}?article=en`,
    created: true,
    articleCreated: true,
    lang: "en",
    sections: 1,
  });

  const savedRec = device.records("arc/article")[0];
  expect(savedRec?.body).toMatchObject({
    kind: "recap",
    work: expectedWork,
    event: eventRef,
    pages: 6,
    cover: { cid: coverKept.cid, w: 2, h: 1 },
    creator: [{ did: SPEAKER_DID, name: "Dr. Lin", roleName: "Speaker" }],
    agent: [{ name: "Demos", roleName: "Drafting", model: "writer-2", operator: { type: "Person", did: COORD_DID } }],
  });
  expect(savedRec?.body?.contributor).toBeUndefined();
  expect(device.records("arc/file").some((r) => r.header.key === `${expectedWork}-fig-3`)).toBe(true);

  const optedIn = await model.commands.saveRecap.run({
    lang: "en",
    editedWithAgent: true,
    source: JSON.stringify({ recap: source }),
    deliverableId: deliverable.id,
    deliverables: [deliverable],
    agent: [{ name: "Demos", roleName: "Drafting", model: "writer-2", operator: { type: "Person", did: COORD_DID } }],
  });
  expect(optedIn.ok).toBe(true);
  expect(device.records("arc/article")[0]?.body).toMatchObject({
    contributor: [{ did: COORD_DID, roleName: "Editor" }],
    agent: [{ name: "Demos", roleName: "Drafting", model: "writer-2", operator: { type: "Person", did: COORD_DID }, with: [COORD_DID] }],
  });

  const artRef = `${COORD_DID}~${expectedWork}:en`;
  device.tick(100);
  device.seed(OTHER_COORD_DID, {
    type: ArchiveCredits.type,
    key: archiveCreatorKey(artRef, true),
    to: CITY_DID,
    at: NOW + 100,
    body: { credits: { creator: [{ name: "Prof. Mei", roleName: "Speaker" }] } },
  });
  await device.settle();
  device.tick(100);

  const blocked = await model.commands.saveRecap.run({
    lang: "en",
    editedWithAgent: true,
    source: JSON.stringify({ recap: source }),
    deliverableId: deliverable.id,
    deliverables: [deliverable],
  });
  expect(blocked).toMatchObject({ ok: false, error: { code: "conflict" } });
});

test("buildRecapCreators suppresses city self-credits and non-speaker deck roles while merging agenda speakers", () => {
  const device = start(archive, {
    city: CITY_DID,
    label: "ZuChiangMai",
    me: CITY_DID,
    residents: [SPEAKER_DID],
    roles: ["coordinator"],
    now: NOW,
    offline: true,
    hangHost: true,
  });
  onTestFinished(() => device.dispose());
  const view = device.ctx.city.now();
  expect(buildRecapCreators({ view, deckCreators: [{ did: CITY_DID, roleName: "Speaker" }] })).toEqual([]);
  expect(buildRecapCreators({ view, deckCreators: [{ did: SPEAKER_DID, roleName: "Editor" }] })).toEqual([]);
  expect(buildRecapCreators({ view, explicitSpeakers: ["ZuChiangMai", "Dr. Lin"] })).toEqual([{ name: "Dr. Lin", roleName: "Speaker" }]);
});

test("archive.inspectDeliverable and archive.adoptDeliverable publish standalone articles and illustrated slide publications", async () => {
  const device = start(archive, {
    city: CITY_DID,
    label: "ZuChiangMai",
    me: COORD_DID,
    residents: [COORD_DID],
    roles: ["coordinator"],
    now: NOW,
    offline: true,
    hangHost: true,
  });
  onTestFinished(() => device.dispose());
  device.seed(CITY_DID, {
    type: "city/role",
    key: "coord-a",
    to: CITY_DID,
    at: NOW - 500,
    body: { who: COORD_DID, kind: "coordinator", ok: true },
  });
  await device.settle();

  const model = device.model<ArchiveModel>("archive");
  const slideBytes = new Uint8Array([0xff, 0xd8, 2, 0xff, 0xd9]);
  const slideCid = blobRef(slideBytes, "image/jpeg").ref.toString();

  const batchDeliverable = {
    id: "pub-1",
    kind: "archive_batch" as const,
    title: "Governance Lecture",
    summary: "Opening remarks",
    createdAt: NOW,
    blobs: [{ cid: "pdf-cid", path: "talk.pdf", mime: "application/pdf", size: 128 }],
    body: JSON.stringify({
      lead: "Opening remarks",
      lang: "en",
      markdown: "# Governance Lecture\n\nOpening remarks\n\n## Mechanisms @04:10 #2\n\n[04:12] Polycentric rules.\n\n![Slide two](slide:2)",
    }),
  };

  const inspected = await model.commands.inspectDeliverable.run({ deliverable: batchDeliverable });
  expect(inspected).toEqual({
    ok: true,
    data: { inspection: { standalone: true, targetCount: 2, slidePages: [2] } },
  });

  const adopted = await model.commands.adoptDeliverable.run({
    prefix: "demos-11111111111111111111111111111111",
    deliverable: batchDeliverable,
    slideFigures: [
      {
        slide: 2,
        cid: slideCid,
        type: "image/jpeg",
        size: slideBytes.byteLength,
        w: 1600,
        h: 900,
        bytes: slideBytes,
      },
    ],
  });
  expect(adopted).toEqual({
    ok: true,
    data: {
      keys: ["demos-11111111111111111111111111111111", "demos-11111111111111111111111111111111-fig-2"],
      standalone: true,
    },
  });
  expect(device.records("arc/article")).toHaveLength(1);
  expect(device.records("arc/article")[0]?.body).toMatchObject({
    kind: "article",
    title: "Governance Lecture",
    about: "Opening remarks",
    cover: { cid: slideCid, w: 1600, h: 900 },
  });
  expect(device.records("arc/file")).toHaveLength(1);
});

test("archive.adoptDeliverable resolves image:<name> and /workspace/... paths, omits unresolved ghost image blocks, and avoids dumping unreferenced blobs after authored blocks", async () => {
  const device = start(archive, {
    city: CITY_DID,
    label: "ZuChiangMai",
    me: COORD_DID,
    residents: [COORD_DID],
    roles: ["coordinator"],
    now: NOW,
    offline: true,
    hangHost: true,
  });
  onTestFinished(() => device.dispose());
  device.seed(CITY_DID, {
    type: "city/role",
    key: "coord-a",
    to: CITY_DID,
    at: NOW - 500,
    body: { who: COORD_DID, kind: "coordinator", ok: true },
  });
  await device.settle();

  const heroKept = await device.ctx.files.put(PNG_2X1, "image/png");
  const slideKept = await device.ctx.files.put(PNG_1X2, "image/png");
  const unusedBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x99]);
  const unusedCid = blobRef(unusedBytes, "image/png").ref.toString();

  const model = device.model<ArchiveModel>("archive");
  const structuredArticle = {
    id: "rakazo-arc-1",
    kind: "post_article" as const,
    title: "Stratified Longevity Protocols",
    summary: "Baseline foundations come first.",
    createdAt: NOW,
    blobs: [
      { path: "image:hero", cid: heroKept.cid, mime: "image/png", size: heroKept.size, alt: "Hero fallback" },
      { path: "work/deck/slide-004.png", cid: slideKept.cid, mime: "image/png", size: slideKept.size },
      { path: "work/unused.png", cid: unusedCid, mime: "image/png", size: unusedBytes.byteLength },
    ],
    body: JSON.stringify({
      workKind: "article",
      lang: "en",
      title: "Stratified Longevity Protocols",
      lead: "Baseline foundations precede peptide interventions.",
      blocks: [
        { kind: "image", src: "image:hero", cover: true, alt: "Stage cover photo" },
        { kind: "heading", level: 2, text: "Tiered Interventions" },
        { kind: "paragraph", text: "Sleep and resistance training establish metabolic reserve." },
        { kind: "image", mediaPath: "/workspace/work/deck/slide-004.png", slide: 4, caption: "Figure 4: Stratified curve" },
        { kind: "image", mediaPath: "work/missing.png", caption: "Ghost image must not abort or render" },
      ],
    }),
  };

  const adopted = await model.commands.adoptDeliverable.run({
    prefix: "demos-55555555555555555555555555555555",
    deliverable: structuredArticle,
  });
  expect(adopted).toEqual({
    ok: true,
    data: {
      keys: [
        "demos-55555555555555555555555555555555",
        "article-55555555555555555555555555555555-fig-1",
        "article-55555555555555555555555555555555-fig-4",
      ],
      standalone: true,
    },
  });

  const savedArticle = device.records("arc/article")[0];
  expect(savedArticle?.body).toMatchObject({
    kind: "article",
    work: "article-55555555555555555555555555555555",
    title: "Stratified Longevity Protocols",
    about: "Baseline foundations precede peptide interventions.",
    cover: { cid: heroKept.cid, type: "image/png", size: heroKept.size, w: 2, h: 1 },
  });

  const fileRecords = device.records("arc/file");
  const fileCids = fileRecords.map((r) => (r.body?.file as { cid?: string } | undefined)?.cid);
  expect(fileCids).toEqual([heroKept.cid, slideKept.cid]);
  expect(fileCids).not.toContain(unusedCid);
  expect(fileRecords.every((r) => r.body?.event === undefined)).toBe(true);

  const storedBytes = await device.ctx.files.read(String(savedArticle?.body?.file));
  if (!storedBytes) throw new Error("Expected compiled manuscript blob");
  const manuscript = JSON.parse(new TextDecoder().decode(storedBytes)) as {
    sections: {
      title: string;
      paragraphs: { kind?: string; text: string; photo?: string; cid?: string; mime?: string; w?: number; h?: number }[];
    }[];
  };
  expect(manuscript.sections).toHaveLength(1);
  expect(manuscript.sections[0]?.paragraphs).toEqual([
    { t: 0, text: "Sleep and resistance training establish metabolic reserve." },
    {
      t: 0,
      kind: "figure",
      text: "Figure 4: Stratified curve",
      photo: recapBlockId(`${COORD_DID}~article-55555555555555555555555555555555-fig-4`),
      cid: slideKept.cid,
      mime: "image/png",
      w: 1,
      h: 2,
    },
  ]);

  const plainArticle = {
    id: "plain-arc-1",
    kind: "post_article" as const,
    title: "Field Note With Photo",
    summary: "Field Note With Photo",
    createdAt: NOW + 1,
    blobs: [{ path: "photo.png", cid: slideKept.cid, mime: "image/png", size: slideKept.size, alt: "Attached field photo" }],
    body: JSON.stringify({
      workKind: "article",
      lang: "en",
      title: "Field Note With Photo",
      text: "A plain-text article without a blocks array keeps its attached image.",
    }),
  };
  const plainAdopted = await model.commands.adoptDeliverable.run({
    prefix: "demos-66666666666666666666666666666666",
    deliverable: plainArticle,
  });
  expect(plainAdopted).toEqual({
    ok: true,
    data: {
      keys: ["demos-66666666666666666666666666666666", "article-66666666666666666666666666666666-fig-1"],
      standalone: true,
    },
  });
});

test("archive.adoptDeliverable atomically writes shared -fig-N images and :en/:zh-Hans/:th editions for one workId without polluting event photo gallery", async () => {
  const device = start(archive, {
    city: CITY_DID,
    label: "ZuChiangMai",
    me: COORD_DID,
    residents: [COORD_DID, SPEAKER_DID],
    roles: ["coordinator"],
    now: NOW,
    offline: true,
    hangHost: true,
  });
  onTestFinished(() => device.dispose());
  device.seed(CITY_DID, {
    type: "city/role",
    key: "coord-a",
    to: CITY_DID,
    at: NOW - 500,
    body: { who: COORD_DID, kind: "coordinator", ok: true },
  });
  const eventRef = `${CITY_DID}~longevity-day`;
  device.seed(CITY_DID, {
    type: "ev/event",
    key: "longevity-day",
    to: CITY_DID,
    at: NOW - 400,
    body: {
      title: "Longevity Day",
      start: NOW - 350,
      end: NOW - 200,
      place: "Main Hall",
      about: "",
      agenda: [{ at: NOW - 350, title: "Keynote", who: "Dr. Lin", by: SPEAKER_DID }],
    },
  });
  await device.settle();

  const coverKept = await device.ctx.files.put(PNG_2X1, "image/png");
  const slide3Kept = await device.ctx.files.put(PNG_1X2, "image/png");
  const roomKept = await device.ctx.files.put(
    Uint8Array.from(
      Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAMAAAACCAYAAACddGYaAAAADklEQVR4nGP4z8BQDwAEgAF/QualzQAAAABJRU5ErkJggg==", "base64"),
    ),
    "image/png",
  );

  const sharedBlobs = [
    { path: "image:cover", cid: coverKept.cid, mime: "image/png", size: coverKept.size, alt: "Main hall stage" },
    { path: "work/deck/slide-003.png", cid: slide3Kept.cid, mime: "image/png", size: slide3Kept.size },
    { path: "photos/room-1.png", cid: roomKept.cid, mime: "image/png", size: roomKept.size, alt: "Audience Q&A" },
  ];

  const multilingualDeliverable = {
    id: "recap-trilingual",
    kind: "post_article" as const,
    title: "Longevity Day Recap",
    summary: "Trilingual event recap",
    createdAt: NOW,
    blobs: sharedBlobs,
    body: JSON.stringify({
      workKind: "recap",
      work: "Longevity Day 2026!",
      eventRef,
      speakers: ["Dr. Lin"],
      editions: [
        {
          lang: "en",
          title: "Longevity Day Recap",
          lead: "Resistance training anchors metabolic reserve.",
          blocks: [
            { kind: "image", cid: coverKept.cid, cover: true, alt: "Stage cover" },
            { kind: "heading", level: 2, text: "Key Takeaways" },
            { kind: "paragraph", text: "Muscle mass sustains postprandial glucose clearance." },
            { kind: "image", cid: slide3Kept.cid, slide: 3, alt: "Glucose curve", caption: "Slide 3: Clearance curve" },
            { kind: "image", cid: roomKept.cid, alt: "Audience Q&A" },
          ],
        },
        {
          lang: "zh",
          title: "长寿日活动回顾",
          lead: "抗阻训练是代谢储备的核心。",
          blocks: [
            { kind: "image", cid: coverKept.cid, cover: true, alt: "主舞台封面" },
            { kind: "heading", level: 2, text: "核心观点" },
            { kind: "paragraph", text: "骨骼肌决定餐后血糖清除效率。" },
            { kind: "image", cid: slide3Kept.cid, slide: 3, alt: "血糖曲线", caption: "第 3 页：血糖清除曲线" },
            { kind: "image", cid: roomKept.cid, alt: "现场问答" },
          ],
        },
        {
          lang: "th",
          title: "สรุปงาน Longevity Day",
          lead: "การฝึกแรงต้านเป็นรากฐานของเมตาบอลิซึม",
          blocks: [
            { kind: "image", cid: coverKept.cid, cover: true, alt: "ภาพปกเวที" },
            { kind: "heading", level: 2, text: "ประเด็นสำคัญ" },
            { kind: "paragraph", text: "มวลกล้ามเนื้อช่วยควบคุมระดับน้ำตาลหลังอาหาร" },
            { kind: "image", cid: slide3Kept.cid, slide: 3, alt: "กราฟน้ำตาล", caption: "สไลด์ 3: กราฟการกำจัดกลูโคส" },
            { kind: "image", cid: roomKept.cid, alt: "ช่วงถามตอบ" },
          ],
        },
      ],
    }),
  };

  const model = device.model<ArchiveModel>("archive");
  const inspected = await model.commands.inspectDeliverable.run({ deliverable: multilingualDeliverable });
  expect(inspected).toEqual({
    ok: true,
    data: { inspection: { standalone: true, targetCount: 6, slidePages: [] } },
  });

  const adopted = await model.commands.adoptDeliverable.run({
    prefix: "demos-77777777777777777777777777777777",
    deliverable: multilingualDeliverable,
  });
  const expectedWork = "recap-longevity-day-2026";
  const target = (lang: string, images: string[], work = expectedWork) => {
    const code = recapBlockId(`work:${work}`).slice(0, 10);
    const body = device.records("arc/article").find((r) => r.header.key === `${work}:${lang}`)?.body?.file;
    if (typeof body !== "string" || !body.startsWith("baf")) throw new Error(`Missing ${lang} body`);
    return { lang, href: `/archive/b/${code}?article=${lang}`, body, images };
  };
  const images = [coverKept.cid, slide3Kept.cid, roomKept.cid];
  const en = target("en", images);
  const zh = target("zh-Hans", images);
  const th = target("th", images);
  const waiting = [en.body, ...images, zh.body, th.body];
  expect(new Set(waiting).size).toBe(6);
  expect(adopted).toEqual({
    ok: true,
    data: {
      keys: [
        `${expectedWork}:en`,
        `${expectedWork}:zh-Hans`,
        `${expectedWork}:th`,
        `${expectedWork}-fig-1`,
        `${expectedWork}-fig-3`,
        `${expectedWork}-fig-4`,
      ],
      standalone: true,
      pending: true,
      delivery: { state: "uploading", editions: [en, zh, th], total: 6, waiting, failed: [] },
    },
  });

  const fileRecs = device.records("arc/file");
  expect(fileRecs).toHaveLength(3);
  expect(fileRecs.map((r) => r.header.key)).toEqual([`${expectedWork}-fig-1`, `${expectedWork}-fig-3`, `${expectedWork}-fig-4`]);
  expect(fileRecs.every((r) => r.body?.event === undefined)).toBe(true);

  const artRecs = device.records("arc/article");
  expect(artRecs).toHaveLength(3);
  expect(artRecs.map((r) => ({ by: r.header.by, key: r.header.key, work: r.body?.work, lang: r.body?.lang }))).toEqual([
    { by: COORD_DID, key: `${expectedWork}:en`, work: expectedWork, lang: "en" },
    { by: COORD_DID, key: `${expectedWork}:zh-Hans`, work: expectedWork, lang: "zh-Hans" },
    { by: COORD_DID, key: `${expectedWork}:th`, work: expectedWork, lang: "th" },
  ]);

  const expectedFrom = [`${COORD_DID}~${expectedWork}-fig-1`, `${COORD_DID}~${expectedWork}-fig-3`, `${COORD_DID}~${expectedWork}-fig-4`];
  for (const rec of artRecs) {
    expect(rec.body).toMatchObject({
      kind: "recap",
      work: expectedWork,
      event: eventRef,
      from: expectedFrom,
      cover: { cid: coverKept.cid, type: "image/png", size: coverKept.size, w: 2, h: 1 },
    });
    const bytes = await device.ctx.files.read(String(rec.body?.file));
    if (!bytes) throw new Error("Expected stored manuscript");
    const parsed = JSON.parse(new TextDecoder().decode(bytes)) as {
      sections: { paragraphs: { kind?: string; photo?: string; cid?: string; mime?: string; w?: number; h?: number }[] }[];
    };
    const figures = parsed.sections[0]?.paragraphs.filter((p) => p.kind === "figure") ?? [];
    expect(figures).toHaveLength(2);
    expect(figures[0]).toMatchObject({
      photo: recapBlockId(`${COORD_DID}~${expectedWork}-fig-3`),
      cid: slide3Kept.cid,
      mime: "image/png",
      w: 1,
      h: 2,
    });
    expect(figures[1]).toMatchObject({
      photo: recapBlockId(`${COORD_DID}~${expectedWork}-fig-4`),
      cid: roomKept.cid,
      mime: "image/png",
      w: 3,
      h: 2,
    });
  }

  if (!adopted.ok) throw new Error(adopted.error.messageKey);
  const recovered = await model.commands.adoptDeliverable.run({
    prefix: "demos-77777777777777777777777777777777",
    deliverable: multilingualDeliverable,
    priorKeys: adopted.data.keys,
    recovering: true,
  });
  expect(recovered).toEqual(adopted);
  expect(device.records("arc/article")).toEqual(artRecs);
  expect(device.records("arc/file")).toEqual(fileRecs);

  const jaDeliverable = {
    id: "recap-ja",
    kind: "post_article" as const,
    title: "Longevity Day まとめ",
    summary: "Japanese edition",
    createdAt: NOW + 10,
    blobs: sharedBlobs,
    body: JSON.stringify({
      workKind: "recap",
      work: "recap-longevity-day-2026",
      eventRef,
      lang: "ja",
      title: "Longevity Day まとめ",
      lead: "レジスタンストレーニングが代謝予備力を支える。",
      blocks: [
        { kind: "image", cid: coverKept.cid, cover: true, alt: "カバー" },
        { kind: "heading", level: 2, text: "要点" },
        { kind: "paragraph", text: "骨格筋が食後血糖クリアランスを担う。" },
        { kind: "image", cid: slide3Kept.cid, slide: 3, caption: "スライド 3" },
      ],
    }),
  };
  const adoptedJa = await model.commands.adoptDeliverable.run({
    prefix: "demos-88888888888888888888888888888888",
    deliverable: jaDeliverable,
  });
  const ja = target("ja", [coverKept.cid, slide3Kept.cid]);
  expect(adoptedJa).toEqual({
    ok: true,
    data: {
      keys: [`${expectedWork}:ja`, `${expectedWork}-fig-1`, `${expectedWork}-fig-3`],
      standalone: true,
      pending: true,
      delivery: { state: "uploading", editions: [ja], total: 3, waiting: [ja.body, coverKept.cid, slide3Kept.cid], failed: [] },
    },
  });
  expect(device.records("arc/article")).toHaveLength(4);
  expect(device.records("arc/file")).toHaveLength(3);

  const dupLang = await model.commands.inspectDeliverable.run({
    deliverable: {
      ...multilingualDeliverable,
      id: "recap-dup-lang",
      body: JSON.stringify({
        workKind: "recap",
        work: "dup-test",
        editions: [
          { lang: "zh", title: "中文版 A", blocks: [{ kind: "paragraph", text: "第一段。" }] },
          { lang: "zh-Hans", title: "中文版 B", blocks: [{ kind: "paragraph", text: "第二段。" }] },
        ],
      }),
    },
  });
  expect(dupLang).toMatchObject({ ok: false, error: { code: "invalid" } });

  const variant = (lang: string, ...images: string[]) => ({
    lang,
    title: `Field notes (${lang})`,
    blocks: [
      { kind: "paragraph", text: "Discussion and questions." },
      { kind: "image", cid: coverKept.cid, cover: true },
      ...images.map((cid) => ({ kind: "image", cid })),
    ],
  });
  const adoptVariants = (editions: unknown) =>
    model.commands.adoptDeliverable.run({
      prefix: "demos-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      deliverable: {
        ...multilingualDeliverable,
        body: JSON.stringify({ workKind: "recap", work: "field-notes", ...variant("en"), editions }),
      },
    });
  const first = variant("en", slide3Kept.cid);
  const last = variant("th", slide3Kept.cid, roomKept.cid, slide3Kept.cid);
  for (const invalid of [
    [],
    [first, null],
    [variant("zh"), variant("zh-Hans")],
    [first, { ...last, work: "other-work" }],
    Array(21).fill(first),
    { en: first },
  ]) {
    expect(await adoptVariants(invalid)).toMatchObject({ ok: false, error: { code: "invalid" } });
  }
  expect(device.records("arc/article")).toHaveLength(4);
  expect(device.records("arc/file")).toHaveLength(3);
  const variants = await adoptVariants([first, last]);
  const variantWork = "recap-field-notes";
  const english = target("en", [coverKept.cid, slide3Kept.cid], variantWork);
  const thai = target("th", [coverKept.cid, slide3Kept.cid, roomKept.cid, slide3Kept.cid], variantWork);
  expect(variants).toEqual({
    ok: true,
    data: {
      keys: [
        "recap-field-notes:en",
        "recap-field-notes:th",
        "recap-field-notes-fig-1",
        "recap-field-notes-fig-2",
        "recap-field-notes-fig-3",
      ],
      standalone: true,
      pending: true,
      delivery: {
        state: "uploading",
        editions: [english, thai],
        total: 5,
        waiting: [english.body, ...english.images, thai.body, roomKept.cid],
        failed: [],
      },
    },
  });

  const mdArticleDeliverable = {
    id: "article-md-bilingual",
    kind: "post_article" as const,
    title: "Longevity Day Notes",
    summary: "Bilingual markdown article",
    createdAt: NOW + 20,
    blobs: [
      { path: "cover.png", cid: coverKept.cid, mime: "image/png", size: coverKept.size, alt: "Cover" },
      { path: "work/deck/slide-001.png", cid: slide3Kept.cid, mime: "image/png", size: slide3Kept.size, alt: "Slide 1" },
    ],
    body: JSON.stringify({
      workKind: "article",
      work: "Longevity Day 2026!",
      editions: [
        {
          lang: "en",
          title: "Longevity Day Notes",
          lead: "Notes from the workshop.",
          markdown: "## Opening\n\nWorkshop overview.\n\n![Cover](cover.png)\n\n![Slide 1](work/deck/slide-001.png)",
        },
        {
          lang: "zh-Hans",
          title: "长寿日笔记",
          lead: "工作坊记录。",
          markdown: "## 开场\n\n工作坊概览。\n\n![封面](cover.png)\n\n![第一页](work/deck/slide-001.png)",
        },
      ],
    }),
  };
  const adoptedMd = await model.commands.adoptDeliverable.run({
    prefix: "demos-99999999999999999999999999999999",
    deliverable: mdArticleDeliverable,
  });
  expect(adoptedMd).toEqual({
    ok: true,
    data: {
      keys: [
        "article-longevity-day-2026:en",
        "article-longevity-day-2026:zh-Hans",
        "article-longevity-day-2026-fig-2",
        "article-longevity-day-2026-fig-1",
      ],
      standalone: true,
    },
  });
});
