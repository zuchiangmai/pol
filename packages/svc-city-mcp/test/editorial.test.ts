import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { Connection, localDaemon } from "@earendil-works/pi-env";
import type { CityView } from "@pol/contract/city";
import type { HeldRecord } from "@pol/contract/records";
import { Storage as HostStorage, madeBlobs, openBlob } from "@pol/host";
import {
  AgentSecretVault,
  ArtifactAndQuestionStore,
  createDeliveryAndQuestionExtension,
  type DemosArtifactRecord,
  DemosVmPool,
} from "@pol/srv-demos";
import { Cid, utf8 } from "@pol/zu";
import { expect, it } from "vitest";
import { DemosConnection } from "../../srv-demos/src/connection.ts";
import { compileThreadDeliverables } from "../src/deliverables.ts";
import { eventsWithRecap } from "../src/editorial.ts";
import type { AgentHostService } from "../src/index.ts";
import { ALICE, BOB, CITY, openCity } from "./support.ts";

const HOST = "did:zu:alice";
const RESIDENT = "did:zu:bob";
const file = { cid: "bafy-file", type: "application/pdf", size: 100 };
let at = 1_000;

function record(type: string, by: string, key: string, body: Record<string, unknown>): HeldRecord {
  return { cid: { toString: () => `cid-${key}` }, header: { type, by, key, at: at++, to: CITY }, body } as unknown as HeldRecord;
}

const article = (key: string, body: Record<string, unknown>, by = RESIDENT) =>
  record("arc/article", by, key, { lang: "en", file: "bafy-article", size: 120, ...body });

it("finds the events whose recap people can read, through the event, its slides or its recording", () => {
  const view: CityView = {
    did: CITY,
    label: "",
    me: undefined,
    residents: [RESIDENT],
    holders: { coordinator: [], curator: [], inviter: [] },
    roles: [],
    resident: false,
    terms: [],
    loaded: true,
  };
  const held = [
    record("arc/deck", HOST, "slides", { title: "Slides", pages: 1, files: [file], event: `${HOST}~by-slides` }),
    record("tape/take", HOST, "take", { title: "Recording", event: `${HOST}~by-recording` }),
    record("arc/deck", HOST, "taped", { title: "Slides", pages: 1, files: [file], take: `${HOST}~take` }),
    article("one", { event: `${HOST}~by-event`, title: "One" }),
    article("two", { deck: `${HOST}~slides` }),
    article("three", { deck: `${HOST}~taped` }),
    article("private", { event: `${HOST}~private`, title: "Private", private: true }),
    article("essay", { event: `${HOST}~essay`, title: "Essay", kind: "article" }),
    article("stranger", { event: `${HOST}~stranger`, title: "Not a resident" }, "did:zu:carol"),
    article("host", { event: `${HOST}~by-host`, title: "By its host" }, HOST),
  ];
  expect([...eventsWithRecap(held, view)].sort()).toEqual(
    ["by-event", "by-host", "by-recording", "by-slides"].map((key) => `${HOST}~${key}`),
  );
});

it("tells the board where each event stands: waiting, paused, withdrawn, or published as soon as the recap is there", async () => {
  const city = await openCity();
  const { assigningEditor: editor } = city.ctx.get("demos") as AgentHostService;
  const [older, newer] = [
    { event: `${ALICE}~talk`, title: "Talk", href: "", replay: "waiting" as const, updatedAt: 1 },
    { event: `${ALICE}~walk`, title: "Walk", href: "/archive/b/x", replay: "ready" as const, updatedAt: 2 },
  ];
  const week = 7 * 86_400_000;
  const status = () =>
    editor
      .progress(CITY, ALICE, week + 5, (since) => (since === 5 ? [older, newer] : []))
      .map(({ title, assignment }) => `${title} ${assignment}`);
  expect(status()).toEqual(["Walk waiting", "Talk waiting"]);
  let revision = 0;
  const release = editor.manage(CITY, () => revision);
  expect(status()).toEqual(["Walk paused", "Talk paused"]);
  revision = -1;
  expect(status()).toEqual(["Walk revoked", "Talk revoked"]);
  await city.put(BOB, "arc/article", "recap", { event: older.event, title: "The talk", lang: "en", file: "bafy-article", size: 120 });
  expect(status()).toEqual(["Walk revoked", "Talk published"]);
  release();
  expect(status()).toEqual(["Walk waiting", "Talk published"]);
  expect(editor.progress(CITY, ALICE, week + 5, () => [older])).toEqual([{ ...older, owner: "", canOpen: false, assignment: "published" }]);
});

const PNG_1X1 = Uint8Array.from(
  Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC", "base64"),
);
const PNG_2X1 = Uint8Array.from(
  Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAADUlEQVR4nGP4z8DAwAAABQAB/6P8sQAAAABJRU5ErkJggg==", "base64"),
);

function makeArtifact(overrides: Partial<DemosArtifactRecord> & Pick<DemosArtifactRecord, "artifactId" | "name">): DemosArtifactRecord {
  return {
    ownerId: ALICE,
    threadId: "thread-recap-1",
    botId: "demos",
    version: 1,
    artifactKind: "recap",
    mime: "text/markdown",
    description: "",
    sizeBytes: 100,
    blobPath: "",
    createdAt: 10_000,
    ...overrides,
  };
}

it("compiles a single-file trilingual JSON bundle into shared-work post_article deliverables with shared promoted blob CIDs", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pol-deliv-json-"));
  const storage = new HostStorage(join(dir, "storage"));
  const blobs = madeBlobs(storage, "demos-blobs");
  const ws = join(dir, "ws");
  mkdirSync(join(ws, "work", "deck"), { recursive: true });
  mkdirSync(join(ws, "inputs"), { recursive: true });
  writeFileSync(join(ws, "work", "deck", "slide-03.png"), PNG_1X1);
  writeFileSync(join(ws, "inputs", "room-01.png"), PNG_2X1);

  try {
    const bundleJson = JSON.stringify({
      workKind: "recap",
      work: "holiday-metabolic-2026",
      eventRef: `${CITY}~holiday-talk`,
      speakers: ["Alice"],
      editions: [
        {
          lang: "en",
          title: "Body Composition Through the Holidays",
          subtitle: "Reading InBody and DEXA scans",
          lead: "How visceral fat differs from scale weight.",
          markdown:
            "## Fat is not one tissue\n\nVisceral fat carries the strongest metabolic signal.\n\n![DEXA vs InBody comparison](work/deck/slide-03.png)\n\n![Room scene](inputs/room-01.png)",
        },
        {
          lang: "zh-Hans",
          title: "假期里的体成分变化",
          subtitle: "解读 InBody 与 DEXA 报告",
          lead: "内脏脂肪与体重数字的区别。",
          markdown:
            "## 脂肪并非单一组织\n\n内脏脂肪的代谢信号最强。\n\n![DEXA 与 InBody 对比](work/deck/slide-03.png)\n\n![现场照片](inputs/room-01.png)",
        },
        {
          lang: "th",
          title: "องค์ประกอบร่างกายช่วงวันหยุด",
          subtitle: "การอ่านผล InBody และ DEXA",
          lead: "ความแตกต่างระหว่างไขมันในช่องท้องกับน้ำหนักตัว",
          blocks: [
            { kind: "heading", level: 2, text: "ไขมันไม่ได้เหมือนกันทั้งหมด" },
            { kind: "paragraph", text: "ไขมันในช่องท้องส่งสัญญาณเมแทบอลิกแรงที่สุด" },
            { kind: "image", src: "work/deck/slide-03.png", slide: 3, alt: "เทียบผล DEXA และ InBody", caption: "สไลด์ 3 เปรียบเทียบผล" },
            { kind: "image", mediaPath: "inputs/room-01.png", alt: "บรรยากาศห้องบรรยาย" },
          ],
        },
      ],
    });
    const artifact = makeArtifact({
      artifactId: "art-trilingual",
      name: "holiday-recap.json",
      mime: "application/json",
      createdAt: 10_500,
    });
    const compiled = compileThreadDeliverables({
      artifacts: [artifact],
      readBytes: (id) => (id === artifact.artifactId ? utf8(bundleJson) : undefined),
      workspaceDir: ws,
      blobsStore: blobs,
      hostBlobSize: () => undefined,
    });

    expect(compiled.deliverables.map((d) => d.id)).toEqual(["art-trilingual:en", "art-trilingual:zh-Hans", "art-trilingual:th"]);
    expect(compiled.latestByArtifactId.get("art-trilingual")?.id).toBe("art-trilingual:en");

    const parsed = compiled.deliverables.map((d) => ({
      id: d.id,
      blobs: d.blobs ?? [],
      body: JSON.parse(d.body) as {
        workKind?: string;
        work?: string;
        eventRef?: string;
        lang?: string;
        speakers?: string[];
        blocks?: { kind: string; cid?: string; slide?: number }[];
      },
    }));

    for (const item of parsed) {
      expect(item.body.workKind).toBe("recap");
      expect(item.body.work).toBe("holiday-metabolic-2026");
      expect(item.body.eventRef).toBe(`${CITY}~holiday-talk`);
      expect(item.body.speakers).toEqual(["Alice"]);
      expect(item.blobs).toHaveLength(2);
    }
    expect(parsed.map((p) => p.body.lang)).toEqual(["en", "zh-Hans", "th"]);

    const enCids = parsed[0]?.blobs.map((b) => b.cid);
    expect(parsed[1]?.blobs.map((b) => b.cid)).toEqual(enCids);
    expect(parsed[2]?.blobs.map((b) => b.cid)).toEqual(enCids);
    for (const cidStr of enCids ?? []) {
      const opened = await openBlob(storage.root, Cid.parse(cidStr));
      expect(opened).toBeDefined();
    }
    expect(parsed[2]?.body.blocks?.some((b) => b.kind === "image" && b.slide === 3 && b.cid === enCids?.[0])).toBe(true);
  } finally {
    storage.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it("preserves frontmatter work on separate Markdown files and deterministically derives shared work for recaps with eventRef", () => {
  const dir = mkdtempSync(join(tmpdir(), "pol-deliv-md-"));
  const storage = new HostStorage(join(dir, "storage"));
  const blobs = madeBlobs(storage, "demos-blobs");
  const ws = join(dir, "ws");
  mkdirSync(join(ws, "work", "deck"), { recursive: true });
  writeFileSync(join(ws, "work", "deck", "slide-01.png"), PNG_1X1);

  try {
    const mdMap = new Map<string, Uint8Array>([
      [
        "a-en",
        utf8(`---
workKind: recap
eventRef: ${CITY}~talk-auto
lang: en
speakers: ["Dr. Lin"]
---
# Metabolic Reserve

## Key Mechanism

Muscle mass anchors post-meal glucose clearance.

![Glucose clearance curve](work/deck/slide-01.png)
`),
      ],
      [
        "a-zh",
        utf8(`---
workKind: recap
eventRef: ${CITY}~talk-auto
lang: zh-Hans
speakers: ["Dr. Lin"]
---
# 代谢储备

## 核心机制

骨骼肌决定餐后葡萄糖清除下限。

![葡萄糖清除曲线](work/deck/slide-01.png)
`),
      ],
      [
        "a-th",
        utf8(`---
workKind: recap
eventRef: ${CITY}~talk-auto
lang: th
speakers: ["Dr. Lin"]
---
# ทุนสำรองเมแทบอลิก

## กลไกหลัก

มวลกล้ามเนื้อช่วยกำจัดกลูโคสหลังอาหาร

![กราฟการกำจัดกลูโคส](work/deck/slide-01.png)
`),
      ],
      [
        "b-en",
        utf8(`---
workKind: article
work: Custom-Work-Slug
lang: en
---
# Custom Essay

## Section One

Explicit work slug stays preserved across translations.
`),
      ],
    ]);

    const compiled = compileThreadDeliverables({
      artifacts: [
        makeArtifact({ artifactId: "a-en", name: "talk-en.md", createdAt: 100 }),
        makeArtifact({ artifactId: "a-zh", name: "talk-zh.md", createdAt: 200 }),
        makeArtifact({ artifactId: "a-th", name: "talk-th.md", createdAt: 300 }),
        makeArtifact({ artifactId: "b-en", name: "essay-en.md", artifactKind: "article", createdAt: 400 }),
      ],
      readBytes: (id) => mdMap.get(id),
      workspaceDir: ws,
      blobsStore: blobs,
      hostBlobSize: () => undefined,
    });

    const autoRecaps = compiled.deliverables.filter((d) => d.id.startsWith("a-"));
    expect(autoRecaps).toHaveLength(3);
    const derivedWorks = autoRecaps.map((d) => (JSON.parse(d.body) as { work?: string }).work);
    expect(derivedWorks[0]).toMatch(/^recap-[0-9a-f]{24}$/);
    expect(derivedWorks[1]).toBe(derivedWorks[0]);
    expect(derivedWorks[2]).toBe(derivedWorks[0]);
    expect(autoRecaps[0]?.blobs?.[0]?.cid).toBe(autoRecaps[1]?.blobs?.[0]?.cid);
    expect(autoRecaps[0]?.blobs?.[0]?.cid).toBe(autoRecaps[2]?.blobs?.[0]?.cid);

    const explicitEssay = compiled.deliverables.find((d) => d.id === "b-en");
    expect((JSON.parse(explicitEssay?.body ?? "{}") as { work?: string }).work).toBe("custom-work-slug");
  } finally {
    storage.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it("resolves relative-path images from sibling thread artifacts when local workspace does not hold them", () => {
  const dir = mkdtempSync(join(tmpdir(), "pol-deliv-artimg-"));
  const storage = new HostStorage(join(dir, "storage"));
  const blobs = madeBlobs(storage, "demos-blobs");
  const emptyWs = join(dir, "empty-ws");
  mkdirSync(emptyWs, { recursive: true });

  try {
    const mdBytes = utf8(`---
workKind: recap
work: artifact-fallback-2026
lang: en
---
# Cloud Draft with Relative Images

## Findings

![Slide 3](work/deck/slide-03.png)

![Room photo](inputs/room-01.png)
`);
    const bytesById = new Map<string, Uint8Array>([
      ["art-md", mdBytes],
      ["art-slide", PNG_1X1],
      ["art-room", PNG_2X1],
    ]);

    const compiled = compileThreadDeliverables({
      artifacts: [
        makeArtifact({ artifactId: "art-slide", name: "slide-03.png", artifactKind: "output", mime: "image/png", createdAt: 90 }),
        makeArtifact({ artifactId: "art-room", name: "room-01.png", artifactKind: "input", mime: "image/png", createdAt: 95 }),
        makeArtifact({ artifactId: "art-md", name: "recap-en.md", artifactKind: "recap", mime: "text/markdown", createdAt: 100 }),
      ],
      readBytes: (id) => bytesById.get(id),
      workspaceDir: emptyWs,
      blobsStore: blobs,
      hostBlobSize: () => undefined,
    });

    const recap = compiled.deliverables.find((d) => d.id === "art-md");
    expect(recap).toBeDefined();
    expect(recap?.blobs?.map((b) => b.path)).toEqual(["work/deck/slide-03.png", "inputs/room-01.png"]);
    const body = JSON.parse(recap?.body ?? "{}") as { blocks?: Array<{ kind?: string; cid?: string; slide?: number }> };
    const imgs = (body.blocks ?? []).filter((b) => b.kind === "image");
    expect(imgs).toHaveLength(2);
    expect(imgs[0]).toMatchObject({ kind: "image", cid: recap?.blobs?.[0]?.cid, slide: 3 });
    expect(imgs[1]).toMatchObject({ kind: "image", cid: recap?.blobs?.[1]?.cid });
  } finally {
    storage.close();
    rmSync(dir, { recursive: true, force: true });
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

it("isolates version-bound images per artifact across same-path updates, comparison drafts, different directories, and stale local files after mock remote disconnect", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pol-deliv-bound-"));
  const remoteRoot = join(dir, "remote-vm");
  const dataDir = join(dir, "demos-data");
  const hostRoot = join(dir, "host-storage");
  mkdirSync(join(remoteRoot, "deck-a"), { recursive: true });
  mkdirSync(join(remoteRoot, "deck-b"), { recursive: true });
  mkdirSync(join(remoteRoot, "outputs"), { recursive: true });
  mkdirSync(dataDir, { recursive: true });

  const db = new DemosConnection(":memory:");
  const vault = new AgentSecretVault(db, dataDir);
  const storage = new HostStorage(hostRoot);
  const blobs = madeBlobs(storage, "demos-blobs");
  const conn = new Connection({ command: [localDaemon()] });
  const ownerId = ALICE;
  const botId = "demos";
  const threadId = "thr-bound-editorial";
  const vmPool = new DemosVmPool({
    dataDir,
    vault,
    remoteConnectionFactory: (key) => (key === `${ownerId}:${botId}` ? { connection: conn, cwd: remoteRoot } : undefined),
  });
  const localWs = vmPool.botWorkspaceDir(ownerId, botId);
  const store = new ArtifactAndQuestionStore({
    db,
    dataDir,
    appendThreadBlock: () => undefined,
    updateThreadBlock: () => undefined,
  });

  try {
    mkdirSync(join(localWs, "deck-a"), { recursive: true });
    writeFileSync(join(localWs, "deck-a", "slide-03.png"), PNG_2X1);
    store.saveArtifact({
      ownerId,
      threadId,
      botId,
      name: "slide-03.png",
      artifactKind: "output",
      mime: "image/png",
      bytes: PNG_2X1,
      emitBlock: false,
    });

    writeFileSync(join(remoteRoot, "deck-a", "slide-03.png"), PNG_1X1);
    writeFileSync(join(remoteRoot, "deck-b", "slide-03.png"), PNG_2X1);

    const ext = createDeliveryAndQuestionExtension({
      store,
      resolveScope: () => ({
        conversationId: 1,
        isSubagent: false,
        threadId,
        ownerId,
        askerId: ownerId,
        forOwner: true,
        botId,
        botOnly: false,
        isGroupThread: false,
      }),
      resolveWorkspaceDir: () => localWs,
    });
    const attachTool = ext.tools?.find((t) => t.name === "attach_artifact");
    if (!attachTool) throw new Error("attach_artifact missing");
    const env = vmPool.resolveEnv({ ownerId, botId });

    const draftA = `---\nworkKind: recap\nwork: compare-a\nlang: en\n---\n# Draft A\n\n![Deck A](deck-a/slide-03.png)\n\n![Deck B](deck-b/slide-03.png)\n`;
    writeFileSync(join(remoteRoot, "outputs", "draft-a.md"), draftA, "utf8");
    const resA = await attachTool.execute(
      { path: "outputs/draft-a.md", name: "draft-a.md", kind: "recap" },
      { conversationId: 1, taskId: 1, env } as never,
      BACKGROUND_CONTEXT,
    );
    expect(resA.isError).toBeFalsy();

    writeFileSync(join(remoteRoot, "deck-a", "slide-03.png"), PNG_2X1);
    writeFileSync(join(remoteRoot, "deck-b", "slide-03.png"), PNG_1X1);
    const draftB = `---\nworkKind: recap\nwork: compare-b\nlang: en\n---\n# Draft B\n\n![Deck A Swapped](deck-a/slide-03.png)\n\n![Deck B Swapped](deck-b/slide-03.png)\n`;
    writeFileSync(join(remoteRoot, "outputs", "draft-b.md"), draftB, "utf8");
    const resB = await attachTool.execute(
      { path: "outputs/draft-b.md", name: "draft-b.md", kind: "recap" },
      { conversationId: 1, taskId: 2, env } as never,
      BACKGROUND_CONTEXT,
    );
    expect(resB.isError).toBeFalsy();

    await conn.close();
    await vmPool.close();
    rmSync(remoteRoot, { recursive: true, force: true });

    const arts = store.listArtifacts({ ownerId, threadId });
    const compiled = compileThreadDeliverables({
      artifacts: arts,
      readBytes: (id) => store.readArtifactBytes(id)?.bytes,
      readBoundImage: (art, relPath) => store.readBoundImageBytes({ artifactId: art.artifactId, ownerId, botId, threadId, relPath }),
      workspaceDir: localWs,
      blobsStore: blobs,
      hostBlobSize: () => undefined,
    });

    const delivA = compiled.deliverables.find((d) => d.title === "Draft A");
    const delivB = compiled.deliverables.find((d) => d.title === "Draft B");
    expect(delivA?.blobs?.map((b) => b.path)).toEqual(["deck-a/slide-03.png", "deck-b/slide-03.png"]);
    expect(delivB?.blobs?.map((b) => b.path)).toEqual(["deck-a/slide-03.png", "deck-b/slide-03.png"]);
    const blobsA = delivA?.blobs ?? [];
    const blobsB = delivB?.blobs ?? [];
    expect(Buffer.compare(await readHostBlobBytes(hostRoot, blobsA[0]?.cid ?? ""), PNG_1X1)).toBe(0);
    expect(Buffer.compare(await readHostBlobBytes(hostRoot, blobsA[1]?.cid ?? ""), PNG_2X1)).toBe(0);
    expect(Buffer.compare(await readHostBlobBytes(hostRoot, blobsB[0]?.cid ?? ""), PNG_2X1)).toBe(0);
    expect(Buffer.compare(await readHostBlobBytes(hostRoot, blobsB[1]?.cid ?? ""), PNG_1X1)).toBe(0);

    const brokenBound = makeArtifact({
      artifactId: "art-bound-missing",
      name: "broken-bound.md",
      imagesBound: true,
      createdAt: 20_000,
    });
    const compiledMissing = compileThreadDeliverables({
      artifacts: [brokenBound],
      readBytes: (id) =>
        id === brokenBound.artifactId
          ? utf8(`---\nworkKind: recap\nwork: missing-bound\nlang: en\n---\n# Broken\n\n![S](deck-a/slide-03.png)\n`)
          : undefined,
      readBoundImage: () => undefined,
      workspaceDir: localWs,
      blobsStore: blobs,
      hostBlobSize: () => undefined,
    });
    expect(compiledMissing.deliverables[0]?.blobs ?? []).toEqual([]);
  } finally {
    await conn.close().catch(() => undefined);
    await vmPool.close().catch(() => undefined);
    storage.close();
    if (db.isOpen) db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
