// @vitest-environment happy-dom

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { recapBlockId } from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import type { ValueMap } from "@pol/zu";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";
import { PaperCanvasPane } from "../src/client/paper-canvas.tsx";
import * as demos from "../src/index.ts";
import { type DemosDeliverable, type DemosModel, type DemosTaskDetail, selectCanvasDeliverables } from "../src/model.ts";
import { createPeerCommandBus, type PeerBusServices } from "./peer-bus.ts";
import { makeWireMessage } from "./test-entries.ts";

const CITY_DID = "did:zu:cccccccccccccccccccccccc";
const COORD_DID = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
const SPEAKER_DID = "did:zu:bbbbbbbbbbbbbbbbbbbbbbbb";
const NOW = 1_700_000_000;

const PNG_2X1 = Uint8Array.from(
  Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAADUlEQVR4nGP4z8DAwAAABQAB/6P8sQAAAABJRU5ErkJggg==", "base64"),
);
const PNG_1X2 = Uint8Array.from(
  Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAACCAIAAAD91JpzAAAADUlEQVR4nGNgYGD4DwAAggEA/8b6XwAAAABJRU5ErkJggg==", "base64"),
);

async function readJsonBlob(device: ReturnType<typeof start>, cid: string) {
  const bytes = await device.ctx.files.read(cid);
  if (!bytes) throw new Error(`Missing stored JSON blob ${cid}`);
  return JSON.parse(new TextDecoder().decode(bytes));
}

function listFilesRecursive(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      out.push(...listFilesRecursive(full));
    } else {
      out.push(full);
    }
  }
  return out;
}

test("cross-turn same-work Markdown editions aggregate into canvasTurnDeliverables and switch languages in PaperCanvasPane without pair", () => {
  const work = "recap-metabolic-2026";
  const enDraft: DemosDeliverable = {
    id: "turn1-en",
    kind: "post_article",
    title: "Metabolic Reserve in Practice",
    summary: "English recap",
    createdAt: 100,
    blobs: [{ path: "work/deck/slide-03.png", cid: "cid-slide-3", mime: "image/png", size: 80 }],
    body: JSON.stringify({
      workKind: "recap",
      work,
      lang: "en",
      lead: "Muscle mass anchors glucose clearance.",
      blocks: [
        { kind: "heading", level: 2, text: "Core Mechanism" },
        { kind: "paragraph", text: "Skeletal muscle clears most post-meal glucose." },
        { kind: "image", cid: "cid-slide-3", slide: 3, caption: "Slide 3 clearance curve" },
      ],
    }),
  };
  const zhDraftV1: DemosDeliverable = {
    id: "turn2-zh-v1",
    kind: "post_article",
    title: "代谢储备初稿",
    summary: "旧中文版",
    createdAt: 200,
    blobs: [{ path: "work/deck/slide-03.png", cid: "cid-slide-3", mime: "image/png", size: 80 }],
    body: JSON.stringify({
      workKind: "recap",
      work,
      lang: "zh-Hans",
      lead: "旧导语。",
      blocks: [{ kind: "paragraph", text: "旧版本中文正文。" }],
    }),
  };
  const thDraft: DemosDeliverable = {
    id: "turn3-th",
    kind: "post_article",
    title: "ทุนสำรองเมแทบอลิก",
    summary: "สรุปภาษาไทย",
    createdAt: 300,
    blobs: [{ path: "work/deck/slide-03.png", cid: "cid-slide-3", mime: "image/png", size: 80 }],
    body: JSON.stringify({
      workKind: "recap",
      work,
      lang: "th",
      lead: "มวลกล้ามเนื้อช่วยกำจัดกลูโคสหลังอาหาร",
      blocks: [{ kind: "paragraph", text: "กล้ามเนื้อลายรับหน้าที่หลักในการกำจัดกลูโคสหลังมื้ออาหาร" }],
    }),
  };
  const zhDraftV2: DemosDeliverable = {
    id: "turn4-zh-v2",
    kind: "post_article",
    title: "肌力与代谢储备",
    summary: "精校中文版",
    createdAt: 400,
    blobs: [{ path: "work/deck/slide-03.png", cid: "cid-slide-3", mime: "image/png", size: 80 }],
    body: JSON.stringify({
      workKind: "recap",
      work,
      lang: "zh-Hans",
      lead: "骨骼肌决定餐后葡萄糖清除下限。",
      blocks: [{ kind: "paragraph", text: "精校版：骨骼肌承担主要餐后葡萄糖清除任务。" }],
    }),
  };
  const unrelatedReport: DemosDeliverable = {
    id: "turn4-report",
    kind: "report",
    title: "Audit Notes",
    summary: "Unrelated notes",
    createdAt: 405,
    blobs: [],
    body: JSON.stringify({ title: "Audit Notes", text: "Unrelated report in turn 4" }),
  };

  const task: Pick<DemosTaskDetail, "deliverables" | "entries"> = {
    deliverables: [enDraft, zhDraftV1, thDraft, zhDraftV2, unrelatedReport],
    entries: [
      { entryId: 1, kind: "user", at: 90, text: "Draft English recap" },
      { entryId: 2, kind: "deliverable", at: 100, data: JSON.stringify({ id: "turn1-en" }) },
      { entryId: 3, kind: "user", at: 190, text: "Translate to Chinese" },
      { entryId: 4, kind: "deliverable", at: 200, data: JSON.stringify({ id: "turn2-zh-v1" }) },
      { entryId: 5, kind: "user", at: 290, text: "Translate to Thai" },
      { entryId: 6, kind: "deliverable", at: 300, data: JSON.stringify({ id: "turn3-th" }) },
      { entryId: 7, kind: "user", at: 390, text: "Polish Chinese version" },
      { entryId: 8, kind: "deliverable", at: 400, data: JSON.stringify({ id: "turn4-zh-v2" }) },
      { entryId: 9, kind: "deliverable", at: 405, data: JSON.stringify({ id: "turn4-report" }) },
    ],
  };

  const aggregated = selectCanvasDeliverables(task, thDraft);
  expect(aggregated.map((d) => d.id)).toEqual(["turn1-en", "turn4-zh-v2", "turn3-th"]);

  const box = document.createElement("div");
  const root = createRoot(box);
  const adopt = vi.fn().mockResolvedValue({
    ok: true,
    data: { adopted: true, job: "job-multi", deliverableId: "turn3-th", target: "archive_item", keys: ["k1"] },
  });
  let current: DemosDeliverable = thDraft;
  const render = (active: DemosDeliverable) => {
    current = active;
    flushSync(() =>
      root.render(
        <PaperCanvasPane
          job="job-multi"
          deliverable={active}
          deliverables={aggregated}
          receipts={[]}
          useFile={(cid) => `/file/${cid}`}
          canManageCity
          cityClosed={false}
          busy={false}
          adopt={adopt}
          go={vi.fn()}
          toast={vi.fn()}
          onSelectDeliverable={(id) => {
            const next = aggregated.find((d) => d.id === id);
            if (next) render(next);
          }}
          onClose={vi.fn()}
          t={(key) => key}
        />,
      ),
    );
  };

  try {
    render(thDraft);
    expect([...box.querySelectorAll("[data-lang]")].map((el) => el.textContent)).toEqual(["English", "简体中文", "ไทย"]);
    expect(box.querySelector(".dm-canvas-tabs")).toBeNull();
    expect(box.textContent).toContain("กล้ามเนื้อลายรับหน้าที่หลักในการกำจัดกลูโคสหลังมื้ออาหาร");

    const zhBtn = box.querySelector<HTMLButtonElement>('[data-lang="zh-Hans"]');
    zhBtn?.click();
    expect(current.id).toBe("turn4-zh-v2");
    expect(box.textContent).toContain("精校版：骨骼肌承担主要餐后葡萄糖清除任务。");
    expect(box.textContent).not.toContain("旧版本中文正文");

    const enBtn = box.querySelector<HTMLButtonElement>('[data-lang="en"]');
    enBtn?.click();
    expect(current.id).toBe("turn1-en");
    expect(box.textContent).toContain("Skeletal muscle clears most post-meal glucose.");

    const addBtn = [...box.querySelectorAll("button")].find((b) => b.textContent === "Add to Archive");
    expect(addBtn).toBeDefined();
    addBtn?.click();
    expect(adopt).toHaveBeenCalledWith({ job: "job-multi", deliverableId: "turn1-en", target: "archive_item" });
  } finally {
    root.unmount();
  }
});

test("one-click Add to Archive atomically co-signs all same-work language editions into one Archive work with shared -fig-N records and user DID authorship", async () => {
  const eventRef = `${CITY_DID}~longevity-symposium`;
  const work = "recap-metabolic-tri";
  let remoteThreads: Record<string, ValueMap> = {};
  let peer: PeerBusServices | undefined;

  const device = start(demos, {
    city: CITY_DID,
    label: "ZuChiangMai",
    me: COORD_DID,
    residents: [COORD_DID, SPEAKER_DID],
    roles: ["coordinator"],
    now: NOW,
    commandBus: createPeerCommandBus(() => {
      if (!peer) throw new Error("Peer command bus not initialized");
      return peer;
    }),
    services: {
      demos: async (call, input) => {
        if (call === "threads-get" && typeof input.threadId === "string") {
          const matched = remoteThreads[input.threadId];
          if (matched) return matched;
        }
        if (call === "threads-list") return { threads: [] };
        if (call === "settings-get") return { key: "ok", provider: "Fixture" };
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

    const slideKept = await device.ctx.files.put(PNG_2X1, "image/png");
    const roomKept = await device.ctx.files.put(PNG_1X2, "image/png");
    const sharedBlobs = [
      { path: "work/deck/slide-03.png", cid: slideKept.cid, mime: "image/png", size: slideKept.size },
      { path: "inputs/room-01.png", cid: roomKept.cid, mime: "image/png", size: roomKept.size },
    ];

    const makeEdition = (id: string, lang: string, title: string, lead: string, heading: string, para: string, createdAt: number) => ({
      id,
      kind: "post_article",
      title,
      summary: lead,
      createdAt,
      blobs: sharedBlobs,
      body: JSON.stringify({
        workKind: "recap",
        work,
        eventRef,
        lang,
        lead,
        speakers: ["Dr. Lin"],
        blocks: [
          { kind: "heading", level: 2, text: heading },
          { kind: "paragraph", text: para },
          { kind: "image", cid: slideKept.cid, src: "work/deck/slide-03.png", slide: 3, alt: "Slide 3", caption: `Slide 3 (${lang})` },
          { kind: "image", cid: roomKept.cid, src: "inputs/room-01.png", alt: "Room photo" },
        ],
      }),
    });

    const trilingualDeliverables = [
      makeEdition(
        "art-pack:en",
        "en",
        "Muscle Mass and Metabolic Reserve",
        "Skeletal muscle anchors post-meal glucose clearance.",
        "Glucose Clearance",
        "Resistance training raises glucose disposal capacity.",
        NOW - 30,
      ),
      makeEdition(
        "art-pack:zh-Hans",
        "zh-Hans",
        "肌力与代谢储备",
        "骨骼肌容积决定餐后葡萄糖清除下限。",
        "葡萄糖清除机制",
        "抗阻训练显著提升餐后葡萄糖清除能力。",
        NOW - 20,
      ),
      makeEdition(
        "art-pack:th",
        "th",
        "มวลกล้ามเนื้อและทุนสำรองเมแทบอลิก",
        "มวลกล้ามเนื้อช่วยกำหนดขีดล่างของการกำจัดกลูโคสหลังอาหาร",
        "กลไกการกำจัดกลูโคส",
        "การฝึกแรงต้านช่วยเพิ่มความสามารถในการกำจัดกลูโคสหลังอาหาร",
        NOW - 10,
      ),
    ];

    remoteThreads = {
      "job-trilingual-recap": {
        thread: {
          threadId: "job-trilingual-recap",
          botId: "demos",
          ownerDid: COORD_DID,
          title: "Generate trilingual recap",
          state: "idle",
          tokens: 240,
          artifactCount: trilingualDeliverables.length,
          createdAt: NOW - 40,
          updatedAt: NOW - 5,
        },
        messages: [
          makeWireMessage({
            threadId: "job-trilingual-recap",
            seq: 1,
            role: "user",
            at: NOW - 40,
            blocks: [{ kind: "text", text: "Generate trilingual recap" }],
          }),
          makeWireMessage({
            threadId: "job-trilingual-recap",
            seq: 2,
            role: "bot",
            at: NOW - 5,
            blocks: [
              { kind: "text", text: "Trilingual recap ready." },
              {
                kind: "artifact",
                artifactId: "art-pack",
                name: "recap-pack.md",
                version: 1,
                mime: "text/markdown",
                artifactKind: "post_article",
                description: "Trilingual recap",
                sizeBytes: 1200,
              },
            ],
          }),
        ] as unknown as ValueMap["messages"],
        cursor: 2,
        hasMoreBefore: false,
        queued: [],
        deliverables: trilingualDeliverables as unknown as ValueMap["deliverables"],
      },
    };

    await device.settle();
    const model = device.model<DemosModel>("demos");
    expect((await model.commands.open.run({ job: "job-trilingual-recap" })).ok).toBe(true);

    const outcome = await model.commands.adopt.run({
      job: "job-trilingual-recap",
      deliverableId: "art-pack:en",
      target: "archive_item",
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;

    const articles = device.records("arc/article");
    expect(articles).toHaveLength(3);
    expect(articles.map((r) => r.header.key).sort()).toEqual([`${work}:en`, `${work}:th`, `${work}:zh-Hans`]);
    for (const rec of articles) {
      expect(rec.header.by).toBe(COORD_DID);
      expect(rec.header.by).not.toBe(CITY_DID);
      expect(rec.body).toMatchObject({
        kind: "recap",
        work,
        event: eventRef,
        cover: { cid: slideKept.cid, type: "image/png", w: 2, h: 1 },
        creator: [{ did: SPEAKER_DID, name: "Dr. Lin", roleName: "Speaker" }],
      });
      const recBody = rec.body as Record<string, unknown> | undefined;
      expect(recBody).toBeDefined();
      const fromList = Array.isArray(recBody?.from) ? (recBody.from as string[]) : [];
      expect(fromList).toContain(`${COORD_DID}~${work}-fig-3`);
      expect(fromList).toContain(`${COORD_DID}~${work}-fig-2`);
    }

    const files = device.records("arc/file");
    expect(files).toHaveLength(2);
    expect(files.map((r) => r.header.key).sort()).toEqual([`${work}-fig-2`, `${work}-fig-3`]);

    const zhArticle = articles.find((r) => r.header.key === `${work}:zh-Hans`);
    const zhBody = zhArticle?.body as Record<string, unknown> | undefined;
    expect(zhBody).toBeDefined();
    const zhManuscript = await readJsonBlob(device, String(zhBody?.file));
    const figures = (zhManuscript.sections[0]?.paragraphs ?? []).filter((p: { kind?: string }) => p.kind === "figure");
    expect(figures).toHaveLength(2);
    expect(figures[0]).toMatchObject({
      kind: "figure",
      photo: recapBlockId(`${COORD_DID}~${work}-fig-3`),
      cid: slideKept.cid,
      mime: "image/png",
      w: 2,
      h: 1,
    });
    expect(figures[1]).toMatchObject({
      kind: "figure",
      photo: recapBlockId(`${COORD_DID}~${work}-fig-2`),
      cid: roomKept.cid,
      mime: "image/png",
      w: 1,
      h: 2,
    });

    const snap = model.sources.state.getSnapshot();
    const receiptDeliverableIds = snap.receipts
      .filter((r) => r.job === "job-trilingual-recap" && r.target === "archive_item")
      .map((r) => r.deliverableId)
      .sort();
    expect(receiptDeliverableIds).toEqual(["art-pack:en", "art-pack:th", "art-pack:zh-Hans"]);
  } finally {
    device.dispose();
  }
});

test("packages/srv-demos/skills/press syncs the full press tree and all four editorial skills are free of conflicts and stray backticks", () => {
  const repoRoot = resolve(import.meta.dirname, "../../..");
  const srcPressDir = join(repoRoot, ".agents/skills/press");
  const dstPressDir = join(repoRoot, "packages/srv-demos/skills/press");
  const skillsRoot = join(repoRoot, "packages/srv-demos/skills");

  const srcFiles = listFilesRecursive(srcPressDir)
    .map((p) => relative(srcPressDir, p))
    .sort();
  expect(srcFiles.length).toBeGreaterThanOrEqual(43);

  for (const rel of srcFiles) {
    const dstPath = join(dstPressDir, rel);
    expect(existsSync(dstPath), `missing synced press file: ${rel}`).toBe(true);
    if (rel !== "SKILL.md") {
      expect(readFileSync(dstPath, "utf8")).toBe(readFileSync(join(srcPressDir, rel), "utf8"));
    }
  }

  for (const skill of ["press", "event-recap", "careful-translation", "archive-curator"]) {
    const text = readFileSync(join(skillsRoot, skill, "SKILL.md"), "utf8");
    expect(text, `empty backticks in ${skill}`).not.toMatch(/(^|[^`])``([^`]|$)/m);
    expect(text, `missing shared work / Canvas guidance in ${skill}`).toMatch(/attach_artifact/);
    expect(text, `missing shared work mention in ${skill}`).toMatch(/\bwork\b/);
    expect(text, `missing interactive arc/article records_publish ban in ${skill}`).toMatch(
      /never call `pol\/records_publish`.*arc\/article/i,
    );
    expect(text, `missing blobs_read missing-source guardrail in ${skill}`).toMatch(/blobs_read/);
  }
});
