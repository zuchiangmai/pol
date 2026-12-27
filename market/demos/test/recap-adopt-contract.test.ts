import { ArchiveCredits, archiveCreatorKey, recapBlockId } from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import { blobRef, type ValueMap } from "@pol/zu";
import { expect, test } from "vitest";
import { archiveVerifiedRecap } from "../src/archive-recap.ts";
import * as demos from "../src/index.ts";
import type { DemosModel, DemosTaskDetail } from "../src/model.ts";
import { createPeerCommandBus, type PeerBusServices } from "./peer-bus.ts";
import { makeWireMessage } from "./test-entries.ts";

const CITY_DID = "did:zu:cccccccccccccccccccccccc";
const COORD_DID = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
const OTHER_COORD_DID = "did:zu:dddddddddddddddddddddddd";
const SPEAKER_DID = "did:zu:bbbbbbbbbbbbbbbbbbbbbbbb";
const OUTSIDER_DID = "did:zu:eeeeeeeeeeeeeeeeeeeeeeee";
const NOW = 1_700_000_000;

const PNG_2X1 = Uint8Array.from(
  Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAADUlEQVR4nGP4z8DAwAAABQAB/6P8sQAAAABJRU5ErkJggg==", "base64"),
);
const PNG_1X1 = Uint8Array.from(
  Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC", "base64"),
);
const PNG_1X2 = Uint8Array.from(
  Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAACCAIAAAD91JpzAAAADUlEQVR4nGNgYGD4DwAAggEA/8b6XwAAAABJRU5ErkJggg==", "base64"),
);

async function readJsonBlob(device: ReturnType<typeof start>, cid: string) {
  const bytes = await device.ctx.files.read(cid);
  if (!bytes) throw new Error(`Missing stored JSON blob ${cid}`);
  return JSON.parse(new TextDecoder().decode(bytes));
}

function makeThreadSnapshot(opts: {
  readonly threadId: string;
  readonly botId?: string;
  readonly ownerDid?: string;
  readonly title: string;
  readonly tokens?: number;
  readonly origin?: { readonly kind: "chat" | "routine" | "event"; readonly triggerJson?: string; readonly verified: boolean };
  readonly deliverables: readonly Record<string, unknown>[];
  readonly userText?: string;
  readonly createdAt?: number;
  readonly updatedAt?: number;
}): ValueMap {
  const createdAt = opts.createdAt ?? NOW - 20;
  const updatedAt = opts.updatedAt ?? NOW - 5;
  const messages = [
    ...(opts.userText
      ? [
          makeWireMessage({
            threadId: opts.threadId,
            seq: 1,
            role: "user",
            at: createdAt,
            blocks: [{ kind: "text", text: opts.userText }],
          }),
        ]
      : []),
    ...opts.deliverables.map((d, index) =>
      makeWireMessage({
        threadId: opts.threadId,
        seq: (opts.userText ? 2 : 1) + index,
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
    ),
  ];
  return {
    thread: {
      threadId: opts.threadId,
      botId: opts.botId ?? "demos",
      ownerDid: opts.ownerDid ?? COORD_DID,
      title: opts.title,
      state: "idle",
      tokens: opts.tokens ?? 120,
      artifactCount: opts.deliverables.length,
      ...(opts.origin ? { origin: opts.origin } : {}),
      createdAt,
      updatedAt,
    },
    messages,
    cursor: messages.at(-1)?.eventSeq ?? 0,
    hasMoreBefore: false,
    queued: [],
    deliverables: opts.deliverables,
  } as unknown as ValueMap;
}

test("standalone Recap pins arc/article fields, promoted slide FileMaterials, probed cover dimensions, and canonical Archive href", async () => {
  const eventRef = `${CITY_DID}~longevity-symposium`;
  const audioRef = `${CITY_DID}~symposium-take`;
  const coverRef = `${CITY_DID}~symposium-cover`;
  const roomRef = `${CITY_DID}~symposium-room`;
  const slidesRef = `${CITY_DID}~symposium-slides`;

  let remoteThread: ValueMap | undefined;
  let peer: PeerBusServices | undefined;
  const device = start(demos, {
    city: CITY_DID,
    label: "ZuChiangMai",
    me: COORD_DID,
    residents: [COORD_DID, SPEAKER_DID],
    roles: ["coordinator"],
    now: NOW,
    commandBus: createPeerCommandBus(() => peer!),
    services: {
      demos: async (call): Promise<ValueMap> => {
        if (call === "settings-get") return { key: "ok" };
        if (call === "threads-get" && remoteThread) return remoteThread;
        if (call === "threads-list") return { threads: [] };
        if (call === "bots-list") return { bots: [] };
        if (call === "routines-list") return { routines: [] };
        return {};
      },
    },
  });
  peer = device.ctx;

  try {
    device.seed(CITY_DID, {
      type: "city/role",
      key: "coord-a",
      to: CITY_DID,
      at: NOW - 600,
      body: { who: COORD_DID, kind: "coordinator", ok: true },
    });
    device.seed(CITY_DID, {
      type: "ev/event",
      key: "longevity-symposium",
      to: CITY_DID,
      at: NOW - 500,
      body: {
        title: "Metabolic Reserve Symposium",
        start: NOW - 400,
        end: NOW - 200,
        place: "Main Hall",
        about: "Clinical biomarkers",
        agenda: [{ at: NOW - 400, title: "Opening Keynote", who: "Dr. Lin", by: SPEAKER_DID }],
      },
    });

    const coverKept = await device.ctx.files.put(PNG_2X1, "image/png");
    const roomKept = await device.ctx.files.put(PNG_1X1, "image/png");
    const promotedSlideKept = await device.ctx.files.put(PNG_1X2, "image/png");

    device.seed(CITY_DID, {
      type: "arc/file",
      key: "symposium-cover",
      to: CITY_DID,
      at: NOW - 350,
      body: {
        event: eventRef,
        kind: "image",
        title: "Stage Cover",
        file: { cid: coverKept.cid, type: "image/png", size: coverKept.size, blob: coverKept.ref },
      },
    });
    device.seed(CITY_DID, {
      type: "arc/file",
      key: "symposium-room",
      to: CITY_DID,
      at: NOW - 340,
      body: {
        event: eventRef,
        kind: "image",
        title: "Audience Room",
        w: 1,
        h: 1,
        file: { cid: roomKept.cid, type: "image/png", size: roomKept.size, blob: roomKept.ref },
      },
    });
    device.seed(CITY_DID, {
      type: "arc/file",
      key: "symposium-slides",
      to: CITY_DID,
      at: NOW - 330,
      body: {
        event: eventRef,
        kind: "file",
        title: "Metabolic Slides",
        file: { cid: "symposium-pdf-cid", type: "application/pdf", size: 4096, name: "metabolic.pdf" },
      },
    });

    const recapSourcePayload = {
      id: "12".repeat(16),
      event: eventRef,
      recording: audioRef,
      from: [audioRef, slidesRef, coverRef, roomRef],
      durationMs: 120_000,
      presentation: "symposium-pdf-cid",
      presentationFile: { cid: "symposium-pdf-cid", mime: "application/pdf", size: 4096, name: "metabolic.pdf" },
      slideCount: 6,
      transcript: "transcript-cid",
      audio: "audio-part-1",
      recordingParts: [{ cid: "audio-part-1", offset: 0 }],
      parts: [{ cid: "audio-part-1", mime: "audio/mp4", offset: 0 }],
      reviewOnly: true,
      pictures: [
        { ref: coverRef, cid: coverKept.cid, mime: "image/png", size: coverKept.size },
        { ref: roomRef, cid: roomKept.cid, mime: "image/png", size: roomKept.size },
      ],
    };

    const recapDraft = {
      id: "recap-zh",
      kind: "post_article",
      title: "肌力与代谢储备",
      summary: "抗阻训练与代谢储备。",
      createdAt: NOW - 10,
      blobs: [{ path: "work/deck/slide-004.png", cid: promotedSlideKept.cid, mime: "image/png", size: promotedSlideKept.size }],
      body: JSON.stringify({
        lang: "zh-Hans",
        subtitle: "队列胰岛素清除率对比",
        lead: "骨骼肌容积决定餐后葡萄糖清除下限。",
        slideCount: 8,
        blocks: [
          { kind: "image", cid: coverKept.cid, mime: "image/png", size: coverKept.size, cover: true, caption: "Ignored cover caption" },
          { kind: "heading", level: 2, text: "葡萄糖清除机制", timeLabel: "0:15", slide: 2 },
          { kind: "paragraph", text: "成人队列中骨骼肌承担主要清除任务。", marks: [[5, 8]] },
          {
            kind: "image",
            cid: promotedSlideKept.cid,
            mime: "image/png",
            size: promotedSlideKept.size,
            slide: 4,
            alt: "剂量反应曲线",
            caption: "图 4：抗阻训练剂量曲线",
          },
          { kind: "image", cid: roomKept.cid, mime: "image/png", size: roomKept.size, caption: "Room caption stripped" },
          { kind: "quote", timeLabel: "0:52", text: "握力比体重指数更能预测长期生存。", cite: "Dr. Lin" },
        ],
      }),
    };

    remoteThread = makeThreadSnapshot({
      threadId: "job-symposium",
      title: "肌力与代谢储备",
      tokens: 180,
      origin: { kind: "routine", triggerJson: JSON.stringify({ manual: true, recap: recapSourcePayload }), verified: true },
      deliverables: [recapDraft],
    });

    await device.settle();
    const model = device.model<DemosModel>("demos");
    expect((await model.commands.open.run({ job: "job-symposium" })).ok).toBe(true);

    const outcome = await model.commands.archiveRecap.run({
      job: "job-symposium",
      deliverableId: "recap-zh",
      lang: "zh-Hans",
    });
    const expectedWork = `recap-${recapBlockId(`${eventRef}\0${audioRef}`).slice(0, 32)}`;
    const expectedId = recapBlockId(`work:${expectedWork}`);
    const expectedCode = expectedId.slice(0, 10);
    expect(outcome).toEqual({
      ok: true,
      data: {
        id: expectedId,
        code: expectedCode,
        channelId: recapBlockId(eventRef),
        href: `/archive/b/${expectedCode}?article=zh-Hans`,
        created: true,
        pending: true,
        delivery: {
          state: "verifying",
          total: 4,
          body: expect.stringMatching(/^baf/),
          images: [coverKept.cid, promotedSlideKept.cid, roomKept.cid],
          waiting: [],
          failed: [],
        },
        articleCreated: true,
        lang: "zh-Hans",
        sections: 1,
      },
    });

    const articles = device.records("arc/article");
    expect(articles).toHaveLength(1);
    expect(articles[0]?.header.key).toBe(`${expectedWork}:zh-Hans`);
    expect(articles[0]?.body).toMatchObject({
      kind: "recap",
      work: expectedWork,
      title: "肌力与代谢储备",
      about: "骨骼肌容积决定餐后葡萄糖清除下限。",
      event: eventRef,
      from: [audioRef, slidesRef, coverRef, roomRef, `${COORD_DID}~${expectedWork}-fig-4`],
      slides: { cid: "symposium-pdf-cid", type: "application/pdf", size: 4096, name: "metabolic.pdf" },
      pages: 8,
      cover: { cid: coverKept.cid, type: "image/png", size: coverKept.size, w: 2, h: 1 },
      creator: [{ did: SPEAKER_DID, name: "Dr. Lin", roleName: "Speaker" }],
      agent: [{ name: "Demos", roleName: "Drafting" }],
      lang: "zh-Hans",
    });
    expect(articles[0]?.body?.contributor).toBeUndefined();
    expect(articles[0]?.body?.deck).toBeUndefined();

    const promotedFiles = device.records("arc/file").filter((r) => r.header.key === `${expectedWork}-fig-4`);
    expect(promotedFiles).toHaveLength(1);
    expect(promotedFiles[0]?.body).toMatchObject({
      kind: "image",
      title: "图 4：抗阻训练剂量曲线",
      w: 1,
      h: 2,
      file: { cid: promotedSlideKept.cid, type: "image/png", size: promotedSlideKept.size },
    });

    const stored = await readJsonBlob(device, String(articles[0]?.body?.file));
    expect(stored).toMatchObject({
      lang: "zh-Hans",
      title: "肌力与代谢储备",
      subtitle: "队列胰岛素清除率对比",
      lead: "骨骼肌容积决定餐后葡萄糖清除下限。",
      sections: [
        {
          title: "葡萄糖清除机制",
          t: 15_000,
          slide: 2,
          paragraphs: [
            { t: 15_000, text: "成人队列中骨骼肌承担主要清除任务。", marks: [[5, 8]] },
            { t: 15_000, kind: "figure", slide: 4, text: "图 4：抗阻训练剂量曲线", alt: "剂量反应曲线" },
            { t: 15_000, kind: "figure", photo: recapBlockId(roomRef), text: "" },
            { t: 52_000, kind: "quote", text: "握力比体重指数更能预测长期生存。", cite: "Dr. Lin" },
          ],
        },
      ],
    });
  } finally {
    device.dispose();
  }
});

test("0209 and 0211 byline invariants suppress city/staff/agent from creator and enforce credit-update authority locks", async () => {
  const eventRef = `${CITY_DID}~governance-panel`;
  const audioRef = `${CITY_DID}~panel-take`;
  const recapSourcePayload = {
    id: "34".repeat(16),
    event: eventRef,
    from: [audioRef],
    durationMs: 60_000,
    transcript: "tr-cid",
    audio: "part-1",
    recordingParts: [{ cid: "part-1", offset: 0 }],
    parts: [{ cid: "part-1", mime: "audio/mp4", offset: 0 }],
    reviewOnly: true,
    pictures: [],
  };
  const makeDraft = (leadText: string) => ({
    id: "recap-en",
    kind: "post_article",
    title: "Polycentric Water Commons",
    summary: leadText,
    createdAt: NOW - 5,
    body: JSON.stringify({
      lang: "en",
      lead: leadText,
      speakers: ["ZuChiangMai", CITY_DID, "Dr. Lin"],
      blocks: [
        { kind: "heading", level: 2, text: "Rules in Use", timeLabel: "0:10" },
        { kind: "paragraph", text: "Graduated sanctions keep local irrigation commons solvent." },
      ],
    }),
  });

  let currentDraft = makeDraft("Initial lead.");
  let peer: PeerBusServices | undefined;
  const device = start(demos, {
    city: CITY_DID,
    label: "ZuChiangMai",
    me: COORD_DID,
    residents: [COORD_DID, OTHER_COORD_DID, SPEAKER_DID, OUTSIDER_DID],
    roles: ["coordinator"],
    now: NOW,
    commandBus: createPeerCommandBus(() => peer!),
    services: {
      demos: async (call): Promise<ValueMap> => {
        if (call === "settings-get") return { key: "ok" };
        if (call === "threads-get") {
          return makeThreadSnapshot({
            threadId: "job-byline",
            title: "Polycentric Water Commons",
            tokens: 90,
            origin: { kind: "routine", triggerJson: JSON.stringify({ manual: true, recap: recapSourcePayload }), verified: true },
            deliverables: [currentDraft],
            createdAt: NOW - 10,
            updatedAt: NOW - 1,
          });
        }
        if (call === "threads-list") return { threads: [] };
        if (call === "bots-list") return { bots: [] };
        if (call === "routines-list") return { routines: [] };
        return {};
      },
    },
  });
  peer = device.ctx;

  try {
    device.office("coordinator", [COORD_DID, OTHER_COORD_DID]);
    device.seed(CITY_DID, {
      type: "city/role",
      key: "coord-1",
      to: CITY_DID,
      at: NOW - 500,
      body: { who: COORD_DID, kind: "coordinator", ok: true },
    });
    device.seed(CITY_DID, {
      type: "city/role",
      key: "coord-2",
      to: CITY_DID,
      at: NOW - 500,
      body: { who: OTHER_COORD_DID, kind: "coordinator", ok: true },
    });
    device.seed(CITY_DID, {
      type: "ev/event",
      key: "governance-panel",
      to: CITY_DID,
      at: NOW - 400,
      body: {
        title: "Water Commons Panel",
        start: NOW - 350,
        end: NOW - 200,
        place: "Forum",
        about: "",
        agenda: [
          { at: NOW - 350, title: "Welcome", who: "ZuChiangMai", by: CITY_DID },
          { at: NOW - 300, title: "Talk", who: "Dr. Lin", by: SPEAKER_DID },
        ],
      },
    });
    device.seed(CITY_DID, {
      type: "arc/deck",
      key: "panel-deck",
      to: CITY_DID,
      at: NOW - 300,
      body: {
        event: eventRef,
        take: audioRef,
        title: "Panel Replay",
        pages: 3,
        files: [{ cid: "deck-cid", type: "application/pdf", size: 1024 }],
        creator: [
          { did: CITY_DID, roleName: "Speaker" },
          { name: "ZuChiangMai", roleName: "Speaker" },
          { did: COORD_DID, roleName: "Editor" },
          { did: SPEAKER_DID, name: "Dr. Lin", roleName: "Speaker" },
        ],
      },
    });
    await device.settle();

    const model = device.model<DemosModel>("demos");
    await model.commands.open.run({ job: "job-byline" });

    const first = await model.commands.archiveRecap.run({
      job: "job-byline",
      deliverableId: "recap-en",
      lang: "en",
    });
    expect(first.ok).toBe(true);
    const article1 = device.records("arc/article")[0];
    expect(article1?.body?.creator).toEqual([{ did: SPEAKER_DID, name: "Dr. Lin", roleName: "Speaker" }]);
    expect(article1?.body?.contributor).toBeUndefined();
    expect(article1?.body?.agent).toEqual([{ name: "Demos", roleName: "Drafting" }]);

    const ref = `${COORD_DID}~${article1?.header.key}`;
    const creditKey = archiveCreatorKey(ref, true);
    device.seed(OUTSIDER_DID, {
      type: ArchiveCredits.type,
      key: creditKey,
      to: CITY_DID,
      at: NOW + 10,
      body: { credits: { creator: [{ name: "Forged Outsider", roleName: "Speaker" }] } },
    });
    await device.settle();
    device.tick(20);

    const withOptIn = await model.commands.archiveRecap.run({
      job: "job-byline",
      deliverableId: "recap-en",
      lang: "en",
      editedWithAgent: true,
    });
    expect(withOptIn.ok).toBe(true);
    const article2 = device.records("arc/article")[0];
    expect(article2?.body?.creator).toEqual([{ did: SPEAKER_DID, name: "Dr. Lin", roleName: "Speaker" }]);
    expect(article2?.body?.contributor).toEqual([{ did: COORD_DID, roleName: "Editor" }]);
    expect(article2?.body?.agent).toEqual([{ name: "Demos", roleName: "Drafting", with: [COORD_DID] }]);

    device.seed(OTHER_COORD_DID, {
      type: ArchiveCredits.type,
      key: creditKey,
      to: CITY_DID,
      at: NOW + 50,
      body: {
        credits: {
          creator: [{ did: SPEAKER_DID, name: "Prof. Lin", roleName: "Speaker" }],
          contributor: [{ did: OTHER_COORD_DID, roleName: "Editor" }],
        },
      },
    });
    await device.settle();
    device.tick(60);

    const blockedOverwrite = await model.commands.archiveRecap.run({
      job: "job-byline",
      deliverableId: "recap-en",
      lang: "en",
      editedWithAgent: true,
    });
    expect(blockedOverwrite).toMatchObject({ ok: false, error: { code: "conflict" } });

    currentDraft = makeDraft("Revised lead after coordinator credit lock.");
    await model.commands.open.run({ job: "job-byline" });
    const revisedWithoutEdit = await model.commands.archiveRecap.run({
      job: "job-byline",
      deliverableId: "recap-en",
      lang: "en",
    });
    expect(revisedWithoutEdit.ok).toBe(true);
    const article3 = device.records("arc/article")[0];
    expect(article3?.body?.creator).toEqual([{ did: SPEAKER_DID, name: "Prof. Lin", roleName: "Speaker" }]);
    expect(article3?.body?.contributor).toEqual([{ did: OTHER_COORD_DID, roleName: "Editor" }]);
  } finally {
    device.dispose();
  }
});

test("0220 cityEditorial assigned Recap confirms in coordinator session while city-scope tasks are refused upfront without orphaned file writes", async () => {
  const eventRef = `${CITY_DID}~public-forum`;
  const audioRef = `${CITY_DID}~forum-take`;
  const recapSourcePayload = {
    id: "56".repeat(16),
    event: eventRef,
    from: [audioRef],
    durationMs: 75_000,
    transcript: "tr-forum",
    audio: "forum-part-1",
    recordingParts: [{ cid: "forum-part-1", offset: 0 }],
    parts: [{ cid: "forum-part-1", mime: "audio/mp4", offset: 0 }],
    reviewOnly: true,
    pictures: [],
  };
  const draft = {
    id: "forum-recap",
    kind: "post_article" as const,
    title: "Forum on Civic Archives",
    summary: "Public records outlast transient chat rooms.",
    createdAt: NOW - 3,
    blobs: [],
    body: JSON.stringify({
      workKind: "recap",
      lang: "en",
      lead: "Public records outlast transient chat rooms.",
      speakers: ["Dr. Lin", "ZuChiangMai", CITY_DID],
      recap: recapSourcePayload,
      blocks: [
        { kind: "heading", level: 2, text: "Durable Logs", timeLabel: "0:08" },
        { kind: "paragraph", text: "Signed records let every resident verify provenance offline." },
      ],
    }),
  };

  let threadGetCalls = 0;
  let peer: PeerBusServices | undefined;
  const coordDevice = start(demos, {
    city: CITY_DID,
    label: "ZuChiangMai",
    me: COORD_DID,
    residents: [COORD_DID, SPEAKER_DID],
    roles: ["coordinator"],
    now: NOW,
    commandBus: createPeerCommandBus(() => peer!),
    services: {
      demos: async (call, args): Promise<ValueMap> => {
        if (call === "settings-get") return { key: "ok" };
        if (call === "threads-get") {
          threadGetCalls++;
          if (args.threadId === "city-scope-assistant") {
            return makeThreadSnapshot({
              threadId: "city-scope-assistant",
              title: "Compile the forum Recap",
              tokens: 80,
              deliverables: [draft],
              userText: "Compile the forum Recap",
              createdAt: NOW - 8,
              updatedAt: NOW - 1,
            });
          }
          return makeThreadSnapshot({
            threadId: "city-recap-assigned",
            title: "Forum on Civic Archives",
            tokens: 120,
            origin: {
              kind: "routine",
              triggerJson: JSON.stringify({
                cityEditorial: true,
                manual: false,
                article: { language: "en", subtitleLanguages: [] },
                recap: recapSourcePayload,
              }),
              verified: true,
            },
            deliverables: [draft],
            createdAt: NOW - 10,
            updatedAt: NOW - 2,
          });
        }
        if (call === "threads-list") return { threads: [] };
        if (call === "bots-list") return { bots: [] };
        if (call === "routines-list") return { routines: [] };
        return {};
      },
    },
  });
  peer = coordDevice.ctx;

  try {
    coordDevice.seed(CITY_DID, {
      type: "city/role",
      key: "coord",
      to: CITY_DID,
      at: NOW - 100,
      body: { who: COORD_DID, kind: "coordinator", ok: true },
    });
    await coordDevice.settle();
    const coordModel = coordDevice.model<DemosModel>("demos");

    const filesBeforeCityScope = coordDevice.files.size;
    const callsBeforeCityScope = threadGetCalls;
    const cityScopedTask: DemosTaskDetail = {
      job: "city-scope-assistant",
      bot: "demos",
      owner: COORD_DID,
      scope: "city",
      role: "general",
      profile: "assistant",
      state: "done",
      ask: "Compile the forum Recap",
      steps: 1,
      tokens: 80,
      plan: [],
      checkpoints: [],
      deliverables: [draft],
      events: [],
      createdAt: NOW - 8,
      updatedAt: NOW - 1,
    };
    const cityScopeDenied = await archiveVerifiedRecap({
      ctx: coordDevice.ctx as Parameters<typeof archiveVerifiedRecap>[0]["ctx"],
      input: { job: "city-scope-assistant", deliverableId: "forum-recap", lang: "en" },
      snapshot: () => coordModel.sources.state.getSnapshot(),
      task: () => cityScopedTask,
      onLocalReceipt: () => {},
    });
    expect(cityScopeDenied).toMatchObject({ ok: false, error: { code: "forbidden" } });
    expect(threadGetCalls).toBe(callsBeforeCityScope);
    expect(coordDevice.files.size).toBe(filesBeforeCityScope);
    expect(coordDevice.records("arc/article")).toHaveLength(0);

    await coordModel.commands.open.run({ job: "city-recap-assigned" });
    const confirmedAssigned = await coordModel.commands.archiveRecap.run({
      job: "city-recap-assigned",
      deliverableId: "forum-recap",
      lang: "en",
    });
    expect(confirmedAssigned.ok).toBe(true);
    expect(coordDevice.records("arc/article")[0]?.body).toMatchObject({
      kind: "recap",
      creator: [{ name: "Dr. Lin", roleName: "Speaker" }],
    });
    expect(coordDevice.records("arc/article")[0]?.body?.contributor).toBeUndefined();
  } finally {
    coordDevice.dispose();
  }
});

test("adopt pins post_draft Recap/Article slots, room-photo caption stripping, archive_batch slide figures, and recap-routine redirect guard", async () => {
  const eventRef = `${CITY_DID}~seed-talk`;
  const roomRef = `${CITY_DID}~seed-room`;
  const slidesRef = `${CITY_DID}~seed-slides`;
  const jpegBytes = new Uint8Array([0xff, 0xd8, 0x02, 0xff, 0xd9]);

  const recapSourcePayload = {
    id: "78".repeat(16),
    event: eventRef,
    from: [`${CITY_DID}~seed-audio`, slidesRef, roomRef],
    durationMs: 60_000,
    transcript: "tr-seed",
    audio: "seed-part-1",
    recordingParts: [{ cid: "seed-part-1", offset: 0 }],
    parts: [{ cid: "seed-part-1", mime: "audio/mp4", offset: 0 }],
    pictures: [
      { ref: roomRef, cid: "room-cid", mime: "image/jpeg", size: 120 },
      { ref: slidesRef, cid: "slide-2-cid", mime: "image/png", size: 90, slide: 2 },
    ],
  };

  const recapEn = {
    id: "recap-en",
    kind: "post_article" as const,
    title: "Seed Saving Protocols",
    summary: "Dry storage extends germination.",
    createdAt: NOW - 6,
    blobs: [
      { path: "room.jpg", cid: "room-cid", mime: "image/jpeg", size: 120 },
      { path: "slide2.png", cid: "slide-2-cid", mime: "image/png", size: 90 },
    ],
    body: JSON.stringify({
      workKind: "recap",
      lang: "en",
      lead: "Dry storage extends germination.",
      speakers: ["Dr. Lin"],
      recap: recapSourcePayload,
      blocks: [
        { kind: "image", cid: "room-cid", mime: "image/jpeg", size: 120, caption: "Room caption to strip" },
        { kind: "paragraph", text: "Silica gel lowers relative humidity below twenty percent." },
        { kind: "image", cid: "slide-2-cid", mime: "image/png", size: 90, slide: 2, caption: "Slide 2 humidity curve" },
      ],
    }),
  };

  const manuscriptEn = {
    id: "manuscript-en",
    kind: "post_article" as const,
    title: "Seed Saving Transcript",
    summary: "Verbatim transcript",
    createdAt: NOW - 5,
    blobs: [],
    body: JSON.stringify({
      edition: "manuscript",
      verbatim: true,
      lang: "en",
      blocks: [{ kind: "paragraph", timeLabel: "0:05", text: "[0:05] Dr. Lin · Silica gel lowers humidity." }],
    }),
  };

  const essayZh = {
    id: "essay-zh",
    kind: "post_article" as const,
    title: "留种与风土适应",
    summary: "独立原创随笔。",
    createdAt: NOW - 4,
    blobs: [{ path: "photo.jpg", cid: "essay-photo-cid", mime: "image/jpeg", size: 100 }],
    body: JSON.stringify({
      workKind: "article",
      lang: "zh-Hans",
      lead: "开放授粉维持地方品种多样性。",
      blocks: [
        { kind: "image", cid: "essay-photo-cid", mime: "image/jpeg", size: 100, caption: "Kept essay photo caption" },
        { kind: "paragraph", text: "风土筛选使地方品种在低投入下保持稳产。" },
      ],
    }),
  };

  const pdfBytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34]);
  const pdfCid = blobRef(pdfBytes, "application/pdf").ref.toString();
  const archiveBatchWithSlides = {
    id: "batch-illustrated",
    kind: "archive_batch" as const,
    title: "Seed Workshop Slides",
    summary: "Illustrated workshop notes.",
    createdAt: NOW - 3,
    blobs: [{ path: "deck.pdf", cid: pdfCid, mime: "application/pdf", size: pdfBytes.byteLength }],
    body: JSON.stringify({
      lead: "Workshop summary.",
      lang: "en",
      markdown: [
        "# Seed Workshop Slides",
        "Workshop summary.",
        "## Germination @01:10 #2",
        "[01:15] Dry jars well.",
        "![Humidity chart](slide:2)",
      ].join("\n\n"),
    }),
  };

  let peer: PeerBusServices | undefined;
  const device = start(demos, {
    city: CITY_DID,
    label: "ZuChiangMai",
    me: COORD_DID,
    residents: [COORD_DID, SPEAKER_DID],
    roles: ["coordinator"],
    now: NOW,
    commandBus: createPeerCommandBus(() => peer!, {
      fallback: {
        async invoke(app, cmd, args) {
          if (app === "post" && cmd === "uploadMedia") {
            const bytes = args?.bytes as Uint8Array;
            return { ok: true, data: { cid: blobRef(bytes, "image/jpeg").ref.toString(), mime: "image/jpeg", size: bytes.length } };
          }
          return { ok: true, data: {} };
        },
      },
    }),
    services: {
      demos: async (call, input): Promise<ValueMap> => {
        if (call === "settings-get") return { key: "ok" };
        if (call === "threads-get") {
          if (input.threadId === "job-routine-recap") {
            return makeThreadSnapshot({
              threadId: "job-routine-recap",
              title: "Seed Saving Protocols",
              tokens: 50,
              origin: { kind: "routine", triggerJson: JSON.stringify({ manual: true, recap: recapSourcePayload }), verified: true },
              deliverables: [recapEn, manuscriptEn],
              createdAt: NOW - 10,
              updatedAt: NOW - 1,
            });
          }
          if (input.threadId === "job-adopt-suite") {
            return makeThreadSnapshot({
              threadId: "job-adopt-suite",
              title: "Prepare drafts",
              tokens: 80,
              deliverables: [recapEn, manuscriptEn, essayZh, archiveBatchWithSlides],
              userText: "Prepare drafts",
              createdAt: NOW - 10,
              updatedAt: NOW - 1,
            });
          }
        }
        if (call === "threads-list") return { threads: [] };
        if (call === "bots-list") return { bots: [] };
        if (call === "routines-list") return { routines: [] };
        return {};
      },
    },
  });
  peer = device.ctx;

  try {
    device.seed(CITY_DID, {
      type: "city/role",
      key: "coord",
      to: CITY_DID,
      at: NOW - 100,
      body: { who: COORD_DID, kind: "coordinator", ok: true },
    });
    device.files.set(pdfCid, { bytes: pdfBytes, type: "application/pdf", state: "sent" });
    await device.settle();

    const model = device.model<DemosModel>("demos");
    const offSlides = model.registerSlideRenderer?.(async () => ({
      count: 3,
      close() {},
      async renderSlideJpeg(page) {
        expect(page).toBe(2);
        return { bytes: jpegBytes, width: 1600, height: 900 };
      },
    }));

    await model.commands.open.run({ job: "job-routine-recap" });
    const blockedRoutineAdopt = await model.commands.adopt.run({
      job: "job-routine-recap",
      deliverableId: "recap-en",
      target: "archive_item",
    });
    expect(blockedRoutineAdopt).toMatchObject({
      ok: false,
      error: { code: "invalid", messageKey: "Open the Recap and choose Add to Archive." },
    });
    expect(device.records("arc/item")).toHaveLength(0);
    expect(device.records("arc/article")).toHaveLength(0);

    await model.commands.open.run({ job: "job-adopt-suite" });
    const recapDraftRes = await model.commands.adopt.run({
      job: "job-adopt-suite",
      deliverableId: "recap-en",
      target: "post_draft",
    });
    const manuscriptDraftRes = await model.commands.adopt.run({
      job: "job-adopt-suite",
      deliverableId: "manuscript-en",
      target: "post_draft",
    });
    expect(recapDraftRes.ok && manuscriptDraftRes.ok).toBe(true);
    if (!recapDraftRes.ok || !manuscriptDraftRes.ok) return;
    expect(recapDraftRes.data.keys[0]).not.toBe(manuscriptDraftRes.data.keys[0]);

    const essayDraftRes = await model.commands.adopt.run({
      job: "job-adopt-suite",
      deliverableId: "essay-zh",
      target: "post_draft",
    });
    expect(essayDraftRes.ok).toBe(true);

    const drafts = await device.ctx.data.read("post/draft");
    const savedRecapDraft = drafts.find((d) => d.key === recapDraftRes.data.keys[0])?.value as {
      workKind?: string;
      creator?: unknown;
      blocks?: { kind?: string; slide?: number; caption?: string }[];
      segments?: { media?: { cid?: string }[] }[];
    };
    expect(savedRecapDraft).toMatchObject({
      workKind: "recap",
      creator: [{ name: "Dr. Lin", roleName: "Speaker" }],
    });
    expect(savedRecapDraft?.blocks?.find((b) => b.kind === "image" && !b.slide)?.caption).toBeUndefined();
    expect(savedRecapDraft?.blocks?.find((b) => b.kind === "image" && b.slide === 2)?.caption).toBe("Slide 2 humidity curve");
    expect(savedRecapDraft?.segments?.[0]?.media?.map((m) => m.cid)).toEqual(["room-cid", "slide-2-cid"]);

    const savedEssayDraft = drafts.find((d) => (d.value as { title?: string }).title === "留种与风土适应")?.value as {
      workKind?: string;
      creator?: unknown;
      blocks?: { kind?: string; caption?: string }[];
    };
    expect(savedEssayDraft).toMatchObject({
      workKind: "article",
      creator: [{ did: COORD_DID, roleName: "Author" }],
    });
    expect(savedEssayDraft?.blocks?.[0]?.caption).toBe("Kept essay photo caption");

    const batchDraftRes = await model.commands.adopt.run({
      job: "job-adopt-suite",
      deliverableId: "batch-illustrated",
      target: "post_draft",
    });
    expect(batchDraftRes.ok).toBe(true);

    const batchArcRes = await model.commands.adopt.run({
      job: "job-adopt-suite",
      deliverableId: "batch-illustrated",
      target: "archive_item",
    });
    expect(batchArcRes.ok).toBe(true);
    const batchArticles = device.records("arc/article");
    expect(batchArticles).toHaveLength(1);
    expect(batchArticles[0]?.body).toMatchObject({
      kind: "article",
      title: "Seed Workshop Slides",
      about: "Workshop summary.",
      lang: "en",
      creator: [{ did: COORD_DID, roleName: "Author" }],
      cover: { type: "image/jpeg", w: 1600, h: 900 },
    });
    expect(device.records("arc/file")).toHaveLength(1);
    expect(device.records("arc/item")).toHaveLength(0);

    offSlides?.();
  } finally {
    device.dispose();
  }
});
