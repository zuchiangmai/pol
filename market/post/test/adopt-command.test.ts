import { checkCommandSchemas, start } from "@pol/app-kit/testing";
import { blobRef } from "@pol/zu";
import { expect, onTestFinished, test } from "vitest";
import * as post from "../src/index.ts";
import type { PostModel } from "../src/model.ts";

const CITY_DID = "did:zu:cccccccccccccccccccccccc";
const EDITOR_DID = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
const SPEAKER_DID = "did:zu:bbbbbbbbbbbbbbbbbbbbbbbb";
const NOW = 1_700_000_000;

test("post.inspectDeliverable and post.adoptDeliverable hydrate live studio drafts, strip room-photo captions, and write post/note records", async () => {
  const device = start(post, {
    city: CITY_DID,
    label: "ZuChiangMai",
    me: EDITOR_DID,
    residents: [EDITOR_DID, SPEAKER_DID],
    roles: ["coordinator"],
    now: NOW,
    offline: true,
    hangHost: true,
  });
  onTestFinished(() => device.dispose());

  const eventRef = `${CITY_DID}~workshop`;
  device.seed(CITY_DID, {
    type: "ev/event",
    key: "workshop",
    to: CITY_DID,
    at: NOW - 500,
    body: {
      title: "Clock Drift Workshop",
      start: NOW - 400,
      end: NOW - 200,
      place: "Studio",
      about: "",
      agenda: [{ at: NOW - 400, title: "Session", who: "Dr. Lin", by: SPEAKER_DID }],
    },
  });
  await device.settle();

  const model = device.model<PostModel>("post");
  expect(checkCommandSchemas("post", model.commands)).toEqual([]);

  const recapDeliverable = {
    id: "recap-en-1",
    kind: "post_article" as const,
    title: "Oscillator thermal drift bounds",
    summary: "Phase lock depends on thermal compensation.",
    createdAt: NOW - 5,
    blobs: [
      { path: "inputs/room.jpg", cid: "room-cid", mime: "image/jpeg", size: 512, alt: "Audience room" },
      { path: "work/deck/slide-002.png", cid: "slide-cid", mime: "image/png", size: 1024, alt: "Phase curve" },
    ],
    body: JSON.stringify({
      workKind: "recap",
      eventRef,
      lang: "en",
      subtitle: "Comparing two crystal enclosures",
      lead: "Phase lock depends on thermal compensation.",
      blocks: [
        { kind: "image", cid: "room-cid", mime: "image/jpeg", size: 512, caption: "Room photo caption must be stripped" },
        { kind: "heading", level: 2, text: "Thermal drift curves" },
        { kind: "paragraph", text: "Two crystal oscillators were measured across twenty degrees." },
        { kind: "image", cid: "slide-cid", mime: "image/png", size: 1024, slide: 2, caption: "Figure 2: Phase curve" },
      ],
    }),
  };

  const inspected = await model.commands.inspectDeliverable.run({
    target: "post_draft",
    deliverable: recapDeliverable,
  });
  expect(inspected).toEqual({
    ok: true,
    data: { inspection: { standalone: false, slot: "en", slidePages: [] } },
  });

  const adopted = await model.commands.adoptDeliverable.run({
    target: "post_draft",
    job: "job-1",
    prefix: "demos-22222222222222222222222222222222",
    slot: "en",
    now: NOW,
    deliverable: recapDeliverable,
    agent: [{ name: "Demos", roleName: "Drafting", model: "writer-3", operator: { type: "Person", did: EDITOR_DID } }],
  });
  expect(adopted.ok).toBe(true);
  if (!adopted.ok) throw new Error(adopted.error.messageKey);

  const draftId = adopted.data.keys[0];
  const studioDraft = model.sources.studio.getSnapshot().drafts.find((d) => d.id === draftId);
  expect(studioDraft).toMatchObject({
    id: draftId,
    workKind: "recap",
    format: "article",
    lang: "en",
    event: eventRef,
    subtitle: "Comparing two crystal enclosures",
    creator: [{ did: SPEAKER_DID, name: "Dr. Lin", roleName: "Speaker" }],
    agent: [{ name: "Demos", roleName: "Drafting", model: "writer-3", operator: { type: "Person", did: EDITOR_DID } }],
  });
  const roomBlock = studioDraft?.blocks?.find((b) => b.kind === "image" && !b.slide);
  const slideBlock = studioDraft?.blocks?.find((b) => b.kind === "image" && b.slide === 2);
  expect(roomBlock?.caption).toBeUndefined();
  expect(slideBlock?.caption).toBe("Figure 2: Phase curve");

  const slideBytes = new Uint8Array([0xff, 0xd8, 3, 0xff, 0xd9]);
  const slideCid = blobRef(slideBytes, "image/jpeg").ref.toString();
  const publicationDeliverable = {
    id: "pub-draft-1",
    kind: "archive_batch" as const,
    title: "Illustrated Talk",
    summary: "Short intro",
    createdAt: NOW,
    blobs: [{ cid: "pdf-1", path: "talk.pdf", mime: "application/pdf", size: 100 }],
    body: JSON.stringify({
      lead: "Short intro",
      lang: "en",
      markdown: "# Illustrated Talk\n\nShort intro\n\n## First @01:00 #3\n\n[01:05] Key mechanism.\n\n![Third slide](slide:3)",
    }),
  };

  const inspectedPub = await model.commands.inspectDeliverable.run({
    target: "post_draft",
    deliverable: publicationDeliverable,
  });
  expect(inspectedPub).toEqual({
    ok: true,
    data: { inspection: { standalone: true, slidePages: [3] } },
  });

  const adoptedPub = await model.commands.adoptDeliverable.run({
    target: "post_draft",
    job: "job-1",
    prefix: "demos-33333333333333333333333333333333",
    now: NOW + 10,
    deliverable: publicationDeliverable,
    slideFigures: [{ slide: 3, cid: slideCid, type: "image/jpeg", size: slideBytes.byteLength, w: 1600, h: 900 }],
  });
  expect(adoptedPub).toEqual({
    ok: true,
    data: { keys: ["demos-33333333333333333333333333333333"], standalone: true },
  });

  const noteRes = await model.commands.adoptDeliverable.run({
    target: "post_note",
    job: "job-1",
    prefix: "demos-44444444444444444444444444444444",
    deliverable: recapDeliverable,
  });
  expect(noteRes).toEqual({
    ok: true,
    data: { keys: ["demos-44444444444444444444444444444444"], standalone: false },
  });
  expect(device.records("post/note")).toHaveLength(1);
});

test("post.adoptDeliverable resolves image:<name> and /workspace/... paths, omits unresolved ghost image blocks, and avoids dumping unreferenced blobs after authored blocks", async () => {
  const device = start(post, {
    city: CITY_DID,
    label: "ZuChiangMai",
    me: EDITOR_DID,
    residents: [EDITOR_DID],
    roles: ["coordinator"],
    now: NOW,
    offline: true,
    hangHost: true,
  });
  onTestFinished(() => device.dispose());
  await device.settle();

  const model = device.model<PostModel>("post");
  const structuredArticle = {
    id: "rakazo-post-1",
    kind: "post_article" as const,
    title: "Stratified Longevity Protocols",
    summary: "Baseline foundations come first.",
    createdAt: NOW,
    blobs: [
      { path: "image:hero", cid: "bafkreihero", mime: "image/jpeg", size: 1200, alt: "Fallback hero alt" },
      { path: "work/deck/slide-004.png", cid: "bafkreislide4", mime: "image/png", size: 2400 },
      { path: "work/unused.png", cid: "bafkreiunused", mime: "image/png", size: 800 },
    ],
    body: JSON.stringify({
      workKind: "article",
      lang: "en",
      title: "Stratified Longevity Protocols",
      lead: "Baseline foundations precede peptide interventions.",
      blocks: [
        { kind: "image", src: "image:hero", cover: true, alt: "Stage cover photo" },
        { kind: "paragraph", text: "Sleep and resistance training establish metabolic reserve." },
        { kind: "image", mediaPath: "/workspace/work/deck/slide-004.png", slide: 4, caption: "Figure 4: Stratified curve" },
        { kind: "image", mediaPath: "work/missing.png", caption: "Ghost block omitted" },
      ],
    }),
  };

  const adopted = await model.commands.adoptDeliverable.run({
    target: "post_draft",
    job: "job-rakazo",
    prefix: "demos-77777777777777777777777777777777",
    slot: "en",
    now: NOW,
    deliverable: structuredArticle,
  });
  expect(adopted.ok).toBe(true);
  if (!adopted.ok) throw new Error(adopted.error.messageKey);

  const savedDraft = model.sources.studio.getSnapshot().drafts.find((d) => d.id === adopted.data.keys[0]);
  expect(
    savedDraft?.blocks?.map((b) => ({
      kind: b.kind,
      cid: b.media?.cid,
      alt: b.media?.alt,
      cover: b.cover,
      slide: b.slide,
      caption: b.caption,
    })),
  ).toEqual([
    { kind: "image", cid: "bafkreihero", alt: "Stage cover photo", cover: true, slide: undefined, caption: "Fallback hero alt" },
    { kind: "paragraph", cid: undefined, alt: undefined, cover: undefined, slide: undefined, caption: undefined },
    { kind: "image", cid: "bafkreislide4", alt: undefined, cover: undefined, slide: 4, caption: "Figure 4: Stratified curve" },
  ]);

  const plainArticle = {
    id: "plain-post-1",
    kind: "post_article" as const,
    title: "Plain Draft With Photo",
    summary: "Plain Draft With Photo",
    createdAt: NOW + 1,
    blobs: [{ path: "photo.jpg", cid: "bafkreiphoto", mime: "image/jpeg", size: 512, alt: "Field photo" }],
    body: JSON.stringify({
      workKind: "article",
      lang: "en",
      title: "Plain Draft With Photo",
      text: "A plain-text post_article without a blocks array still appends attached image blobs.",
    }),
  };

  const plainAdopted = await model.commands.adoptDeliverable.run({
    target: "post_draft",
    job: "job-plain",
    prefix: "demos-88888888888888888888888888888888",
    slot: "en",
    now: NOW + 10,
    deliverable: plainArticle,
  });
  expect(plainAdopted.ok).toBe(true);
  if (!plainAdopted.ok) throw new Error(plainAdopted.error.messageKey);

  const plainDraft = model.sources.studio.getSnapshot().drafts.find((d) => d.id === plainAdopted.data.keys[0]);
  expect(plainDraft?.blocks?.map((b) => ({ kind: b.kind, cid: b.media?.cid }))).toEqual([
    { kind: "paragraph", cid: undefined },
    { kind: "image", cid: "bafkreiphoto" },
  ]);
});
