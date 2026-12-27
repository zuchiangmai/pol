import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { PassThrough } from "node:stream";
import { pipeline } from "node:stream/promises";
import { boot, type Layer } from "@pol/boot";
import { buildCliModules } from "@pol/bundle-cli/modules";
import { BUILTIN_CLI_TOOL_NAMES } from "@pol/command/cli-tools";
import { tryExecViaDaemon } from "@pol/command/daemon-client";
import { description as demosDescription } from "@pol/contract/svc/demos";
import { Services, SvcFailure, svcCall, svcList } from "@pol/host";
import { profiles } from "@pol/profiles";
import { provider as createSvcProvider } from "@pol/svc-kit";
import { NonceStore, randomSecretKey, secretKeySigner, service, toHex } from "@pol/zu";
import { afterEach, beforeEach, expect, test } from "vitest";
import { type CliIo, runResumeCli } from "../src/command.ts";
import { runMcpCli } from "../src/mcp.ts";

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pol-cli-ops-mcp-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

interface ToolCallRpcResult {
  readonly isError: boolean;
  readonly content: readonly { readonly type: "text"; readonly text: string }[];
  readonly structuredContent: {
    readonly ok: boolean;
    readonly dryRun?: boolean;
    readonly data?: Record<string, unknown>;
    readonly meta?: Record<string, unknown>;
    readonly approval?: { readonly token: string; readonly app: string; readonly command: string };
    readonly error?: {
      readonly code: string;
      readonly field?: string;
      readonly retryable: boolean;
      readonly messageKey: string;
      readonly nextStep?: string;
    };
  };
}

interface McpClientHarness {
  request<T = unknown>(
    method: string,
    params?: unknown,
  ): Promise<{ readonly id: number; readonly result?: T; readonly error?: { readonly code: number; readonly message: string } }>;
  close(): Promise<number>;
}

function startMcpHarness(argv: readonly string[]): McpClientHarness {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const responses: Record<string, unknown>[] = [];
  let buf = "";

  stdout.on("data", (chunk: Buffer) => {
    buf += chunk.toString("utf8");
    let nl = buf.indexOf("\n");
    while (nl >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (line !== "") {
        const parsed = JSON.parse(line) as Record<string, unknown>;
        if ("id" in parsed) responses.push(parsed);
      }
      nl = buf.indexOf("\n");
    }
  });

  const serverPromise = runMcpCli(argv, { stdin, stdout, stderr });
  let nextId = 1;

  const waitForId = async (targetId: number): Promise<Record<string, unknown>> => {
    const start = Date.now();
    while (true) {
      const found = responses.find((item) => item.id === targetId);
      if (found) return found;
      if (Date.now() - start > 20_000) {
        throw new Error(`timed out waiting for MCP response id=${targetId}`);
      }
      await new Promise((r) => setTimeout(r, 10));
    }
  };

  return {
    async request<T = unknown>(method: string, params?: unknown) {
      const id = nextId++;
      stdin.write(
        `${JSON.stringify({
          jsonrpc: "2.0",
          id,
          method,
          ...(params !== undefined ? { params } : {}),
        })}\n`,
      );
      const found = await waitForId(id);
      return found as {
        readonly id: number;
        readonly result?: T;
        readonly error?: { readonly code: number; readonly message: string };
      };
    },
    async close(): Promise<number> {
      stdin.end();
      return serverPromise;
    },
  };
}

function captureIo(): { readonly io: CliIo; readonly out: string[]; readonly err: string[] } {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out,
    err,
    io: {
      stdout: (line) => out.push(line),
      stderr: (line) => err.push(line),
      isTTY: false,
    },
  };
}

function dataOf<T>(res: { readonly result?: ToolCallRpcResult }): T {
  const data = res.result?.structuredContent.data;
  expect(data).toBeDefined();
  return data as T;
}

test("MCP reads, previews and updates saved settings in its own directory, including compact calls", async () => {
  const state = join(dir, "settings");
  const client = startMcpHarness(["--local", "--dir", state]);
  try {
    const invoke = async (name: string, args: Record<string, unknown> = {}) =>
      (await client.request<ToolCallRpcResult>("tools/call", { name, arguments: args })).result?.structuredContent;
    expect(await invoke("config.get", { key: "city" })).toEqual({ ok: true, data: { key: "city", value: null } });
    expect(await invoke("config.set", { key: "readTimeoutMs", value: 12000, _dryRun: true })).toMatchObject({ ok: true, dryRun: true });
    expect(await invoke("config.set", { key: "readTimeoutMs", value: -1, _dryRun: true })).toMatchObject({
      ok: false,
      error: { code: "invalid" },
    });
    expect(await invoke("config.set", { key: "local", value: true, dir })).toMatchObject({ ok: false, error: { code: "invalid" } });
    expect(await invoke("config.list")).toEqual({ ok: true, data: {} });
    expect(await invoke("config.set", { key: "local", value: false })).toEqual({ ok: true, data: { key: "local", value: false } });
    expect(await invoke("config.set", { key: "host", value: "file:///example" })).toMatchObject({ ok: false, error: { code: "invalid" } });
    expect(await invoke("config.set", { key: "readTimeoutMs", value: "20000" })).toEqual({
      ok: true,
      data: { key: "readTimeoutMs", value: 20000 },
    });
    expect(await invoke("vault.status")).toMatchObject({ ok: true });
    expect(await invoke("config.set", { key: "daemon", value: true })).toEqual({
      ok: true,
      data: { key: "daemon", value: true },
    });
    expect(JSON.parse(readFileSync(join(state, "config.json"), "utf8"))).toEqual({
      local: false,
      readTimeoutMs: 20000,
      daemon: true,
    });
    expect(await invoke("config.get", { key: "daemon" })).toEqual({ ok: true, data: { key: "daemon", value: true } });
  } finally {
    await client.close();
  }
  const compact = startMcpHarness(["--local", "--compact", "--apps", "config", "--dir", state]);
  try {
    const invoke = async (tool: string, args: Record<string, unknown> = {}) =>
      (await compact.request<ToolCallRpcResult>("tools/call", { name: "pol.call", arguments: { tool, arguments: args } })).result
        ?.structuredContent;
    expect(await invoke("config.get", { key: "local" })).toEqual({ ok: true, data: { key: "local", value: false } });
    expect(await invoke("config.unset", { key: "daemon" })).toEqual({ ok: true, data: { key: "daemon", unset: true } });
    expect(await invoke("config.unset", { key: "local", _dryRun: true })).toMatchObject({ ok: true, dryRun: true });
    expect(await invoke("config.list")).toEqual({ ok: true, data: { local: false, readTimeoutMs: 20000 } });
    expect(await invoke("config.unset", { key: "local" })).toEqual({ ok: true, data: { key: "local", unset: true } });
    expect(await invoke("config.list")).toEqual({ ok: true, data: { readTimeoutMs: 20000 } });
    expect(await invoke("hall.current")).toMatchObject({ ok: false, error: { code: "forbidden" } });
  } finally {
    await compact.close();
  }
  const readOnly = JSON.stringify({ type: "cap/grant", allow: ["config.*"], effects: ["read"] });
  const scoped = startMcpHarness(["--local", "--dir", state, "--pass", readOnly]);
  try {
    const tools = await scoped.request<{ tools: { name: string }[] }>("tools/list");
    expect(tools.result?.tools.map((t) => t.name).sort()).toEqual(["config.get", "config.list"]);
    const denied = await scoped.request<ToolCallRpcResult>("tools/call", { name: "config.set", arguments: { key: "local", value: true } });
    expect(denied.result?.structuredContent.error?.code).toBe("forbidden");
    expect(JSON.parse(readFileSync(join(state, "config.json"), "utf8"))).toEqual({ readTimeoutMs: 20000 });
  } finally {
    await scoped.close();
  }
}, 15_000);

test("MCP tools/list describes structured replies, including projected fields, dry runs and errors", async () => {
  const client = startMcpHarness(["--local", "--dir", dir, "--apps", "config,hall"]);
  try {
    type Tool = { name: string; outputSchema?: Record<string, unknown> };
    const listed = await client.request<{ tools: Tool[] }>("tools/list");
    const tools = listed.result?.tools ?? [];
    expect(tools.length).toBeGreaterThan(4);
    for (const tool of tools) {
      expect(tool.outputSchema).toMatchObject({ type: "object", required: ["ok"], properties: { ok: { type: "boolean" } } });
    }
    const invoke = async (name: string, args: Record<string, unknown>) =>
      (await client.request<ToolCallRpcResult>("tools/call", { name, arguments: args })).result?.structuredContent;
    const described = await invoke("pol.describe", { app: "hall.current" });
    const current = tools.find((tool) => tool.name === "hall.current");
    expect(described?.data?.tools).toMatchObject([{ name: "hall.current", outputSchema: current?.outputSchema }]);
    expect(JSON.stringify(current?.outputSchema)).toContain('"syncCity"');
    expect(await invoke("hall.current", { _fields: "city" })).toMatchObject({
      ok: true,
      data: { city: expect.any(String) },
      meta: { fields: ["city"] },
    });
    expect(await invoke("config.set", { key: "daemon", value: true, _dryRun: true })).toMatchObject({
      ok: true,
      dryRun: true,
      data: { command: "set" },
    });
    expect(await invoke("config.get", { key: "invalid" })).toMatchObject({ ok: false, error: { code: "invalid" } });
  } finally {
    await client.close();
  }
});

test("MCP exposes and executes completion.generate, plugin.{init,build,check}, and host.{status,backup,verify,restore,push} with needs_approval -> pol resume", async () => {
  const stateDir = join(dir, "mcp-state");
  mkdirSync(stateDir, { recursive: true });
  const client = startMcpHarness(["--local", "--dir", stateDir]);

  try {
    await client.request("initialize", { protocolVersion: "2025-03-26" });

    const appsRes = await client.request<ToolCallRpcResult>("tools/call", {
      name: "pol.apps",
      arguments: {},
    });
    expect(appsRes.result?.isError).toBe(false);
    const listedApps = dataOf<{ apps: { app: string; group: string }[] }>(appsRes).apps ?? [];
    for (const opsApp of BUILTIN_CLI_TOOL_NAMES) {
      const found = listedApps.find((entry) => entry.app === opsApp);
      expect(found?.group).toBe("system");
    }

    const compRes = await client.request<ToolCallRpcResult>("tools/call", {
      name: "completion.generate",
      arguments: { shell: "zsh" },
    });
    expect(compRes.result?.isError).toBe(false);
    const compData = compRes.result?.structuredContent.data as { shell: string; script: string };
    expect(compData.shell).toBe("zsh");
    expect(compData.script).toContain("#compdef pol");
    expect(compData.script).toContain("host-agent");
    expect(compData.script).toContain("restore");
    expect(compData.script).toContain("--cursor");

    const pluginDir = join(dir, "sample-plugin");
    const initRes = await client.request<ToolCallRpcResult>("tools/call", {
      name: "plugin.init",
      arguments: { id: "sample-board", dir: pluginDir },
    });
    expect(initRes.result?.isError).toBe(false);
    expect(initRes.result?.structuredContent.data).toMatchObject({
      id: "sample-board",
      dir: pluginDir,
    });

    const buildRes = await client.request<ToolCallRpcResult>("tools/call", {
      name: "plugin.build",
      arguments: { dir: pluginDir },
    });
    expect(buildRes.result?.isError).toBe(false);
    expect(dataOf<{ bytes: number }>(buildRes).bytes).toBeGreaterThan(0);

    const checkRes = await client.request<ToolCallRpcResult>("tools/call", {
      name: "plugin.check",
      arguments: { dir: pluginDir },
    });
    expect(checkRes.result?.isError).toBe(false);
    expect(checkRes.result?.structuredContent.data).toMatchObject({
      ok: true,
      plugin: "sample-board",
    });

    const hostDir = join(dir, "live-host");
    mkdirSync(join(hostDir, "blobs", "aa"), { recursive: true });
    const db = new DatabaseSync(join(hostDir, "host.sqlite"));
    db.exec(`
      create table heads (cid blob not null, by_did text not null, type text not null, key text not null, at integer not null);
      create table bodies (cid blob primary key, bytes blob not null);
      create table actors (did text primary key);
    `);
    db.prepare("insert into heads (cid, by_did, type, key, at) values (?, ?, ?, ?, ?)").run(
      new Uint8Array([1, 2, 3]),
      "did:zu:alice0000000000000000001",
      "note/item",
      "n1",
      1000,
    );
    db.close();
    const secretHex = "deadbeef11223344556677889900aabbccddeeff11223344556677889900aabb";
    writeFileSync(join(hostDir, "city.json"), JSON.stringify({ did: "did:zu:cityops00000000000000001", secret: secretHex }));
    writeFileSync(join(hostDir, "blobs", "aa", "bafkrei1"), "blob-bytes");

    const statusPage1 = await client.request<ToolCallRpcResult>("tools/call", {
      name: "host.status",
      arguments: { dir: hostDir, limit: 2 },
    });
    expect(statusPage1.result?.isError).toBe(false);
    expect(JSON.stringify(statusPage1.result)).not.toContain(secretHex);
    const statusData1 = statusPage1.result?.structuredContent.data as {
      cityDid: string;
      records: number;
      blobs: number;
      tables: string[];
      nextCursor?: string;
    };
    expect(statusData1.cityDid).toBe("did:zu:cityops00000000000000001");
    expect(statusData1.records).toBe(1);
    expect(statusData1.blobs).toBe(1);
    expect(statusData1.tables).toEqual(["actors", "bodies"]);
    expect(statusData1.nextCursor).toBe("bodies");

    const statusPage2 = await client.request<ToolCallRpcResult>("tools/call", {
      name: "host.status",
      arguments: { dir: hostDir, limit: 2, cursor: statusData1.nextCursor },
    });
    expect(statusPage2.result?.isError).toBe(false);
    const statusData2 = statusPage2.result?.structuredContent.data as { tables: string[]; nextCursor?: string };
    expect(statusData2.tables).toEqual(["heads"]);
    expect(statusData2.nextCursor).toBeUndefined();

    const backupRoot = join(dir, "backups");
    const backupRes = await client.request<ToolCallRpcResult>("tools/call", {
      name: "host.backup",
      arguments: { dir: hostDir, out: backupRoot },
    });
    expect(backupRes.result?.isError).toBe(false);
    const snapshotDir = dataOf<{ snapshotDir: string }>(backupRes).snapshotDir;

    const verifyRes = await client.request<ToolCallRpcResult>("tools/call", {
      name: "host.verify",
      arguments: { snapshot: snapshotDir, dir: hostDir },
    });
    expect(verifyRes.result?.isError).toBe(false);
    expect(verifyRes.result?.structuredContent.data).toMatchObject({ liveChecked: true });

    const pushDryRes = await client.request<ToolCallRpcResult>("tools/call", {
      name: "host.push",
      arguments: { dir: backupRoot, to: "ops@backup.example:/srv/pol", _dryRun: true },
    });
    expect(pushDryRes.result?.isError).toBe(false);
    expect(pushDryRes.result?.structuredContent).toMatchObject({
      ok: true,
      dryRun: true,
      data: { app: "host", command: "push", effect: "write", confirm: true },
    });

    const pushApprovalRes = await client.request<ToolCallRpcResult>("tools/call", {
      name: "host.push",
      arguments: { dir: backupRoot },
    });
    expect(pushApprovalRes.result?.isError).toBe(true);
    expect(pushApprovalRes.result?.structuredContent.error?.code).toBe("needs_approval");

    const restoredDir = join(dir, "restored-host");
    const restoreApprovalRes = await client.request<ToolCallRpcResult>("tools/call", {
      name: "host.restore",
      arguments: { snapshot: snapshotDir, out: restoredDir },
    });
    expect(restoreApprovalRes.result?.isError).toBe(true);
    expect(restoreApprovalRes.result?.structuredContent.error?.code).toBe("needs_approval");
    const token = restoreApprovalRes.result?.structuredContent.approval?.token ?? "";
    expect(token.length).toBeGreaterThan(0);

    const resumeIo = captureIo();
    const resumeCode = await runResumeCli([token, "--dir", stateDir, "--local", "--json"], resumeIo.io);
    expect(resumeCode, resumeIo.err.join("\n")).toBe(0);
    const resumedJson = JSON.parse(resumeIo.out[0] ?? "{}") as {
      ok: boolean;
      data: { out: string; filesRestored: number };
    };
    expect(resumedJson.ok).toBe(true);
    expect(resumedJson.data.out).toBe(restoredDir);
    expect(resumedJson.data.filesRestored).toBeGreaterThanOrEqual(2);
    expect(JSON.parse(readFileSync(join(restoredDir, "city.json"), "utf8"))).toMatchObject({
      did: "did:zu:cityops00000000000000001",
    });
  } finally {
    expect(await client.close()).toBe(0);
  }
}, 45_000);

test("MCP executes svc.{list,describe,call} and host-agent.{start,watch,approve,get,list} with cursor pagination and --pass scoping", async () => {
  const CITY = "did:zu:cccccccccccccccccccccccc";
  const ALICE = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
  const secret = randomSecretKey();
  const signer = secretKeySigner(secret);
  const keyFile = join(dir, "alice-key.json");
  writeFileSync(keyFile, JSON.stringify({ did: ALICE, secret: toHex(secret) }));

  let jobSeq = 0;
  const jobs = new Map<string, { id: string; ask: string; state: "waiting_input" | "idle" }>();
  const makeMsg = (seq: number, role: "user" | "bot" | "system", blocks: unknown[], createdAt: number, threadId: string) => ({
    seq,
    eventSeq: seq,
    messageId: `msg_${threadId}_${seq}`,
    threadId,
    role,
    blocksJson: JSON.stringify(blocks),
    createdAt,
  });
  const messagesFor = (j: { id: string; ask: string; state: "waiting_input" | "idle" }) =>
    j.id === "thr_mcp_1"
      ? [
          makeMsg(1, "user", [{ kind: "text", text: j.ask }], 20_000, j.id),
          makeMsg(2, "bot", [{ kind: "tool", callId: "tc_1", tool: "propose_draft", status: "done", summary: "MCP Draft" }], 20_001, j.id),
          makeMsg(
            3,
            "bot",
            [
              {
                kind: "device_work",
                workId: "dw_mcp_1",
                connector: "pol",
                action: "propose_draft",
                summary: "Approve MCP Draft",
                status: j.state === "idle" ? "submitted" : "pending",
                payloadJson: '{"key":"m1"}',
              },
            ],
            20_002,
            j.id,
          ),
          ...(j.state === "idle"
            ? [
                makeMsg(4, "system", [{ kind: "text", text: "Approved" }], 20_003, j.id),
                makeMsg(5, "bot", [{ kind: "text", text: "Completed job." }], 20_004, j.id),
              ]
            : []),
        ]
      : [
          makeMsg(1, "user", [{ kind: "text", text: j.ask }], 20_010, j.id),
          makeMsg(2, "bot", [{ kind: "text", text: "Completed job." }], 20_011, j.id),
        ];
  const sliceJobMessages = (
    j: { id: string; ask: string; state: "waiting_input" | "idle" },
    args: { limit?: number | bigint; afterSeq?: number | bigint },
  ) => {
    const all = messagesFor(j);
    const max = Math.max(0, Number(args.limit ?? 100));
    if (args.afterSeq !== undefined) {
      const afterId = Number(args.afterSeq);
      const filtered = all.filter((m) => m.seq > afterId);
      return {
        messages: filtered.slice(0, max),
        hasMoreBefore: all.some((m) => m.seq <= afterId),
        hasMoreAfter: filtered.length > max,
      };
    }
    const window = max === 0 ? [] : all.slice(-max);
    return {
      messages: window,
      hasMoreBefore: all.length > window.length,
      hasMoreAfter: false,
    };
  };
  const summaryOf = (j: { id: string; ask: string; state: "waiting_input" | "idle" }, idx = 0) => ({
    threadId: j.id,
    botId: "demos",
    ownerDid: ALICE,
    title: j.ask,
    state: j.state,
    tokens: 60,
    artifactCount: 0,
    createdAt: 20_000 + idx,
    updatedAt: 20_010 - idx,
  });
  const buildMcpSubscribe = (args: { threadId: string; limit?: number | bigint; afterSeq?: number | bigint }) => {
    const j = jobs.get(args.threadId);
    if (!j) throw new SvcFailure("none", "no such thread");
    const sliced = sliceJobMessages(j, args);
    return {
      threadId: j.id,
      state: j.state,
      cursor: messagesFor(j).at(-1)?.seq ?? 0,
      messages: sliced.messages,
      events: [],
      thread: summaryOf(j),
    };
  };
  const mcpHandlers = new Proxy({} as Parameters<typeof createSvcProvider<typeof demosDescription>>[1], {
    get(_target, prop) {
      if (prop === "threads-send") {
        return async (args: { text: string }) => {
          jobSeq += 1;
          const id = `thr_mcp_${jobSeq}`;
          const state = jobSeq === 1 ? ("waiting_input" as const) : ("idle" as const);
          jobs.set(id, { id, ask: args.text, state });
          return { threadId: id, state };
        };
      }
      if (prop === "threads-get") {
        return async (args: { threadId: string; limit?: number | bigint; afterSeq?: number | bigint }) => {
          const j = jobs.get(args.threadId);
          if (!j) throw new SvcFailure("none", "no such thread");
          const sliced = sliceJobMessages(j, args);
          return {
            thread: summaryOf(j),
            messages: sliced.messages,
            cursor: messagesFor(j).at(-1)?.seq ?? 0,
            hasMoreBefore: sliced.hasMoreBefore,
            hasMoreAfter: sliced.hasMoreAfter,
            queued: [],
          };
        };
      }
      if (prop === "threads-subscribe") {
        return async (args: { threadId: string; limit?: number | bigint; afterSeq?: number | bigint }) => buildMcpSubscribe(args);
      }
      if (prop === "devices-submit") {
        return async (args: { workId: string }) => {
          const j = jobs.get("thr_mcp_1");
          if (!j) throw new SvcFailure("none", "no such thread");
          j.state = "idle";
          return {
            item: {
              workId: args.workId,
              threadId: j.id,
              botId: "demos",
              connector: "pol",
              action: "propose_draft",
              summary: "Approve MCP Draft",
              payloadJson: '{"key":"m1"}',
              status: "submitted",
              createdAt: 20_002,
              updatedAt: 20_003,
            },
          };
        };
      }
      if (prop === "threads-list") {
        return async () => ({
          threads: [...jobs.values()].reverse().map((j, idx) => summaryOf(j, idx)),
        });
      }
      return async () => ({});
    },
    has() {
      return true;
    },
    ownKeys() {
      return Reflect.ownKeys(demosDescription.calls);
    },
    getOwnPropertyDescriptor() {
      return { enumerable: true, configurable: true };
    },
  });
  const provider = createSvcProvider(demosDescription, mcpHandlers, (asker) => asker === ALICE, undefined, {
    async *"threads-subscribe"(args) {
      yield buildMcpSubscribe(args);
    },
  });

  const alphaDesc = service({
    $type: "svc",
    v: 1,
    name: "alpha",
    doc: "Alpha demo service",
    calls: {
      echo: {
        doc: "Return caller greeting",
        args: { type: "map", fields: { msg: { type: "string" } }, req: ["msg"] },
        ret: { type: "map", fields: { echoed: { type: "string" }, items: { type: "list", items: { type: "string" } } } },
      },
    },
  });
  const zetaDesc = service({
    $type: "svc",
    v: 1,
    name: "zeta",
    doc: "Zeta demo service",
    calls: {
      ping: {
        anon: true,
        args: { type: "map" },
        ret: { type: "map", fields: { pong: { type: "boolean" } } },
      },
    },
  });

  const services = new Services();
  services.load(CITY, provider);
  services.load(CITY, {
    description: alphaDesc,
    call: async (_call, input, ctx) => ({
      echoed: `${String(input.msg)}:${ctx.asker ?? "anon"}`,
      items: ["one", "two", "three"],
    }),
  });
  services.load(CITY, {
    description: zetaDesc,
    call: async () => ({ pong: true }),
  });

  const nonces = new NonceStore();
  const keys = {
    isCurrentKey: (by: string, pub: string) => by === ALICE && pub === signer.pub,
    isKeyOf: (by: string, pub: string) => by === ALICE && pub === signer.pub,
  };

  const watchResponses: string[] = [];
  const agentPaths: string[] = [];
  const server = createServer(async (req, res) => {
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}${req.url ?? "/"}`;
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(Buffer.from(c));
    const webReq = new Request(url, {
      method: req.method ?? "GET",
      headers: req.headers as Record<string, string>,
      ...(req.method !== "GET" && req.method !== "HEAD" ? { body: Buffer.concat(chunks) } : {}),
    });
    const path = new URL(url).pathname.replace(/^\/\.well-known\//, "");
    if (path.startsWith("zu-svc/demos/")) agentPaths.push(path);
    const response =
      path === "zu-svc"
        ? await svcList.handle(webReq, "", { services, keys, nonces })
        : path.startsWith("zu-svc/")
          ? await svcCall.handle(webReq, path.slice("zu-svc/".length), { services, keys, nonces })
          : new Response("not found", { status: 404 });
    if (path === "zu-svc/demos/threads-subscribe" && webReq.headers.get("accept") === "text/event-stream") {
      watchResponses.push(response.headers.get("content-type")?.split(";")[0] ?? "");
    }
    res.statusCode = response.status;
    response.headers.forEach((v, k) => {
      res.setHeader(k, v);
    });
    if (!response.body) return void res.end();
    await pipeline(response.body, res).catch((error) => {
      if (error.code !== "ERR_STREAM_PREMATURE_CLOSE") throw error;
    });
  });

  await new Promise<void>((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
  const host = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const stateDir = join(dir, "mcp-remote-state");
  mkdirSync(stateDir, { recursive: true });
  const client = startMcpHarness(["--local", "--dir", stateDir, "--apps", "svc,host-agent"]);

  try {
    await client.request("initialize", { protocolVersion: "2025-03-26" });

    const svcPage1 = await client.request<ToolCallRpcResult>("tools/call", {
      name: "svc.list",
      arguments: { host, city: CITY, keyFile, limit: 2 },
    });
    expect(svcPage1.result?.isError).toBe(false);
    const svcData1 = svcPage1.result?.structuredContent.data as {
      services: { name: string }[];
      nextCursor?: string;
    };
    expect(svcData1.services.map((s) => s.name)).toEqual(["alpha", "demos"]);
    expect(svcData1.nextCursor).toBe("demos");

    const svcPage2 = await client.request<ToolCallRpcResult>("tools/call", {
      name: "svc.list",
      arguments: { host, city: CITY, keyFile, limit: 2, cursor: svcData1.nextCursor },
    });
    expect(svcPage2.result?.isError).toBe(false);
    const svcData2 = svcPage2.result?.structuredContent.data as {
      services: { name: string }[];
      nextCursor?: string;
    };
    expect(svcData2.services.map((s) => s.name)).toEqual(["zeta"]);
    expect(svcData2.nextCursor).toBeUndefined();

    const descAlpha = await client.request<ToolCallRpcResult>("tools/call", {
      name: "svc.describe",
      arguments: { host, service: "alpha" },
    });
    expect(descAlpha.result?.isError).toBe(false);
    expect(dataOf<{ service: string; calls: Record<string, unknown> }>(descAlpha).service).toBe("alpha");

    const callAlpha = await client.request<ToolCallRpcResult>("tools/call", {
      name: "svc.call",
      arguments: {
        host,
        keyFile,
        service: "alpha",
        call: "echo",
        input: { msg: "hi" },
        _maxItems: 2,
        _cursor: 1,
      },
    });
    expect(callAlpha.result?.isError).toBe(false);
    expect(callAlpha.result?.structuredContent.data).toEqual({
      echoed: `hi:${ALICE}`,
      items: ["two", "three"],
    });

    const job1Start = await client.request<ToolCallRpcResult>("tools/call", {
      name: "host-agent.start",
      arguments: { host, keyFile, ask: "First MCP host-agent task" },
    });
    expect(job1Start.result?.isError).toBe(false);
    const job1 = dataOf<{ job: string }>(job1Start).job;
    expect(job1).toMatch(/^thr_mcp_/);

    const watched1 = await client.request<ToolCallRpcResult>("tools/call", {
      name: "host-agent.watch",
      arguments: { host, keyFile, job: job1, intervalMs: 50 },
    });
    expect(watched1.result?.isError).toBe(false);
    const watched1Data = dataOf<{ state: string; pending?: { callId: string }; entries: Array<{ entryId: number; kind: string }> }>(
      watched1,
    );
    expect(watched1Data.state).toBe("waiting_input");
    expect(watched1Data.pending?.callId).toBe("dw_mcp_1");
    expect(watched1Data.entries.length).toBeGreaterThan(0);
    const cursorBeforeApproval = watched1Data.entries.at(-1)?.entryId ?? 0;
    expect(cursorBeforeApproval).toBeGreaterThan(0);

    const approved1 = await client.request<ToolCallRpcResult>("tools/call", {
      name: "host-agent.approve",
      arguments: { host, keyFile, job: job1, callId: "dw_mcp_1", allow: true },
    });
    expect(approved1.result?.isError).toBe(false);

    const watchedDone = await client.request<ToolCallRpcResult>("tools/call", {
      name: "host-agent.watch",
      arguments: { host, keyFile, job: job1, after: cursorBeforeApproval, intervalMs: 50 },
    });
    expect(watchedDone.result?.isError).toBe(false);
    const watchedDoneData = dataOf<{ state: string; text: string; entries: Array<{ entryId: number; kind: string }> }>(watchedDone);
    expect(watchedDoneData.state).toBe("idle");
    expect(watchedDoneData.text).toBe("Completed job.");
    expect(watchedDoneData.entries.length).toBeGreaterThan(0);
    expect(watchedDoneData.entries[0]?.entryId).toBeGreaterThan(cursorBeforeApproval);

    const getPage1 = await client.request<ToolCallRpcResult>("tools/call", {
      name: "host-agent.get",
      arguments: { host, keyFile, job: job1, limit: 2 },
    });
    expect(getPage1.result?.isError).toBe(false);
    const getPage1Data = dataOf<{
      state: string;
      text: string;
      entries: Array<{ entryId: number }>;
      nextCursor?: string;
    }>(getPage1);
    expect(getPage1Data.state).toBe("idle");
    expect(getPage1Data.entries).toHaveLength(2);
    expect(typeof getPage1Data.nextCursor).toBe("string");

    const getPage2 = await client.request<ToolCallRpcResult>("tools/call", {
      name: "host-agent.get",
      arguments: { host, keyFile, job: job1, limit: 2, cursor: getPage1Data.nextCursor },
    });
    expect(getPage2.result?.isError).toBe(false);
    const getPage2Data = dataOf<{ entries: Array<{ entryId: number }> }>(getPage2);
    expect(getPage2Data.entries.length).toBeGreaterThan(0);
    expect(getPage2Data.entries[0]?.entryId).toBeGreaterThan(getPage1Data.entries.at(-1)?.entryId ?? 0);

    const job2Start = await client.request<ToolCallRpcResult>("tools/call", {
      name: "host-agent.start",
      arguments: { host, keyFile, ask: "Second MCP host-agent task" },
    });
    expect(job2Start.result?.isError).toBe(false);
    const job2 = dataOf<{ job: string }>(job2Start).job;

    const watched2 = await client.request<ToolCallRpcResult>("tools/call", {
      name: "host-agent.watch",
      arguments: { host, keyFile, job: job2, intervalMs: 50 },
    });
    expect(watched2.result?.isError).toBe(false);

    expect(watchResponses).toEqual(["text/event-stream", "text/event-stream", "text/event-stream"]);
    expect(agentPaths.includes("zu-svc/demos/threads-get")).toBe(true);
    expect(agentPaths.includes("zu-svc/demos/entries")).toBe(false);
    expect(agentPaths.includes("zu-svc/demos/get")).toBe(false);

    const listPage1 = await client.request<ToolCallRpcResult>("tools/call", {
      name: "host-agent.list",
      arguments: { host, keyFile, limit: 1 },
    });
    expect(listPage1.result?.isError).toBe(false);
    const jobsPage1 = listPage1.result?.structuredContent.data as { jobs: { job: string }[]; nextCursor?: string };
    expect(jobsPage1.jobs).toHaveLength(1);
    expect(typeof jobsPage1.nextCursor).toBe("string");

    const listPage2 = await client.request<ToolCallRpcResult>("tools/call", {
      name: "host-agent.list",
      arguments: { host, keyFile, limit: 1, cursor: jobsPage1.nextCursor },
    });
    expect(listPage2.result?.isError).toBe(false);
    const jobsPage2 = listPage2.result?.structuredContent.data as { jobs: { job: string }[]; nextCursor?: string };
    expect(jobsPage2.jobs).toHaveLength(1);
    expect(jobsPage2.jobs[0]?.job).not.toBe(jobsPage1.jobs[0]?.job);
  } finally {
    expect(await client.close()).toBe(0);
    await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
  }

  const readOnlyPass = JSON.stringify({ type: "cap/grant", allow: ["completion.generate"], effects: ["read"] });
  const scopedClient = startMcpHarness(["--local", "--dir", stateDir, "--pass", readOnlyPass]);
  try {
    const allowed = await scopedClient.request<ToolCallRpcResult>("tools/call", {
      name: "completion.generate",
      arguments: { shell: "bash" },
    });
    expect(allowed.result?.isError).toBe(false);

    const blocked = await scopedClient.request<ToolCallRpcResult>("tools/call", {
      name: "host.status",
      arguments: { dir: stateDir },
    });
    expect(blocked.result?.isError).toBe(true);
    expect(blocked.result?.structuredContent.error?.code).toBe("forbidden");
  } finally {
    expect(await scopedClient.close()).toBe(0);
  }
}, 45_000);

test("DaemonServerService mounts CliToolsService and executes operational commands over warm socket", async () => {
  const daemonDir = join(dir, "daemon-ops");
  mkdirSync(daemonDir, { recursive: true });
  const overlay: Layer = {
    source: "test-daemon-ops",
    patches: [
      { op: "disabled", id: "sync", disabled: true },
      { op: "disabled", id: "host", disabled: true },
      { op: "config", id: "node-storage", config: { dir: daemonDir } },
      { op: "config", id: "commands", config: { dir: daemonDir, city: "", local: true, target: "" } },
      { op: "config", id: "app-identity", config: { city: "", local: true, registerUpgrade: true } },
      { op: "config", id: "daemon", config: { idleMs: 60_000, cityInput: "" } },
    ],
  };

  const app = await boot(profiles.daemon, [overlay], { modules: buildCliModules() });
  try {
    const compExec = await tryExecViaDaemon({
      dataDir: daemonDir,
      argv: ["completion", "generate", "--shell", "fish", "--local", "--dir", daemonDir, "--json"],
      local: true,
    });
    expect(compExec?.code, compExec?.stderr.join("\n")).toBe(0);
    const compJson = JSON.parse(compExec?.stdout[0] ?? "{}") as { ok: boolean; data: { shell: string; script: string } };
    expect(compJson.ok).toBe(true);
    expect(compJson.data.shell).toBe("fish");
    expect(compJson.data.script).toContain("host-agent");

    const hostExec = await tryExecViaDaemon({
      dataDir: daemonDir,
      argv: ["host", "status", "--local", "--dir", daemonDir, "--json"],
      local: true,
    });
    expect(hostExec?.code, hostExec?.stderr.join("\n")).toBe(0);
    const hostJson = JSON.parse(hostExec?.stdout[0] ?? "{}") as { ok: boolean; data: { dir: string; dbExists: boolean } };
    expect(hostJson.ok).toBe(true);
    expect(hostJson.data.dir).toBe(daemonDir);
  } finally {
    const done = app.ctx.daemon.done;
    await app.dispose();
    await done;
  }
}, 20_000);
