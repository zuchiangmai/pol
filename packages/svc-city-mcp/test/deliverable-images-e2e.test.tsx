// @vitest-environment happy-dom

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Connection, localDaemon } from "@earendil-works/pi-env";
import { recapBlockId } from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import { openBlob } from "@pol/host";
import { Cid, type ValueMap } from "@pol/zu";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { idOf as archiveBlockIdOf } from "../../../market/archive/src/fold.ts";
import * as archiveApp from "../../../market/archive/src/index.ts";
import type { ArchiveModel } from "../../../market/archive/src/model.ts";
import { PaperCanvasPane } from "../../../market/demos/src/client/paper-canvas.tsx";
import * as demosApp from "../../../market/demos/src/index.ts";
import type { DemosDeliverable, DemosModel } from "../../../market/demos/src/model.ts";
import { createPeerCommandBus, type PeerBusServices } from "../../../market/demos/test/peer-bus.ts";
import { DemosVmPool } from "../../srv-demos/src/vm-pool.ts";
import { tell } from "../../srv-demos/test/support.ts";
import { CAROL, CITY, makeRoot, openCity } from "./support.ts";

const PNG_1X1 = Uint8Array.from(
  Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC", "base64"),
);
const PNG_2X1 = Uint8Array.from(
  Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAADUlEQVR4nGP4z8DAwAAABQAB/6P8sQAAAABJRU5ErkJggg==", "base64"),
);

const extraCleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  for (const fn of extraCleanups.splice(0).reverse()) {
    await fn();
  }
});

async function readHostBlobBytes(storageRoot: string, cidStr: string): Promise<Uint8Array> {
  const opened = await openBlob(storageRoot, Cid.parse(cidStr));
  if (!opened) throw new Error(`Missing host blob ${cidStr}`);
  try {
    const buf = Buffer.alloc(opened.size);
    let offset = 0;
    while (offset < opened.size) {
      const r = await opened.file.read(buf, offset, opened.size - offset, offset);
      if (r.bytesRead === 0) break;
      offset += r.bytesRead;
    }
    return new Uint8Array(buf.subarray(0, offset));
  } finally {
    await opened.file.close();
  }
}

it("end-to-end: attaches trilingual JSON and split Markdown from mock remote, survives disconnect and service reopen, renders all languages in PaperCanvasPane, and archives + reopens every edition with verified original bytes", async () => {
  const hostRoot = makeRoot();
  const remoteDir = mkdtempSync(join(tmpdir(), "pol-f7-e2e-remote-"));
  extraCleanups.push(() => rmSync(remoteDir, { recursive: true, force: true }));
  mkdirSync(join(remoteDir, "work", "deck"), { recursive: true });
  mkdirSync(join(remoteDir, "outputs"), { recursive: true });

  const conn = new Connection({ command: [localDaemon()] });
  extraCleanups.push(() => conn.close().catch(() => undefined));

  const remoteContentReads: string[] = [];
  let remotePool: DemosVmPool | undefined;

  const city1 = await openCity(hostRoot);
  const coord = city1.as(CAROL);
  const now = Math.trunc(Date.now() / 1000);
  const eventRef = `${CITY}~f7-metabolic-talk`;
  await city1.put(CITY, "ev/event", "f7-metabolic-talk", {
    title: "Metabolic Reserve E2E",
    start: now - 400,
    end: now - 200,
    place: "Main Hall",
    about: "Synthetic E2E event",
  });

  remotePool = new DemosVmPool({
    dataDir: join(hostRoot, "demos-remote-proxy"),
    vault: city1.demos.engine.vault,
    remoteConnectionFactory: (key) => (key === `${CAROL}:demos` ? { connection: conn, cwd: remoteDir } : undefined),
  });
  extraCleanups.push(() => remotePool?.close().catch(() => undefined));

  const remoteEnv = remotePool.resolveEnv({ ownerId: CAROL, botId: "demos" });
  const countingRemoteEnv = new Proxy(remoteEnv, {
    get(target, prop, receiver) {
      const val = Reflect.get(target, prop, receiver);
      if (typeof val !== "function") return val;
      if (prop === "openBinaryReader") {
        return async (...args: unknown[]) => {
          const p = String(args[0] ?? "");
          const res = await val.apply(target, args);
          if (!res.ok) return res;
          const reader = res.value;
          return {
            ok: true as const,
            value: {
              info: reader.info.bind(reader),
              scanLines: reader.scanLines.bind(reader),
              close: reader.close.bind(reader),
              async read(offset: number, length: number, context: unknown) {
                remoteContentReads.push(p);
                return await reader.read(offset, length, context);
              },
            },
          };
        };
      }
      if (prop === "readBinaryFile") {
        return async (...args: unknown[]) => {
          remoteContentReads.push(String(args[0] ?? ""));
          return await val.apply(target, args);
        };
      }
      return val.bind(target);
    },
  });

  const resolveEnvSpy = vi.spyOn(city1.demos.engine.vmPool, "resolveEnv").mockImplementation((scope) => {
    if (scope.ownerId === CAROL && scope.botId === "demos" && scope.guestThreadId === undefined) {
      return countingRemoteEnv;
    }
    return DemosVmPool.prototype.resolveEnv.call(city1.demos.engine.vmPool, scope);
  });

  const localWs = city1.demos.engine.vmPool.botWorkspaceDir(CAROL, "demos");
  mkdirSync(join(localWs, "work", "deck"), { recursive: true });
  writeFileSync(join(localWs, "work", "deck", "slide-03.png"), PNG_2X1);

  const created = await coord("threads-create", { title: "F7 E2E Trilingual" });
  const threadId = created.thread.threadId;

  const workTri = "recap-f7-e2e-trilingual";
  const makeTriJson = (tag: string) =>
    JSON.stringify({
      workKind: "recap",
      work: workTri,
      eventRef,
      speakers: ["Dr. Lin"],
      editions: [
        {
          lang: "en",
          title: `Metabolic Reserve (${tag})`,
          lead: `English lead (${tag}).`,
          markdown: `## Findings (${tag})\n\nSkeletal muscle anchors glucose disposal.\n\n![Slide 3 EN (${tag})](work/deck/slide-03.png)\n\n![Room EN (${tag})](work/deck/fig-02.png)`,
        },
        {
          lang: "zh-Hans",
          title: `代谢储备复盘（${tag}）`,
          lead: `中文导语（${tag}）。`,
          markdown: `## 核心机制（${tag}）\n\n骨骼肌承担主要餐后葡萄糖清除。\n\n![第 3 页幻灯片（${tag}）](work/deck/slide-03.png)\n\n![现场配图（${tag}）](work/deck/fig-02.png)`,
        },
        {
          lang: "th",
          title: `สรุปทุนสำรองเมแทบอลิก (${tag})`,
          lead: `บทนำภาษาไทย (${tag})`,
          blocks: [
            { kind: "heading", level: 2, text: `กลไกหลัก (${tag})` },
            { kind: "paragraph", text: "มวลกล้ามเนื้อช่วยกำจัดกลูโคสหลังอาหาร" },
            { kind: "image", src: "work/deck/slide-03.png", slide: 3, alt: `สไลด์ 3 (${tag})`, caption: `คำอธิบายสไลด์ 3 (${tag})` },
            { kind: "image", mediaPath: "work/deck/fig-02.png", alt: `ภาพประกอบ (${tag})`, caption: `ภาพห้องบรรยาย (${tag})` },
          ],
        },
      ],
    });

  writeFileSync(join(remoteDir, "work", "deck", "slide-03.png"), PNG_1X1);
  writeFileSync(join(remoteDir, "work", "deck", "fig-02.png"), PNG_2X1);
  const v1DraftText = makeTriJson("v1");
  writeFileSync(join(remoteDir, "outputs", "holiday-recap.json"), v1DraftText, "utf8");

  const v1Tell = await tell(city1.demos, CAROL, threadId, "attach_artifact", {
    path: "outputs/holiday-recap.json",
    name: "holiday-recap.json",
    kind: "recap",
    description: "Trilingual v1",
  });
  expect(v1Tell).toMatch(/^done/);
  expect(remoteContentReads.filter((p) => p !== "outputs/holiday-recap.json")).toEqual(["work/deck/slide-03.png", "work/deck/fig-02.png"]);
  const v1Artifact = city1.demos.artifacts
    .list({ ownerId: CAROL, threadId })
    .find((a) => a.name === "holiday-recap.json" && a.version === 1);
  expect(v1Artifact).toBeDefined();

  remoteContentReads.length = 0;
  const badDraftText = JSON.stringify({
    workKind: "recap",
    work: workTri,
    editions: [{ lang: "en", title: "Broken", markdown: "![Missing](work/deck/missing-99.png)" }],
  });
  writeFileSync(join(remoteDir, "outputs", "holiday-recap.json"), badDraftText, "utf8");
  const badTell = await tell(city1.demos, CAROL, threadId, "attach_artifact", {
    path: "outputs/holiday-recap.json",
    name: "holiday-recap.json",
    kind: "recap",
  });
  expect(badTell).toMatch(/^refused/);
  expect(badTell).toContain("work/deck/missing-99.png");
  expect(city1.demos.artifacts.list({ ownerId: CAROL, threadId }).filter((a) => a.name === "holiday-recap.json")).toHaveLength(1);

  remoteContentReads.length = 0;
  writeFileSync(join(remoteDir, "work", "deck", "slide-03.png"), PNG_2X1);
  writeFileSync(join(remoteDir, "work", "deck", "fig-02.png"), PNG_1X1);
  const v2DraftText = makeTriJson("v2");
  writeFileSync(join(remoteDir, "outputs", "holiday-recap.json"), v2DraftText, "utf8");
  const v2Tell = await tell(city1.demos, CAROL, threadId, "attach_artifact", {
    path: "outputs/holiday-recap.json",
    name: "holiday-recap.json",
    kind: "recap",
    description: "Trilingual v2",
  });
  expect(v2Tell).toMatch(/^done/);
  expect(remoteContentReads.filter((p) => p !== "outputs/holiday-recap.json")).toEqual(["work/deck/slide-03.png", "work/deck/fig-02.png"]);

  const workSplit = "recap-f7-e2e-split-md";
  for (const [lang, file, title] of [
    ["en", "split-en.md", "Split Edition EN"],
    ["zh-Hans", "split-zh.md", "分语稿中文"],
    ["th", "split-th.md", "ฉบับภาษาไทย"],
  ] as const) {
    remoteContentReads.length = 0;
    const md = `---\nworkKind: recap\nwork: ${workSplit}\neventRef: ${eventRef}\nlang: ${lang}\nspeakers: ["Dr. Lin"]\n---\n# ${title}\n\n## Section\n\nBody for ${lang}.\n\n![Slide 3 ${lang}](work/deck/slide-03.png)\n`;
    writeFileSync(join(remoteDir, "outputs", file), md, "utf8");
    const r = await tell(city1.demos, CAROL, threadId, "attach_artifact", { path: `outputs/${file}`, name: file, kind: "recap" });
    expect(r).toMatch(/^done/);
    expect(remoteContentReads.filter((p) => p !== `outputs/${file}`)).toEqual(["work/deck/slide-03.png"]);
  }

  resolveEnvSpy.mockRestore();
  await remotePool.close();
  await conn.close();
  rmSync(remoteDir, { recursive: true, force: true });
  rmSync(join(localWs, "work"), { recursive: true, force: true });
  await city1.close();

  remoteContentReads.length = 0;
  const city2 = await openCity(hostRoot);
  const coord2 = city2.as(CAROL);

  const listRes = await coord2("artifacts-list", { threadId });
  const listed = listRes.artifacts as { artifactId: string; name: string; version: number }[];
  expect(listed.map((a) => `${a.name}@v${a.version}`).sort()).toEqual([
    "holiday-recap.json@v1",
    "holiday-recap.json@v2",
    "split-en.md@v1",
    "split-th.md@v1",
    "split-zh.md@v1",
  ]);

  const v1Listed = listed.find((a) => a.name === "holiday-recap.json" && a.version === 1);
  const v2Listed = listed.find((a) => a.name === "holiday-recap.json" && a.version === 2);
  if (!v1Listed || !v2Listed) throw new Error("expected v1 and v2 listed artifacts");
  const v1Content = await coord2("artifacts-content", { artifactId: v1Listed.artifactId });
  const v2Content = await coord2("artifacts-content", { artifactId: v2Listed.artifactId });
  expect(v1Content.textPreview).toBe(v1DraftText);
  expect(v2Content.textPreview).toBe(v2DraftText);

  const v1SlideBound = city2.demos.engine.artifactsAndQuestions.readBoundImageBytes({
    artifactId: v1Listed.artifactId,
    ownerId: CAROL,
    botId: "demos",
    threadId,
    relPath: "work/deck/slide-03.png",
  });
  const v1FigBound = city2.demos.engine.artifactsAndQuestions.readBoundImageBytes({
    artifactId: v1Listed.artifactId,
    ownerId: CAROL,
    botId: "demos",
    threadId,
    relPath: "work/deck/fig-02.png",
  });
  expect(v1SlideBound && Buffer.compare(v1SlideBound.bytes, PNG_1X1)).toBe(0);
  expect(v1FigBound && Buffer.compare(v1FigBound.bytes, PNG_2X1)).toBe(0);

  const threadView = (await coord2("threads-get", { threadId })) as unknown as {
    thread: Record<string, unknown>;
    messages: unknown[];
    cursor: number;
    hasMoreBefore: boolean;
    queued: unknown[];
    deliverables: DemosDeliverable[];
  };
  expect(remoteContentReads).toEqual([]);

  const triDeliverables = threadView.deliverables.filter((d) => d.id.startsWith(`${v2Listed.artifactId}:`));
  expect(triDeliverables.map((d) => d.id)).toEqual([
    `${v2Listed.artifactId}:en`,
    `${v2Listed.artifactId}:zh-Hans`,
    `${v2Listed.artifactId}:th`,
  ]);
  for (const d of triDeliverables) {
    const dBlobs = d.blobs ?? [];
    expect(dBlobs).toHaveLength(2);
    expect(dBlobs.map((b) => b.path)).toEqual(["work/deck/slide-03.png", "work/deck/fig-02.png"]);
    expect(Buffer.compare(await readHostBlobBytes(hostRoot, dBlobs[0]?.cid ?? ""), PNG_2X1)).toBe(0);
    expect(Buffer.compare(await readHostBlobBytes(hostRoot, dBlobs[1]?.cid ?? ""), PNG_1X1)).toBe(0);
    const parsedBody = JSON.parse(d.body) as {
      work?: string;
      lang?: string;
      blocks?: { kind?: string; cid?: string; slide?: number; caption?: string; alt?: string }[];
    };
    expect(parsedBody.work).toBe(workTri);
    const imgBlocks = (parsedBody.blocks ?? []).filter((b) => b.kind === "image");
    expect(imgBlocks).toHaveLength(2);
    expect(imgBlocks[0]?.cid).toBe(dBlobs[0]?.cid);
    expect(imgBlocks[1]?.cid).toBe(dBlobs[1]?.cid);
    expect(imgBlocks[0]?.slide).toBe(3);
    if (parsedBody.lang === "en") {
      expect(imgBlocks[0]?.caption).toBe("Slide 3 EN (v2)");
      expect(imgBlocks[1]?.alt).toBe("Room EN (v2)");
    } else if (parsedBody.lang === "zh-Hans") {
      expect(imgBlocks[0]?.caption).toBe("第 3 页幻灯片（v2）");
      expect(imgBlocks[1]?.alt).toBe("现场配图（v2）");
    } else if (parsedBody.lang === "th") {
      expect(imgBlocks[0]?.caption).toBe("คำอธิบายสไลด์ 3 (v2)");
      expect(imgBlocks[1]?.caption).toBe("ภาพห้องบรรยาย (v2)");
    }
  }

  const verifyCanvasCycle = async (label: string) => {
    const box = document.createElement("div");
    const root = createRoot(box);
    const firstDeliverable = triDeliverables[0];
    if (!firstDeliverable) throw new Error("expected first deliverable");
    let active = firstDeliverable;
    const seenCidsByLang = new Map<string, string[]>();
    const render = (next: DemosDeliverable) => {
      active = next;
      flushSync(() =>
        root.render(
          <PaperCanvasPane
            job={threadId}
            deliverable={next}
            deliverables={triDeliverables}
            receipts={[]}
            useFile={(cid) => `blob://${cid}`}
            canManageCity
            cityClosed={false}
            busy={false}
            adopt={vi.fn().mockResolvedValue({
              ok: true,
              data: { adopted: true, job: threadId, deliverableId: next.id, target: "archive_item", keys: [] },
            })}
            go={vi.fn()}
            toast={vi.fn()}
            onSelectDeliverable={(id) => {
              const found = triDeliverables.find((d) => d.id === id);
              if (found) render(found);
            }}
            onClose={vi.fn()}
            t={(key) => key}
          />,
        ),
      );
    };
    try {
      render(firstDeliverable);
      for (const lang of ["en", "zh-Hans", "th"] as const) {
        const btn = box.querySelector<HTMLButtonElement>(`[data-lang="${lang}"]`);
        expect(btn, `${label}:${lang}`).not.toBeNull();
        btn?.click();
        expect(active.id, `${label}:${lang}`).toBe(`${v2Listed.artifactId}:${lang}`);
        const imgSrcs = [...box.querySelectorAll<HTMLImageElement>("img")].map((el) => el.getAttribute("src") ?? "");
        expect(imgSrcs, `${label}:${lang}`).toHaveLength(2);
        const cids = imgSrcs.map((s) => s.replace(/^blob:\/\//, ""));
        expect(Buffer.compare(await readHostBlobBytes(hostRoot, cids[0] ?? ""), PNG_2X1), `${label}:${lang}:slide3`).toBe(0);
        expect(Buffer.compare(await readHostBlobBytes(hostRoot, cids[1] ?? ""), PNG_1X1), `${label}:${lang}:fig2`).toBe(0);
        seenCidsByLang.set(lang, cids);
      }
      expect(seenCidsByLang.get("en")).toEqual(seenCidsByLang.get("zh-Hans"));
      expect(seenCidsByLang.get("en")).toEqual(seenCidsByLang.get("th"));
    } finally {
      root.unmount();
    }
  };

  await verifyCanvasCycle("open-1");
  await verifyCanvasCycle("reopen-2");

  let peer: PeerBusServices | undefined;
  const device = start(demosApp, {
    city: CITY,
    label: "ZuChiangMai",
    me: CAROL,
    residents: [CAROL],
    roles: ["coordinator"],
    now,
    commandBus: createPeerCommandBus(() => {
      if (!peer) throw new Error("Peer command bus not initialized");
      return peer;
    }),
    services: {
      demos: async (call, input) => {
        if (call === "threads-get" && input.threadId === threadId) {
          return threadView as unknown as ValueMap;
        }
        if (call === "threads-list") return { threads: [threadView.thread as unknown as ValueMap] };
        if (call === "settings-get") return { key: "ok", provider: "Synthetic" };
        if (call === "bots-list") return { bots: [] };
        if (call === "routines-list") return { routines: [] };
        return {};
      },
    },
  });
  peer = device.ctx;

  try {
    device.seed(CITY, {
      type: "city/role",
      key: "coord-carol",
      to: CITY,
      at: now - 600,
      body: { who: CAROL, kind: "coordinator", ok: true },
    });
    device.seed(CITY, {
      type: "ev/event",
      key: "f7-metabolic-talk",
      to: CITY,
      at: now - 500,
      body: {
        title: "Metabolic Reserve E2E",
        start: now - 400,
        end: now - 200,
        place: "Main Hall",
        about: "Synthetic E2E event",
      },
    });

    for (const deliv of threadView.deliverables) {
      for (const blob of deliv.blobs ?? []) {
        const bytes = await readHostBlobBytes(hostRoot, blob.cid);
        const kept = await device.ctx.files.put(bytes, blob.mime);
        expect(kept.cid).toBe(blob.cid);
      }
    }

    await device.settle();
    const model = device.model<DemosModel>("demos");
    expect((await model.commands.open.run({ job: threadId })).ok).toBe(true);

    const adoptTri = await model.commands.adopt.run({
      job: threadId,
      deliverableId: `${v2Listed.artifactId}:en`,
      target: "archive_item",
    });
    expect(adoptTri.ok).toBe(true);

    const splitEn = threadView.deliverables.find((d) => d.title === "Split Edition EN");
    if (!splitEn) throw new Error("expected Split Edition EN deliverable");
    const adoptSplit = await model.commands.adopt.run({
      job: threadId,
      deliverableId: splitEn.id,
      target: "archive_item",
    });
    expect(adoptSplit.ok).toBe(true);

    const archivedArticles = device.records("arc/article");
    const triArchived = archivedArticles.filter((r) => r.header.key.startsWith(`${workTri}:`));
    expect(triArchived.map((r) => r.header.key).sort()).toEqual([`${workTri}:en`, `${workTri}:th`, `${workTri}:zh-Hans`]);

    for (const lang of ["en", "zh-Hans", "th"] as const) {
      const rec = triArchived.find((r) => r.header.key === `${workTri}:${lang}`);
      expect(rec).toBeDefined();
      if (!rec) throw new Error(`missing tri archived ${lang}`);
      const recBody = rec.body as Record<string, unknown>;
      expect(recBody.work).toBe(workTri);
      expect(recBody.lang).toBe(lang);
      const manuscriptRaw = await device.ctx.files.read(String(recBody.file));
      expect(manuscriptRaw).toBeDefined();
      if (!manuscriptRaw) throw new Error(`missing tri manuscript ${lang}`);
      const manuscript = JSON.parse(new TextDecoder().decode(manuscriptRaw)) as {
        sections?: { paragraphs?: { kind?: string; cid?: string; photo?: string }[] }[];
      };
      const figs = (manuscript.sections ?? []).flatMap((s) => (s.paragraphs ?? []).filter((p) => p.kind === "figure"));
      expect(figs).toHaveLength(2);
      expect(figs[0]?.photo).toBe(recapBlockId(`${CAROL}~${workTri}-fig-3`));
      expect(figs[1]?.photo).toBe(recapBlockId(`${CAROL}~${workTri}-fig-2`));
      const slideBytes = await device.ctx.files.read(String(figs[0]?.cid));
      const figBytes = await device.ctx.files.read(String(figs[1]?.cid));
      expect(slideBytes && Buffer.compare(slideBytes, PNG_2X1)).toBe(0);
      expect(figBytes && Buffer.compare(figBytes, PNG_1X1)).toBe(0);
    }

    const splitArchived = archivedArticles.filter((r) => r.header.key.startsWith(`${workSplit}:`));
    expect(splitArchived.map((r) => r.header.key).sort()).toEqual([`${workSplit}:en`, `${workSplit}:th`, `${workSplit}:zh-Hans`]);
    for (const lang of ["en", "zh-Hans", "th"] as const) {
      const rec = splitArchived.find((r) => r.header.key === `${workSplit}:${lang}`);
      if (!rec) throw new Error(`missing split archived ${lang}`);
      const recBody = rec.body as Record<string, unknown>;
      const manuscriptRaw = await device.ctx.files.read(String(recBody.file));
      if (!manuscriptRaw) throw new Error(`missing split manuscript ${lang}`);
      const manuscript = JSON.parse(new TextDecoder().decode(manuscriptRaw)) as {
        sections?: { paragraphs?: { kind?: string; cid?: string }[] }[];
      };
      const figs = (manuscript.sections ?? []).flatMap((s) => (s.paragraphs ?? []).filter((p) => p.kind === "figure"));
      expect(figs).toHaveLength(1);
      const slideBytes = await device.ctx.files.read(String(figs[0]?.cid));
      expect(slideBytes && Buffer.compare(slideBytes, PNG_2X1)).toBe(0);
    }

    expect(remoteContentReads).toEqual([]);

    const persistedArticles = device.records("arc/article");
    const persistedFiles = device.records("arc/file");
    const persistedBlobs = new Map<string, { bytes: Uint8Array; mime: string }>();
    for (const rec of persistedArticles) {
      const b = rec.body as Record<string, unknown>;
      const fileCid = String(b.file ?? "");
      if (fileCid && !persistedBlobs.has(fileCid)) {
        const raw = await device.ctx.files.read(fileCid);
        if (raw) persistedBlobs.set(fileCid, { bytes: raw, mime: "application/json" });
      }
      const cover = b.cover as { cid?: string; type?: string } | undefined;
      if (cover?.cid && !persistedBlobs.has(cover.cid)) {
        const raw = await device.ctx.files.read(cover.cid);
        if (raw) persistedBlobs.set(cover.cid, { bytes: raw, mime: cover.type ?? "image/png" });
      }
    }
    for (const rec of persistedFiles) {
      const b = rec.body as Record<string, unknown>;
      const candidates: { cid: string; mime: string }[] = [];
      const fileObj = b.file as { cid?: string; type?: string } | string | undefined;
      if (typeof fileObj === "string" && fileObj) candidates.push({ cid: fileObj, mime: String(b.type ?? "image/png") });
      else if (fileObj && typeof fileObj === "object" && typeof fileObj.cid === "string" && fileObj.cid) {
        candidates.push({ cid: fileObj.cid, mime: fileObj.type ?? "image/png" });
      }
      if (typeof b.cid === "string" && b.cid) candidates.push({ cid: b.cid, mime: String(b.type ?? "image/png") });
      const pic = b.pic as { cid?: string; type?: string } | undefined;
      if (typeof pic?.cid === "string" && pic.cid) candidates.push({ cid: pic.cid, mime: pic.type ?? "image/png" });
      if (Array.isArray(b.files)) {
        for (const item of b.files) {
          if (item && typeof item === "object" && "cid" in item && typeof (item as { cid: unknown }).cid === "string") {
            const it = item as { cid: string; type?: string };
            candidates.push({ cid: it.cid, mime: it.type ?? "image/png" });
          }
        }
      }
      for (const c of candidates) {
        if (!persistedBlobs.has(c.cid)) {
          const raw = await device.ctx.files.read(c.cid);
          if (raw) persistedBlobs.set(c.cid, { bytes: raw, mime: c.mime });
        }
      }
    }

    device.dispose();

    const archiveDevice = start(archiveApp, {
      city: CITY,
      label: "ZuChiangMai",
      me: CAROL,
      residents: [CAROL],
      roles: ["coordinator"],
      now: now + 60,
    });
    try {
      archiveDevice.seed(CITY, {
        type: "city/role",
        key: "coord-carol",
        to: CITY,
        at: now - 600,
        body: { who: CAROL, kind: "coordinator", ok: true },
      });
      archiveDevice.seed(CITY, {
        type: "ev/event",
        key: "f7-metabolic-talk",
        to: CITY,
        at: now - 500,
        body: {
          title: "Metabolic Reserve E2E",
          start: now - 400,
          end: now - 200,
          place: "Main Hall",
          about: "Synthetic E2E event",
        },
      });
      for (const [cid, entry] of persistedBlobs) {
        const put = await archiveDevice.ctx.files.put(entry.bytes, entry.mime);
        expect(put.cid).toBe(cid);
      }
      for (const rec of persistedFiles) {
        archiveDevice.seed(rec.header.by, {
          type: rec.header.type,
          key: rec.header.key,
          to: rec.header.to ?? CITY,
          at: Number(rec.header.at),
          body: rec.body as ValueMap,
        });
      }
      for (const rec of persistedArticles) {
        archiveDevice.seed(rec.header.by, {
          type: rec.header.type,
          key: rec.header.key,
          to: rec.header.to ?? CITY,
          at: Number(rec.header.at),
          body: rec.body as ValueMap,
        });
      }

      await archiveDevice.settle();
      const archiveModel = archiveDevice.model<ArchiveModel>("archive");
      const triBlockId = archiveBlockIdOf(`work:${workTri}`);
      const splitBlockId = archiveBlockIdOf(`work:${workSplit}`);

      for (const lang of ["en", "zh-Hans", "th"] as const) {
        await archiveModel.loadArticles?.([triBlockId], lang);
        const snap = archiveModel.sources.archive.getSnapshot();
        const block = snap.blocks.get(triBlockId);
        expect(block, `reopened archive tri block (${lang})`).toBeDefined();
        expect([...(block?.articleCredits?.keys() ?? [])].sort()).toEqual(["en", "th", "zh-Hans"]);
        const loadedArt = block?.articles?.get(lang);
        expect(loadedArt, `reopened archive tri edition (${lang})`).toBeDefined();
        const figs = (loadedArt?.sections ?? []).flatMap((s) => s.paragraphs.filter((p) => p.kind === "figure"));
        expect(figs, `tri figures (${lang})`).toHaveLength(2);
        expect(figs[0]?.photo, `tri slide3 photo ref (${lang})`).toBe(recapBlockId(`${CAROL}~${workTri}-fig-3`));
        expect(figs[1]?.photo, `tri fig2 photo ref (${lang})`).toBe(recapBlockId(`${CAROL}~${workTri}-fig-2`));
        if (lang === "en") {
          expect(figs[0]?.text).toBe("Slide 3 EN (v2)");
          expect(figs[1]?.alt).toBe("Room EN (v2)");
        }
        if (lang === "zh-Hans") {
          expect(figs[0]?.text).toBe("第 3 页幻灯片（v2）");
          expect(figs[1]?.alt).toBe("现场配图（v2）");
        }
        if (lang === "th") {
          expect(figs[0]?.text).toBe("คำอธิบายสไลด์ 3 (v2)");
          expect(figs[1]?.alt).toBe("ภาพประกอบ (v2)");
        }
        const f0 = await archiveDevice.ctx.files.read(String(figs[0]?.cid));
        const f1 = await archiveDevice.ctx.files.read(String(figs[1]?.cid));
        expect(f0 && Buffer.compare(f0, PNG_2X1), `tri slide3 (${lang})`).toBe(0);
        expect(f1 && Buffer.compare(f1, PNG_1X1), `tri fig2 (${lang})`).toBe(0);
      }

      for (const lang of ["en", "zh-Hans", "th"] as const) {
        await archiveModel.loadArticles?.([splitBlockId], lang);
        const snap = archiveModel.sources.archive.getSnapshot();
        const block = snap.blocks.get(splitBlockId);
        expect(block, `reopened archive split block (${lang})`).toBeDefined();
        expect([...(block?.articleCredits?.keys() ?? [])].sort()).toEqual(["en", "th", "zh-Hans"]);
        const loadedArt = block?.articles?.get(lang);
        expect(loadedArt, `reopened archive split edition (${lang})`).toBeDefined();
        const figs = (loadedArt?.sections ?? []).flatMap((s) => s.paragraphs.filter((p) => p.kind === "figure"));
        expect(figs, `split figures (${lang})`).toHaveLength(1);
        expect(figs[0]?.photo, `split slide3 photo ref (${lang})`).toBe(recapBlockId(`${CAROL}~${workSplit}-fig-3`));
        expect(figs[0]?.text, `split caption (${lang})`).toBe(`Slide 3 ${lang}`);
        const f0 = await archiveDevice.ctx.files.read(String(figs[0]?.cid));
        expect(f0 && Buffer.compare(f0, PNG_2X1), `split slide3 (${lang})`).toBe(0);
      }
      expect(remoteContentReads).toEqual([]);
    } finally {
      archiveDevice.dispose();
    }
  } finally {
    device.dispose();
  }
}, 60_000);
