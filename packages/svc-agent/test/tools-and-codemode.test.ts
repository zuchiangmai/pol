import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Services, Storage } from "@pol/host";
import { asArray, asObject, KeyState, memoryQuota, provider, ward } from "@pol/svc-kit";
import { bodyCid, encode, randomSecretKey, recordCid, secretKeySigner, service, signRecord, type ValueMap } from "@pol/zu";
import { createVolatile, updateVolatile } from "cordis";
import { expect, test } from "vitest";
import { agentMeter, agentProvider, Config, summarizeCityServices } from "../src/agent.ts";
import { CodemodeScratchpad } from "../src/codemode.ts";
import type { AgentChatAnswer, AgentChatRequest, AgentCompleter } from "../src/loop.ts";
import { exeDevSandbox, type SandboxBackend } from "../src/sandbox.ts";
import { AgentStore, agentDbPath } from "../src/store.ts";
import { createBuiltinTools, resolveWorkspacePath, ToolRegistry } from "../src/tools.ts";

const CITY = "did:zu:cccccccccccccccccccccccc";
const ALICE = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
const BOB = "did:zu:bbbbbbbbbbbbbbbbbbbbbbbb";

async function putRecord(
  storage: Storage,
  by: string,
  to: string | undefined,
  type: string,
  key: string,
  body: ValueMap,
  at: number,
): Promise<void> {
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
      prev: [],
      body: bCid,
    },
    signer,
  );
  const cid = recordCid(header);
  const headerBytes = encode(header);
  storage.write(() => {
    storage.catalog.add(cid, headerBytes, header, false);
    storage.catalog.putBody(by, bCid, bytes);
  }, at);
}

function unquoteSingle(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith("'") && trimmed.endsWith("'")) {
    return trimmed.slice(1, -1).replace(/'"'"'/g, "'");
  }
  return trimmed;
}

function createDiskBackedExeMock(baseDir: string) {
  const vmDirs = new Map<string, { readonly workspace: string; readonly tmp: string }>();
  const createdVms: string[] = [];
  const removedVms: string[] = [];
  const sshCalls: Array<{ readonly vmName: string; readonly command: string }> = [];

  const fetcher: typeof fetch = async (_input, init) => {
    const body = typeof init?.body === "string" ? init.body : "";
    if (body.startsWith("new ")) {
      const m = /--name\s+([a-z0-9-]+)/i.exec(body);
      const vmName = m?.[1];
      if (!vmName) return new Response("missing --name", { status: 400, headers: { "x-exe-exit": "1" } });
      const vmRoot = join(baseDir, vmName);
      const workspace = join(vmRoot, "workspace");
      const tmp = join(vmRoot, "tmp");
      mkdirSync(workspace, { recursive: true });
      mkdirSync(tmp, { recursive: true });
      vmDirs.set(vmName, { workspace, tmp });
      createdVms.push(vmName);
      return new Response("created\n", { status: 200, headers: { "x-exe-exit": "0" } });
    }

    if (body.startsWith("rm ")) {
      const vmName = body.slice(3).trim();
      const dirs = vmDirs.get(vmName);
      if (dirs) {
        vmDirs.delete(vmName);
        rmSync(join(baseDir, vmName), { recursive: true, force: true });
      }
      removedVms.push(vmName);
      return new Response("removed\n", { status: 200, headers: { "x-exe-exit": "0" } });
    }

    if (body.startsWith("tag ") || body.startsWith("egress ") || body.startsWith("pause ") || body.startsWith("resume ")) {
      return new Response("ok\n", { status: 200, headers: { "x-exe-exit": "0" } });
    }

    if (body.startsWith("cp ")) {
      const m = /^cp\s+([a-z0-9-]+)\s+([a-z0-9-]+)/i.exec(body);
      const vmName = m?.[2];
      if (!vmName) return new Response("bad cp", { status: 400, headers: { "x-exe-exit": "1" } });
      const vmRoot = join(baseDir, vmName);
      const workspace = join(vmRoot, "workspace");
      const tmp = join(vmRoot, "tmp");
      mkdirSync(workspace, { recursive: true });
      mkdirSync(tmp, { recursive: true });
      vmDirs.set(vmName, { workspace, tmp });
      createdVms.push(vmName);
      return new Response("cloned\n", { status: 200, headers: { "x-exe-exit": "0" } });
    }

    if (body.startsWith("ssh ")) {
      const sshMatch = /^ssh\s+([a-z0-9-]+)\s+([\s\S]+)$/i.exec(body);
      const vmName = sshMatch?.[1] ?? "";
      const dirs = vmDirs.get(vmName);
      if (!dirs || !sshMatch?.[2]) {
        return new Response("unknown vm\n", { status: 404, headers: { "x-exe-exit": "1" } });
      }
      const rawInner = unquoteSingle(sshMatch[2]);
      sshCalls.push({ vmName, command: rawInner });

      const mapped = rawInner
        .replace(/\/workspace(?![A-Za-z0-9_-])/g, dirs.workspace)
        .replace(/\/tmp\/pol-ckpt\.tar\.zst/g, `${dirs.tmp}/pol-ckpt.tar.zst`)
        .replace(/\/tmp\/run(-[a-z0-9]+)?\.(mjs|py|sh)/g, (_m, id: string | undefined, ext: string) => `${dirs.tmp}/run${id ?? ""}.${ext}`);

      const proc = spawnSync("sh", ["-lc", mapped], {
        cwd: dirs.workspace,
        env: {
          PATH: `${dirname(process.execPath)}:${process.env.PATH ?? "/usr/bin:/bin"}`,
          HOME: dirs.tmp,
        },
        encoding: "utf8",
        timeout: 10_000,
      });

      const ndjson = [
        ...(proc.stdout ? [JSON.stringify({ stdout: Buffer.from(proc.stdout, "utf8").toString("base64") })] : []),
        ...(proc.stderr ? [JSON.stringify({ stderr: Buffer.from(proc.stderr, "utf8").toString("base64") })] : []),
        JSON.stringify({ exit_code: proc.status ?? 1 }),
      ].join("\n");

      return new Response(ndjson, {
        status: 200,
        headers: { "content-type": "application/x-ndjson" },
      });
    }

    return new Response("unsupported command", { status: 400, headers: { "x-exe-exit": "1" } });
  };

  return { fetcher, vmDirs, createdVms, removedVms, sshCalls };
}

function makeFullHarness(
  dir: string,
  script: (req: AgentChatRequest) => Promise<AgentChatAnswer> | AgentChatAnswer,
  opts?: {
    readonly sandbox?: SandboxBackend;
    readonly services?: Services;
  },
) {
  const storage = new Storage(dir);
  const store = new AgentStore(agentDbPath(dir));
  const cfg = Config({});
  const quota = memoryQuota(() => 10_000);
  const { meter } = quota.register(agentMeter(cfg));
  const keys = new KeyState("sk-test");
  const completer: AgentCompleter = {
    provider: "Mock",
    model: "mock-model",
    chat: async (req) => script(req),
  };
  const scratchpad = new CodemodeScratchpad();
  const sandbox = opts?.sandbox;
  const tools = new ToolRegistry(
    createBuiltinTools({
      storage,
      getSandbox: () => sandbox,
      sandboxTimeoutMs: cfg.sandboxTimeoutMs,
      sandboxAutoApprove: cfg.sandboxAutoApprove,
      listServices: (asker) => summarizeCityServices(opts?.services, CITY, asker),
      scratchpad,
    }),
  );
  const { provider: svcProvider, runner } = agentProvider({
    config: cfg,
    city: CITY,
    store,
    tools,
    keys,
    completer,
    meter,
    getSandbox: () => sandbox,
    onJobClosed: (jobId) => scratchpad.deleteJob(jobId),
    is: (asker, who) => who === "anyone" || asker === ALICE || asker === BOB,
    now: () => 10_000,
  });
  return {
    storage,
    store,
    cfg,
    tools,
    scratchpad,
    provider: svcProvider,
    runner,
    cleanup: async () => {
      runner.dispose();
      await sandbox?.dispose?.();
      store.close();
      storage.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

test("24 builtin tools register cleanly, enforce /workspace path boundaries, and hide 7 workspace tools when sandbox is off", () => {
  const cfg = Config({});
  const registry = new ToolRegistry(
    createBuiltinTools({
      getSandbox: () => undefined,
      sandboxTimeoutMs: cfg.sandboxTimeoutMs,
      sandboxAutoApprove: cfg.sandboxAutoApprove,
    }),
  );

  expect(registry.list(false).map((t) => t.name)).toEqual([
    "search_records",
    "get_record",
    "query_plugin",
    "list_services",
    "web_search",
    "web_fetch",
    "tool_search",
    "update_plan",
    "ask_owner",
    "inspect_deck",
    "transcribe_audio",
    "synthesize_deck_article",
    "draw_illustration",
    "deliver_draft",
    "publish_city_notice",
    "publish_city_archive",
    "propose_actions",
    "propose_draft",
    "codemode",
  ]);

  expect(registry.list(true).map((t) => t.name)).toEqual([
    "search_records",
    "get_record",
    "query_plugin",
    "list_services",
    "web_search",
    "web_fetch",
    "tool_search",
    "update_plan",
    "ask_owner",
    "inspect_deck",
    "transcribe_audio",
    "synthesize_deck_article",
    "draw_illustration",
    "deliver_draft",
    "publish_city_notice",
    "publish_city_archive",
    "propose_actions",
    "propose_draft",
    "codemode",
    "sandbox_exec",
    "read_file",
    "write_file",
    "edit_file",
    "ls",
    "find",
    "grep",
  ]);

  expect(resolveWorkspacePath("src/app.ts", false)).toEqual({ relPath: "src/app.ts", absPath: "/workspace/src/app.ts" });
  expect(resolveWorkspacePath("/workspace/notes/a.md", false)).toEqual({
    relPath: "notes/a.md",
    absPath: "/workspace/notes/a.md",
  });
  expect(() => resolveWorkspacePath("../etc/passwd")).toThrow(/escapes \/workspace/);
  expect(() => resolveWorkspacePath("/etc/hosts")).toThrow(/escapes \/workspace/);
  expect(() => resolveWorkspacePath("/workspace/../../etc/shadow")).toThrow(/escapes \/workspace/);
  expect(() => resolveWorkspacePath("/workspace-other/file.txt")).toThrow(/escapes \/workspace/);
  expect(() => resolveWorkspacePath(".", false)).toThrow(/file path inside \/workspace is required/);
});

test("multi-turn job persists one micro-VM across write_file, edit_file, grep, find, ls, read_file, sandbox_exec, and say() follow-up, then removes VM on stop()", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pol-agent-session-vm-"));
  const vmRoot = mkdtempSync(join(tmpdir(), "pol-exe-mock-"));
  const exeMock = createDiskBackedExeMock(vmRoot);

  const sandbox = exeDevSandbox({
    baseUrl: "https://exe.dev",
    token: "exe1_live_mock",
    image: "exeuntu",
    egress: "none",
    fetcher: exeMock.fetcher,
  });

  let step = 0;
  const observedToolMessages: string[] = [];

  const h = makeFullHarness(
    dir,
    (req) => {
      step++;
      const latestTools = req.messages.filter((m) => m.role === "tool").map((m) => m.content);
      observedToolMessages.splice(0, observedToolMessages.length, ...latestTools);

      if (step === 1) {
        return {
          text: "Writing project files",
          model: "mock-model",
          tokens: 50,
          cut: false,
          calls: [
            {
              id: "c_write_1",
              type: "function",
              function: {
                name: "write_file",
                arguments: JSON.stringify({
                  path: "src/calc.mjs",
                  content: "export const label = \"draft $('quote') `tick`\";\nexport const base = 20;\nexport const bonus = 1;\n",
                }),
              },
            },
            {
              id: "c_write_2",
              type: "function",
              function: {
                name: "write_file",
                arguments: JSON.stringify({
                  path: "node_modules/ignored-pkg/index.mjs",
                  content: "export const hidden = true;\n",
                }),
              },
            },
          ],
        };
      }

      if (step === 2) {
        return {
          text: "Editing and inspecting workspace",
          model: "mock-model",
          tokens: 60,
          cut: false,
          calls: [
            {
              id: "c_edit",
              type: "function",
              function: {
                name: "edit_file",
                arguments: JSON.stringify({
                  path: "src/calc.mjs",
                  target: "export const bonus = 1;",
                  replacement: "export const bonus = 22;\nexport const ready = true;",
                }),
              },
            },
            {
              id: "c_grep",
              type: "function",
              function: {
                name: "grep",
                arguments: JSON.stringify({ pattern: "bonus = \\d+", glob: "*.mjs", context: 1 }),
              },
            },
            {
              id: "c_find",
              type: "function",
              function: {
                name: "find",
                arguments: JSON.stringify({ pattern: "*.mjs" }),
              },
            },
            {
              id: "c_ls",
              type: "function",
              function: {
                name: "ls",
                arguments: JSON.stringify({ path: "src" }),
              },
            },
            {
              id: "c_read",
              type: "function",
              function: {
                name: "read_file",
                arguments: JSON.stringify({ path: "src/calc.mjs", offset: 2, limit: 3 }),
              },
            },
            {
              id: "c_traversal",
              type: "function",
              function: {
                name: "read_file",
                arguments: JSON.stringify({ path: "../../etc/hosts" }),
              },
            },
          ],
        };
      }

      if (step === 3) {
        return {
          text: "Executing calculation in sandbox",
          model: "mock-model",
          tokens: 50,
          cut: false,
          calls: [
            {
              id: "c_exec",
              type: "function",
              function: {
                name: "sandbox_exec",
                arguments: JSON.stringify({
                  language: "js",
                  code: 'import { base, bonus, label } from "./src/calc.mjs"; console.log(JSON.stringify({ sum: base + bonus, label }));',
                }),
              },
            },
          ],
        };
      }

      if (step === 4) {
        return {
          text: "First turn complete: sum is 42.",
          model: "mock-model",
          tokens: 40,
          cut: false,
        };
      }

      if (step === 5) {
        return {
          text: "Checking persisted workspace in follow-up turn",
          model: "mock-model",
          tokens: 45,
          cut: false,
          calls: [
            {
              id: "c_followup_read",
              type: "function",
              function: {
                name: "read_file",
                arguments: JSON.stringify({ path: "/workspace/src/calc.mjs", offset: 1, limit: 10 }),
              },
            },
          ],
        };
      }

      return {
        text: "Follow-up verified persisted calc.mjs in the same VM.",
        model: "mock-model",
        tokens: 30,
        cut: false,
      };
    },
    { sandbox },
  );

  try {
    updateVolatile(h.cfg.sandboxEnabled, createVolatile(true));
    updateVolatile(h.cfg.sandboxAutoApprove, createVolatile(true));

    const started = await h.provider.call("start", { ask: "Build calc module", sandbox: true }, { asker: ALICE, to: CITY });
    const jobId = String(started.job);
    await h.runner.drain();

    const turn1 = await h.provider.call("get", { job: jobId, after: 0 }, { asker: ALICE, to: CITY });
    expect(turn1.state).toBe("done");
    expect(turn1.text).toBe("First turn complete: sum is 42.");
    expect(exeMock.createdVms.length).toBe(1);
    expect(exeMock.removedVms.length).toBe(0);

    const activeVm = exeMock.createdVms[0];
    if (activeVm) {
      const wsDir = exeMock.vmDirs.get(activeVm)?.workspace;
      if (wsDir) {
        symlinkSync("/etc/hosts", join(wsDir, "outside-link.txt"));
      }
    }

    await expect(
      h.tools
        .get("read_file")
        ?.execute(
          { path: "outside-link.txt" },
          { city: CITY, asker: ALICE, jobId, signal: new AbortController().signal, includeSandbox: true },
        ),
    ).rejects.toThrow(/escapes \/workspace/);

    await h.provider.call("say", { job: jobId, text: "Verify src/calc.mjs is still there" }, { asker: ALICE, to: CITY });
    await h.runner.drain();

    const turn2 = await h.provider.call("get", { job: jobId, after: 0 }, { asker: ALICE, to: CITY });
    expect(turn2.state).toBe("done");
    expect(turn2.text).toBe("Follow-up verified persisted calc.mjs in the same VM.");
    expect(exeMock.createdVms.length).toBe(1);
    expect(exeMock.removedVms.length).toBe(0);

    const allToolJson = observedToolMessages.join("\n");
    expect(allToolJson).toContain('"replacements":1');
    expect(allToolJson).toContain('"lineDelta":1');
    expect(allToolJson).toContain('"files":["src/calc.mjs"],"count":1,"truncated":false');
    expect(allToolJson).toContain('"name":"calc.mjs","kind":"file"');
    expect(allToolJson).toContain('\\"sum\\":42');
    expect(allToolJson).toContain("draft $('quote') `tick`");
    expect(allToolJson).toContain("escapes /workspace");

    await h.provider.call("stop", { job: jobId }, { asker: ALICE, to: CITY });
    expect(exeMock.createdVms.length).toBe(1);
    expect(exeMock.removedVms).toEqual([exeMock.createdVms[0]]);
  } finally {
    await h.cleanup();
    rmSync(vmRoot, { recursive: true, force: true });
  }
}, 30_000);

test("codemode orchestrates parallel non-approval tools, persists job scratchpad, and hard-blocks fs, child_process, network, env secrets, and infinite loops", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pol-agent-codemode-"));
  const prevSecret = process.env.DEEPSEEK_API_KEY;
  const prevExe = process.env.EXE_TOKEN;
  process.env.DEEPSEEK_API_KEY = "sk-super-secret-host-key";
  process.env.EXE_TOKEN = "exe1-super-secret-host-token";

  const h = makeFullHarness(dir, async () => ({
    text: "ok",
    model: "mock-model",
    tokens: 10,
    cut: false,
  }));

  try {
    await putRecord(h.storage, ALICE, CITY, "note/item", "n1", { title: "Alpha Note" }, 1_000);
    await putRecord(h.storage, BOB, CITY, "note/item", "n2", { title: "Beta Note" }, 1_010);

    const codemode = h.tools.get("codemode");
    expect(codemode).toBeDefined();
    if (!codemode) throw new Error("missing codemode");

    const ctx = {
      city: CITY,
      asker: ALICE,
      jobId: "ag_codemode_job_1",
      signal: new AbortController().signal,
      includeSandbox: false,
    };

    const step1 = await codemode.execute(
      {
        code: `
          const [searched, alpha, beta] = await Promise.all([
            tools.search_records({ type: "note/item" }),
            tools.get_record({ by: "${ALICE}", type: "note/item", key: "n1" }),
            tools.get_record({ by: "${BOB}", type: "note/item", key: "n2" }),
          ]);
          const titles = [alpha.body.title, beta.body.title];
          store("cachedTitles", titles);
          text("count=" + searched.records.length);
          return { total: searched.records.length, titles };
        `,
      },
      ctx,
    );

    expect(step1).toEqual({
      ok: true,
      output: "count=2\n",
      value: { total: 2, titles: ["Alpha Note", "Beta Note"] },
    });

    const step2 = await codemode.execute(
      {
        code: `
          const prev = load("cachedTitles");
          const blocked = {};
          try {
            const fs = await import("node:fs");
            fs.readFileSync("/etc/hosts", "utf8");
            blocked.fs = "ALLOWED";
          } catch (err) {
            blocked.fs = err.code || err.message;
          }
          try {
            const cp = await import("node:child_process");
            cp.spawnSync("id");
            blocked.cp = "ALLOWED";
          } catch (err) {
            blocked.cp = err.code || err.message;
          }
          try {
            const wt = await import("node:worker_threads");
            new wt.Worker("1+1", { eval: true });
            blocked.worker = "ALLOWED";
          } catch (err) {
            blocked.worker = err.code || err.message;
          }
          try {
            await fetch("https://example.com");
            blocked.fetch = "ALLOWED";
          } catch (err) {
            blocked.fetch = err.code || err.message;
          }
          try {
            await tools.codemode({ code: "return 1;" });
            blocked.recursive = "ALLOWED";
          } catch (err) {
            blocked.recursive = err.message;
          }
          try {
            await tools.propose_draft({ type: "note/item", key: "x", summary: "s", body: {} });
            blocked.approval = "ALLOWED";
          } catch (err) {
            blocked.approval = err.message;
          }
          try {
            await tools.sandbox_exec({ language: "sh", code: "id" });
            blocked.inactiveSandbox = "ALLOWED";
          } catch (err) {
            blocked.inactiveSandbox = err.message;
          }
          return {
            prev,
            envKeys: Object.keys(process.env),
            leakedKey: process.env.DEEPSEEK_API_KEY ?? null,
            leakedExe: process.env.EXE_TOKEN ?? null,
            blocked,
          };
        `,
      },
      ctx,
    );

    expect(step2).toMatchObject({
      ok: true,
      value: {
        prev: ["Alpha Note", "Beta Note"],
        envKeys: [],
        leakedKey: null,
        leakedExe: null,
        blocked: {
          fs: "ERR_ACCESS_DENIED",
          cp: "ERR_ACCESS_DENIED",
          worker: "ERR_ACCESS_DENIED",
          fetch: "ERR_ACCESS_DENIED",
        },
      },
    });
    expect(JSON.stringify(step2)).toContain("cannot invoke codemode recursively");
    expect(JSON.stringify(step2)).toContain("requires user approval");
    expect(JSON.stringify(step2)).toContain("not available for this job");

    const loopKill = await codemode.execute(
      {
        code: "while (true) {}",
        timeoutMs: 200,
      },
      ctx,
    );
    expect(loopKill).toMatchObject({
      ok: false,
      value: null,
      timedOut: true,
    });

    const oomKill = await codemode.execute(
      {
        code: 'const chunks = []; while (true) { chunks.push("x".repeat(1024 * 1024)); }',
        timeoutMs: 5_000,
      },
      ctx,
    );
    expect(oomKill).toMatchObject({
      ok: false,
      value: null,
    });
  } finally {
    if (prevSecret === undefined) delete process.env.DEEPSEEK_API_KEY;
    else process.env.DEEPSEEK_API_KEY = prevSecret;
    if (prevExe === undefined) delete process.env.EXE_TOKEN;
    else process.env.EXE_TOKEN = prevExe;
    await h.cleanup();
  }
}, 30_000);

test("search_records cursor pagination, list_services permission filtering, and tool_search BM25 discovery", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pol-agent-discovery-"));
  const services = new Services();

  const translateDesc = service({
    $type: "svc",
    v: 1,
    name: "translate",
    doc: "Translate text across city languages.",
    calls: {
      text: {
        doc: "Translate a text passage into a target language.",
        args: {
          type: "map",
          req: ["text", "targetLang"],
          fields: {
            text: { type: "string", doc: "Source passage." },
            targetLang: { type: "string", doc: "BCP-47 target language tag." },
          },
        },
        ret: {
          type: "map",
          req: ["translated"],
          fields: {
            translated: { type: "string" },
          },
        },
      },
      "admin-key": {
        doc: "Rotate translation provider key.",
        args: { type: "map", fields: {} },
        ret: { type: "map", fields: {} },
      },
    },
  });

  services.load(
    CITY,
    provider(
      translateDesc,
      {
        async text() {
          return { translated: "hola" };
        },
        async "admin-key"() {
          return {};
        },
      },
      (asker) => asker === ALICE || asker === BOB,
      {
        "admin-key": ward((asker, role) => asker === BOB && role === "coordinator", ["coordinator"]),
      },
    ),
  );

  const h = makeFullHarness(
    dir,
    async () => ({
      text: "done",
      model: "mock-model",
      tokens: 10,
      cut: false,
    }),
    { services },
  );

  try {
    services.load(CITY, h.provider);

    for (let i = 1; i <= 25; i++) {
      const key = `item-${String(i).padStart(2, "0")}`;
      await putRecord(h.storage, BOB, CITY, "note/item", key, { seq: i, tag: "city-bulletin" }, 1_000 + i);
    }
    await putRecord(h.storage, ALICE, undefined, "me/private", "secret-1", { tag: "city-bulletin", note: "alice-only" }, 2_000);
    await putRecord(h.storage, BOB, undefined, "me/private", "secret-2", { tag: "city-bulletin", note: "bob-only" }, 2_001);

    const ctx = {
      city: CITY,
      asker: ALICE,
      jobId: "ag_disc_1",
      signal: new AbortController().signal,
      includeSandbox: false,
    };

    const searchTool = h.tools.get("search_records");
    if (!searchTool) throw new Error("missing search_records");

    const collectedKeys: string[] = [];
    let cursor: string | undefined;
    let pages = 0;
    while (true) {
      pages++;
      const pageRaw = await searchTool.execute({ query: "city-bulletin", limit: 10, ...(cursor ? { cursor } : {}) }, ctx);
      const page = asObject(pageRaw);
      const records = asArray(page?.records) ?? [];
      for (const rawRec of records) {
        const rec = asObject(rawRec);
        const by = typeof rec?.by === "string" ? rec.by : "";
        const key = typeof rec?.key === "string" ? rec.key : "";
        expect(!(by === BOB && key === "secret-2")).toBe(true);
        collectedKeys.push(`${by}:${key}`);
      }
      const nextCursor = typeof page?.nextCursor === "string" ? page.nextCursor : undefined;
      if (!nextCursor) break;
      cursor = nextCursor;
      expect(pages).toBeLessThan(10);
    }

    expect(pages).toBe(3);
    expect(collectedKeys.length).toBe(26);
    expect(new Set(collectedKeys).size).toBe(26);
    expect(collectedKeys[0]).toBe(`${ALICE}:secret-1`);

    const bobOnly = asObject(await searchTool.execute({ by: BOB, type: "me/private" }, ctx));
    expect(bobOnly?.records).toEqual([]);

    const listSvcTool = h.tools.get("list_services");
    if (!listSvcTool) throw new Error("missing list_services");
    const listedForAlice = asObject(await listSvcTool.execute({}, ctx));
    const listedSvcs = (asArray(listedForAlice?.services) ?? []).map((s) => asObject(s));
    expect(listedSvcs.map((s) => s?.name)).toEqual(["translate"]);
    const firstCalls = (asArray(listedSvcs[0]?.calls) ?? []).map((c) => asObject(c)?.name);
    expect(firstCalls).toEqual(["text"]);

    const toolSearch = h.tools.get("tool_search");
    if (!toolSearch) throw new Error("missing tool_search");

    const translateHits = asArray(asObject(await toolSearch.execute({ query: "translate target language" }, ctx))?.matches) ?? [];
    expect(asObject(translateHits[0])?.name).toBe("translate.text");
    expect(translateHits.some((m) => asObject(m)?.name === "grep")).toBe(false);

    const withSandboxHits =
      asArray(asObject(await toolSearch.execute({ query: "grep regex file contents" }, { ...ctx, includeSandbox: true }))?.matches) ?? [];
    expect(asObject(withSandboxHits[0])?.name).toBe("grep");
  } finally {
    await h.cleanup();
  }
});

test("finished job keeps session VM alive briefly for follow-ups, expires VM automatically after idle TTL, and enforces scratchpad byte caps", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pol-agent-idle-ttl-"));
  const vmRoot = mkdtempSync(join(tmpdir(), "pol-exe-ttl-"));
  const exeMock = createDiskBackedExeMock(vmRoot);

  const sandbox = exeDevSandbox({
    baseUrl: "https://exe.dev",
    token: "exe1_ttl_mock",
    image: "exeuntu",
    egress: "none",
    sessionIdleTtlMs: 60,
    fetcher: exeMock.fetcher,
  });

  let callIdx = 0;
  const h = makeFullHarness(
    dir,
    () => {
      callIdx++;
      if (callIdx === 1) {
        return {
          text: "Creating file",
          model: "mock-model",
          tokens: 30,
          cut: false,
          calls: [
            {
              id: "c_w",
              type: "function",
              function: { name: "write_file", arguments: JSON.stringify({ path: "hello.txt", content: "hi\n" }) },
            },
          ],
        };
      }
      return {
        text: "Done",
        model: "mock-model",
        tokens: 20,
        cut: false,
      };
    },
    { sandbox },
  );

  try {
    updateVolatile(h.cfg.sandboxEnabled, createVolatile(true));
    updateVolatile(h.cfg.sandboxAutoApprove, createVolatile(true));

    const started = await h.provider.call("start", { ask: "Write hello.txt", sandbox: true }, { asker: ALICE, to: CITY });
    await h.runner.drain();

    const finished = await h.provider.call("get", { job: String(started.job), after: 0 }, { asker: ALICE, to: CITY });
    expect(finished.state).toBe("done");
    expect(exeMock.createdVms.length).toBe(1);
    expect(exeMock.removedVms.length).toBe(0);

    await new Promise((r) => setTimeout(r, 120));
    expect(exeMock.removedVms).toEqual([exeMock.createdVms[0]]);

    const pad = new CodemodeScratchpad(2);
    pad.put("j1", "k1", JSON.stringify("ok"));
    expect(pad.get("j1", "k1")).toBe("ok");
    expect(() => pad.put("j1", "oversized", JSON.stringify("x".repeat(300_000)))).toThrow(/exceeds 262144 bytes/);
  } finally {
    await h.cleanup();
    rmSync(vmRoot, { recursive: true, force: true });
  }
});
