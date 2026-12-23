import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { deflateSync } from "node:zlib";
import { recapArticles, transcriptBytes } from "@pol/app-kit";
import { deliver, Storage as HostStorage, staticKeys } from "@pol/host";
import { KeyState, memoryQuota } from "@pol/svc-kit";
import {
  blobRef,
  bodyCid,
  Cid,
  createGenesis,
  nextAt,
  RAW,
  randomRotationSecret,
  randomSecretKey,
  recordCid,
  resolvePath,
  rotationKey,
  secretKeySigner,
  signRecord,
  sortPrev,
  toHex,
  type ValueMap,
} from "@pol/zu";
import {
  ATTACHMENT_COUNT_CEILING,
  DEFAULT_SERVER_ATTACHMENT_COUNT,
  MODEL_IMAGE_MAX_RAW_BYTES,
  readImageDimensions,
  TURN_ATTACHMENT_UNAVAILABLE,
} from "rakazo-context/attachments";
import { expect, onTestFinished, test, vi } from "vitest";
import { agentMeter, agentProvider, Config } from "../src/agent.ts";
import { LocalDiskCheckpointStore } from "../src/checkpoints.ts";
import { HostAttachmentStore } from "../src/deck-audio.ts";
import type { AgentChatRequest } from "../src/runner.ts";
import { AgentStore, agentDbPath } from "../src/store.ts";
import { createPiVm } from "../src/testing.ts";
import { createBuiltinTools, ToolRegistry } from "../src/tools.ts";
import { buildSamplePdf, SAMPLE_M4A, SAMPLE_PNG } from "./fixtures/event-media.ts";

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.byteLength; i++) {
    c ^= bytes[i] ?? 0;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Buffer {
  const out = Buffer.alloc(12 + data.byteLength);
  out.writeUInt32BE(data.byteLength, 0);
  out.write(type, 4, 4, "ascii");
  out.set(data, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.byteLength)), 8 + data.byteLength);
  return out;
}

function makeSolidRgbPng(width: number, height: number, fillByte = 0x42): Uint8Array {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const rowBytes = 1 + width * 3;
  const raw = Buffer.alloc(rowBytes * height, fillByte);
  for (let y = 0; y < height; y++) raw[y * rowBytes] = 0;
  const idat = deflateSync(raw, { level: 1 });
  return new Uint8Array(
    Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      pngChunk("IHDR", ihdr),
      pngChunk("IDAT", idat),
      pngChunk("IEND", new Uint8Array(0)),
    ]),
  );
}

function writeRawBlob(root: string, bytes: Uint8Array): { readonly cid: string; readonly size: number } {
  const cid = Cid.of(RAW, bytes);
  const target = join(root, "blobs", toHex(cid.digest.subarray(0, 1)), cid.toString());
  mkdirSync(dirname(target), { recursive: true });
  const tmp = `${target}.tmp`;
  writeFileSync(tmp, bytes);
  renameSync(tmp, target);
  return { cid: cid.toString(), size: bytes.byteLength };
}

test("Fermentation scenario: 123m recording with 72m transcript + 51m trailing gap, 36 photos, and 1 slide deck delivers zh-Hans Recap with 0 pre-Step-1 STT, 0 inline images, and lazy deck rendering", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pol-fermentation-recap-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));

  let nowMs = 1_798_000_000_000;
  const storage = new HostStorage(dir, { now: () => nowMs });
  onTestFinished(() => storage.close());
  const store = await AgentStore.open(agentDbPath(dir));
  onTestFinished(() => store.close());

  const citySigner = secretKeySigner(randomSecretKey());
  const hostSigner = secretKeySigner(randomSecretKey());
  const { did: CITY } = await createGenesis({
    rotation: rotationKey("p256", randomRotationSecret("p256")),
    zuKeys: [citySigner.pub],
  });
  const { did: HOST } = await createGenesis({
    rotation: rotationKey("p256", randomRotationSecret("p256")),
    zuKeys: [hostSigner.pub],
  });
  const resolver = staticKeys({ [CITY]: [citySigner.pub], [HOST]: [hostSigner.pub] });

  const put = async (by: string, signer: ReturnType<typeof secretKeySigner>, type: string, key: string, body: ValueMap) => {
    const held = storage.existing(by)?.atPath(type, key) ?? [];
    const { current } = resolvePath(held, storage.lookup);
    const prev = sortPrev(current.map((r) => r.cid));
    const last = held.reduce((m, r) => Math.max(m, Number(r.header.at)), Number.NEGATIVE_INFINITY);
    const bCid = bodyCid(body);
    nowMs += 10;
    const signed = await signRecord(
      {
        by,
        to: CITY,
        type,
        key,
        at: nextAt(
          nowMs,
          current.map((r) => r.header.at),
          Number.isFinite(last) ? last : undefined,
        ),
        ...(prev.length > 0 ? { prev } : {}),
        body: bCid,
      },
      signer,
    );
    const cid = recordCid(signed);
    const res = await deliver({ storage, keys: resolver }, { recs: [signed], blocks: { [bCid.toString()]: body } });
    expect(res[cid.toString()]).toBe("ok");
  };

  const totalDurationMs = 123 * 60_000;
  const storedTranscriptEndMs = 72 * 60_000;
  const eventStart = nowMs - totalDurationMs - 600_000;
  const eventEnd = eventStart + totalDurationMs;
  const eventRef = `${HOST}~fermentation-workshop`;

  await put(HOST, hostSigner, "ev/event", "fermentation-workshop", {
    title: "Fermentation & Wild Lactic Cultures Workshop",
    about: "Hands-on brine salinity, temperature curves, and sensory tasting.",
    place: "Kitchen Lab",
    start: eventStart,
    end: eventEnd,
    tz: "UTC",
  });

  const segs = Array.from({ length: 72 }, (_, minute) => ({
    t: minute * 60_000,
    d: 45_000,
    sp: minute % 2 === 0 ? "1" : "2",
    text: `第 ${minute + 1} 分钟记录：盐度维持百分之二点五，室温二十二度发酵稳定。`,
  }));
  expect((segs.at(-1)?.t ?? 0) + (segs.at(-1)?.d ?? 0)).toBeLessThanOrEqual(storedTranscriptEndMs);

  const audio = writeRawBlob(dir, SAMPLE_M4A);
  const tr = writeRawBlob(dir, transcriptBytes({ segs }));
  const parts = Array.from({ length: 123 }, (_, n) => ({
    n,
    file: audio.cid,
    mime: "audio/mp4",
    size: audio.size,
    dur: 60_000,
    t0: n * 60_000,
    lv: "5",
  }));

  const pdfBytes = buildSamplePdf();
  const deckBlob = writeRawBlob(dir, pdfBytes);
  await put(HOST, hostSigner, "arc/file", "fermentation-deck", {
    event: eventRef,
    kind: "file",
    title: "Fermentation Dynamics Deck",
    file: {
      ...deckBlob,
      blob: blobRef(pdfBytes, "application/pdf"),
      type: "application/pdf",
      name: "fermentation-deck.pdf",
    },
  });

  for (let i = 1; i <= 36; i++) {
    const photoBytes = makeSolidRgbPng(8, 8, (i * 5) & 0xff);
    const photoBlob = writeRawBlob(dir, photoBytes);
    await put(HOST, hostSigner, "arc/file", `fermentation-photo-${String(i).padStart(2, "0")}`, {
      event: eventRef,
      kind: "image",
      title: `Fermentation jar photo ${i}`,
      file: {
        ...photoBlob,
        blob: blobRef(photoBytes, "image/png"),
        type: "image/png",
        name: `jar-${String(i).padStart(2, "0")}.png`,
      },
    });
  }

  await put(CITY, citySigner, "tape/take", "fermentation-take-1", {
    event: eventRef,
    title: "Fermentation & Wild Lactic Cultures Workshop",
    start: eventStart,
    end: eventEnd,
    text: { file: tr.cid, size: tr.size },
    parts,
    turns: [
      {
        deck: `${HOST}~fermentation-deck`,
        flips: [
          { t: 60_000, page: 1 },
          { t: 1_800_000, page: 2 },
        ],
      },
    ],
  });

  const config = Config({});
  const { meter } = memoryQuota(() => 10_000_000).register(agentMeter(config));
  const vm = createPiVm(join(dir, "vms"));
  const sandbox = vm.sandbox();
  const attachments = new HostAttachmentStore(dir);
  const transcribeAudio = vi.fn(async () => ({ text: "unexpected", segments: [] }));

  let deckRenderCount = 0;
  const origExec = sandbox.exec.bind(sandbox);
  vi.spyOn(sandbox, "exec").mockImplementation(async (request) => {
    const vmRoot = vm.vmDirs.get(vm.createdVms[0] ?? "")?.workspace;
    const cwdRel = request.cwd?.startsWith("/workspace/") ? request.cwd.slice("/workspace/".length) : "";
    const workRoot = vmRoot ? (cwdRel ? join(vmRoot, cwdRel) : vmRoot) : "";
    if (request.code.includes("pol-media-prep")) {
      deckRenderCount += 1;
      const stagedPdf = readFileSync(join(workRoot, "inputs", "deck.pdf"));
      const deckOutDir = join(workRoot, "work", "deck");
      mkdirSync(deckOutDir, { recursive: true });
      writeFileSync(join(deckOutDir, "slide-001.png"), SAMPLE_PNG);
      writeFileSync(join(deckOutDir, "slide-002.png"), SAMPLE_PNG);
      const sourceHash = createHash("sha256").update(stagedPdf).digest("hex");
      const slideHash = createHash("sha256").update(SAMPLE_PNG).digest("hex");
      return {
        exitCode: 0,
        stderr: "",
        stdout: JSON.stringify({
          source: sourceHash,
          pages: [
            { digest: slideHash, text: "发酵动力学与百分之二点五盐度控制" },
            { digest: slideHash, text: "二十二度室温下七十二分钟观察曲线" },
          ],
        }),
      };
    }
    if (request.code.includes("resolveExisting(args.relPath)") && request.code.includes("/usr/local/bin/pol-offline")) {
      const slideBytes = readFileSync(join(workRoot, "work", "deck", "slide-001.png"));
      return {
        exitCode: 0,
        stderr: "",
        stdout: JSON.stringify({ b64: slideBytes.toString("base64"), size: slideBytes.byteLength }),
      };
    }
    return origExec(request);
  });

  const is = (_did: string | undefined, who: import("@pol/svc-kit").Who) => who === "resident" || who === "coordinator" || who === "anyone";

  const tools = new ToolRegistry(
    createBuiltinTools({
      storage,
      store,
      attachments,
      getSandbox: () => sandbox,
      sandboxTimeoutMs: config.sandboxTimeoutMs,
      transcribeAudio,
      keepBlob: (bytes, mime) => {
        const saved = writeRawBlob(dir, bytes);
        return { cid: saved.cid, size: saved.size, mime };
      },
      is,
    }),
  );

  const parentHref = `/archive/e/${createHash("sha256").update(eventRef).digest("hex")}`;
  const parentRequests: AgentChatRequest[] = [];
  const childRequests: AgentChatRequest[] = [];
  let parentJobId = "";
  let deckRendersAtChildStep1 = -1;
  let vmsAtChildStep1 = -1;
  let parentSearchedTool = false;
  let parentDispatchedMaterials = false;
  let childDelivered = false;

  const service = agentProvider({
    config,
    city: CITY,
    store,
    storage,
    checkpoints: new LocalDiskCheckpointStore(dir),
    attachments,
    transcribeAudio,
    tools,
    keys: new KeyState("mock-key"),
    meter,
    getSandbox: () => sandbox,
    keepBlob: (bytes, mime) => {
      const saved = writeRawBlob(dir, bytes);
      return { cid: saved.cid, size: saved.size, mime };
    },
    is,
    now: () => nowMs,
    completer: {
      provider: "Mock",
      model: "writing-mock",
      async chat(req) {
        const base = { model: "writing-mock", tokens: 12, cut: false };
        if (req.messages[0]?.content.includes("independently for factual support")) {
          return { ...base, text: JSON.stringify({ verdict: "pass", issues: [] }) };
        }
        if (req.user === parentJobId) {
          parentRequests.push(req);
          const lastMsg = req.messages.at(-1);
          if (typeof lastMsg?.content === "string" && lastMsg.content.includes("<helper_result ")) {
            return { ...base, text: "发酵工作坊中文纪要草稿已生成并可审阅。" };
          }
          if (!parentSearchedTool) {
            parentSearchedTool = true;
            return {
              ...base,
              text: "",
              calls: [
                {
                  id: "search-event-materials",
                  type: "function",
                  function: {
                    name: "tool_search",
                    arguments: JSON.stringify({ query: "event_materials" }),
                  },
                },
              ],
            };
          }
          if (!parentDispatchedMaterials) {
            parentDispatchedMaterials = true;
            return {
              ...base,
              text: "",
              calls: [
                {
                  id: "start-fermentation-recap",
                  type: "function",
                  function: {
                    name: "pol_event_materials",
                    arguments: JSON.stringify({
                      event: parentHref,
                      draft: {
                        language: "zh-Hans",
                        keepOriginal: true,
                        brief: "请根据已核实的 72 分钟逐字稿、幻灯片与现场照片整理发酵工作坊中文纪要。",
                      },
                    }),
                  },
                },
              ],
            };
          }
          return { ...base, text: "发酵纪要后台任务已启动，完成后会自动通知。" };
        }

        childRequests.push(req);
        if (childRequests.length === 1) {
          deckRendersAtChildStep1 = deckRenderCount;
          vmsAtChildStep1 = vm.createdVms.length;
        }
        if (!childDelivered) {
          childDelivered = true;
          return {
            ...base,
            text: "",
            calls: [
              {
                id: "deliver-fermentation",
                type: "function",
                function: {
                  name: "pol_deliver_draft",
                  arguments: JSON.stringify({
                    kind: "post_article",
                    title: "盐度与室温曲线的发酵工作坊实录",
                    summary: "围绕百分之二点五盐度与二十二度室温发酵记录的中文纪要。",
                    files: [{ path: "work/deck/slide-001.png", alt: "发酵动力学与盐度控制幻灯片" }],
                    body: {
                      workKind: "recap",
                      lang: "zh-Hans",
                      lead: "工作坊围绕百分之二点五盐度与二十二度室温下的乳酸发酵稳定性展开记录。",
                      blocks: [
                        {
                          kind: "paragraph",
                          text: "在前七十二分钟的实测记录中，盐度始终维持在百分之二点五，室温保持二十二度，发酵状态稳定。",
                        },
                        {
                          kind: "image",
                          slide: 1,
                          mediaPath: "/workspace/work/deck/slide-001.png",
                          caption: "幻灯片展示百分之二点五盐度控制要点。",
                        },
                        {
                          kind: "image",
                          asset: 1,
                        },
                      ],
                    },
                  }),
                },
              },
            ],
          };
        }
        return { ...base, text: "发酵工作坊中文纪要草稿已提交审阅，后段五十一分钟未收录录音留作核查说明。" };
      },
    },
  });
  onTestFinished(() => service.runner.dispose());

  const parentStarted = service.runner.start(HOST, {
    bot: "pol",
    ask: "帮我整理这场发酵工作坊的中文纪要草稿。",
    plugins: ["archive", "post"],
    uses: ["records", "blobs", "vision"],
  });
  parentJobId = parentStarted.job;
  await service.runner.drain();

  expect(transcribeAudio).not.toHaveBeenCalled();

  const allJobs = store.listJobsForOwner(CITY, HOST, 10);
  const childJob = allJobs.find((j) => j.id !== parentStarted.job);
  expect(childJob).toBeDefined();
  if (!childJob) throw new Error("Expected delegated Fermentation recap child job");

  expect(vmsAtChildStep1).toBe(0);
  expect(deckRendersAtChildStep1).toBe(0);

  const childTurn1 = childRequests[0];
  expect(childTurn1).toBeDefined();
  expect(childTurn1?.messages.every((m) => !m.images || m.images.length === 0)).toBe(true);
  expect(JSON.stringify(childTurn1?.messages)).not.toContain("data:image/");

  const sessionBytes = attachments.readFile(childJob.id, "inputs/session.json");
  expect(sessionBytes).toBeDefined();
  const sessionJson = JSON.parse(Buffer.from(sessionBytes!).toString("utf8")) as {
    readonly recordingDurationMs: number;
    readonly deckPath: string;
    readonly pictures: readonly { readonly asset: number; readonly path?: string }[];
    readonly transcript: readonly string[];
  };
  expect(sessionJson.recordingDurationMs).toBe(totalDurationMs);
  expect(sessionJson.deckPath).toBe("/workspace/inputs/deck.pdf");
  expect(sessionJson.pictures).toHaveLength(36);
  expect(sessionJson.transcript).toHaveLength(72);
  expect(sessionJson.transcript[0]).toContain("[0:00][1] 第 1 分钟记录");
  expect(sessionJson.transcript[71]).toContain("[71:00](#2)[2] 第 72 分钟记录");

  expect(deckRenderCount).toBe(1);
  expect(childRequests[1]?.messages.at(-1)?.content).not.toContain('"error"');

  const settledChild = store.getJob(childJob.id);
  expect(settledChild?.state, settledChild?.error ?? settledChild?.stopReason).toBe("done");
  expect(settledChild?.deliverables).toHaveLength(1);
  const recapSource = store.recap(childJob.id);
  expect(recapSource).toBeDefined();
  const articles = recapArticles(settledChild?.deliverables ?? [], recapSource!);
  expect(articles).toHaveLength(1);
  expect(articles?.[0]?.lang).toBe("zh-Hans");
  expect(articles?.[0]?.title).toBe("盐度与室温曲线的发酵工作坊实录");

  const helperWakeReq = parentRequests.find((req) =>
    req.messages.some(
      (m) => typeof m.content === "string" && m.content.includes(`<helper_result from="${childJob.id}" status="completed">`),
    ),
  );
  expect(helperWakeReq).toBeDefined();
  expect(store.getJob(parentStarted.job)?.state).toBe("done");
}, 30_000);

test("attachment pipeline enforces Rakazo base64/count bounds, resizes >1568px images via Photon, caps inline turn images at 10, and marks undecodable images unavailable", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pol-rakazo-attachments-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));

  const CITY = "did:zu:cccccccccccccccccccccccc";
  const ALICE = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
  const storage = new HostStorage(dir);
  onTestFinished(() => storage.close());
  const store = await AgentStore.open(agentDbPath(dir));
  onTestFinished(() => store.close());
  const config = Config({});
  const { meter } = memoryQuota(() => 10_000_000).register(agentMeter(config));
  const vm = createPiVm(join(dir, "vms"));
  const sandbox = vm.sandbox();
  const attachments = new HostAttachmentStore(dir);

  const seenWithSandbox: AgentChatRequest[] = [];
  const withSandbox = agentProvider({
    config,
    city: CITY,
    store,
    storage,
    attachments,
    tools: new ToolRegistry(),
    keys: new KeyState("mock-key"),
    meter,
    getSandbox: () => sandbox,
    is: () => true,
    completer: {
      provider: "Mock",
      model: "vision-mock",
      async chat(req) {
        seenWithSandbox.push(req);
        return { text: "Inspected.", model: "vision-mock", tokens: 5, cut: false };
      },
    },
  });
  onTestFinished(() => withSandbox.runner.dispose());

  expect(() =>
    withSandbox.runner.start(ALICE, {
      ask: "Invalid base64",
      attachments: [{ name: "bad.png", mime: "image/png", base64: "not-valid-base64!!!" }],
    }),
  ).toThrow(/valid base64/i);

  const tooMany = Array.from({ length: ATTACHMENT_COUNT_CEILING + 1 }, (_, idx) => ({
    name: `note-${idx}.txt`,
    mime: "text/plain",
    text: "x",
  }));
  expect(() =>
    withSandbox.runner.start(ALICE, {
      ask: "Over 100 attachments",
      attachments: tooMany,
    }),
  ).toThrow(/100/);

  const widePng = makeSolidRgbPng(2000, 1000, 0x33);
  const smallPng = makeSolidRgbPng(16, 16, 0x77);
  const fifteenImages = [
    { name: "wide-0.png", mime: "image/png", base64: Buffer.from(widePng).toString("base64") },
    ...Array.from({ length: 14 }, (_, idx) => ({
      name: `photo-${idx + 1}.png`,
      mime: "image/png",
      base64: Buffer.from(smallPng).toString("base64"),
    })),
  ];

  const batchJob = withSandbox.runner.start(ALICE, {
    ask: "Review attached photos",
    uses: ["blobs", "vision"],
    attachments: fifteenImages,
  });
  await withSandbox.runner.drain();

  expect(attachments.listFiles(batchJob.job)).toHaveLength(15);
  const userMsgWithImages = seenWithSandbox[0]?.messages.find((m) => m.role === "user" && m.images?.length);
  expect(userMsgWithImages?.images).toHaveLength(DEFAULT_SERVER_ATTACHMENT_COUNT);
  const firstInlined = userMsgWithImages?.images?.[0];
  expect(firstInlined).toBeDefined();
  const rawFirst = Buffer.from(firstInlined!.replace(/^data:[^;]+;base64,/, ""), "base64");
  expect(rawFirst.byteLength).toBeLessThanOrEqual(MODEL_IMAGE_MAX_RAW_BYTES);
  expect(readImageDimensions(new Uint8Array(rawFirst))).toEqual({ width: 1568, height: 784 });

  const storeNoSbx = await AgentStore.open(agentDbPath(join(dir, "no-sbx")));
  onTestFinished(() => storeNoSbx.close());
  const seenWithoutSandbox: AgentChatRequest[] = [];
  const withoutSandbox = agentProvider({
    config,
    city: CITY,
    store: storeNoSbx,
    storage,
    tools: new ToolRegistry(),
    keys: new KeyState("mock-key"),
    meter,
    getSandbox: () => undefined,
    is: () => true,
    completer: {
      provider: "Mock",
      model: "vision-mock",
      async chat(req) {
        seenWithoutSandbox.push(req);
        return { text: "Attachment unavailable.", model: "vision-mock", tokens: 5, cut: false };
      },
    },
  });
  onTestFinished(() => withoutSandbox.runner.dispose());

  const corruptPng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01, 0x02]);
  const svgBytes = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>');
  withoutSandbox.runner.start(ALICE, {
    ask: "Read these broken images",
    uses: ["blobs", "vision"],
    attachments: [
      { name: "broken.png", mime: "image/png", base64: Buffer.from(corruptPng).toString("base64") },
      { name: "fake.png", mime: "image/png", base64: Buffer.from(svgBytes).toString("base64") },
      { name: "skipped.png", mime: "image/png", base64: Buffer.from(smallPng).toString("base64"), skipModel: true },
    ],
  });
  await withoutSandbox.runner.drain();

  const noSbxMsgs = seenWithoutSandbox[0]?.messages ?? [];
  expect(noSbxMsgs.every((m) => !m.images || m.images.length === 0)).toBe(true);
  const lastUserText = String(noSbxMsgs.findLast((m) => m.role === "user")?.content ?? "");
  expect(lastUserText).toContain("[image: broken.png (unavailable)]");
  expect(lastUserText).toContain("[image: fake.png (unavailable)]");
  expect(lastUserText).not.toContain("skipped.png");
  expect(lastUserText).toContain(TURN_ATTACHMENT_UNAVAILABLE);
});
