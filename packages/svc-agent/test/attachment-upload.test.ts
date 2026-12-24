import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  AGENT_ATTACHMENT_CHUNK_BYTES,
  AGENT_ATTACHMENT_INLINE_MAX_BYTES,
  AGENT_ATTACHMENT_MAX_BYTES,
  AGENT_ATTACHMENT_MAX_COUNT,
  AGENT_SERVICE,
} from "@pol/contract/svc/agent";
import { Storage } from "@pol/host";
import { CityServiceHub, KeyState, memoryQuota } from "@pol/svc-kit";
import { argsOf, Cid, RAW, retOf, valueProblem } from "@pol/zu";
import { expect, onTestFinished, test } from "vitest";
import { agentMeter, agentProvider, Config } from "../src/agent.ts";
import { LocalDiskCheckpointStore } from "../src/checkpoints.ts";
import type { AgentChatRequest } from "../src/runner.ts";
import { AgentStore, agentDbPath } from "../src/store.ts";
import { createBuiltinTools, ToolRegistry } from "../src/tools.ts";
import { AgentUploadStore, UPLOAD_ID_RE, UPLOAD_TTL_MS } from "../src/upload-store.ts";
import { executeWorkspacePush, LARGE_INPUT_CHECKPOINT_SKIP_BYTES, WorkspaceTransferServer } from "../src/workspace-transfer.ts";
import { SAMPLE_PNG } from "./fixtures/event-media.ts";

const CITY = "did:zu:cccccccccccccccccccccccc";
const OWNER_A = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
const OWNER_B = "did:zu:bbbbbbbbbbbbbbbbbbbbbbbb";

async function createTestAgent(options?: { readonly root?: string; readonly now?: () => number; readonly who?: "anyone" | "resident" }) {
  const ownsRoot = !options?.root;
  const root = options?.root ?? mkdtempSync(join(tmpdir(), "pol-att-upload-"));
  const storage = new Storage(root);
  const store = await AgentStore.open(agentDbPath(root));
  const config = Config({ who: options?.who ?? "anyone" });
  const { meter } = memoryQuota(() => 100_000).register(agentMeter(config));
  const getSandbox = () => undefined;
  const requests: AgentChatRequest[] = [];
  const { provider, runner } = agentProvider({
    city: CITY,
    config,
    storage,
    store,
    meter,
    getSandbox,
    checkpoints: new LocalDiskCheckpointStore(root),
    hub: new CityServiceHub({ root, city: CITY, env: {} }),
    keys: new KeyState("mock"),
    tools: new ToolRegistry(createBuiltinTools({ storage, store, getSandbox, sandboxTimeoutMs: config.sandboxTimeoutMs })),
    is: (asker) => (options?.who === "resident" ? asker === OWNER_A : asker === OWNER_A || asker === OWNER_B),
    ...(options?.now ? { now: options.now } : {}),
    completer: {
      provider: "Mock",
      model: "vision-test",
      async chat(req) {
        requests.push(req);
        return { model: "vision-test", tokens: 12, cut: false, text: "Inspected attachment." };
      },
    },
  });
  const close = async () => {
    runner.dispose();
    await runner.drain();
    await store.close();
    storage.close();
  };
  onTestFinished(async () => {
    await close();
    if (ownsRoot) rmSync(root, { recursive: true, force: true });
  });
  return { root, storage, store, provider, runner, requests, close };
}

test("cached pre-upgrade tab sending { cid: unhosted, base64: valid } decodes base64 instead of failing with 404 none", async () => {
  const { provider, runner, store, requests } = await createTestAgent();
  const unhostedCid = Cid.of(RAW, SAMPLE_PNG).toString();
  const base64 = Buffer.from(SAMPLE_PNG).toString("base64");

  const started = await provider.call(
    "start",
    {
      bot: "pol",
      ask: "Describe this attached image.",
      attachments: [{ name: "image.png", mime: "image/png", cid: unhostedCid, base64 }],
    },
    { asker: OWNER_A, to: CITY },
  );
  await runner.drain();
  expect(store.getJob(String(started.job))?.state).toBe("done");
  const userWithImages = requests.flatMap((r) => r.messages).filter((m) => Array.isArray(m.images) && m.images.length > 0);
  expect(userWithImages.length).toBeGreaterThan(0);
});

test("two-step upload -> start and upload -> say deliver real PNG images while keeping public blobs empty and agent-uploads private 0o600", async () => {
  const { root, provider, runner, store, requests } = await createTestAgent();

  const uploadArgs = {
    name: "diagram.png",
    mime: "image/png",
    bytes: new Uint8Array(SAMPLE_PNG),
    clientNonce: "attachment:self:pol:att_1",
  };
  expect(valueProblem(argsOf(AGENT_SERVICE, "upload"), uploadArgs)).toBeUndefined();

  const uploaded = await provider.call("upload", uploadArgs, { asker: OWNER_A, to: CITY });
  expect(valueProblem(retOf(AGENT_SERVICE, "upload"), uploaded)).toBeUndefined();
  expect(String(uploaded.uploadId)).toMatch(UPLOAD_ID_RE);
  expect(Number(uploaded.size)).toBe(SAMPLE_PNG.byteLength);
  expect(uploaded.mime).toBe("image/png");

  const blobsDir = join(root, "blobs");
  const blobsFiles = existsSync(blobsDir) ? readdirSync(blobsDir) : [];
  expect(blobsFiles).toEqual([]);

  const uploadsDir = join(root, "agent-uploads");
  expect(existsSync(uploadsDir)).toBe(true);
  const dirMode = statSync(uploadsDir).mode & 0o777;
  expect(dirMode).toBe(0o700);
  const binMode = statSync(join(uploadsDir, `${String(uploaded.uploadId)}.bin`)).mode & 0o777;
  const metaMode = statSync(join(uploadsDir, `${String(uploaded.uploadId)}.json`)).mode & 0o777;
  expect(binMode).toBe(0o600);
  expect(metaMode).toBe(0o600);

  const startArgs = {
    bot: "pol",
    ask: "Inspect first uploaded diagram.",
    attachments: [{ name: "diagram.png", mime: "image/png", uploadId: String(uploaded.uploadId) }],
  };
  expect(valueProblem(argsOf(AGENT_SERVICE, "start"), startArgs)).toBeUndefined();
  const started = await provider.call("start", startArgs, { asker: OWNER_A, to: CITY });
  await runner.drain();
  expect(store.getJob(String(started.job))?.state).toBe("done");
  expect(requests).toHaveLength(1);
  expect(requests[0]?.messages.some((m) => Array.isArray(m.images) && m.images.length > 0)).toBe(true);

  const secondUploaded = await provider.call(
    "upload",
    {
      name: "followup.png",
      mime: "image/png",
      bytes: new Uint8Array(SAMPLE_PNG),
      clientNonce: "attachment:self:pol:att_2",
    },
    { asker: OWNER_A, to: CITY },
  );
  const sayArgs = {
    job: String(started.job),
    text: "Compare with follow-up slide.",
    attachments: [{ name: "followup.png", mime: "image/png", uploadId: String(secondUploaded.uploadId) }],
  };
  expect(valueProblem(argsOf(AGENT_SERVICE, "say"), sayArgs)).toBeUndefined();
  await provider.call("say", sayArgs, { asker: OWNER_A, to: CITY });
  await runner.drain();
  expect(store.getJob(String(started.job))?.state).toBe("done");
  expect(requests).toHaveLength(2);
  expect(requests[1]?.messages.filter((m) => Array.isArray(m.images) && m.images.length > 0).length).toBeGreaterThanOrEqual(2);

  const jobView = await provider.call("view", { job: String(started.job) }, { asker: OWNER_A, to: CITY });
  const userPayloads = jobView.entries
    .filter((ev) => ev.kind === "user")
    .map((ev) => JSON.parse(String(ev.data ?? "{}")) as { readonly attachments?: readonly { readonly name: string }[] });
  expect(userPayloads.map((p) => p.attachments?.map((a) => a.name))).toEqual([["diagram.png"], ["followup.png"]]);

  const stateView = await provider.call("state", {}, { asker: OWNER_A, to: CITY });
  expect(stateView.maxAttachmentBytes).toBe(AGENT_ATTACHMENT_MAX_BYTES);
  expect(stateView.maxAttachmentChunkBytes).toBe(AGENT_ATTACHMENT_CHUNK_BYTES);
  expect(stateView.maxAttachments).toBe(AGENT_ATTACHMENT_MAX_COUNT);
  const homeView = await provider.call("bot-home", { bot: "pol" }, { asker: OWNER_A, to: CITY });
  expect(homeView.maxAttachmentBytes).toBe(AGENT_ATTACHMENT_MAX_BYTES);
  expect(homeView.maxAttachmentChunkBytes).toBe(AGENT_ATTACHMENT_CHUNK_BYTES);
  expect(homeView.maxAttachments).toBe(AGENT_ATTACHMENT_MAX_COUNT);
});

test("clientNonce replays idempotently per owner, isolates across owners, rejects cross-owner reads with 400 bad, and survives restart", async () => {
  const root = mkdtempSync(join(tmpdir(), "pol-att-restart-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));

  let clock = 100_000;
  const first = await createTestAgent({ root, now: () => clock });
  const uploadedA1 = await first.provider.call(
    "upload",
    { name: "note.png", mime: "image/png", bytes: new Uint8Array(SAMPLE_PNG), clientNonce: "shared-nonce" },
    { asker: OWNER_A, to: CITY },
  );
  const uploadedA2 = await first.provider.call(
    "upload",
    { name: "note.png", mime: "image/png", bytes: new Uint8Array(SAMPLE_PNG), clientNonce: "shared-nonce" },
    { asker: OWNER_A, to: CITY },
  );
  expect(uploadedA2.uploadId).toBe(uploadedA1.uploadId);

  const uploadedB = await first.provider.call(
    "upload",
    { name: "note.png", mime: "image/png", bytes: new Uint8Array(SAMPLE_PNG), clientNonce: "shared-nonce" },
    { asker: OWNER_B, to: CITY },
  );
  expect(uploadedB.uploadId).not.toBe(uploadedA1.uploadId);
  expect(readdirSync(join(root, "agent-uploads")).filter((f) => f.endsWith(".bin"))).toHaveLength(2);

  await expect(
    first.provider.call(
      "start",
      {
        bot: "pol",
        ask: "Try reading Owner A uploadId as Owner B",
        attachments: [{ name: "stolen.png", mime: "image/png", uploadId: String(uploadedA1.uploadId) }],
      },
      { asker: OWNER_B, to: CITY },
    ),
  ).rejects.toMatchObject({
    word: "bad",
    message: "Attachment expired. Attach the file again.",
  });

  await expect(
    first.provider.call("upload", { name: "anon.png", mime: "image/png", bytes: new Uint8Array(SAMPLE_PNG) }, { to: CITY }),
  ).rejects.toMatchObject({ word: "deny", message: "Sign in first." });

  await first.close();

  clock += 60_000;
  const resumed = await createTestAgent({ root, now: () => clock });
  const replayAfterRestart = await resumed.provider.call(
    "upload",
    { name: "note.png", mime: "image/png", bytes: new Uint8Array(SAMPLE_PNG), clientNonce: "shared-nonce" },
    { asker: OWNER_A, to: CITY },
  );
  expect(replayAfterRestart.uploadId).toBe(uploadedA1.uploadId);

  const jobAfterRestart = await resumed.provider.call(
    "start",
    {
      bot: "pol",
      ask: "Use upload across host restart",
      attachments: [{ name: "note.png", mime: "image/png", uploadId: String(uploadedA1.uploadId) }],
    },
    { asker: OWNER_A, to: CITY },
  );
  await resumed.runner.drain();
  expect(resumed.store.getJob(String(jobAfterRestart.job))?.state).toBe("done");
});

test("AgentUploadStore enforces 512 MB limit, chunk limit, 24h TTL expiry + sweep, per-owner eviction, and missing host CID returns bad instead of none", async () => {
  let clock = 1_000_000;
  const { root, provider, runner } = await createTestAgent({ now: () => clock, who: "resident" });

  await expect(
    provider.call("upload", { name: "visitor.png", mime: "image/png", bytes: new Uint8Array(SAMPLE_PNG) }, { asker: OWNER_B, to: CITY }),
  ).rejects.toMatchObject({ word: "deny" });

  await expect(
    provider.call(
      "upload",
      { name: "empty.bin", mime: "application/octet-stream", bytes: new Uint8Array(0) },
      { asker: OWNER_A, to: CITY },
    ),
  ).rejects.toMatchObject({ word: "bad", message: "Attachment is empty." });

  await expect(
    provider.call(
      "upload",
      {
        name: "oversize.bin",
        mime: "application/octet-stream",
        bytes: new Uint8Array([1, 2, 3, 4]),
        offset: 0,
        totalSize: AGENT_ATTACHMENT_MAX_BYTES + 1,
        done: false,
      },
      { asker: OWNER_A, to: CITY },
    ),
  ).rejects.toMatchObject({ word: "big", message: "Attachment exceeds the 512 MB limit." });

  const oversizeSingleChunk = new Uint8Array(AGENT_ATTACHMENT_INLINE_MAX_BYTES + 1);
  await expect(
    provider.call(
      "upload",
      { name: "oversize-chunk.bin", mime: "application/octet-stream", bytes: oversizeSingleChunk },
      { asker: OWNER_A, to: CITY },
    ),
  ).rejects.toMatchObject({ word: "big", message: "Upload chunk exceeds the 10 MB limit." });

  const staged = await provider.call(
    "upload",
    { name: "temp.png", mime: "image/png", bytes: new Uint8Array(SAMPLE_PNG) },
    { asker: OWNER_A, to: CITY },
  );
  clock += UPLOAD_TTL_MS + 1;
  await expect(
    provider.call(
      "start",
      {
        bot: "pol",
        ask: "Expired attachment",
        attachments: [{ name: "temp.png", mime: "image/png", uploadId: String(staged.uploadId) }],
      },
      { asker: OWNER_A, to: CITY },
    ),
  ).rejects.toMatchObject({ word: "bad", message: "Attachment expired. Attach the file again." });

  const staged2 = await provider.call(
    "upload",
    { name: "temp2.png", mime: "image/png", bytes: new Uint8Array(SAMPLE_PNG) },
    { asker: OWNER_A, to: CITY },
  );
  clock += UPLOAD_TTL_MS + 10;
  expect(runner.sweepUploads(clock)).toBeGreaterThanOrEqual(1);
  expect(existsSync(join(root, "agent-uploads", `${String(staged2.uploadId)}.bin`))).toBe(false);

  const unhostedOnlyCid = Cid.of(RAW, new Uint8Array([9, 8, 7, 6])).toString();
  await expect(
    provider.call(
      "start",
      {
        bot: "pol",
        ask: "Missing CID without base64",
        attachments: [{ name: "missing.bin", mime: "application/octet-stream", cid: unhostedOnlyCid }],
      },
      { asker: OWNER_A, to: CITY },
    ),
  ).rejects.toMatchObject({ word: "bad", message: "This host does not hold the attachment." });

  const quotaStore = new AgentUploadStore(undefined, { maxItemsPerOwner: 2, maxBytesPerOwner: 100 });
  const u1 = quotaStore.put({ owner: OWNER_A, name: "1.bin", mime: "application/octet-stream", bytes: new Uint8Array(40), now: 10 });
  const uOther = quotaStore.put({ owner: OWNER_B, name: "b.bin", mime: "application/octet-stream", bytes: new Uint8Array(40), now: 11 });
  const u2 = quotaStore.put({ owner: OWNER_A, name: "2.bin", mime: "application/octet-stream", bytes: new Uint8Array(40), now: 12 });
  const u3 = quotaStore.put({ owner: OWNER_A, name: "3.bin", mime: "application/octet-stream", bytes: new Uint8Array(40), now: 13 });
  expect(() => quotaStore.read(OWNER_A, u1.uploadId, 15)).toThrowError("Attachment expired. Attach the file again.");
  expect(quotaStore.read(OWNER_A, u2.uploadId, 15).size).toBe(40);
  expect(quotaStore.read(OWNER_A, u3.uploadId, 15).size).toBe(40);
  expect(quotaStore.read(OWNER_B, uOther.uploadId, 15).size).toBe(40);
});

test("chunked streaming upload writes to disk without full-file RAM, retries idempotently across restart, streams via WorkspaceTransferServer, and skips >16 MiB inputs in checkpoints", async () => {
  const root = mkdtempSync(join(tmpdir(), "pol-chunked-upload-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));

  const chunkA = new Uint8Array(4 * 1024 * 1024);
  const chunkB = new Uint8Array(4 * 1024 * 1024);
  const chunkC = new Uint8Array(6 * 1024 * 1024 + 800_000);
  chunkA.fill(0x50);
  chunkB.fill(0x4b);
  chunkC.fill(0x03);
  const totalSize = chunkA.byteLength + chunkB.byteLength + chunkC.byteLength;
  const expectedSha = createHash("sha256").update(chunkA).update(chunkB).update(chunkC).digest("hex");

  const first = await createTestAgent({ root });
  const r0 = await first.provider.call(
    "upload",
    {
      name: "talk-deck.pptx",
      mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
      bytes: chunkA,
      offset: 0,
      totalSize,
      done: false,
      clientNonce: "chunked-deck-1",
    },
    { asker: OWNER_A, to: CITY },
  );
  expect(r0.complete).toBe(false);
  expect(Number(r0.offset)).toBe(chunkA.byteLength);
  const uploadId = String(r0.uploadId);

  const r0Retry = await first.provider.call(
    "upload",
    {
      name: "talk-deck.pptx",
      mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
      bytes: chunkA,
      offset: 0,
      totalSize,
      done: false,
      clientNonce: "chunked-deck-1",
    },
    { asker: OWNER_A, to: CITY },
  );
  expect(r0Retry.uploadId).toBe(uploadId);
  expect(Number(r0Retry.offset)).toBe(chunkA.byteLength);

  const r1 = await first.provider.call(
    "upload",
    {
      name: "talk-deck.pptx",
      mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
      bytes: chunkB,
      uploadId,
      offset: chunkA.byteLength,
      totalSize,
      done: false,
    },
    { asker: OWNER_A, to: CITY },
  );
  expect(r1.complete).toBe(false);
  expect(Number(r1.offset)).toBe(chunkA.byteLength + chunkB.byteLength);

  await first.close();

  const resumed = await createTestAgent({ root });
  const r2 = await resumed.provider.call(
    "upload",
    {
      name: "talk-deck.pptx",
      mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
      bytes: chunkC,
      uploadId,
      offset: chunkA.byteLength + chunkB.byteLength,
      totalSize,
      done: true,
    },
    { asker: OWNER_A, to: CITY },
  );
  expect(r2.complete).toBe(true);
  expect(Number(r2.size)).toBe(totalSize);

  const uploadStore = new AgentUploadStore(root);
  const info = uploadStore.inspect(OWNER_A, uploadId);
  expect(info.size).toBe(totalSize);
  expect(info.sha256).toBe(expectedSha);
  expect(info.filePath).toBe(join(root, "agent-uploads", `${uploadId}.bin`));
  expect(info.bytes).toBeUndefined();
  if (!info.filePath) throw new Error("expected disk-backed filePath");

  const transferServer = new WorkspaceTransferServer();
  const pull = transferServer.issueFilePull(
    { jobId: "job-1", asker: OWNER_A, owner: OWNER_A, gateUrl: "https://gate.example" },
    { filePath: info.filePath, size: info.size, ...(info.sha256 ? { sha256: info.sha256 } : {}) },
  );
  const res = await transferServer.handle(
    new Request(`${pull.url}/archive`, {
      method: "GET",
      headers: { authorization: `Bearer ${pull.token}` },
    }),
  );
  expect(res.status).toBe(200);
  expect(Number(res.headers.get("content-length"))).toBe(totalSize);
  expect(res.headers.get("x-pol-sha256")).toBe(expectedSha);
  const streamed = new Uint8Array(await res.arrayBuffer());
  expect(streamed.byteLength).toBe(totalSize);
  expect(createHash("sha256").update(streamed).digest("hex")).toBe(expectedSha);
  pull.release();

  const wsRoot = join(root, "ws-export-test");
  const wsDir = join(wsRoot, "workspace");
  mkdirSync(join(wsDir, "inputs"), { recursive: true });
  writeFileSync(join(wsDir, "report.md"), "# Summary\n");
  writeFileSync(join(wsDir, "inputs", "small.txt"), "kept");
  const hugeInputPath = join(wsDir, "inputs", "huge-talk.mp4");
  writeFileSync(hugeInputPath, new Uint8Array(LARGE_INPUT_CHECKPOINT_SKIP_BYTES + 1024));
  const push = transferServer.issueWorkspacePush({ jobId: "job-1", asker: OWNER_A, owner: OWNER_A, gateUrl: "https://gate.example" });
  await executeWorkspacePush(wsDir, push, async (input, init) => transferServer.handle(new Request(String(input), init)));
  const exported = push.takeArchive();
  expect(exported).toBeDefined();
  expect(exported?.byteLength).toBeLessThan(1024 * 1024);
});
