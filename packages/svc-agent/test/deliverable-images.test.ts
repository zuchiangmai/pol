import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Storage } from "@pol/host";
import { asArray, asObject } from "@pol/svc-kit";
import { blobRef, bodyCid, Cid, encode, RAW, randomSecretKey, recordCid, secretKeySigner, signRecord, type ValueMap } from "@pol/zu";
import { Context } from "cordis";
import { expect, onTestFinished, test } from "vitest";
import { AgentToolsService } from "../src/agent.ts";
import { HostAttachmentStore } from "../src/deck-audio.ts";
import { registerPublicReads } from "../src/host-reads.ts";
import { putStorageAgentBlob } from "../src/record-scope.ts";
import { AgentStore, agentDbPath, type DeliverableItem } from "../src/store.ts";
import { createBuiltinTools, ToolRegistry, type ToolRunContext } from "../src/tools.ts";

const CITY = "did:zu:cccccccccccccccccccccccc";
const ALICE = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";

const PNG_1X1 = Uint8Array.from(
  Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgSHkIAAGtAUZdJ/4+AAAAAElFTkSuQmCC", "base64"),
);
const WEBP_MIN = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x10, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20]);
const JPEG_MIN = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0xff, 0xd9]);
const PDF_MIN = new TextEncoder().encode("%PDF-1.7\n1 0 obj\n<<>>\nendobj\n");

async function putPublicRecord(
  storage: Storage,
  by: string,
  type: string,
  key: string,
  body: ValueMap,
  at: number,
  blobs: readonly { readonly cid: Cid; readonly bytes: Uint8Array }[] = [],
) {
  for (const item of blobs) {
    putStorageAgentBlob(storage.root, item.bytes, at);
  }
  const signer = secretKeySigner(randomSecretKey());
  const bytes = encode(body);
  const bCid = bodyCid(body);
  const header = await signRecord({ by, to: CITY, type, key, at, prev: [], body: bCid }, signer);
  const cid = recordCid(header);
  storage.write(() => {
    storage.catalog.add(cid, encode(header), header, false);
    storage.catalog.putBody(by, bCid, bytes);
  }, at);
  return cid;
}

function createHarness() {
  const dir = mkdtempSync(join(tmpdir(), "pol-rakazo-deliverable-images-"));
  const storage = new Storage(dir);
  const attachments = new HostAttachmentStore(dir);
  const root = new Context();
  const tools = new ToolRegistry(
    createBuiltinTools({
      storage,
      attachments,
      getSandbox: () => undefined,
      sandboxTimeoutMs: 5_000,
    }),
  );
  registerPublicReads(new AgentToolsService(root, tools, CITY), storage, CITY);
  onTestFinished(async () => {
    await root.fiber.dispose();
    storage.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return { dir, storage, attachments, tools };
}

test("standalone post_article CID block sniffs real Host JPEG/PNG MIME and size instead of poisoning image/svg+xml", async () => {
  const { storage, attachments, tools } = createHarness();
  const jpegCid = Cid.of(RAW, JPEG_MIN);
  await putPublicRecord(
    storage,
    ALICE,
    "arc/file",
    "kit-photo-1",
    {
      kind: "image",
      title: "Kit Mah Stage Photo",
      event: `${ALICE}~ev-kit`,
      file: { $type: "blob", ref: jpegCid, mime: "image/jpeg", size: JPEG_MIN.byteLength },
    },
    1_000,
    [{ cid: jpegCid, bytes: JPEG_MIN }],
  );

  const delivered: DeliverableItem[] = [];
  const ctx: ToolRunContext = {
    city: CITY,
    asker: ALICE,
    owner: ALICE,
    jobId: "job-kit-mah",
    signal: new AbortController().signal,
    attachments,
    onDeliverableAdded: (item) => {
      delivered.push(item);
    },
  };

  await tools.get("deliver_draft")?.execute(
    {
      kind: "post_article",
      title: "个性化长寿干预的分层方案",
      summary: "Kit Mah 长寿月回顾稿",
      body: {
        workKind: "recap",
        eventRef: `${ALICE}~ev-kit`,
        speakers: ["Kit Mah"],
        lead: "多肽并非人人需要，任何干预都必须先修好基础地基。",
        blocks: [
          { kind: "image", cid: jpegCid.toString(), cover: true, alt: "Kit Mah 现场演讲照片" },
          { kind: "paragraph", text: "围绕补剂最常见的两种质疑，临床上会持续监测血液与器官指标。" },
        ],
      },
    },
    ctx,
  );

  expect(delivered).toHaveLength(1);
  expect(delivered[0]?.blobs).toEqual([
    expect.objectContaining({
      cid: jpegCid.toString(),
      mime: "image/jpeg",
      size: JPEG_MIN.byteLength,
    }),
  ]);
});

test("deliver_draft supports Rakazo images map with image:<name>, auto-promotes workspace mediaPath, prunes unused entries, and retains images on revision", async () => {
  const { dir, storage, attachments, tools } = createHarness();
  const store = await AgentStore.open(agentDbPath(dir));
  onTestFinished(async () => {
    await store.close();
  });

  const hostPngCid = Cid.of(RAW, PNG_1X1);
  await putPublicRecord(
    storage,
    ALICE,
    "arc/file",
    "slide-plate",
    {
      kind: "image",
      title: "Slide Plate",
      file: { $type: "blob", ref: hostPngCid, mime: "image/png", size: PNG_1X1.byteLength },
    },
    1_000,
    [{ cid: hostPngCid, bytes: PNG_1X1 }],
  );

  const { job } = store.createJob({
    city: CITY,
    asker: ALICE,
    owner: ALICE,
    bot: "editor",
    ask: "Write recap",
    slot: "chat",
    think: false,
    now: 1_000,
  });

  attachments.stageFiles(job.id, [
    { path: "work/cover.jpg", bytes: JPEG_MIN },
    { path: "work/deck/slide-004.png", bytes: WEBP_MIN },
    { path: "work/unused.jpg", bytes: JPEG_MIN },
  ]);

  const makeCtx = (): ToolRunContext => ({
    city: CITY,
    asker: ALICE,
    owner: ALICE,
    bot: "editor",
    store,
    jobId: job.id,
    signal: new AbortController().signal,
    attachments,
    onDeliverableAdded: (item) => {
      store.addDeliverable(job.id, item, 2_000);
    },
  });

  await tools.get("deliver_draft")?.execute(
    {
      kind: "post_article",
      title: "分层干预方案",
      summary: "初稿",
      images: {
        hero: "work/cover.jpg",
        plate: hostPngCid.toString(),
        unusedPic: "work/unused.jpg",
      },
      body: {
        lead: "先做基线检测，再叠加精准干预。",
        blocks: [
          { kind: "image", src: "image:hero", cover: true, alt: "现场封面" },
          { kind: "paragraph", text: "第一部分说明基础生活方式与血液指标。" },
          { kind: "image", mediaPath: "work/deck/slide-004.png", slide: 4, caption: "第四页分层模型" },
          { kind: "image", mediaPath: "image:plate", caption: "数据图版" },
        ],
      },
    },
    makeCtx(),
  );

  const first = store.getJob(job.id)?.deliverables.at(-1);
  expect(first).toBeDefined();
  const coverCid = Cid.of(RAW, JPEG_MIN).toString();
  const slide4Cid = Cid.of(RAW, WEBP_MIN).toString();
  expect(first?.blobs?.map((b) => ({ cid: b.cid, mime: b.mime }))).toEqual([
    { cid: coverCid, mime: "image/jpeg" },
    { cid: slide4Cid, mime: "image/webp" },
    { cid: hostPngCid.toString(), mime: "image/png" },
  ]);
  const firstBody = asObject(JSON.parse(first?.body ?? "{}"));
  const firstBlocks = asArray(firstBody?.blocks) ?? [];
  expect(asObject(firstBlocks[0])?.cid).toBe(coverCid);
  expect(asObject(firstBlocks[2])?.cid).toBe(slide4Cid);
  expect(asObject(firstBlocks[3])?.cid).toBe(hostPngCid.toString());

  await tools.get("deliver_draft")?.execute(
    {
      kind: "post_article",
      title: "分层干预方案（修订版）",
      summary: "保留 image:hero 无需重传 images",
      body: {
        lead: "先做基线检测，再叠加精准干预。",
        blocks: [
          { kind: "image", src: "image:hero", cover: true, alt: "现场封面" },
          { kind: "paragraph", text: "修订后的正文段落。" },
        ],
      },
    },
    makeCtx(),
  );

  const second = store.getJob(job.id)?.deliverables.at(-1);
  expect(second?.blobs).toEqual([expect.objectContaining({ cid: coverCid, mime: "image/jpeg", size: JPEG_MIN.byteLength })]);
});

test("deliver_draft rejects non-image PDF/PPTX CIDs and missing workspace images atomically instead of saving broken blocks", async () => {
  const { storage, attachments, tools } = createHarness();
  const pdfCid = Cid.of(RAW, PDF_MIN);
  await putPublicRecord(
    storage,
    ALICE,
    "arc/deck",
    "kit-deck",
    {
      title: "Kit Deck PDF",
      event: `${ALICE}~ev-kit`,
      files: [{ $type: "blob", ref: pdfCid, mime: "application/pdf", size: PDF_MIN.byteLength, name: "deck.pdf", pages: 63 }],
    },
    1_000,
    [{ cid: pdfCid, bytes: PDF_MIN }],
  );

  const ctx: ToolRunContext = {
    city: CITY,
    asker: ALICE,
    owner: ALICE,
    jobId: "job-bad-images",
    signal: new AbortController().signal,
    attachments,
  };

  await expect(
    tools.get("deliver_draft")?.execute(
      {
        kind: "post_article",
        title: "错误引用 PDF CID",
        body: {
          lead: "导语",
          blocks: [
            { kind: "image", cid: pdfCid.toString(), cover: true },
            { kind: "paragraph", text: "正文" },
          ],
        },
      },
      ctx,
    ),
  ).rejects.toThrow(/Image|PNG, JPEG, GIF, WebP or SVG/i);

  await expect(
    tools.get("deliver_draft")?.execute(
      {
        kind: "post_article",
        title: "缺失本地图片",
        body: {
          lead: "导语",
          blocks: [
            { kind: "image", mediaPath: "work/missing-slide.png" },
            { kind: "paragraph", text: "正文" },
          ],
        },
      },
      ctx,
    ),
  ).rejects.toThrow(/Image|missing-slide\.png/i);
});

test("registerPublicReads serves archive.channels, archive.index, and archive.materials directly on Host without an offline VM", async () => {
  const { storage, tools } = createHarness();
  const admission = { who: ALICE, kind: "resident", ok: true };
  const joinRef = await putPublicRecord(storage, ALICE, "city/role", "join", admission, 500);
  const signer = secretKeySigner(randomSecretKey());
  const memberBody = admission;
  const memberBodyCid = bodyCid(memberBody);
  const memberHeader = await signRecord(
    { by: CITY, to: CITY, type: "city/role", key: "member", at: 600, prev: [joinRef], body: memberBodyCid },
    signer,
  );
  storage.write(() => {
    storage.catalog.add(recordCid(memberHeader), encode(memberHeader), memberHeader, false);
    storage.catalog.putBody(CITY, memberBodyCid, encode(memberBody));
  }, 600);

  await putPublicRecord(
    storage,
    ALICE,
    "ev/event",
    "peptides-day3",
    {
      title: "Creating Your Integrative Personalised Stack",
      place: "Main Hall",
      start: 1_000,
      end: 2_000,
      about: "Kit Mah session",
      review: "ok",
    },
    1_000,
  );

  const photoCid = Cid.of(RAW, JPEG_MIN);
  await putPublicRecord(
    storage,
    ALICE,
    "arc/file",
    "kit-stage-photo",
    {
      kind: "image",
      title: "Kit Stage Photo",
      event: `${ALICE}~peptides-day3`,
      file: { cid: photoCid.toString(), type: "image/jpeg", size: JPEG_MIN.byteLength, blob: blobRef(JPEG_MIN, "image/jpeg") },
    },
    2_500,
    [{ cid: photoCid, bytes: JPEG_MIN }],
  );

  await putPublicRecord(
    storage,
    ALICE,
    "arc/item",
    "kit-private-memo",
    {
      kind: "text",
      title: "Secret Private Draft Memo",
      text: "Do not leak",
      private: true,
      event: `${ALICE}~peptides-day3`,
    },
    2_600,
  );

  const readCtx: ToolRunContext = {
    city: CITY,
    asker: ALICE,
    owner: ALICE,
    jobId: "host-archive-reads",
    signal: new AbortController().signal,
    allowedPlugins: ["archive", "events"],
    allowedTools: new Set(["apps", "describe", "call"]),
    hostReads: tools.publicReads(),
    is: () => true,
    computerAvailable: false,
  };

  const channelsRes = asObject(await tools.get("call")?.execute({ tool: "archive.channels", arguments: { kind: "event" } }, readCtx));
  expect(channelsRes).toMatchObject({
    ok: true,
    sync: { settled: true, source: "host" },
  });
  expect(JSON.stringify(channelsRes)).toContain("Creating Your Integrative Personalised Stack");

  const materialsRes = asObject(
    await tools.get("call")?.execute({ tool: "archive.materials", arguments: { event: `${ALICE}~peptides-day3` } }, readCtx),
  );
  expect(materialsRes).toMatchObject({
    ok: true,
    sync: { settled: true, source: "host" },
    data: {
      event: `${ALICE}~peptides-day3`,
      title: "Creating Your Integrative Personalised Stack",
    },
  });
  expect(JSON.stringify(materialsRes)).toContain("Kit Stage Photo");
  expect(JSON.stringify(materialsRes)).not.toContain("Secret Private Draft Memo");

  const indexRes = asObject(await tools.get("call")?.execute({ tool: "archive.index", arguments: {} }, readCtx));
  expect(indexRes).toMatchObject({
    ok: true,
    sync: { settled: true, source: "host" },
  });
  expect(JSON.stringify(indexRes)).not.toContain("Secret Private Draft Memo");
});
