import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { Message } from "@earendil-works/pi-ai";
import { createRegistry, defineExtension, defineTool, Harness } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import type { ImageProcessor } from "@earendil-works/pi-durable/tools";
import { expect, onTestFinished, test } from "vitest";
import { bridgePolToolsToDurable, installPolDurableSuite } from "../src/pi-extensions.ts";
import {
  type AgentChatAnswer,
  type AgentChatRequest,
  createPolPiModels,
  DEFAULT_POL_PI_PROVIDER_ID,
  MAX_TOOL_RESULT_IMAGE_MESSAGES,
} from "../src/pi-models.ts";
import { boundCliToolOutput } from "../src/tool-results.ts";
import type { AgentTool, ToolRunContext } from "../src/tools.ts";

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) {
      crc = (crc & 1) === 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const typeBytes = Buffer.from(type, "ascii");
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  typeBytes.copy(out, 4);
  Buffer.from(data).copy(out, 8);
  const crcInput = Buffer.concat([typeBytes, data]);
  out.writeUInt32BE(crc32(crcInput), 8 + data.length);
  return out;
}

function makeSolidPng(width: number, height: number): Buffer {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const stride = 1 + width * 3;
  const raw = Buffer.alloc(height * stride);
  const compressed = deflateSync(raw);
  return Buffer.concat([signature, pngChunk("IHDR", ihdr), pngChunk("IDAT", compressed), pngChunk("IEND", Buffer.alloc(0))]);
}

function pngDimensions(bytes: Buffer): { readonly width: number; readonly height: number } {
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

test("prunes older tool-result images past MAX_TOOL_RESULT_IMAGE_MESSAGES while keeping all user images", async () => {
  const requests: AgentChatRequest[] = [];
  const models = createPolPiModels({
    async invoke(req) {
      requests.push(req);
      return { text: "ok", model: "pol-main", tokens: 10, cut: false };
    },
  });
  const model = models.getModel(DEFAULT_POL_PI_PROVIDER_ID, "vision");
  if (!model) throw new Error("Missing vision model");

  const messages: Message[] = [
    {
      role: "user",
      timestamp: 1,
      content: [
        { type: "text", text: "User screenshot 1" },
        { type: "image", mimeType: "image/png", data: "dXNlci0x" },
      ],
    },
  ];

  for (let step = 1; step <= 4; step++) {
    const callId = `shot_${step}`;
    messages.push({
      role: "assistant",
      api: model.api,
      provider: model.provider,
      model: model.id,
      stopReason: "toolUse",
      timestamp: step * 10,
      usage: {
        input: 1,
        output: 1,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 2,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
      content: [{ type: "toolCall", id: callId, name: "read", arguments: { path: `shot-${step}.png` } }],
    });
    messages.push({
      role: "toolResult",
      toolName: "read",
      toolCallId: callId,
      isError: false,
      timestamp: step * 10 + 1,
      content: [
        { type: "text", text: `Captured ${step}` },
        { type: "image", mimeType: "image/png", data: Buffer.from(`tool-${step}`).toString("base64") },
      ],
    });
    if (step === 2) {
      messages.push({
        role: "user",
        timestamp: 25,
        content: [
          { type: "text", text: "User screenshot 2" },
          { type: "image", mimeType: "image/png", data: "dXNlci0y" },
        ],
      });
    }
  }

  await models.complete(model, { messages });
  const sent = requests[0]?.messages ?? [];

  const userUploads = sent.filter((m) => m.role === "user" && m.content.startsWith("User screenshot"));
  expect(userUploads).toHaveLength(2);
  expect(userUploads[0]?.images).toEqual(["data:image/png;base64,dXNlci0x"]);
  expect(userUploads[1]?.images).toEqual(["data:image/png;base64,dXNlci0y"]);

  const omittedNotes = sent.filter(
    (m) => m.role === "user" && m.content === "[Earlier tool image omitted from context to preserve window budget.]",
  );
  expect(omittedNotes).toHaveLength(4 - MAX_TOOL_RESULT_IMAGE_MESSAGES);
  for (const note of omittedNotes) {
    expect(note.images).toBeUndefined();
  }

  const keptToolImages = sent.filter((m) => m.role === "user" && m.content === "Attached images from tool results.");
  expect(keptToolImages).toHaveLength(MAX_TOOL_RESULT_IMAGE_MESSAGES);
  expect(keptToolImages[0]?.images).toEqual([`data:image/png;base64,${Buffer.from("tool-3").toString("base64")}`]);
  expect(keptToolImages[1]?.images).toEqual([`data:image/png;base64,${Buffer.from("tool-4").toString("base64")}`]);
});

test("installPolDurableSuite fits oversized tool images with default Photon processor before transcript commit", async () => {
  const dir = makeTempDir("pol-fit-images-");
  const bigPng = makeSolidPng(2400, 600);
  const screenshotTool = defineTool({
    name: "capture_screen",
    description: "Returns a high-resolution PNG screenshot.",
    parameters: { type: "object" },
    async execute() {
      return {
        output: [{ type: "image", mimeType: "image/png", data: bigPng.toString("base64") }],
      };
    },
  });

  const registry = createRegistry();
  installPolDurableSuite({
    registry,
    enableCodemode: false,
    enableToolSearch: false,
    extraExtensions: [defineExtension({ name: "pol.test-screen", tools: [screenshotTool] })],
  });

  let step = 0;
  const receivedImages: string[] = [];
  const models = createPolPiModels({
    async invoke(req): Promise<AgentChatAnswer> {
      step += 1;
      for (const msg of req.messages) {
        if (msg.images) receivedImages.push(...msg.images);
      }
      if (step === 1) {
        return {
          text: "",
          model: "pol-main",
          tokens: 20,
          cut: false,
          calls: [{ id: "call_shot", type: "function", function: { name: "capture_screen", arguments: "{}" } }],
        };
      }
      return { text: "Screenshot inspected.", model: "pol-main", tokens: 10, cut: false };
    },
  });

  const storage = await openNodeSqliteStorage(join(dir, "fit.sqlite"), { prefix: "pi_" });
  const harness = await Harness.open(storage, { models, registry }, BACKGROUND_CONTEXT);
  try {
    const conv = await harness.createConversation(
      {
        ownership: { kind: "ownerless" },
        agent: { model: { provider: DEFAULT_POL_PI_PROVIDER_ID, modelId: "main" } },
      },
      BACKGROUND_CONTEXT,
    );
    const settled = await (await conv.submit({ type: "input", content: "Inspect the wide screenshot." }, BACKGROUND_CONTEXT)).wait(
      BACKGROUND_CONTEXT,
    );
    expect(settled.status).toBe("done");
    expect(receivedImages).toHaveLength(1);
    const dataUrl = receivedImages[0] ?? "";
    const commaIdx = dataUrl.indexOf(",");
    expect(commaIdx).toBeGreaterThan(0);
    const fittedBytes = Buffer.from(dataUrl.slice(commaIdx + 1), "base64");
    expect(dataUrl.startsWith("data:image/png;base64,") || dataUrl.startsWith("data:image/jpeg;base64,")).toBe(true);
    if (dataUrl.startsWith("data:image/png;base64,")) {
      const dims = pngDimensions(fittedBytes);
      expect(dims.width).toBeLessThanOrEqual(2000);
      expect(dims.height).toBeLessThanOrEqual(2000);
    }
    expect(fittedBytes.equals(bigPng)).toBe(false);
  } finally {
    await harness.close(BACKGROUND_CONTEXT);
  }
});

test("installPolDurableSuite uses a custom ImageProcessor for fit-images extension", async () => {
  const dir = makeTempDir("pol-fit-custom-");
  let prepareCalls = 0;
  const customImages: ImageProcessor = {
    async prepare(_bytes, mimeType) {
      prepareCalls += 1;
      return {
        data: Buffer.from("fitted-bytes").toString("base64"),
        mimeType,
        resized: { from: { width: 4000, height: 2000 }, to: { width: 2000, height: 1000 } },
      };
    },
  };
  const screenshotTool = defineTool({
    name: "snap",
    description: "Captures an image.",
    parameters: { type: "object" },
    async execute() {
      return {
        output: [{ type: "image", mimeType: "image/png", data: Buffer.from("raw-bytes").toString("base64") }],
      };
    },
  });

  const registry = createRegistry();
  installPolDurableSuite({
    registry,
    images: customImages,
    enableCodemode: false,
    enableToolSearch: false,
    extraExtensions: [defineExtension({ name: "pol.snap", tools: [screenshotTool] })],
  });

  let step = 0;
  const seenImages: string[] = [];
  const models = createPolPiModels({
    async invoke(req): Promise<AgentChatAnswer> {
      step += 1;
      for (const msg of req.messages) {
        if (msg.images) seenImages.push(...msg.images);
      }
      if (step === 1) {
        return {
          text: "",
          model: "pol-main",
          tokens: 10,
          cut: false,
          calls: [{ id: "c1", type: "function", function: { name: "snap", arguments: "{}" } }],
        };
      }
      return { text: "Done", model: "pol-main", tokens: 10, cut: false };
    },
  });

  const storage = await openNodeSqliteStorage(join(dir, "custom.sqlite"), { prefix: "pi_" });
  const harness = await Harness.open(storage, { models, registry }, BACKGROUND_CONTEXT);
  try {
    const conv = await harness.createConversation(
      {
        ownership: { kind: "ownerless" },
        agent: { model: { provider: DEFAULT_POL_PI_PROVIDER_ID, modelId: "main" } },
      },
      BACKGROUND_CONTEXT,
    );
    const settled = await (await conv.submit({ type: "input", content: "Take snap." }, BACKGROUND_CONTEXT)).wait(BACKGROUND_CONTEXT);
    expect(settled.status).toBe("done");
    expect(prepareCalls).toBe(1);
    expect(seenImages).toEqual([`data:image/png;base64,${Buffer.from("fitted-bytes").toString("base64")}`]);
  } finally {
    await harness.close(BACKGROUND_CONTEXT);
  }
});

test("boundCliToolOutput strips base64/hex first, shortens deep leaves, and preserves all control keys as valid JSON", () => {
  const payload = {
    id: "rec_keep_123",
    nextCursor: "cursor_xyz_987",
    pageToken: "tok_page_456",
    downloadUrl: "https://example.org/files/report.pdf",
    filePath: "/workspace/reports/q4.json",
    toolName: "list_events",
    status: "ok",
    mimeType: "application/json",
    searchQuery: "solar salon chiang mai",
    rawBlob: "A".repeat(4000),
    hexDigest: "deadbeef".repeat(400),
    summary: "Shallow summary that should survive when stripping encoded payloads and deep leaves is enough.",
    nested: {
      rawHeaders: `HEAD-START ${"header-line ".repeat(400)} HEAD-END`,
      deepBody: `BODY-START ${"verbose paragraph ".repeat(400)} BODY-END`,
    },
  };

  const fullText = JSON.stringify(payload);
  const bounded = boundCliToolOutput({ toolName: "list_events", text: fullText, maxBytes: 1500 });
  expect(bounded).toBeDefined();
  if (!bounded) throw new Error("Expected bounded output");
  expect(Buffer.byteLength(bounded.text, "utf8")).toBeLessThanOrEqual(1500);

  const parsed = JSON.parse(bounded.text) as Record<string, unknown>;
  expect(parsed.contextTruncated).toBe(true);
  expect(parsed.id).toBe(payload.id);
  expect(parsed.nextCursor).toBe(payload.nextCursor);
  expect(parsed.pageToken).toBe(payload.pageToken);
  expect(parsed.downloadUrl).toBe(payload.downloadUrl);
  expect(parsed.filePath).toBe(payload.filePath);
  expect(parsed.toolName).toBe(payload.toolName);
  expect(parsed.status).toBe(payload.status);
  expect(parsed.mimeType).toBe(payload.mimeType);
  expect(parsed.searchQuery).toBe(payload.searchQuery);
  expect(parsed.rawBlob).toBe("[encoded data omitted]");
  expect(parsed.hexDigest).toBe("[encoded data omitted]");
  expect(parsed.summary).toBe(payload.summary);
});

test("boundCliToolOutput trims large JSON arrays and top-level JSON arrays while keeping valid JSON and contextTruncated", () => {
  const manyRows = Array.from({ length: 200 }, (_, i) => ({
    id: `row-${i}`,
    name: `Item ${i}`,
    status: "active",
    notes: "Short note",
  }));
  const objInput = JSON.stringify({ nextCursor: "cur_next_2", status: "ok", records: manyRows });
  const boundedObj = boundCliToolOutput({ toolName: "search", text: objInput, maxBytes: 1200 });
  expect(boundedObj).toBeDefined();
  if (!boundedObj) throw new Error("Expected bounded object");
  expect(Buffer.byteLength(boundedObj.text, "utf8")).toBeLessThanOrEqual(1200);
  const parsedObj = JSON.parse(boundedObj.text) as {
    contextTruncated: boolean;
    nextCursor: string;
    status: string;
    records: unknown[];
  };
  expect(parsedObj.contextTruncated).toBe(true);
  expect(parsedObj.nextCursor).toBe("cur_next_2");
  expect(parsedObj.status).toBe("ok");
  expect(parsedObj.records.length).toBeLessThan(manyRows.length);
  expect(parsedObj.records.length).toBeGreaterThan(1);

  const boundedArr = boundCliToolOutput({ toolName: "list_all", text: JSON.stringify(manyRows), maxBytes: 1000 });
  expect(boundedArr).toBeDefined();
  if (!boundedArr) throw new Error("Expected bounded array");
  expect(Buffer.byteLength(boundedArr.text, "utf8")).toBeLessThanOrEqual(1000);
  const parsedArr = JSON.parse(boundedArr.text) as { contextTruncated: boolean; items: unknown[] };
  expect(parsedArr.contextTruncated).toBe(true);
  expect(Array.isArray(parsedArr.items)).toBe(true);
  expect(parsedArr.items.length).toBeGreaterThan(1);
});

test("boundCliToolOutput falls back to UTF-8 safe head+tail slice for non-JSON text with CJK and emoji and spills when cwd is set", () => {
  const dir = makeTempDir("pol-spill-utf8-");
  const text = `START-中文🚀-${"清迈太阳朋克🌟".repeat(200)}-END-尾巴🎉`;
  const bounded = boundCliToolOutput({ toolName: "bash", text, cwd: dir, maxBytes: 400 });
  expect(bounded).toBeDefined();
  if (!bounded) throw new Error("Expected bounded text");
  expect(Buffer.byteLength(bounded.text, "utf8")).toBeLessThanOrEqual(400);
  expect(bounded.text).not.toContain("\uFFFD");
  expect(bounded.text.startsWith("START-中文🚀-")).toBe(true);
  expect(bounded.text.endsWith("-END-尾巴🎉")).toBe(true);
  expect(bounded.spilledPath).toBeDefined();
  if (bounded.spilledPath) {
    expect(readFileSync(bounded.spilledPath, "utf8")).toBe(text);
  }

  let shortenInvoked = false;
  expect(
    boundCliToolOutput({
      toolName: "small",
      text: '{"ok":true}',
      maxBytes: 256,
      onShorten: () => {
        shortenInvoked = true;
        return "unused";
      },
    }),
  ).toBeUndefined();
  expect(shortenInvoked).toBe(false);

  const hugeControlJson = JSON.stringify({
    id: "id-".repeat(80),
    nextCursor: "cur-".repeat(80),
    downloadUrl: "https://example.org/".repeat(40),
  });
  const fallbackJson = boundCliToolOutput({ toolName: "meta", text: hugeControlJson, maxBytes: 180 });
  expect(fallbackJson).toBeDefined();
  if (!fallbackJson) throw new Error("Expected fallback slice");
  expect(Buffer.byteLength(fallbackJson.text, "utf8")).toBeLessThanOrEqual(180);
  expect(fallbackJson.text).toContain("...[truncated;");
});

test("installPolDurableSuite omits corrupt tool images with diagnostic instead of committing invalid bytes", async () => {
  const dir = makeTempDir("pol-fit-corrupt-");
  const badImageTool = defineTool({
    name: "broken_shot",
    description: "Returns corrupt image bytes.",
    parameters: { type: "object" },
    async execute() {
      return {
        output: [
          { type: "text", text: "Shot metadata" },
          { type: "image", mimeType: "image/png", data: Buffer.from("not-a-valid-png").toString("base64") },
        ],
      };
    },
  });

  const registry = createRegistry();
  installPolDurableSuite({
    registry,
    enableCodemode: false,
    enableToolSearch: false,
    extraExtensions: [defineExtension({ name: "pol.bad-shot", tools: [badImageTool] })],
  });

  let step = 0;
  const seenImages: string[] = [];
  const models = createPolPiModels({
    async invoke(req): Promise<AgentChatAnswer> {
      step += 1;
      for (const msg of req.messages) {
        if (msg.images) seenImages.push(...msg.images);
      }
      if (step === 1) {
        return {
          text: "",
          model: "pol-main",
          tokens: 10,
          cut: false,
          calls: [{ id: "c_bad", type: "function", function: { name: "broken_shot", arguments: "{}" } }],
        };
      }
      return { text: "Handled corrupt image.", model: "pol-main", tokens: 10, cut: false };
    },
  });

  const storage = await openNodeSqliteStorage(join(dir, "corrupt.sqlite"), { prefix: "pi_" });
  const harness = await Harness.open(storage, { models, registry }, BACKGROUND_CONTEXT);
  try {
    const conv = await harness.createConversation(
      {
        ownership: { kind: "ownerless" },
        agent: { model: { provider: DEFAULT_POL_PI_PROVIDER_ID, modelId: "main" } },
      },
      BACKGROUND_CONTEXT,
    );
    const settled = await (await conv.submit({ type: "input", content: "Inspect broken shot." }, BACKGROUND_CONTEXT)).wait(
      BACKGROUND_CONTEXT,
    );
    expect(settled.status).toBe("done");
    expect(seenImages).toEqual([]);
    const entries = await conv.entries({ order: "ascending" }, 20, undefined, BACKGROUND_CONTEXT);
    expect(JSON.stringify(entries.items)).toContain("cannot be prepared for the model");
  } finally {
    await harness.close(BACKGROUND_CONTEXT);
  }
});

test("boundCliToolOutput and bridgePolToolsToDurable pass through onShorten recovery notice cleanly", async () => {
  const seenCalls: Array<{ toolName: string; fullLen: number; shortLen: number; callId: string; sessionKey: string }> = [];
  const bigTool: AgentTool = {
    name: "fetch_report",
    description: "Fetches a long JSON report.",
    parameters: { type: "object", properties: {} },
    async execute() {
      return {
        id: "rep-99",
        nextCursor: "cur-99",
        body: "word ".repeat(6000),
      };
    },
  };
  const smallTool: AgentTool = {
    name: "ping",
    description: "Returns a small status.",
    parameters: { type: "object", properties: {} },
    async execute() {
      return { status: "ok" };
    },
  };

  const bridged = bridgePolToolsToDurable({
    tools: [bigTool, smallTool],
    maxToolOutputBytes: 1024,
    onShorten: (info) => {
      seenCalls.push({
        toolName: info.toolName,
        fullLen: info.fullText.length,
        shortLen: info.shortenedText.length,
        callId: info.callId,
        sessionKey: info.sessionKey,
      });
      return `[Recovery available for ${info.toolName} (${info.callId})]`;
    },
    buildContext: (sessionKey, _convId, _callId, _approved, _meta, nowMs, signal): ToolRunContext => ({
      jobId: sessionKey,
      city: "did:zu:cccccccccccccccccccccccc",
      asker: "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa",
      owner: "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa",
      role: "general",
      signal: signal ?? new AbortController().signal,
      now: () => nowMs,
    }),
  });

  const dir = makeTempDir("pol-shorten-bridge-");
  const registry = createRegistry();
  installPolDurableSuite({
    registry,
    enableCodemode: false,
    enableToolSearch: false,
    extraExtensions: [defineExtension({ name: "pol.shorten-test", tools: bridged })],
  });

  let step = 0;
  const toolContents: string[] = [];
  const models = createPolPiModels({
    async invoke(req): Promise<AgentChatAnswer> {
      step += 1;
      for (const m of req.messages) {
        if (m.role === "tool") toolContents.push(m.content);
      }
      if (step === 1) {
        return {
          text: "",
          model: "pol-main",
          tokens: 15,
          cut: false,
          calls: [
            { id: "c_big", type: "function", function: { name: "fetch_report", arguments: "{}" } },
            { id: "c_small", type: "function", function: { name: "ping", arguments: "{}" } },
          ],
        };
      }
      return { text: "Checked both.", model: "pol-main", tokens: 10, cut: false };
    },
  });

  const storage = await openNodeSqliteStorage(join(dir, "shorten.sqlite"), { prefix: "pi_" });
  const harness = await Harness.open(storage, { models, registry }, BACKGROUND_CONTEXT);
  try {
    const conv = await harness.createConversation(
      {
        ownership: { kind: "ownerless" },
        agent: { model: { provider: DEFAULT_POL_PI_PROVIDER_ID, modelId: "main" } },
      },
      BACKGROUND_CONTEXT,
    );
    const settled = await (await conv.submit({ type: "input", content: "Run both tools." }, BACKGROUND_CONTEXT)).wait(BACKGROUND_CONTEXT);
    expect(settled.status).toBe("done");
    expect(seenCalls).toHaveLength(1);
    expect(seenCalls[0]?.toolName).toBe("fetch_report");
    expect(seenCalls[0]?.callId).toBe("c_big");
    expect(seenCalls[0]?.fullLen).toBeGreaterThan(20_000);
    expect(seenCalls[0]?.shortLen).toBeLessThanOrEqual(1024);

    const bigOutput = toolContents.find((text) => text.startsWith("[Recovery available for fetch_report (c_big)]\n"));
    expect(bigOutput).toBeDefined();
    const jsonPart = bigOutput?.split("\n").slice(1).join("\n") ?? "";
    const parsed = JSON.parse(jsonPart) as Record<string, unknown>;
    expect(parsed.contextTruncated).toBe(true);
    expect(parsed.id).toBe("rep-99");
    expect(parsed.nextCursor).toBe("cur-99");

    const smallOutput = toolContents.find((text) => text === '{"status":"ok"}');
    expect(smallOutput).toBe('{"status":"ok"}');
  } finally {
    await harness.close(BACKGROUND_CONTEXT);
  }
});
