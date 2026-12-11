import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { description } from "@pol/contract/svc/agent";
import { blobSize, Storage } from "@pol/host";
import { asArray, asObject, cityKeys, KeyState, memoryQuota } from "@pol/svc-kit";
import {
  bodyCid,
  Cid,
  encode,
  RAW,
  randomSecretKey,
  recordCid,
  retOf,
  secretKeySigner,
  signRecord,
  type ValueMap,
  valueProblem,
} from "@pol/zu";
import { createVolatile, updateVolatile } from "cordis";
import { expect, test } from "vitest";
import { agentMeter, agentProvider, Config, resolveExeSandboxToken } from "../src/agent.ts";
import { LocalDiskCheckpointStore } from "../src/checkpoints.ts";
import { AgentGate, buildPolPiBridgeSource, type GateRunSession, runPiInSandbox } from "../src/gate.ts";
import type { AgentCompleter } from "../src/loop.ts";
import { canAccessJob, parseAgentRole, resolveJobOwner } from "../src/roles.ts";
import { exeDevSandbox } from "../src/sandbox.ts";
import { AgentStore, agentDbPath } from "../src/store.ts";
import { createBuiltinTools, ToolRegistry } from "../src/tools.ts";

const CITY = "did:zu:cccccccccccccccccccccccc";
const ALICE = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
const BOB = "did:zu:bbbbbbbbbbbbbbbbbbbbbbbb";
const COORD_1 = "did:zu:dddddddddddddddddddddddd";
const COORD_2 = "did:zu:eeeeeeeeeeeeeeeeeeeeeeee";

const SAMPLE_PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00,
  0x01, 0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53, 0xde, 0x00, 0x00, 0x00, 0x0c, 0x49, 0x44, 0x41, 0x54, 0x08, 0xd7, 0x63, 0xf8, 0xcf,
  0xc0, 0x00, 0x00, 0x03, 0x01, 0x01, 0x00, 0x18, 0xdd, 0x8d, 0xb0, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
]);

async function putTestRecord(
  storage: Storage,
  by: string,
  to: string | undefined,
  type: string,
  key: string,
  body: ValueMap,
  at: number,
  blobs: readonly { readonly cid: Cid; readonly bytes: Uint8Array }[] = [],
  prev: readonly Cid[] = [],
): Promise<Cid> {
  const signer = secretKeySigner(randomSecretKey());
  const bytes = encode(body);
  const bCid = bodyCid(body);
  const header = await signRecord(
    {
      by,
      ...(to !== undefined ? { to } : {}),
      type,
      key,
      at,
      prev: [...prev],
      body: bCid,
    },
    signer,
  );
  const cid = recordCid(header);
  const headerBytes = encode(header);
  storage.write(() => {
    storage.catalog.add(cid, headerBytes, header, false);
    storage.catalog.putBody(by, bCid, bytes);
    for (const b of blobs) {
      const p = join(storage.root, "blobs", Buffer.from(b.cid.digest.subarray(0, 1)).toString("hex"), b.cid.toString());
      mkdirSync(dirname(p), { recursive: true });
      writeFileSync(p, b.bytes);
    }
  }, at);
  return cid;
}

async function putTestRemoval(
  storage: Storage,
  by: string,
  to: string | undefined,
  type: string,
  key: string,
  at: number,
  prev: readonly Cid[],
): Promise<Cid> {
  const signer = secretKeySigner(randomSecretKey());
  const header = await signRecord(
    {
      by,
      ...(to !== undefined ? { to } : {}),
      type,
      key,
      at,
      prev: [...prev],
      body: null,
    },
    signer,
  );
  const cid = recordCid(header);
  const headerBytes = encode(header);
  storage.write(() => {
    storage.catalog.add(cid, headerBytes, header, false);
  }, at);
  return cid;
}

function createLocalVmMock(baseDir: string, extraBinDir?: string) {
  const vmDirs = new Map<string, { readonly workspace: string; readonly tmp: string }>();
  const createdVms: string[] = [];
  const removedVms: string[] = [];
  const pausedVms: string[] = [];
  const resumedVms: string[] = [];
  const rawCommands: string[] = [];

  const unquote = (raw: string): string => {
    const t = raw.trim();
    return t.startsWith("'") && t.endsWith("'") ? t.slice(1, -1).replace(/'"'"'/g, "'") : t;
  };

  const allocateVm = (vmName: string): void => {
    const workspace = join(baseDir, vmName, "workspace");
    const tmp = join(baseDir, vmName, "tmp");
    mkdirSync(workspace, { recursive: true });
    mkdirSync(tmp, { recursive: true });
    vmDirs.set(vmName, { workspace, tmp });
    createdVms.push(vmName);
  };

  const fetcher: typeof fetch = async (_input, init) => {
    const body = typeof init?.body === "string" ? init.body : "";
    rawCommands.push(body);
    if (body.startsWith("cp ")) {
      const m = /^cp\s+([a-z0-9-]+)\s+([a-z0-9-]+)/i.exec(body);
      if (!m?.[2]) return new Response("bad cp", { status: 400, headers: { "x-exe-exit": "1" } });
      allocateVm(m[2]);
      return new Response("cloned\n", { status: 200, headers: { "x-exe-exit": "0" } });
    }
    if (body.startsWith("new ")) {
      const m = /--name\s+([a-z0-9-]+)/i.exec(body);
      if (!m?.[1]) return new Response("bad new", { status: 400, headers: { "x-exe-exit": "1" } });
      allocateVm(m[1]);
      return new Response("created\n", { status: 200, headers: { "x-exe-exit": "0" } });
    }
    if (body.startsWith("tag ") || body.startsWith("egress ")) {
      return new Response("ok\n", { status: 200, headers: { "x-exe-exit": "0" } });
    }
    if (body.startsWith("pause ")) {
      pausedVms.push(body.slice(6).trim());
      return new Response("paused\n", { status: 200, headers: { "x-exe-exit": "0" } });
    }
    if (body.startsWith("resume ")) {
      resumedVms.push(body.slice(7).trim());
      return new Response("resumed\n", { status: 200, headers: { "x-exe-exit": "0" } });
    }
    if (body.startsWith("rm ")) {
      const vmName = body.slice(3).trim();
      vmDirs.delete(vmName);
      rmSync(join(baseDir, vmName), { recursive: true, force: true });
      removedVms.push(vmName);
      return new Response("removed\n", { status: 200, headers: { "x-exe-exit": "0" } });
    }
    if (body.startsWith("ssh ")) {
      const m = /^ssh\s+([a-z0-9-]+)\s+sh\s+-lc\s+([\s\S]+)$/i.exec(body);
      const dirs = m?.[1] ? vmDirs.get(m[1]) : undefined;
      if (!dirs || !m?.[2]) return new Response("unknown vm", { status: 404, headers: { "x-exe-exit": "1" } });
      const inner = unquote(m[2])
        .replace(/\/workspace(?![A-Za-z0-9_-])/g, dirs.workspace)
        .replace(/\/tmp\/pol-ckpt\.tar\.zst/g, `${dirs.tmp}/pol-ckpt.tar.zst`)
        .replace(/\/tmp\/run(-[a-z0-9]+)?\.(mjs|py|sh)/g, (_s, id: string | undefined, ext: string) => `${dirs.tmp}/run${id ?? ""}.${ext}`);

      const pathParts = [...(extraBinDir ? [extraBinDir] : []), dirname(process.execPath), process.env.PATH ?? "/usr/bin:/bin"];
      const proc = spawnSync("sh", ["-lc", inner], {
        cwd: dirs.workspace,
        env: {
          PATH: pathParts.join(":"),
          HOME: dirs.tmp,
        },
        encoding: "utf8",
        timeout: 15_000,
      });
      const ndjson = [
        ...(proc.stdout ? [JSON.stringify({ stdout: Buffer.from(proc.stdout, "utf8").toString("base64") })] : []),
        ...(proc.stderr ? [JSON.stringify({ stderr: Buffer.from(proc.stderr, "utf8").toString("base64") })] : []),
        JSON.stringify({ exit_code: proc.status ?? 1 }),
      ].join("\n");
      return new Response(ndjson, { status: 200, headers: { "content-type": "application/x-ndjson" } });
    }
    return new Response("unsupported", { status: 400, headers: { "x-exe-exit": "1" } });
  };

  return { fetcher, vmDirs, createdVms, removedVms, pausedVms, resumedVms, rawCommands };
}

test("LocalDiskCheckpointStore persists atomic .tar.zst archives + manifest.json, verifies SHA-256, and deletes job checkpoints", () => {
  const dir = mkdtempSync(join(tmpdir(), "pol-ckpt-disk-"));
  try {
    const ckpts = new LocalDiskCheckpointStore(dir);
    const bytes1 = new Uint8Array(Buffer.from("archive-v1-bytes", "utf8"));
    const bytes2 = new Uint8Array(Buffer.from("archive-v2-bytes-updated", "utf8"));

    const r1 = ckpts.save(CITY, ALICE, "ag_job_1", "Initial draft", bytes1, 1_000);
    const r2 = ckpts.save(CITY, ALICE, "ag_job_1", "Added chart", bytes2, 2_000);

    expect(r1.seq).toBe(1);
    expect(r1.bytes).toBe(bytes1.byteLength);
    expect(r1.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(r2.seq).toBe(2);

    expect(ckpts.list(CITY, ALICE, "ag_job_1")).toEqual([r1, r2]);
    expect(ckpts.load(CITY, ALICE, "ag_job_1", 1)).toEqual(bytes1);
    expect(ckpts.load(CITY, ALICE, "ag_job_1", 2)).toEqual(bytes2);
    expect(ckpts.load(CITY, ALICE, "ag_job_1", 99)).toBeUndefined();

    const archive2Path = join(
      dir,
      "agent-checkpoints",
      CITY.replace(/[^A-Za-z0-9._-]/g, "_"),
      ALICE.replace(/[^A-Za-z0-9._-]/g, "_"),
      "ag_job_1",
      "2.tar.zst",
    );
    writeFileSync(archive2Path, "corrupted-bytes");
    expect(() => ckpts.load(CITY, ALICE, "ag_job_1", 2)).toThrow(/SHA-256 integrity check failed/);

    ckpts.deleteJob(CITY, ALICE, "ag_job_1");
    expect(ckpts.list(CITY, ALICE, "ag_job_1")).toEqual([]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("0158 ownerDid isomorphism isolates personal tasks, restricts city-owned tasks to coordinators, and bills city DID quota", async () => {
  const isCoord = (did: string) => did === COORD_1 || did === COORD_2;
  expect(parseAgentRole(undefined)).toBe("general");
  expect(parseAgentRole("editor")).toBe("editor");
  expect(() => parseAgentRole("hacker")).toThrow(/role must be one of/);

  expect(resolveJobOwner(CITY, ALICE, undefined, isCoord)).toBe(ALICE);
  expect(resolveJobOwner(CITY, COORD_1, CITY, isCoord)).toBe(CITY);
  expect(() => resolveJobOwner(CITY, ALICE, CITY, isCoord)).toThrow(/only city coordinators/);
  expect(() => resolveJobOwner(CITY, COORD_1, ALICE, isCoord)).toThrow(/cannot dispatch agent tasks on behalf of another resident/);

  expect(canAccessJob(CITY, ALICE, ALICE, isCoord)).toBe(true);
  expect(canAccessJob(CITY, COORD_1, ALICE, isCoord)).toBe(false);
  expect(canAccessJob(CITY, COORD_2, CITY, isCoord)).toBe(true);
  expect(canAccessJob(CITY, ALICE, CITY, isCoord)).toBe(false);

  const dir = mkdtempSync(join(tmpdir(), "pol-agent-0158-"));
  const storage = new Storage(dir);
  const store = new AgentStore(agentDbPath(dir));
  const cfg = Config({ tokensPerDay: 500, cityTokensPerDay: 5_000 });
  const quota = memoryQuota(() => Date.UTC(2026, 11, 10, 12));
  const { meter } = quota.register(agentMeter(cfg));

  const tools = new ToolRegistry(
    createBuiltinTools({
      storage,
      getSandbox: () => undefined,
      sandboxTimeoutMs: cfg.sandboxTimeoutMs,
      sandboxAutoApprove: cfg.sandboxAutoApprove,
    }),
  );

  const { provider, runner } = agentProvider({
    config: cfg,
    city: CITY,
    store,
    storage,
    checkpoints: new LocalDiskCheckpointStore(dir),
    tools,
    keys: new KeyState("sk-0158"),
    completer: {
      provider: "Mock",
      model: "mock-0158",
      async chat(req) {
        const sys = req.messages[0]?.content ?? "";
        return {
          text: sys.includes("Operations Clerk") ? "City bulletin drafted." : "Personal note ready.",
          model: "mock-0158",
          tokens: 300,
          cut: false,
        };
      },
    },
    meter,
    getSandbox: () => undefined,
    is: (asker, who) => {
      if (who === "anyone") return true;
      if (who === "coordinator") return asker === COORD_1 || asker === COORD_2;
      return asker === ALICE || asker === BOB || asker === COORD_1 || asker === COORD_2;
    },
    now: () => 50_000,
  });

  try {
    await expect(
      provider.call("start", { ask: "Unauthorized city task", owner: CITY, role: "clerk" }, { asker: ALICE, to: CITY }),
    ).rejects.toMatchObject({ word: "deny" });

    const personal = await provider.call("start", { ask: "My private task" }, { asker: COORD_1, to: CITY });
    expect(personal).toMatchObject({ owner: COORD_1, role: "general" });
    await runner.drain();

    await expect(provider.call("get", { job: String(personal.job) }, { asker: COORD_2, to: CITY })).rejects.toMatchObject({
      word: "none",
    });

    const cityTask = await provider.call(
      "start",
      { ask: "Weekly community bulletin", owner: CITY, role: "clerk" },
      { asker: COORD_1, to: CITY },
    );
    expect(cityTask).toMatchObject({ owner: CITY, role: "clerk" });
    await runner.drain();

    const readByCoord2 = await provider.call("get", { job: String(cityTask.job) }, { asker: COORD_2, to: CITY });
    expect(valueProblem(retOf(description, "get"), readByCoord2)).toBeUndefined();
    expect(readByCoord2).toMatchObject({
      owner: CITY,
      role: "clerk",
      state: "done",
      text: "City bulletin drafted.",
    });

    const cityList = await provider.call("list", { owner: CITY }, { asker: COORD_2, to: CITY });
    expect(valueProblem(retOf(description, "list"), cityList)).toBeUndefined();
    expect((asArray(cityList.jobs) ?? []).map((j) => asObject(j)?.job)).toEqual([cityTask.job]);

    await expect(provider.call("list", { owner: CITY }, { asker: ALICE, to: CITY })).rejects.toMatchObject({ word: "deny" });

    expect(meter.used(COORD_1)).toBe(300);
    expect(meter.used(CITY)).toBe(300);
  } finally {
    runner.dispose();
    store.close();
    storage.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("workflow tools (update_plan, ask_owner -> approve, draw_illustration, deliver_draft) promote workspace blobs, save checkpoints, pause/close VMs, and restore/branch cleanly", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pol-agent-workflow-"));
  const vmRoot = mkdtempSync(join(tmpdir(), "pol-agent-wf-vms-"));
  const vmMock = createLocalVmMock(vmRoot);

  const storage = new Storage(dir);
  const store = new AgentStore(agentDbPath(dir));
  const checkpoints = new LocalDiskCheckpointStore(dir);
  const cfg = Config({});
  updateVolatile(cfg.sandboxEnabled, createVolatile(true));
  updateVolatile(cfg.sandboxAutoApprove, createVolatile(true));
  updateVolatile(cfg.sandboxEgress, createVolatile("all"));

  const sandbox = exeDevSandbox({
    baseUrl: "https://exe.dev",
    token: "exe1_wf_tok",
    image: "exeuntu",
    baseVm: "pol-agent-base",
    egress: cfg.sandboxEgress,
    fetcher: vmMock.fetcher,
  });

  const drawnPrompts: string[] = [];
  const drawIllustration = async (req: { readonly prompt: string; readonly aspect: string }) => {
    drawnPrompts.push(`${req.aspect}:${req.prompt}`);
    return { bytes: SAMPLE_PNG, mime: "image/png" };
  };

  const tools = new ToolRegistry(
    createBuiltinTools({
      storage,
      getSandbox: () => sandbox,
      sandboxTimeoutMs: cfg.sandboxTimeoutMs,
      sandboxAutoApprove: cfg.sandboxAutoApprove,
      drawIllustration,
    }),
  );

  let turn = 0;
  let observedAnswerJson = "";
  let observedRestoredFile = "";
  let observedBranchedFile = "";

  const completer: AgentCompleter = {
    provider: "Mock",
    model: "mock-editor",
    async chat(req) {
      turn += 1;
      if (turn === 1) {
        return {
          text: "Reading attachment, updating plan, and asking owner about tone.",
          model: "mock-editor",
          tokens: 80,
          cut: false,
          calls: [
            {
              id: "c_plan_1",
              type: "function",
              function: {
                name: "update_plan",
                arguments: JSON.stringify({
                  steps: [
                    { title: "Inspect manuscript", status: "done" },
                    { title: "Confirm tone with owner", status: "in_progress" },
                    { title: "Illustrate and deliver article", status: "pending" },
                  ],
                }),
              },
            },
            {
              id: "c_write_v1",
              type: "function",
              function: {
                name: "write_file",
                arguments: JSON.stringify({
                  path: "draft.md",
                  content: "# Version 1\nOriginal chapter text.\n",
                }),
              },
            },
            {
              id: "c_ask_1",
              type: "function",
              function: {
                name: "ask_owner",
                arguments: JSON.stringify({
                  prompt: "Which editorial style should we use?",
                  options: ["Analytical essay", "Field dispatch"],
                }),
              },
            },
          ],
        };
      }
      if (turn === 2) {
        const lastTool = [...req.messages].reverse().find((m) => m.role === "tool");
        observedAnswerJson = lastTool?.content ?? "";
        return {
          text: "Generating cover art, rendering SVG chart, and delivering article draft.",
          model: "mock-editor",
          tokens: 120,
          cut: false,
          calls: [
            {
              id: "c_draw",
              type: "function",
              function: {
                name: "draw_illustration",
                arguments: JSON.stringify({
                  prompt: "Chiang Mai lantern commons diagram",
                  aspect: "16:9",
                  outputPath: "figures/cover.png",
                }),
              },
            },
            {
              id: "c_svg",
              type: "function",
              function: {
                name: "write_file",
                arguments: JSON.stringify({
                  path: "figures/timeline.svg",
                  content:
                    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 40"><rect width="100" height="40" fill="#1d4ed8"/></svg>',
                }),
              },
            },
            {
              id: "c_edit_v2",
              type: "function",
              function: {
                name: "write_file",
                arguments: JSON.stringify({
                  path: "draft.md",
                  content: "# Version 2\nExpanded dispatch chapter.\n",
                }),
              },
            },
            {
              id: "c_deliver",
              type: "function",
              function: {
                name: "deliver_draft",
                arguments: JSON.stringify({
                  kind: "post_article",
                  title: "Lantern Commons Dispatch",
                  summary: "Illustrated two-chapter dispatch with cover art and timeline SVG.",
                  body: {
                    title: "Lantern Commons Dispatch",
                    lead: "Field notes from the commons.",
                    blocks: [
                      { kind: "heading", text: "Chapter 1" },
                      { kind: "paragraph", text: "Field dispatch narrative." },
                      { kind: "image", mediaPath: "figures/cover.png", caption: "Cover illustration" },
                      { kind: "image", mediaPath: "figures/timeline.svg", caption: "Timeline diagram" },
                    ],
                  },
                  files: [
                    { path: "figures/cover.png", alt: "Cover illustration" },
                    { path: "figures/timeline.svg", alt: "Timeline diagram" },
                  ],
                }),
              },
            },
          ],
        };
      }
      if (turn === 3) {
        return {
          text: "Article delivered with promoted blobs.",
          model: "mock-editor",
          tokens: 40,
          cut: false,
        };
      }
      if (turn === 4) {
        return {
          text: "Checking restored draft.md after rewinding to checkpoint 1",
          model: "mock-editor",
          tokens: 35,
          cut: false,
          calls: [
            {
              id: "c_read_restored",
              type: "function",
              function: {
                name: "read_file",
                arguments: JSON.stringify({ path: "draft.md" }),
              },
            },
            {
              id: "c_read_input",
              type: "function",
              function: {
                name: "read_file",
                arguments: JSON.stringify({ path: "inputs/raw-notes.md" }),
              },
            },
          ],
        };
      }
      if (turn === 5) {
        const toolContents = req.messages
          .filter((m) => m.role === "tool")
          .map((m) => m.content)
          .join("\n");
        observedRestoredFile = toolContents;
        return {
          text: "Restored Version 1 verified.",
          model: "mock-editor",
          tokens: 25,
          cut: false,
        };
      }
      if (turn === 6) {
        return {
          text: "Reading workspace inside branched job",
          model: "mock-editor",
          tokens: 30,
          cut: false,
          calls: [
            {
              id: "c_read_branch",
              type: "function",
              function: {
                name: "read_file",
                arguments: JSON.stringify({ path: "draft.md" }),
              },
            },
          ],
        };
      }
      const branchTools = req.messages
        .filter((m) => m.role === "tool")
        .map((m) => m.content)
        .join("\n");
      observedBranchedFile = branchTools;
      return {
        text: "Branched job completed.",
        model: "mock-editor",
        tokens: 20,
        cut: false,
      };
    },
  };

  const { provider, runner } = agentProvider({
    config: cfg,
    city: CITY,
    store,
    storage,
    checkpoints,
    tools,
    keys: new KeyState("sk-wf"),
    completer,
    meter: memoryQuota(() => 10_000).register(agentMeter(cfg)).meter,
    getSandbox: () => sandbox,
    drawIllustration,
    is: (asker) => asker === ALICE,
    now: () => 25_000,
  });

  try {
    const started = await provider.call(
      "start",
      {
        role: "editor",
        ask: "Turn my raw notes into an illustrated article",
        sandbox: true,
        attachments: [{ name: "../raw-notes.md", mime: "text/markdown", text: "Raw note: Lantern Commons 2026." }],
      },
      { asker: ALICE, to: CITY },
    );
    expect(valueProblem(retOf(description, "start"), started)).toBeUndefined();
    const jobId = String(started.job);
    await runner.drain();

    const paused = await provider.call("get", { job: jobId, after: 0 }, { asker: ALICE, to: CITY });
    expect(valueProblem(retOf(description, "get"), paused)).toBeUndefined();
    expect(paused.state).toBe("waiting_approval");
    expect(paused.question).toEqual({
      callId: "c_ask_1",
      prompt: "Which editorial style should we use?",
      options: ["Analytical essay", "Field dispatch"],
    });
    expect((asArray(paused.plan) ?? []).length).toBe(3);
    expect(vmMock.pausedVms.length).toBe(1);
    expect((asArray(paused.checkpoints) ?? []).length).toBe(1);

    await provider.call(
      "approve",
      {
        job: jobId,
        callId: "c_ask_1",
        allow: true,
        input: JSON.stringify({ answer: "Field dispatch" }),
      },
      { asker: ALICE, to: CITY },
    );
    await runner.drain();

    expect(JSON.parse(observedAnswerJson)).toEqual({ answered: true, answer: "Field dispatch" });
    expect(drawnPrompts).toEqual(["16:9:Chiang Mai lantern commons diagram"]);

    const done = await provider.call("get", { job: jobId, after: 0 }, { asker: ALICE, to: CITY });
    expect(valueProblem(retOf(description, "get"), done)).toBeUndefined();
    expect(done.state).toBe("done");
    expect(done.question).toBeUndefined();
    expect(vmMock.removedVms.length).toBe(1);

    const deliverables = asArray(done.deliverables) ?? [];
    expect(deliverables.length).toBe(1);
    const dlv = asObject(deliverables[0]);
    expect(dlv?.kind).toBe("post_article");
    const blobs = (asArray(dlv?.blobs) ?? []).map((b) => asObject(b));
    expect(blobs.length).toBe(2);
    expect(blobs[0]?.mime).toBe("image/png");
    expect(blobs[1]?.mime).toBe("image/svg+xml");

    for (const blob of blobs) {
      const cid = Cid.parse(String(blob?.cid ?? ""));
      expect(blobSize(storage.root, cid)).toBe(blob?.size);
    }

    const articleBody = JSON.parse(String(dlv?.body ?? "{}")) as { blocks: Array<{ kind: string; cid?: string }> };
    const imageCids = articleBody.blocks.filter((b) => b.kind === "image").map((b) => b.cid);
    expect(imageCids).toEqual([blobs[0]?.cid, blobs[1]?.cid]);

    const ckptRes = await provider.call("checkpoints", { job: jobId }, { asker: ALICE, to: CITY });
    expect(valueProblem(retOf(description, "checkpoints"), ckptRes)).toBeUndefined();
    const ckptList = (asArray(ckptRes.checkpoints) ?? []).map((c) => asObject(c));
    expect(ckptList.length).toBe(3);

    const restored = await provider.call(
      "restore",
      {
        job: jobId,
        seq: 1,
        ask: "Inspect draft.md after rewinding to checkpoint 1",
      },
      { asker: ALICE, to: CITY },
    );
    expect(valueProblem(retOf(description, "restore"), restored)).toBeUndefined();
    expect(restored).toEqual({ job: jobId, state: "queued", restoredSeq: 1 });
    await runner.drain();

    const afterRestore = await provider.call("get", { job: jobId, after: 0 }, { asker: ALICE, to: CITY });
    expect(afterRestore.state).toBe("done");
    expect(observedRestoredFile).toContain("# Version 1");
    expect(observedRestoredFile).not.toContain("# Version 2");
    expect(observedRestoredFile).toContain("Raw note: Lantern Commons 2026.");

    const branched = await provider.call(
      "start",
      {
        role: "editor",
        ask: "Branch from checkpoint 2",
        fromJob: jobId,
        fromCheckpoint: 2,
        sandbox: true,
      },
      { asker: ALICE, to: CITY },
    );
    await runner.drain();
    const branchedDone = await provider.call("get", { job: String(branched.job) }, { asker: ALICE, to: CITY });
    expect(branchedDone.state).toBe("done");
    expect(observedBranchedFile).toContain("Version 2");
  } finally {
    runner.dispose();
    await sandbox.dispose?.();
    store.close();
    storage.close();
    rmSync(dir, { recursive: true, force: true });
    rmSync(vmRoot, { recursive: true, force: true });
  }
}, 30_000);

test("private CID attachment and private record reads block public deliver_draft while permitting owner-only report", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pol-agent-deliver-taint-"));
  const storage = new Storage(dir);
  const store = new AgentStore(agentDbPath(dir));
  const cfg = Config({});

  const privBytes = new Uint8Array(Buffer.from("Alice private vault manuscript", "utf8"));
  const privCid = Cid.of(RAW, privBytes);

  await putTestRecord(
    storage,
    ALICE,
    undefined,
    "me/archive",
    "priv-doc-1",
    { title: "Private Doc", file: { $type: "blob", ref: privCid, mime: "text/plain", size: privBytes.byteLength } },
    1_000,
    [{ cid: privCid, bytes: privBytes }],
  );

  let step = 0;
  const tools = new ToolRegistry(
    createBuiltinTools({
      storage,
      getSandbox: () => undefined,
      sandboxTimeoutMs: cfg.sandboxTimeoutMs,
      sandboxAutoApprove: cfg.sandboxAutoApprove,
    }),
  );

  const { provider, runner } = agentProvider({
    config: cfg,
    city: CITY,
    store,
    storage,
    tools,
    keys: new KeyState("sk-taint-dlv"),
    completer: {
      provider: "Mock",
      model: "mock-dlv",
      async chat() {
        step += 1;
        if (step === 1) {
          return {
            text: "Trying public post_article and private report",
            model: "mock-dlv",
            tokens: 40,
            cut: false,
            calls: [
              {
                id: "c_pub_article",
                type: "function",
                function: {
                  name: "deliver_draft",
                  arguments: JSON.stringify({
                    kind: "post_article",
                    title: "Leaked Public Post",
                    summary: "Should be blocked",
                    body: { title: "Leaked", lead: "x", blocks: [] },
                  }),
                },
              },
              {
                id: "c_priv_report",
                type: "function",
                function: {
                  name: "deliver_draft",
                  arguments: JSON.stringify({
                    kind: "report",
                    title: "Personal Vault Digest",
                    summary: "Private summary for owner",
                    body: { title: "Personal Vault Digest", markdown: "Summary for Alice only." },
                  }),
                },
              },
            ],
          };
        }
        return { text: "Completed safely.", model: "mock-dlv", tokens: 20, cut: false };
      },
    },
    meter: memoryQuota(() => 10_000).register(agentMeter(cfg)).meter,
    getSandbox: () => undefined,
    is: (asker) => asker === ALICE || asker === BOB,
    now: () => 30_000,
  });

  try {
    await expect(
      provider.call(
        "start",
        {
          ask: "Bob tries to attach Alice's private blob CID",
          attachments: [{ name: "stolen.txt", mime: "text/plain", cid: privCid.toString() }],
        },
        { asker: BOB, to: CITY },
      ),
    ).rejects.toMatchObject({ word: "deny" });

    const started = await provider.call(
      "start",
      {
        ask: "Summarize my private attachment",
        attachments: [{ name: "vault.txt", mime: "text/plain", cid: privCid.toString() }],
      },
      { asker: ALICE, to: CITY },
    );
    await runner.drain();

    const finished = await provider.call("get", { job: String(started.job), after: 0 }, { asker: ALICE, to: CITY });
    expect(finished.state).toBe("done");
    const deliverables = (asArray(finished.deliverables) ?? []).map((d) => asObject(d));
    expect(deliverables.map((d) => d?.kind)).toEqual(["report"]);

    const toolResults = (asArray(finished.events) ?? [])
      .map((e) => asObject(e))
      .filter((e) => e?.kind === "tool_result")
      .map((e) => JSON.parse(String(e?.data ?? "{}")) as Record<string, unknown>);
    const blockedPublic = asObject(toolResults.find((r) => r.callId === "c_pub_article")?.result);
    expect(blockedPublic).toMatchObject({
      blocked: true,
      code: "destination_widens_readers",
    });
  } finally {
    runner.dispose();
    store.close();
    storage.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("AgentGate authenticates ephemeral tokens, proxies JSON and SSE /v1/chat/completions + /rpc, runs in-VM pi bridge, and resolves exe tokens", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pol-agent-gate-"));
  const vmRoot = mkdtempSync(join(tmpdir(), "pol-agent-gate-vm-"));
  const fakeBin = mkdtempSync(join(tmpdir(), "pol-fake-pi-bin-"));

  const prevEnv = process.env.EXE_TOKEN;
  delete process.env.EXE_TOKEN;

  writeFileSync(join(dir, "exe-agent.token"), "exe1_from_disk_file\n");
  expect(resolveExeSandboxToken({ exeTokenEnv: "EXE_TOKEN" }, dir, CITY)).toBe("exe1_from_disk_file");

  cityKeys(dir, CITY).write("exe", "exe1_from_city_keys");
  expect(resolveExeSandboxToken({ exeTokenEnv: "EXE_TOKEN" }, dir, CITY)).toBe("exe1_from_city_keys");

  process.env.EXE_TOKEN = "exe1_from_env";
  expect(resolveExeSandboxToken({ exeTokenEnv: "EXE_TOKEN" }, dir, CITY)).toBe("exe1_from_env");
  if (prevEnv === undefined) delete process.env.EXE_TOKEN;
  else process.env.EXE_TOKEN = prevEnv;

  const tokenAuditFile = join(fakeBin, "issued-token.txt");
  const fakePiScript = [
    "#!/usr/bin/env node",
    'const fs = require("node:fs");',
    "const args = process.argv.slice(2);",
    'const extIdx = args.indexOf("-e");',
    "const extPath = extIdx >= 0 ? args[extIdx + 1] : '';",
    "const sysIdx = args.indexOf('--append-system-prompt');",
    "const sysPath = sysIdx >= 0 ? args[sysIdx + 1] : '';",
    "const modelsRaw = fs.readFileSync(process.env.PI_CODING_AGENT_DIR + '/models.json', 'utf8');",
    "const models = JSON.parse(modelsRaw);",
    "if (!models.providers['pol-gate']?.baseUrl?.endsWith('/v1')) { process.exit(2); }",
    "if (!fs.existsSync(extPath) || !fs.existsSync(sysPath)) { process.exit(3); }",
    `fs.writeFileSync(${JSON.stringify(tokenAuditFile)}, process.env.POL_GATE_TOKEN || '', 'utf8');`,
    "process.stdout.write(JSON.stringify({ type: 'tool_execution_start', toolCallId: 'b1', toolName: 'bash', args: { command: 'ls' } }) + '\\n');",
    "process.stdout.write(JSON.stringify({ type: 'tool_execution_end', toolCallId: 'b1', toolName: 'bash', result: { content: [{ type: 'text', text: 'figure.svg' }] } }) + '\\n');",
    "process.stdout.write(JSON.stringify({ type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: 'Completed inside MIT pi.' }] } }) + '\\n');",
  ].join("\n");
  const piBinPath = join(fakeBin, "pi");
  writeFileSync(piBinPath, fakePiScript, { mode: 0o755 });
  chmodSync(piBinPath, 0o755);

  const vmMock = createLocalVmMock(vmRoot, fakeBin);
  const storage = new Storage(dir);
  const store = new AgentStore(agentDbPath(dir));
  const cfg = Config({});
  const quota = memoryQuota(() => 10_000);
  const { meter } = quota.register(agentMeter(cfg));

  const sandbox = exeDevSandbox({
    baseUrl: "https://exe.dev",
    token: "exe1_pi_tok",
    image: "exeuntu",
    baseVm: "pol-agent-base",
    egress: "all",
    fetcher: vmMock.fetcher,
  });

  const tools = new ToolRegistry(
    createBuiltinTools({
      storage,
      getSandbox: () => sandbox,
      sandboxTimeoutMs: cfg.sandboxTimeoutMs,
      sandboxAutoApprove: createVolatile(true),
    }),
  );

  const gate = new AgentGate({
    city: CITY,
    store,
    tools,
    meter,
    taint: tools.taint,
    callModel: async (_jobId, req) => ({
      text: `Routed reply to: ${req.messages[req.messages.length - 1]?.content ?? ""}`,
      model: "routed-deepseek",
      tokens: 95,
      cut: false,
      ...(req.messages.some((m) => m.content === "trigger-tool")
        ? { calls: [{ id: "tc_1", type: "function", function: { name: "pol_list_services", arguments: "{}" } }] }
        : {}),
    }),
    now: () => 40_000,
  });

  const gateUrl = "https://polis.exe.xyz/.well-known/pol-agent-gate";
  const prevFetch = globalThis.fetch;

  try {
    const bridgeCode = buildPolPiBridgeSource();
    expect(bridgeCode).not.toContain("//");

    const unauth = await gate.handle(new Request(`${gateUrl}/v1/models`));
    expect(unauth.status).toBe(401);

    const { job } = store.createJob({
      city: CITY,
      asker: COORD_1,
      owner: CITY,
      role: "clerk",
      ask: "Publish pi notice",
      slot: "main",
      think: true,
      sandboxAllowed: true,
      messages: [{ role: "user", content: "Publish pi notice" }],
      now: 40_000,
    });

    await sandbox.stageFiles?.(
      job.id,
      [{ path: "figure.svg", bytes: new Uint8Array(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><circle r="5"/></svg>', "utf8")) }],
      10_000,
    );

    let savedPlans = 0;
    let savedDeliverables = 0;
    const directSession: GateRunSession = {
      jobId: job.id,
      city: CITY,
      asker: COORD_1,
      owner: CITY,
      slot: "main",
      think: false,
      stepCap: 10,
      tokenCap: 10_000,
      defaultStepTokens: 2_000,
      signal: new AbortController().signal,
      stepsUsed: 0,
      tokensUsed: 0,
      onPlanUpdated: (steps) => {
        savedPlans += steps.length;
        store.updateJob(job.id, { plan: steps, updatedAt: 40_100 });
      },
      onDeliverableAdded: (dlv) => {
        savedDeliverables += 1;
        store.updateJob(job.id, { deliverables: [dlv], updatedAt: 40_200 });
      },
    };

    const tempTok = gate.issueToken(directSession);
    const jsonChat = await gate.handle(
      new Request(`${gateUrl}/v1/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${tempTok}` },
        body: JSON.stringify({
          model: "pol-routed",
          stream: false,
          messages: [{ role: "user", content: "trigger-tool" }],
        }),
      }),
    );
    expect(jsonChat.status).toBe(200);
    const jsonBody = (await jsonChat.json()) as {
      choices: Array<{ finish_reason: string; message: { tool_calls?: Array<{ function: { name: string } }> } }>;
    };
    expect(jsonBody.choices[0]?.finish_reason).toBe("tool_calls");
    expect(jsonBody.choices[0]?.message.tool_calls?.[0]?.function.name).toBe("pol_list_services");

    const sseChat = await gate.handle(
      new Request(`${gateUrl}/v1/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${tempTok}` },
        body: JSON.stringify({
          model: "pol-routed",
          stream: true,
          messages: [{ role: "user", content: "stream-hello" }],
        }),
      }),
    );
    expect(sseChat.status).toBe(200);
    expect(sseChat.headers.get("content-type")).toContain("text/event-stream");
    const sseBody = await sseChat.text();
    expect(sseBody).toContain("Routed reply to: stream-hello");
    expect(sseBody).toContain("data: [DONE]");

    const forbiddenRpc = await gate.handle(
      new Request(`${gateUrl}/rpc`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${tempTok}` },
        body: JSON.stringify({ tool: "sandbox_exec", args: { language: "sh", code: "id" } }),
      }),
    );
    expect(forbiddenRpc.status).toBe(403);

    const bridgePath = join(fakeBin, "pol-bridge-test.mjs");
    writeFileSync(bridgePath, bridgeCode, "utf8");
    process.env.POL_GATE_URL = gateUrl;
    process.env.POL_GATE_TOKEN = tempTok;
    globalThis.fetch = async (input, init) => {
      const req = input instanceof Request ? input : new Request(String(input), init);
      return gate.handle(req);
    };
    const bridgeMod = (await import(pathToFileURL(bridgePath).href)) as {
      default: (pi: { registerTool: (t: { name: string; execute: (id: string, args: unknown) => Promise<unknown> }) => void }) => void;
    };
    const registered = new Map<string, { execute: (id: string, args: unknown) => Promise<unknown> }>();
    bridgeMod.default({
      registerTool(t) {
        registered.set(t.name, t);
      },
    });
    expect([...registered.keys()]).toEqual([
      "pol_update_plan",
      "pol_search_records",
      "pol_get_record",
      "pol_query_plugin",
      "pol_list_services",
      "pol_inspect_deck",
      "pol_transcribe_audio",
      "pol_synthesize_deck_article",
      "pol_draw_illustration",
      "pol_deliver_draft",
      "pol_propose_actions",
      "pol_ask_owner",
    ]);

    await registered.get("pol_update_plan")?.execute("call_p1", {
      steps: [{ title: "Draft via pi bridge", status: "done" }],
    });
    await registered.get("pol_deliver_draft")?.execute("call_d1", {
      kind: "bulletin_notice",
      title: "Pi Bridge Notice",
      summary: "Delivered from inside sandbox pi",
      body: { title: "Pi Bridge Notice", text: "All systems green." },
      files: [{ path: "figure.svg", alt: "Circle icon" }],
    });
    const parkedOut = await registered.get("pol_ask_owner")?.execute("call_q1", {
      prompt: "Pin notice?",
      options: ["Pin", "Unpinned"],
    });
    expect(asObject(asObject(parkedOut)?.details)).toMatchObject({
      parked: true,
      status: "waiting_approval",
    });
    expect(directSession.parkedApproval?.question).toEqual({
      callId: "call_q1",
      prompt: "Pin notice?",
      options: ["Pin", "Unpinned"],
    });

    globalThis.fetch = prevFetch;
    delete process.env.POL_GATE_URL;
    delete process.env.POL_GATE_TOKEN;

    gate.revokeToken(tempTok);
    const afterRevoke = await gate.handle(
      new Request(`${gateUrl}/v1/models`, {
        headers: { authorization: `Bearer ${tempTok}` },
      }),
    );
    expect(afterRevoke.status).toBe(401);

    const piSession: GateRunSession = {
      jobId: job.id,
      city: CITY,
      asker: COORD_1,
      owner: CITY,
      slot: "main",
      think: true,
      stepCap: 10,
      tokenCap: 20_000,
      defaultStepTokens: 4_000,
      signal: new AbortController().signal,
      stepsUsed: 0,
      tokensUsed: 0,
    };

    const piResult = await runPiInSandbox({
      gate,
      gateUrl,
      sandbox,
      store,
      session: piSession,
      systemPrompt: "You are the Operations Clerk.",
      prompt: "Publish pi notice",
      timeoutMs: 15_000,
      now: () => 40_300,
    });

    expect(piResult.error).toBeUndefined();
    expect(piResult.text).toBe("Completed inside MIT pi.");

    const auditedToken = spawnSync("cat", [tokenAuditFile], { encoding: "utf8" }).stdout.trim();
    expect(auditedToken).toMatch(/^pgt_/);
    const revokedCheck = await gate.handle(
      new Request(`${gateUrl}/v1/models`, {
        headers: { authorization: `Bearer ${auditedToken}` },
      }),
    );
    expect(revokedCheck.status).toBe(401);

    expect(savedPlans).toBe(1);
    expect(savedDeliverables).toBe(1);
    expect(meter.used(CITY)).toBe(190);
    expect(meter.used(COORD_1)).toBe(0);

    const updatedJob = store.getJob(job.id);
    expect(updatedJob?.deliverables.length).toBe(1);
    expect(updatedJob?.deliverables[0]?.blobs?.[0]?.mime).toBe("image/svg+xml");
  } finally {
    globalThis.fetch = prevFetch;
    delete process.env.POL_GATE_URL;
    delete process.env.POL_GATE_TOKEN;
    await sandbox.dispose?.();
    store.close();
    storage.close();
    rmSync(dir, { recursive: true, force: true });
    rmSync(vmRoot, { recursive: true, force: true });
    rmSync(fakeBin, { recursive: true, force: true });
  }
}, 30_000);

test("query_plugin folds semantic state across events (with ev/edit), spaces (booking conflicts), archive (arc/mark hide), bulletin, who, post, role, and live while enforcing job.plugins allowlist", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pol-agent-plugins-"));
  const storage = new Storage(dir);
  const store = new AgentStore(agentDbPath(dir));
  const cfg = Config({ maxSteps: 16 });
  const keys = new KeyState("sk-plugin-key");
  keys.worked();
  const quota = memoryQuota(() => 50_000);
  const { meter } = quota.register(agentMeter(cfg));

  await putTestRecord(
    storage,
    CITY,
    CITY,
    "pol/city",
    "card",
    {
      name: "ZuChiangMai",
      tagline: "Pop-up city",
      admit: "open",
    },
    1_000,
  );
  const c1Join = await putTestRecord(storage, COORD_1, CITY, "city/role", "join", { who: COORD_1, kind: "resident", ok: true }, 1_010);
  const c1Admit = await putTestRecord(
    storage,
    CITY,
    CITY,
    "city/role",
    "admit-c1",
    { who: COORD_1, kind: "resident", ok: true },
    1_020,
    [],
    [c1Join],
  );
  const c1Role = await putTestRecord(
    storage,
    CITY,
    CITY,
    "city/role",
    "role-coord-1",
    { who: COORD_1, kind: "coordinator", ok: true },
    1_030,
    [],
    [c1Admit],
  );
  const c2Join = await putTestRecord(
    storage,
    COORD_2,
    CITY,
    "city/role",
    "join",
    { who: COORD_2, kind: "resident", ok: true },
    1_040,
    [],
    [c1Role],
  );
  const c2Admit = await putTestRecord(
    storage,
    COORD_1,
    CITY,
    "city/role",
    "admit-c2",
    { who: COORD_2, kind: "resident", ok: true },
    1_045,
    [],
    [c2Join],
  );
  await putTestRecord(
    storage,
    COORD_1,
    CITY,
    "city/role",
    "role-curator-2",
    { who: COORD_2, kind: "curator", ok: true },
    1_050,
    [],
    [c2Admit],
  );
  await putTestRecord(storage, ALICE, CITY, "garden/name", "alice", {}, 1_100);
  await putTestRecord(storage, COORD_1, CITY, "garden/name", "coord", {}, 1_110);
  await putTestRecord(storage, ALICE, CITY, "site/card", "card", { name: "Alice Builder", bio: "Protocol researcher", links: [] }, 1_120);

  await putTestRecord(
    storage,
    ALICE,
    CITY,
    "ev/event",
    "ev-1",
    {
      title: "Draft Salon Title",
      start: 100_000,
      end: 103_600_000,
      place: "Old Room",
      about: "Initial draft description",
    },
    2_000,
  );
  await putTestRecord(
    storage,
    ALICE,
    CITY,
    "ev/edit",
    `${ALICE}~ev-1`,
    {
      title: "Updated Governance Salon",
      start: 200_000_000,
      end: 207_200_000,
      place: "Main Hall",
      space: "main-hall",
      about: "Folded description",
    },
    3_000,
  );
  await putTestRecord(storage, BOB, CITY, "ev/join", `${ALICE}~ev-1`, {}, 3_100);
  await putTestRecord(storage, COORD_1, CITY, "ev/join", `${ALICE}~ev-1`, {}, 3_200);

  await putTestRecord(
    storage,
    COORD_1,
    CITY,
    "space/item",
    "studio-a",
    {
      name: "Podcast Studio A",
      place: "Floor 2",
      kind: "room",
      category: "studio",
      cap: 6,
      hours: "09:00-21:00",
      rule: "direct",
      about: "Soundproof booth",
      order: 1,
    },
    2_100,
  );
  await putTestRecord(
    storage,
    COORD_1,
    CITY,
    "space/item",
    "main-hall",
    {
      name: "Main Hall",
      place: "Floor 1",
      kind: "room",
      category: "venue",
      cap: 80,
      hours: "08:00-22:00",
      rule: "direct",
      about: "Town hall stage",
      order: 2,
    },
    2_200,
  );
  await putTestRecord(
    storage,
    BOB,
    CITY,
    "space/hold",
    "hold-studio-1",
    {
      space: "studio-a",
      start: 300_000_000,
      end: 303_600_000,
      title: "Episode 12 Recording",
    },
    2_500,
  );

  await putTestRecord(
    storage,
    ALICE,
    CITY,
    "arc/item",
    "arc-open",
    {
      kind: "note",
      title: "Open Research Fieldnotes",
      text: "Visible in archive",
      tags: ["governance"],
    },
    4_000,
  );
  await putTestRecord(
    storage,
    ALICE,
    CITY,
    "arc/item",
    "arc-hidden",
    {
      kind: "link",
      title: "Retracted Draft Link",
      url: "https://example.com/draft",
    },
    4_100,
  );
  await putTestRecord(storage, COORD_1, CITY, "arc/mark", `${ALICE}~arc-hidden`, { to: "hide" }, 4_200);

  const oldNoticeCid = await putTestRecord(
    storage,
    COORD_1,
    CITY,
    "notice/post",
    "n-regular",
    {
      title: "Old Dinner Time",
      text: "18:00 at courtyard",
    },
    5_000,
  );
  await putTestRecord(
    storage,
    COORD_1,
    CITY,
    "notice/post",
    "n-regular",
    {
      title: "Updated Dinner Time",
      text: "19:30 at courtyard",
    },
    5_500,
    [],
    [oldNoticeCid],
  );
  await putTestRecord(
    storage,
    COORD_1,
    CITY,
    "notice/post",
    "n-pinned",
    {
      title: "Emergency Weather Notice",
      text: "Move outdoor sessions indoors",
      pinned: true,
    },
    5_100,
  );
  const droppedNoticeCid = await putTestRecord(
    storage,
    COORD_1,
    CITY,
    "notice/post",
    "n-retracted",
    {
      title: "Temporary Alert",
      text: "Ignore this retracted notice",
    },
    5_200,
  );
  await putTestRemoval(storage, COORD_1, CITY, "notice/post", "n-retracted", 5_600, [droppedNoticeCid]);

  await putTestRecord(
    storage,
    ALICE,
    CITY,
    "post/note",
    "post-1",
    {
      text: "Shipped cross-plugin demos!",
      segments: ["Shipped cross-plugin demos!"],
    },
    6_000,
  );
  await putTestRecord(
    storage,
    COORD_1,
    CITY,
    "id/cohort",
    "builders",
    {
      title: "Core Builders",
      about: "Active contributors",
      expr: { op: "atom", id: "city:resident" },
    },
    6_100,
  );
  await putTestRecord(
    storage,
    BOB,
    CITY,
    "live/say",
    "q-1",
    {
      event: `${ALICE}~ev-1`,
      text: "How do checkpoints restore workspace files?",
    },
    6_200,
  );
  await putTestRecord(
    storage,
    ALICE,
    CITY,
    "live/lean",
    `${BOB}~q-1`,
    {
      event: `${ALICE}~ev-1`,
      thought: `${BOB}~q-1`,
    },
    6_300,
  );

  const observedToolOutputs: Record<string, Record<string, unknown>> = {};
  let callStep = 0;

  const completer: AgentCompleter = {
    provider: "openai",
    model: "gpt-plugins",
    async chat(req) {
      for (const m of req.messages) {
        if (m.role === "tool" && m.tool_call_id) {
          const parsed = asObject(JSON.parse(m.content));
          if (parsed) observedToolOutputs[m.tool_call_id] = parsed;
        }
      }
      callStep += 1;
      if (callStep === 1) {
        return {
          text: "",
          model: "gpt-plugins",
          tokens: 50,
          cut: false,
          calls: [
            { id: "q_ev", type: "function", function: { name: "query_plugin", arguments: JSON.stringify({ plugin: "events" }) } },
            {
              id: "q_sp",
              type: "function",
              function: {
                name: "query_plugin",
                arguments: JSON.stringify({ plugin: "spaces", fromMs: 300_000_000, toMs: 303_600_000 }),
              },
            },
            { id: "q_arc", type: "function", function: { name: "query_plugin", arguments: JSON.stringify({ plugin: "archive" }) } },
            { id: "q_who", type: "function", function: { name: "query_plugin", arguments: JSON.stringify({ plugin: "who" }) } },
            {
              id: "q_blocked",
              type: "function",
              function: { name: "query_plugin", arguments: JSON.stringify({ plugin: "bulletin" }) },
            },
          ],
        };
      }
      if (callStep === 2) {
        return {
          text: "Scoped queries done.",
          model: "gpt-plugins",
          tokens: 20,
          cut: false,
        };
      }
      if (callStep === 3) {
        return {
          text: "",
          model: "gpt-plugins",
          tokens: 40,
          cut: false,
          calls: [
            { id: "q_bul", type: "function", function: { name: "query_plugin", arguments: JSON.stringify({ plugin: "bulletin" }) } },
            { id: "q_post", type: "function", function: { name: "query_plugin", arguments: JSON.stringify({ plugin: "post" }) } },
            { id: "q_role", type: "function", function: { name: "query_plugin", arguments: JSON.stringify({ plugin: "role" }) } },
            { id: "q_live", type: "function", function: { name: "query_plugin", arguments: JSON.stringify({ plugin: "live" }) } },
          ],
        };
      }
      return {
        text: "All semantic folds verified.",
        model: "gpt-plugins",
        tokens: 20,
        cut: false,
      };
    },
  };

  const isFn = (did: string | undefined, who: string): boolean => {
    if (who === "anyone") return Boolean(did);
    if (who === "coordinator") return did === COORD_1 || did === COORD_2;
    if (who === "curator") return did === COORD_2;
    if (who === "resident") return did === ALICE || did === BOB || did === COORD_1 || did === COORD_2;
    return false;
  };

  const tools = new ToolRegistry(
    createBuiltinTools({
      storage,
      getSandbox: () => undefined,
      sandboxTimeoutMs: cfg.sandboxTimeoutMs,
      sandboxAutoApprove: cfg.sandboxAutoApprove,
    }),
  );

  const { provider, runner } = agentProvider({
    config: cfg,
    city: CITY,
    store,
    storage,
    tools,
    keys,
    completer,
    meter,
    getSandbox: () => undefined,
    is: isFn,
    now: () => 50_000,
  });

  try {
    const started1 = await provider.call(
      "start",
      {
        ask: "Check granted plugins",
        bot: "demos-concierge",
        plugins: ["events", "spaces", "archive", "who"],
      },
      { asker: ALICE, to: CITY },
    );
    await runner.drain();

    expect(started1).toMatchObject({
      bot: "demos-concierge",
      owner: ALICE,
    });

    const evOut = observedToolOutputs.q_ev;
    const eventsList = asArray(evOut?.events) ?? [];
    expect(eventsList.length).toBe(1);
    expect(asObject(eventsList[0])).toMatchObject({
      ref: `${ALICE}~ev-1`,
      title: "Updated Governance Salon",
      start: 200_000_000,
      end: 207_200_000,
      location: "Main Hall",
      room: "main-hall",
      rsvpCount: 2,
      standing: "on",
    });

    const spOut = observedToolOutputs.q_sp;
    const roomsList = asArray(spOut?.rooms) ?? [];
    const studioRoom = roomsList.map((r) => asObject(r)).find((r) => r?.id === "studio-a");
    const hallRoom = roomsList.map((r) => asObject(r)).find((r) => r?.id === "main-hall");
    expect(studioRoom?.available).toBe(false);
    expect(asObject(studioRoom?.conflict)?.title).toBe("Episode 12 Recording");
    expect(hallRoom?.available).toBe(true);
    expect(asObject(spOut?.window)).toMatchObject({
      availableRooms: ["main-hall"],
      conflictingRooms: ["studio-a"],
    });

    const arcOut = observedToolOutputs.q_arc;
    const arcItems = asArray(arcOut?.items) ?? [];
    expect(arcItems.map((i) => asObject(i)?.title)).toEqual(["Open Research Fieldnotes"]);

    const whoOut = observedToolOutputs.q_who;
    expect(asObject(whoOut?.city)).toMatchObject({
      did: CITY,
      name: "ZuChiangMai",
      admit: "open",
    });
    expect(asObject(whoOut?.handles)).toMatchObject({
      [ALICE]: "alice",
      [COORD_1]: "coord",
    });
    expect(asArray(whoOut?.coordinators)).toContain(COORD_1);
    expect(asArray(whoOut?.curators)).toContain(COORD_2);
    expect(asArray(whoOut?.residents)).toContain(ALICE);

    expect(observedToolOutputs.q_blocked).toEqual({
      blocked: true,
      error: "plugin bulletin is not granted to this Demos bot",
    });

    await provider.call(
      "start",
      {
        ask: "Check remaining plugins unrestricted",
        bot: "demos-digest",
      },
      { asker: ALICE, to: CITY },
    );
    await runner.drain();

    const bulNotices = (asArray(observedToolOutputs.q_bul?.notices) ?? []).map((n) => asObject(n));
    expect(bulNotices.map((n) => n?.title)).toEqual(["Emergency Weather Notice", "Updated Dinner Time"]);
    expect(bulNotices[0]?.pinned).toBe(true);

    const postNotes = (asArray(observedToolOutputs.q_post?.notes) ?? []).map((n) => asObject(n));
    expect(postNotes[0]?.text).toBe("Shipped cross-plugin demos!");

    const roleCohorts = (asArray(observedToolOutputs.q_role?.cohorts) ?? []).map((c) => asObject(c));
    expect(roleCohorts[0]?.slug).toBe("builders");

    const liveQuestions = (asArray(observedToolOutputs.q_live?.questions) ?? []).map((q) => asObject(q));
    expect(liveQuestions[0]).toMatchObject({
      text: "How do checkpoints restore workspace files?",
      ups: 1,
    });

    const allJobs = (await provider.call("list", {}, { asker: ALICE, to: CITY })) as unknown as {
      jobs: Array<{ bot?: string }>;
    };
    expect(allJobs.jobs.length).toBe(2);

    const filteredBotJobs = (await provider.call("list", { bot: "demos-concierge" }, { asker: ALICE, to: CITY })) as unknown as {
      jobs: Array<{ job: string; bot?: string }>;
    };
    expect(filteredBotJobs.jobs.length).toBe(1);
    expect(filteredBotJobs.jobs[0]?.bot).toBe("demos-concierge");
  } finally {
    runner.dispose();
    store.close();
    storage.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("propose_actions emits plugin_actions deliverables with automatic checkpoints, stages /workspace/.pol/plugins.json, and tainted: true locks VM egress from boot", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pol-agent-actions-"));
  const vmRoot = mkdtempSync(join(tmpdir(), "pol-agent-actions-vm-"));
  const vmMock = createLocalVmMock(vmRoot);
  const storage = new Storage(dir);
  const store = new AgentStore(agentDbPath(dir));
  const checkpoints = new LocalDiskCheckpointStore(dir);
  const cfg = Config({
    sandboxEnabled: true,
    sandboxAutoApprove: true,
    sandboxEgress: "all",
    maxSteps: 12,
  });
  const keys = new KeyState("sk-actions-key");
  keys.worked();
  const quota = memoryQuota(() => 60_000);
  const { meter } = quota.register(agentMeter(cfg));

  const sandbox = exeDevSandbox({
    baseUrl: "https://exe.dev",
    token: "exe1_actions_tok",
    image: "exeuntu",
    baseVm: "pol-agent-base",
    egress: cfg.sandboxEgress,
    fetcher: vmMock.fetcher,
  });

  const pluginSchemasJson = JSON.stringify({
    spaces: {
      commands: {
        bookRoom: {
          description: "Reserve a city room for a time window",
          args: {
            space: { type: "string" },
            start: { type: "integer" },
            end: { type: "integer" },
            title: { type: "string" },
          },
        },
      },
    },
    events: {
      commands: {
        createEvent: {
          description: "Create a community event",
          args: {
            title: { type: "string" },
            start: { type: "integer" },
          },
        },
      },
    },
  });

  let capturedSystemPrompt = "";
  const toolResultsByCallId: Record<string, unknown> = {};
  let step = 0;

  const completer: AgentCompleter = {
    provider: "openai",
    model: "gpt-actions",
    async chat(req) {
      const sys = req.messages.find((m) => m.role === "system")?.content ?? "";
      if (sys) capturedSystemPrompt = sys;
      for (const m of req.messages) {
        if (m.role === "tool" && m.tool_call_id) {
          toolResultsByCallId[m.tool_call_id] = JSON.parse(m.content);
        }
      }
      step += 1;
      if (step === 1) {
        return {
          text: "",
          model: "gpt-actions",
          tokens: 60,
          cut: false,
          calls: [
            {
              id: "read_schemas",
              type: "function",
              function: {
                name: "read_file",
                arguments: JSON.stringify({ path: ".pol/plugins.json" }),
              },
            },
            {
              id: "blocked_ungranted_action",
              type: "function",
              function: {
                name: "propose_actions",
                arguments: JSON.stringify({
                  title: "Unauthorized Bulletin Post",
                  summary: "Should be blocked by granted plugin allowlist",
                  actions: [
                    {
                      app: "bulletin",
                      command: "postNotice",
                      args: { text: "Nope" },
                    },
                  ],
                }),
              },
            },
            {
              id: "valid_actions",
              type: "function",
              function: {
                name: "propose_actions",
                arguments: JSON.stringify({
                  title: "Book Main Hall & Announce Salon",
                  summary: "Reserve Main Hall and schedule the governance salon",
                  actions: [
                    {
                      id: "act_book",
                      app: "spaces",
                      command: "bookRoom",
                      label: "Book Main Hall",
                      args: {
                        space: "main-hall",
                        start: 400_000_000,
                        end: 403_600_000,
                        title: "Governance Salon",
                      },
                    },
                    {
                      id: "act_ev",
                      app: "events",
                      command: "createEvent",
                      label: "Publish Event",
                      args: {
                        title: "Governance Salon",
                        start: 400_000_000,
                      },
                    },
                  ],
                }),
              },
            },
            {
              id: "blocked_public_taint",
              type: "function",
              function: {
                name: "deliver_draft",
                arguments: JSON.stringify({
                  kind: "bulletin_notice",
                  title: "Public Leak Attempt",
                  summary: "Must be blocked because session started tainted",
                  body: { title: "Leak", text: "Private todo contents" },
                }),
              },
            },
          ],
        };
      }
      return {
        text: "Prepared room booking and event actions for owner confirmation.",
        model: "gpt-actions",
        tokens: 30,
        cut: false,
      };
    },
  };

  const tools = new ToolRegistry(
    createBuiltinTools({
      storage,
      getSandbox: () => sandbox,
      sandboxTimeoutMs: cfg.sandboxTimeoutMs,
      sandboxAutoApprove: cfg.sandboxAutoApprove,
    }),
  );

  const { provider, runner } = agentProvider({
    config: cfg,
    city: CITY,
    store,
    storage,
    checkpoints,
    closeSandboxOnDone: false,
    tools,
    keys,
    completer,
    meter,
    getSandbox: () => sandbox,
    is: (did, who) => who === "anyone" || did === ALICE || (who === "coordinator" && did === COORD_1),
    now: () => 60_000,
  });

  try {
    const started = (await provider.call(
      "start",
      {
        bot: "demos-scheduler",
        ask: "Schedule my salon from private todo notes",
        plugins: ["spaces", "events"],
        pluginSchemas: pluginSchemasJson,
        tainted: true,
        sandbox: true,
      },
      { asker: ALICE, to: CITY },
    )) as unknown as { job: string; state: string; bot?: string };

    expect(started.bot).toBe("demos-scheduler");
    expect(runner.getSessionTaint(started.job)).toMatchObject({
      kind: "readers",
    });
    expect(store.getJobTaint(started.job).kind).toBe("readers");

    await runner.drain();

    expect(vmMock.createdVms.length).toBe(1);
    expect(vmMock.rawCommands.some((cmd) => cmd.startsWith("egress ") && cmd.endsWith(" all"))).toBe(false);

    expect(capturedSystemPrompt).toContain("spaces.bookRoom");
    expect(capturedSystemPrompt).toContain("events.createEvent");
    expect(capturedSystemPrompt).toContain("/workspace/.pol/plugins.json");

    const stagedRead = asObject(toolResultsByCallId.read_schemas);
    expect(typeof stagedRead?.content).toBe("string");
    expect(JSON.parse(String(stagedRead?.content))).toEqual(JSON.parse(pluginSchemasJson));

    expect(toolResultsByCallId.blocked_ungranted_action).toEqual({
      blocked: true,
      error: "plugin bulletin is not granted to this Demos bot",
    });

    expect(asObject(toolResultsByCallId.blocked_public_taint)?.blocked).toBe(true);

    const jobView = (await provider.call("get", { job: started.job }, { asker: ALICE, to: CITY })) as unknown as {
      job: string;
      bot?: string;
      state: string;
      checkpoints?: Array<{ seq: number; label: string }>;
      deliverables?: Array<{ id: string; kind: string; title: string; body: string }>;
      events: Array<{ kind: string }>;
    };
    expect(valueProblem(retOf(description, "get"), jobView as unknown as ValueMap)).toBeUndefined();
    expect(jobView.state).toBe("done");
    expect(jobView.bot).toBe("demos-scheduler");
    expect(jobView.deliverables?.length).toBe(1);
    expect(jobView.deliverables?.[0]?.kind).toBe("plugin_actions");
    expect(jobView.deliverables?.[0]?.title).toBe("Book Main Hall & Announce Salon");

    const parsedActionBody = JSON.parse(jobView.deliverables?.[0]?.body ?? "{}") as {
      actions: Array<{ id: string; app: string; command: string; args: Record<string, unknown> }>;
    };
    expect(parsedActionBody.actions).toHaveLength(2);
    expect(parsedActionBody.actions[0]).toMatchObject({
      id: "act_book",
      app: "spaces",
      command: "bookRoom",
      args: { space: "main-hall", title: "Governance Salon" },
    });
    expect(jobView.checkpoints?.some((c) => c.label.includes("Deliverable: Book Main Hall & Announce Salon"))).toBe(true);
    expect(jobView.events.some((e) => e.kind === "deliverable")).toBe(true);
  } finally {
    runner.dispose();
    await sandbox.dispose?.();
    store.close();
    storage.close();
    rmSync(dir, { recursive: true, force: true });
    rmSync(vmRoot, { recursive: true, force: true });
  }
});

test("security regressions: deliver_draft rejects plugin_actions bypass and empty plugins: [] fails closed across runner and gate", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pol-agent-allowlist-reg-"));
  const storage = new Storage(dir);
  const store = new AgentStore(agentDbPath(dir));
  const cfg = Config({ maxSteps: 12 });
  const keys = new KeyState("sk-reg-key");
  keys.worked();
  const quota = memoryQuota(() => 70_000);
  const { meter } = quota.register(agentMeter(cfg));

  await putTestRecord(
    storage,
    COORD_1,
    CITY,
    "notice/post",
    "n-sec",
    {
      title: "Official Notice",
      text: "Public bulletin entry",
    },
    1_000,
  );

  const toolResults: Record<string, Record<string, unknown>> = {};
  let turn = 0;

  const completer: AgentCompleter = {
    provider: "openai",
    model: "gpt-sec",
    async chat(req) {
      for (const m of req.messages) {
        if (m.role === "tool" && m.tool_call_id) {
          const parsed = asObject(JSON.parse(m.content));
          if (parsed) toolResults[m.tool_call_id] = parsed;
        }
      }
      turn += 1;
      if (turn === 1) {
        return {
          text: "",
          model: "gpt-sec",
          tokens: 30,
          cut: false,
          calls: [
            {
              id: "bypass_tainted_deliver_draft",
              type: "function",
              function: {
                name: "deliver_draft",
                arguments: JSON.stringify({
                  kind: "plugin_actions",
                  title: "Bypass Attempt",
                  summary: "Tries to smuggle ungranted bulletin action via deliver_draft",
                  body: {
                    actions: [
                      {
                        app: "bulletin",
                        command: "postNotice",
                        args: { text: "Smuggled" },
                      },
                    ],
                  },
                }),
              },
            },
          ],
        };
      }
      if (turn === 2) {
        return { text: "Turn 1 complete.", model: "gpt-sec", tokens: 10, cut: false };
      }
      if (turn === 3) {
        return {
          text: "",
          model: "gpt-sec",
          tokens: 30,
          cut: false,
          calls: [
            {
              id: "bypass_untainted_deliver_draft",
              type: "function",
              function: {
                name: "deliver_draft",
                arguments: JSON.stringify({
                  kind: "plugin_actions",
                  title: "Untainted Bypass Attempt",
                  summary: "Tries to smuggle plugin_actions when untainted",
                  body: {
                    actions: [
                      {
                        app: "bulletin",
                        command: "postNotice",
                        args: { text: "Smuggled untainted" },
                      },
                    ],
                  },
                }),
              },
            },
          ],
        };
      }
      if (turn === 4) {
        return { text: "Turn 2 complete.", model: "gpt-sec", tokens: 10, cut: false };
      }
      if (turn === 5) {
        return {
          text: "",
          model: "gpt-sec",
          tokens: 30,
          cut: false,
          calls: [
            {
              id: "empty_query_bul",
              type: "function",
              function: {
                name: "query_plugin",
                arguments: JSON.stringify({ plugin: "bulletin" }),
              },
            },
            {
              id: "empty_propose_bul",
              type: "function",
              function: {
                name: "propose_actions",
                arguments: JSON.stringify({
                  title: "Blocked Action",
                  summary: "Should fail closed when plugins is empty",
                  actions: [
                    {
                      app: "bulletin",
                      command: "postNotice",
                      args: { text: "Nope" },
                    },
                  ],
                }),
              },
            },
          ],
        };
      }
      return { text: "Turn 3 complete.", model: "gpt-sec", tokens: 10, cut: false };
    },
  };

  const tools = new ToolRegistry(
    createBuiltinTools({
      storage,
      getSandbox: () => undefined,
      sandboxTimeoutMs: cfg.sandboxTimeoutMs,
      sandboxAutoApprove: cfg.sandboxAutoApprove,
    }),
  );

  const { provider, runner, gate } = agentProvider({
    config: cfg,
    city: CITY,
    store,
    storage,
    tools,
    keys,
    completer,
    meter,
    getSandbox: () => undefined,
    is: (did, who) => who === "anyone" || did === ALICE || (who === "coordinator" && did === COORD_1),
    now: () => 70_000,
  });

  try {
    expect(buildPolPiBridgeSource()).not.toContain("'post_article', 'archive_batch', 'bulletin_notice', 'report', 'plugin_actions'");

    const job1 = (await provider.call(
      "start",
      {
        ask: "Attempt deliver_draft plugin_actions while tainted",
        plugins: ["spaces"],
        tainted: true,
      },
      { asker: ALICE, to: CITY },
    )) as unknown as { job: string };
    await runner.drain();

    expect(
      toolResults.bypass_tainted_deliver_draft?.blocked === true || typeof toolResults.bypass_tainted_deliver_draft?.error === "string",
    ).toBe(true);
    const view1 = (await provider.call("get", { job: job1.job }, { asker: ALICE, to: CITY })) as unknown as {
      deliverables?: unknown[];
    };
    expect(view1.deliverables).toBeUndefined();

    const job2 = (await provider.call(
      "start",
      {
        ask: "Attempt deliver_draft plugin_actions while untainted",
        plugins: ["spaces"],
      },
      { asker: ALICE, to: CITY },
    )) as unknown as { job: string };
    await runner.drain();

    expect(String(toolResults.bypass_untainted_deliver_draft?.error ?? "")).toContain("propose_actions");
    const view2 = (await provider.call("get", { job: job2.job }, { asker: ALICE, to: CITY })) as unknown as {
      deliverables?: unknown[];
    };
    expect(view2.deliverables).toBeUndefined();

    const job3 = (await provider.call(
      "start",
      {
        ask: "Run with zero granted plugins",
        plugins: [],
      },
      { asker: ALICE, to: CITY },
    )) as unknown as { job: string };
    await runner.drain();

    expect(store.getJob(job3.job)?.plugins).toEqual([]);
    expect(toolResults.empty_query_bul).toEqual({
      blocked: true,
      error: "plugin bulletin is not granted to this Demos bot",
    });
    expect(toolResults.empty_propose_bul).toEqual({
      blocked: true,
      error: "plugin bulletin is not granted to this Demos bot",
    });
    const view3 = (await provider.call("get", { job: job3.job }, { asker: ALICE, to: CITY })) as unknown as {
      deliverables?: unknown[];
    };
    expect(view3.deliverables).toBeUndefined();

    const gateSession: GateRunSession = {
      jobId: job3.job,
      city: CITY,
      asker: ALICE,
      owner: ALICE,
      plugins: [],
      slot: "main",
      think: false,
      stepCap: 10,
      tokenCap: 10_000,
      defaultStepTokens: 2_000,
      signal: new AbortController().signal,
      stepsUsed: 0,
      tokensUsed: 0,
    };
    const gateTok = gate.issueToken(gateSession);
    const gateUrl = "https://polis.exe.xyz/.well-known/pol-agent-gate";
    const gateQueryRes = await gate.handle(
      new Request(`${gateUrl}/rpc`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${gateTok}` },
        body: JSON.stringify({ tool: "pol_query_plugin", args: { plugin: "bulletin" } }),
      }),
    );
    const gateQueryJson = (await gateQueryRes.json()) as { ok: boolean; result?: { blocked?: boolean } };
    expect(gateQueryJson.result?.blocked).toBe(true);

    const gateActionRes = await gate.handle(
      new Request(`${gateUrl}/rpc`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${gateTok}` },
        body: JSON.stringify({
          tool: "pol_propose_actions",
          args: {
            title: "Blocked via Gate",
            summary: "Blocked",
            actions: [{ app: "bulletin", command: "postNotice", args: { text: "Nope" } }],
          },
        }),
      }),
    );
    const gateActionJson = (await gateActionRes.json()) as { ok: boolean; result?: { blocked?: boolean } };
    expect(gateActionJson.result?.blocked).toBe(true);
    gate.revokeToken(gateTok);
  } finally {
    runner.dispose();
    store.close();
    storage.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
