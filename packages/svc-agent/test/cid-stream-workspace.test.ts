import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { madeBlobs, Storage } from "@pol/host";
import { KeyState, memoryQuota } from "@pol/svc-kit";
import { bodyCid, Cid, encode, RAW, randomSecretKey, recordCid, secretKeySigner, signRecord, type ValueMap } from "@pol/zu";
import { afterEach, expect, test } from "vitest";
import { agentMeter, agentProvider, Config } from "../src/agent.ts";
import { LocalDiskCheckpointStore } from "../src/checkpoints.ts";
import { exeDevSandbox } from "../src/sandbox.ts";
import { AgentStore, agentDbPath } from "../src/store.ts";
import { createPiVm } from "../src/testing.ts";
import { createBuiltinTools, ToolRegistry } from "../src/tools.ts";
import { executeWorkspacePush, WorkspaceTransferServer } from "../src/workspace-transfer.ts";

const CITY = "did:zu:cccccccccccccccccccccccc";
const ALICE = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
const BOB = "did:zu:bbbbbbbbbbbbbbbbbbbbbbbb";

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function seedRecordWithBlob(
  storage: Storage,
  by: string,
  type: string,
  key: string,
  body: ValueMap,
  blobBytes: Uint8Array,
): Promise<Cid> {
  const blobCid = Cid.of(RAW, blobBytes);
  const signer = secretKeySigner(randomSecretKey());
  const fullBody: ValueMap = {
    ...body,
    file: { $type: "blob", ref: blobCid, mime: "application/octet-stream", size: blobBytes.byteLength },
  };
  const encodedBody = encode(fullBody);
  const bCid = bodyCid(fullBody);
  const header = await signRecord({ by, to: CITY, type, key, at: 1_000, prev: [], body: bCid }, signer);
  const rCid = recordCid(header);
  const headerBytes = encode(header);
  storage.write(() => {
    storage.catalog.add(rCid, headerBytes, header, false);
    storage.catalog.putBody(by, bCid, encodedBody);
    const p = join(storage.root, "blobs", Buffer.from(blobCid.digest.subarray(0, 1)).toString("hex"), blobCid.toString());
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, blobBytes);
  }, 1_000);
  return blobCid;
}

test("large workspace materials are externalized by Zu RAW CID instead of stuffed into checkpoint tarballs and restore via single stream", async () => {
  const root = tempDir("pol-cid-ws-");
  const storage = new Storage(root);
  const store = await AgentStore.open(agentDbPath(root));
  cleanups.push(async () => {
    await store.close();
    storage.close();
  });

  const deckBytes = new Uint8Array(randomBytes(512_000));
  await seedRecordWithBlob(storage, CITY, "arc/file", "talk-deck", { title: "Circadian Talk" }, deckBytes);

  const generatedMedia = new Uint8Array(randomBytes(180_000));
  const blobs = madeBlobs(storage, "agent");
  const keptBlobs = new Set<string>();
  const keepBlob = (bytes: Uint8Array) => {
    const cid = blobs.put(bytes, 1).toString();
    keptBlobs.add(cid);
    return { cid, size: bytes.byteLength };
  };

  const vm = createPiVm(join(root, "vms"));
  const config = Config({});
  const { meter } = memoryQuota(() => 100_000).register(agentMeter(config));
  const checkpoints = new LocalDiskCheckpointStore(root);
  const sandbox = vm.sandbox();
  let turnCount = 0;

  const { runner, gate } = agentProvider({
    city: CITY,
    config,
    store,
    storage,
    meter,
    checkpoints,
    keepBlob,
    closeSandboxOnDone: true,
    tools: new ToolRegistry(
      createBuiltinTools({ store, storage, keepBlob, getSandbox: () => sandbox, sandboxTimeoutMs: config.sandboxTimeoutMs }),
    ),
    getSandbox: () => sandbox,
    getPublicGateUrl: vm.getPublicGateUrl,
    keys: new KeyState("mock"),
    completer: {
      provider: "Mock",
      model: "mock-model",
      async chat() {
        turnCount += 1;
        if (turnCount % 2 === 1)
          return {
            model: "mock-model",
            tokens: 10,
            cut: false,
            text: "",
            calls: [{ id: "list" + turnCount, type: "function", function: { name: "ls", arguments: "{}" } }],
          };
        const activeWs = [...vm.vmDirs.values()].at(-1)?.workspace;
        if (!activeWs) throw new Error("missing active VM workspace");
        if (turnCount === 2) {
          mkdirSync(join(activeWs, "work"), { recursive: true });
          writeFileSync(join(activeWs, "work", "deck.pptx"), deckBytes);
          writeFileSync(join(activeWs, "work", "render.png"), generatedMedia);
          writeFileSync(join(activeWs, "work", "notes.md"), "# Lecture Notes\nKey summary.\n");
          return { model: "mock-model", tokens: 10, cut: false, text: "Prepared materials." };
        }
        const restoredDeck = new Uint8Array(readFileSync(join(activeWs, "work", "deck.pptx")));
        const restoredPng = new Uint8Array(readFileSync(join(activeWs, "work", "render.png")));
        const restoredNotes = readFileSync(join(activeWs, "work", "notes.md"), "utf8");
        expect(Buffer.compare(restoredDeck, deckBytes)).toBe(0);
        expect(Buffer.compare(restoredPng, generatedMedia)).toBe(0);
        expect(restoredNotes).toContain("Lecture Notes");
        return { model: "mock-model", tokens: 10, cut: false, text: "Verified restored materials." };
      },
    },
    is: () => true,
  });
  cleanups.push(() => runner.dispose());
  vm.attach(gate);

  const started = runner.start(ALICE, { ask: "Prepare talk deck" });
  await runner.drain();
  expect(store.getJob(started.job)?.state).toBe("done");

  const ckptBytes = checkpoints.load(CITY, ALICE, started.job, 1);
  if (!ckptBytes) throw new Error("expected saved checkpoint");
  expect(ckptBytes.byteLength).toBeLessThan(32_768);
  expect(keptBlobs.has(Cid.of(RAW, deckBytes).toString())).toBe(false);
  expect(keptBlobs.has(Cid.of(RAW, generatedMedia).toString())).toBe(true);

  const expired = blobs.put(randomBytes(96), 1);
  const reopened = new LocalDiskCheckpointStore(root);
  blobs.sweep(2, () => reopened.retainedBlobs());
  expect(blobs.has(expired)).toBe(false);
  expect(blobs.has(Cid.of(RAW, generatedMedia))).toBe(true);

  const rawBeforeRestore = vm.rawCommands.length;
  runner.say(ALICE, started.job, "Can you see the recording and deck now?");
  await runner.drain();
  expect(store.getJob(started.job)?.state).toBe("done");

  const restoreCmds = vm.rawCommands.slice(rawBeforeRestore);
  expect(restoreCmds.filter((cmd) => cmd.includes("dd of="))).toHaveLength(0);
  expect(vm.shellCommands).toEqual([]);
});

test("real HTTP gate transfer rescues a legacy monolithic multi-MB checkpoint in a single stream without 45KB SSH dd chunks", async () => {
  const root = tempDir("pol-legacy-rescue-");
  const storage = new Storage(root);
  const store = await AgentStore.open(agentDbPath(root));
  cleanups.push(async () => {
    await store.close();
    storage.close();
  });

  const vm = createPiVm(join(root, "vms"), { piBinDir: dirname(process.execPath) });
  const config = Config({});
  const { meter } = memoryQuota(() => 100_000).register(agentMeter(config));
  const checkpoints = new LocalDiskCheckpointStore(root);
  const sandbox = vm.sandbox();

  let gateUrl = "http://127.0.0.1:0/pol-agent-gate";
  const { runner, gate } = agentProvider({
    city: CITY,
    config,
    store,
    storage,
    meter,
    checkpoints,
    tools: new ToolRegistry(createBuiltinTools({ store, storage, getSandbox: () => sandbox, sandboxTimeoutMs: config.sandboxTimeoutMs })),
    getSandbox: () => sandbox,
    getPublicGateUrl: () => gateUrl,
    keys: new KeyState("mock"),
    completer: {
      provider: "Mock",
      model: "mock-model",
      async chat() {
        return { model: "mock-model", tokens: 5, cut: false, text: "OK" };
      },
    },
    is: () => true,
  });
  cleanups.push(() => runner.dispose());

  const server = createServer(async (req, res) => {
    const origin = `http://${req.headers.host ?? "127.0.0.1"}`;
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) {
      if (typeof v === "string") headers.set(k, v);
      else if (Array.isArray(v)) headers.set(k, v.join(", "));
    }
    const webReq = new Request(`${origin}${req.url ?? "/"}`, {
      method: req.method ?? "GET",
      headers,
      ...(req.method !== "GET" && req.method !== "HEAD" ? { body: Buffer.concat(chunks) } : {}),
    });
    const webRes = await gate.handle(webReq);
    res.statusCode = webRes.status;
    webRes.headers.forEach((v, k) => {
      res.setHeader(k, v);
    });
    res.end(Buffer.from(await webRes.arrayBuffer()));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  cleanups.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;
  gateUrl = `http://127.0.0.1:${port}/pol-agent-gate`;

  const largePayload = new Uint8Array(randomBytes(1_200_000));
  await sandbox.stageFiles?.("seed-session", [{ path: "work/legacy-deck.pptx", bytes: largePayload }], 15_000);
  if (!sandbox.exportWorkspace || !sandbox.importWorkspace) {
    throw new Error("expected exportWorkspace and importWorkspace");
  }
  const legacyMonolithicArchive = await sandbox.exportWorkspace("seed-session", 15_000);
  expect(legacyMonolithicArchive.byteLength).toBeGreaterThan(1_000_000);

  const session = {
    jobId: "ag_legacy_rescue",
    city: CITY,
    asker: BOB,
    owner: BOB,
    slot: "main",
    think: false,
    stepCap: 10,
    tokenCap: 50_000,
    defaultStepTokens: 4_000,
    stepsUsed: 0,
    tokensUsed: 0,
    signal: new AbortController().signal,
  } satisfies {
    jobId: string;
    city: string;
    asker: string;
    owner: string;
    slot: "main";
    think: boolean;
    stepCap: number;
    tokenCap: number;
    defaultStepTokens: number;
    stepsUsed: number;
    tokensUsed: number;
    signal: AbortSignal;
  };
  const pullTicket = gate.issueWorkspacePull({
    jobId: session.jobId,
    asker: BOB,
    owner: BOB,
    archive: legacyMonolithicArchive,
    gateUrl,
  });
  const beforePull = vm.rawCommands.length;
  try {
    await sandbox.importWorkspace("rescued-session", legacyMonolithicArchive, 15_000, undefined, undefined, pullTicket);
  } finally {
    gate.revokeToken(pullTicket.token);
  }
  const pullCmds = vm.rawCommands.slice(beforePull);
  expect(pullCmds.filter((cmd) => cmd.includes("dd of="))).toHaveLength(0);
  expect(pullCmds.filter((cmd) => cmd.startsWith("ssh "))).toHaveLength(2);

  const rescuedDir = [...vm.vmDirs.values()].at(-1)?.workspace;
  if (!rescuedDir) throw new Error("missing rescued workspace");
  expect(Buffer.compare(readFileSync(join(rescuedDir, "work", "legacy-deck.pptx")), largePayload)).toBe(0);
});

test("offline restores enforce the same private CID authorization and integrity checks as remote pulls", async () => {
  const root = tempDir("pol-cid-private-");
  const storage = new Storage(root);
  cleanups.push(() => storage.close());
  const bytes = randomBytes(80_000);
  const cid = await seedRecordWithBlob(storage, BOB, "me/note", "file", {}, bytes);
  const dir = join(root, "workspace");
  mkdirSync(dir);
  writeFileSync(join(dir, "file.bin"), bytes);
  const server = new WorkspaceTransferServer({ storage });
  const owner = { jobId: "job", owner: BOB, asker: BOB, gateUrl: "https://gate.test" };
  const push = server.issueWorkspacePush(owner);
  await executeWorkspacePush(dir, push, async (input, init) => server.handle(new Request(input, init)));
  const archive = push.takeArchive();
  if (!archive) throw new Error("Expected an archive");
  const ticket = server.issueWorkspacePull({ ...owner, archive });
  expect((await ticket.forDisk()).byteLength).toBeGreaterThan(bytes.length);
  for (const scope of [{ asker: ALICE }, { owner: ALICE, asker: ALICE }, { publicOnly: true }]) {
    await expect(server.issueWorkspacePull({ ...owner, ...scope, archive }).forDisk()).rejects.toThrow(/private record/);
  }
  writeFileSync(
    join(storage.root, "blobs", Buffer.from(cid.digest.subarray(0, 1)).toString("hex"), cid.toString()),
    randomBytes(bytes.length),
  );
  await expect(ticket.forDisk()).rejects.toThrow(/blob not found/);
});

test("workspace CID check rejects cross-user private blob SHA-256 probing without plaintext possession", async () => {
  const root = tempDir("pol-cid-sec-");
  const storage = new Storage(root);
  const store = await AgentStore.open(agentDbPath(root));
  cleanups.push(async () => {
    await store.close();
    storage.close();
  });

  const bobSecretBytes = new Uint8Array(randomBytes(80_000));
  const bobCid = await seedRecordWithBlob(storage, BOB, "me/note", "secret-1", { title: "Bob Private" }, bobSecretBytes);
  const bobSha = Buffer.from(bobCid.digest).toString("hex");

  const config = Config({});
  const { meter } = memoryQuota(() => 100_000).register(agentMeter(config));
  const { runner, gate } = agentProvider({
    city: CITY,
    config,
    store,
    storage,
    meter,
    tools: new ToolRegistry(createBuiltinTools({ store, storage, getSandbox: () => undefined, sandboxTimeoutMs: config.sandboxTimeoutMs })),
    getSandbox: () => undefined,
    getPublicGateUrl: () => "https://polis.exe.xyz/.well-known/pol-agent-gate",
    keys: new KeyState("mock"),
    completer: {
      provider: "Mock",
      model: "mock",
      async chat() {
        return { model: "mock", tokens: 1, cut: false, text: "ok" };
      },
    },
    is: () => false,
  });
  cleanups.push(() => runner.dispose());

  const alicePush = gate.issueWorkspacePush({
    jobId: "ag_alice_probe",
    asker: ALICE,
    owner: ALICE,
    gateUrl: "https://polis.exe.xyz/.well-known/pol-agent-gate",
  });
  try {
    const checkRes = await gate.handle(
      new Request(`${alicePush.url}/check`, {
        method: "POST",
        headers: { authorization: `Bearer ${alicePush.token}`, "content-type": "application/json" },
        body: JSON.stringify({ files: [{ path: "work/guessed.bin", sha256: bobSha, size: bobSecretBytes.byteLength, mode: 0o600 }] }),
      }),
    );
    expect(checkRes.status).toBe(200);
    const json: unknown = await checkRes.json();
    expect(json).toEqual({ ok: true, files: [{ path: "work/guessed.bin", cid: bobCid.toString(), needUpload: true }] });
  } finally {
    gate.revokeToken(alicePush.token);
  }
});

test("exeDevSandbox pauses idle VMs to free pool compute before reaping them at full idle TTL", async () => {
  const created: string[] = [];
  const paused: string[] = [];
  const resumed: string[] = [];
  const removed: string[] = [];

  const fetcher: typeof fetch = async (_input, init) => {
    const body = typeof init?.body === "string" ? init.body : "";
    if (body.startsWith("new ")) {
      const vm = /--name\s+([a-z0-9-]+)/i.exec(body)?.[1] ?? "unknown";
      created.push(vm);
      return new Response("created", { status: 200, headers: { "x-exe-exit": "0" } });
    }
    if (body.startsWith("pause ")) {
      paused.push(body.slice(6).trim());
      return new Response("paused", { status: 200, headers: { "x-exe-exit": "0" } });
    }
    if (body.startsWith("resume ")) {
      resumed.push(body.slice(7).trim());
      return new Response("resumed", { status: 200, headers: { "x-exe-exit": "0" } });
    }
    if (body.startsWith("rm ")) {
      removed.push(body.slice(3).trim());
      return new Response("removed", { status: 200, headers: { "x-exe-exit": "0" } });
    }
    return new Response("ok\n", { status: 200, headers: { "x-exe-exit": "0" } });
  };

  const sandbox = exeDevSandbox({
    baseUrl: "https://exe.dev",
    token: "exe1_pause_test",
    image: "exeuntu",
    egress: "integrations",
    sessionPauseTtlMs: 35,
    sessionIdleTtlMs: 150,
    fetcher,
  });
  cleanups.push(() => sandbox.dispose?.());

  await sandbox.exec({ language: "sh", code: "echo turn-1", timeoutMs: 5_000, sessionId: "job-pause" });
  expect(created).toHaveLength(1);
  expect(paused).toEqual([]);

  await new Promise((r) => setTimeout(r, 75));
  expect(paused).toEqual([created[0]]);
  expect(removed).toEqual([]);

  await sandbox.exec({ language: "sh", code: "echo turn-2", timeoutMs: 5_000, sessionId: "job-pause" });
  expect(created).toHaveLength(1);
  expect(resumed).toEqual([created[0]]);
  expect(removed).toEqual([]);

  await new Promise((r) => setTimeout(r, 200));
  expect(removed).toEqual([created[0]]);
});

test("job reading private me/note keeps VM egress open and exports/restores its workspace checkpoint cleanly across VM rotation", async () => {
  const root = tempDir("pol-priv-note-ws-");
  const storage = new Storage(root);
  const store = await AgentStore.open(agentDbPath(root));
  cleanups.push(async () => {
    await store.close();
    storage.close();
  });

  const signer = secretKeySigner(randomSecretKey());
  const noteBody: ValueMap = { text: "Private attendee reflection" };
  const noteBytes = encode(noteBody);
  const noteBodyCid = bodyCid(noteBody);
  const noteHeader = await signRecord({ by: ALICE, type: "me/note", key: "priv-1", at: 1_000, prev: [], body: noteBodyCid }, signer);
  storage.write(() => {
    storage.catalog.add(recordCid(noteHeader), encode(noteHeader), noteHeader, false);
    storage.catalog.putBody(ALICE, noteBodyCid, noteBytes);
  }, 1_000);

  const vm = createPiVm(join(root, "vms"));
  const config = Config({});
  const { meter } = memoryQuota(() => 100_000).register(agentMeter(config));
  const checkpoints = new LocalDiskCheckpointStore(root);
  const sandbox = vm.sandbox();
  let step = 0;
  let restoredContent = "";

  const { runner, gate } = agentProvider({
    city: CITY,
    config,
    store,
    storage,
    meter,
    checkpoints,
    closeSandboxOnDone: true,
    tools: new ToolRegistry(
      createBuiltinTools({
        store,
        storage,
        getSandbox: () => sandbox,
        sandboxTimeoutMs: config.sandboxTimeoutMs,
      }),
    ),
    getSandbox: () => sandbox,
    getPublicGateUrl: vm.getPublicGateUrl,
    keys: new KeyState("mock"),
    completer: {
      provider: "Mock",
      model: "mock-model",
      async chat() {
        step += 1;
        if (step === 1 || step === 4)
          return {
            model: "mock-model",
            tokens: 10,
            cut: false,
            text: "",
            calls: [{ id: "list" + step, type: "function", function: { name: "ls", arguments: "{}" } }],
          };
        const activeWs = [...vm.vmDirs.values()].at(-1)?.workspace;
        if (!activeWs) throw new Error("missing active VM workspace");
        if (step === 2) {
          return {
            model: "mock-model",
            tokens: 10,
            cut: false,
            text: "Reading private note.",
            calls: [
              {
                id: "c_priv",
                type: "function",
                function: {
                  name: "get_record",
                  arguments: JSON.stringify({ by: ALICE, type: "me/note", key: "priv-1" }),
                },
              },
            ],
          };
        }
        if (step === 3) {
          mkdirSync(join(activeWs, "work"), { recursive: true });
          writeFileSync(join(activeWs, "work", "private-summary.md"), "# Private Summary\nRestricted readers only.\n");
          return { model: "mock-model", tokens: 10, cut: false, text: "Saved private summary." };
        }
        restoredContent = readFileSync(join(activeWs, "work", "private-summary.md"), "utf8");
        return { model: "mock-model", tokens: 10, cut: false, text: "Restored private summary." };
      },
    },
    is: (asker) => asker === ALICE,
  });
  cleanups.push(() => runner.dispose());

  const transferUrls: string[] = [];
  vm.attach({
    async handle(req: Request): Promise<Response> {
      const pathname = new URL(req.url).pathname;
      if (pathname.includes("/transfer/")) {
        transferUrls.push(pathname);
      }
      return gate.handle(req);
    },
  });

  const started = runner.start(ALICE, { ask: "Summarize my private note into a file" });
  await runner.drain();
  expect(store.getJob(started.job)?.state).toBe("done");
  expect(transferUrls.length).toBeGreaterThan(0);
  expect(store.getCheckpointState(started.job, 1)?.workspaceArchive).toBe(true);

  const vmsAfterFirstTurn = vm.createdVms.length;
  runner.say(ALICE, started.job, "Read back the private summary file");
  await runner.drain();
  expect(store.getJob(started.job)?.state).toBe("done");
  expect(vm.createdVms.length).toBeGreaterThan(vmsAfterFirstTurn);
  expect(restoredContent).toBe("# Private Summary\nRestricted readers only.\n");
});
