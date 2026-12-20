import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { PassThrough } from "node:stream";
import { APP_CATALOG } from "@pol/bundle-cli/catalog";
import { BUILTIN_CLI_TOOL_NAMES } from "@pol/command/cli-tools";
import { encodeHeld } from "@pol/contract/identity";
import { openNodeKeyringKv, openNodeRecordDb } from "@pol/device/node-storage";
import { bodyCid, encode, recordCid, secretKeySigner, signRecord, type ValueMap } from "@pol/zu";
import { afterEach, beforeEach, expect, test } from "vitest";
import { runMcpCli, runMcpServer } from "../src/mcp.ts";

const REPO_ROOT = resolve(import.meta.dirname, "..", "..", "..");
const POL_BIN = join(REPO_ROOT, "apps", "cli", "dist", "pol.mjs");

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pol-cli-mcp-compact-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

async function seedCoordinator(dataDir: string): Promise<{
  readonly cityDid: string;
  readonly coordDid: string;
}> {
  const citySecret = new Uint8Array(32).fill(7);
  const coordSecret = new Uint8Array(32).fill(9);
  const cityDid = "did:zu:city00000000000000000001";
  const coordDid = "did:zu:coord0000000000000000001";
  const citySigner = secretKeySigner(citySecret);
  const coordSigner = secretKeySigner(coordSecret);

  const kv = openNodeKeyringKv(join(dataDir, "keys-pol-keys.sqlite"));
  try {
    await kv.batch(
      [
        [
          `account:${coordDid}`,
          encodeHeld({
            did: coordDid,
            secret: coordSecret,
            saved: 1_700_000_000_000,
            used: 1_700_000_000_000,
            name: "Coordinator",
          }),
        ],
        ["current", encode(coordDid)],
      ],
      [],
    );
  } finally {
    kv.close();
  }

  const db = openNodeRecordDb(join(dataDir, "records-pol-records.sqlite"));
  try {
    const t0 = 1_700_000_000_000;
    const joinBody: ValueMap = { who: coordDid, kind: "resident", ok: true };
    const joinH = await signRecord(
      { by: coordDid, to: cityDid, type: "city/role", key: "join-1", at: t0, body: bodyCid(joinBody) },
      coordSigner,
    );
    const joinCid = recordCid(joinH);

    const admitBody: ValueMap = { who: coordDid, kind: "resident", ok: true };
    const admitH = await signRecord(
      { by: cityDid, to: cityDid, type: "city/role", key: "admit-1", at: t0 + 1, prev: [joinCid], body: bodyCid(admitBody) },
      citySigner,
    );
    const admitCid = recordCid(admitH);

    const coordBody: ValueMap = { who: coordDid, kind: "coordinator", ok: true };
    const coordH = await signRecord(
      { by: cityDid, to: cityDid, type: "city/role", key: "coord-1", at: t0 + 2, prev: [admitCid], body: bodyCid(coordBody) },
      citySigner,
    );

    for (const { h, body } of [
      { h: joinH, body: joinBody },
      { h: admitH, body: admitBody },
      { h: coordH, body: coordBody },
    ]) {
      const bBytes = encode(body);
      const bCid = bodyCid(body).toString();
      await db.putBody(bCid, bBytes);
      await db.putRecord({
        cid: recordCid(h).toString(),
        header: encode(h),
        by: h.by,
        to: h.to ?? "",
        type: h.type,
        key: h.key,
        at: Number(h.at),
        body: bCid,
        delivery: "synced",
      });
    }
  } finally {
    db.close();
  }

  return { cityDid, coordDid };
}

interface RawMcpResponse<T = unknown> {
  readonly line: string;
  readonly parsed: {
    readonly id: number;
    readonly result?: T;
    readonly error?: { readonly code: number; readonly message: string };
  };
}

interface McpClientHarness {
  requestRaw<T = unknown>(method: string, params?: unknown): Promise<RawMcpResponse<T>>;
  request<T = unknown>(
    method: string,
    params?: unknown,
  ): Promise<{ readonly id: number; readonly result?: T; readonly error?: { readonly code: number; readonly message: string } }>;
  stderrText(): string;
  close(): Promise<number>;
}

function startMcpHarness(argv: readonly string[]): McpClientHarness {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const responses: RawMcpResponse[] = [];
  let outBuf = "";
  let errBuf = "";

  stdout.on("data", (chunk: Buffer) => {
    outBuf += chunk.toString("utf8");
    let nl = outBuf.indexOf("\n");
    while (nl >= 0) {
      const line = outBuf.slice(0, nl).trim();
      outBuf = outBuf.slice(nl + 1);
      if (line !== "") {
        responses.push({
          line,
          parsed: JSON.parse(line) as RawMcpResponse["parsed"],
        });
      }
      nl = outBuf.indexOf("\n");
    }
  });

  stderr.on("data", (chunk: Buffer) => {
    errBuf += chunk.toString("utf8");
  });

  const serverPromise = runMcpCli(argv, { stdin, stdout, stderr });
  let nextId = 1;

  const waitForCount = async (count: number): Promise<void> => {
    const start = Date.now();
    while (responses.length < count) {
      if (Date.now() - start > 15_000) {
        throw new Error(`timed out waiting for ${count} MCP responses (got ${responses.length}; stderr=${errBuf})`);
      }
      await new Promise((r) => setTimeout(r, 10));
    }
  };

  return {
    async requestRaw<T = unknown>(method: string, params?: unknown): Promise<RawMcpResponse<T>> {
      const id = nextId++;
      const expectedIndex = responses.length;
      stdin.write(
        `${JSON.stringify({
          jsonrpc: "2.0",
          id,
          method,
          ...(params !== undefined ? { params } : {}),
        })}\n`,
      );
      await waitForCount(expectedIndex + 1);
      return responses[expectedIndex] as RawMcpResponse<T>;
    },
    async request<T = unknown>(method: string, params?: unknown) {
      const raw = await this.requestRaw<T>(method, params);
      return raw.parsed;
    },
    stderrText(): string {
      return errBuf;
    },
    async close(): Promise<number> {
      stdin.end();
      return serverPromise;
    },
  };
}

interface ToolCallRpcResult {
  readonly isError: boolean;
  readonly content: readonly { readonly type: "text"; readonly text: string }[];
  readonly structuredContent: {
    readonly ok: boolean;
    readonly dryRun?: boolean;
    readonly data?: Record<string, unknown>;
    readonly meta?: Record<string, unknown>;
    readonly approval?: { readonly token: string };
    readonly error?: {
      readonly code: string;
      readonly field?: string;
      readonly retryable: boolean;
      readonly messageKey: string;
      readonly nextStep?: string;
    };
  };
}

function toolData<T>(res: { readonly result?: ToolCallRpcResult }): T {
  const data = res.result?.structuredContent.data;
  if (data === undefined) {
    throw new Error("Expected structuredContent.data to be defined");
  }
  return data as T;
}

test("--compact tools/list exposes exactly 3 meta-tools in <= 2500 bytes and supports full progressive Agent workflow", async () => {
  const { cityDid } = await seedCoordinator(dir);
  const client = startMcpHarness(["--local", "--dir", dir, "--city", cityDid, "--compact"]);

  try {
    await client.request("initialize", { protocolVersion: "2025-03-26" });

    const listRaw = await client.requestRaw<{
      tools: {
        name: string;
        description: string;
        inputSchema: { type: string; properties?: Record<string, unknown>; required?: string[] };
        annotations: { readOnlyHint: boolean; destructiveHint: boolean };
      }[];
    }>("tools/list");

    const byteLength = Buffer.byteLength(listRaw.line, "utf8");
    expect(byteLength).toBeLessThanOrEqual(2_500);

    const tools = listRaw.parsed.result?.tools ?? [];
    expect(tools.map((t) => t.name)).toEqual(["pol.apps", "pol.describe", "pol.call"]);
    expect(tools[0]?.annotations).toEqual({ readOnlyHint: true, destructiveHint: false });
    expect(tools[1]?.annotations).toEqual({ readOnlyHint: true, destructiveHint: false });
    expect(tools[2]?.annotations).toEqual({ readOnlyHint: false, destructiveHint: true });
    expect(tools[1]?.inputSchema.required).toEqual(["app"]);
    expect(tools[2]?.inputSchema.required).toEqual(["tool"]);

    const allAppsRes = await client.request<ToolCallRpcResult>("tools/call", {
      name: "pol.apps",
      arguments: {},
    });
    expect(allAppsRes.result?.isError).toBe(false);
    const allAppsData = allAppsRes.result?.structuredContent.data as {
      totalApps: number;
      apps: {
        app: string;
        group: string;
        title: string;
        summary: string;
        commands: { name: string; effect: string; confirm?: boolean; doc: string }[];
      }[];
    };
    const expectedApps = [...APP_CATALOG.map(({ app }) => app), ...BUILTIN_CLI_TOOL_NAMES, "board"].sort();
    expect(allAppsData.totalApps).toBe(expectedApps.length);
    expect(allAppsData.apps.map(({ app }) => app).sort()).toEqual(expectedApps);
    expect(allAppsData.apps.find((entry) => entry.app === "board")?.commands).toContainEqual(
      expect.objectContaining({ name: "snapshot", effect: "read" }),
    );
    const vaultApp = allAppsData.apps.find((entry) => entry.app === "vault");
    expect(vaultApp?.commands.find((cmd) => cmd.name === "rotateKey")?.confirm).toBe(true);
    const notesApp = allAppsData.apps.find((entry) => entry.app === "notes");
    expect(notesApp?.commands.map((cmd) => cmd.name).sort()).toEqual(["get", "list", "remove", "write"]);
    expect(notesApp?.commands.find((cmd) => cmd.name === "write")?.confirm).toBeUndefined();
    expect(notesApp?.commands.find((cmd) => cmd.name === "remove")?.confirm).toBe(true);

    const filteredAppsRes = await client.request<ToolCallRpcResult>("tools/call", {
      name: "pol.apps",
      arguments: { query: "PERSONAL SIGNED NOTES" },
    });
    expect(filteredAppsRes.result?.isError).toBe(false);
    const filteredAppsData = filteredAppsRes.result?.structuredContent.data as {
      totalApps: number;
      apps: { app: string }[];
    };
    expect(filteredAppsData.totalApps).toBe(1);
    expect(filteredAppsData.apps.map((entry) => entry.app)).toEqual(["notes"]);

    const cmdQueryRes = await client.request<ToolCallRpcResult>("tools/call", {
      name: "pol.apps",
      arguments: { query: "rotatekey" },
    });
    expect(cmdQueryRes.result?.isError).toBe(false);
    expect(
      ((cmdQueryRes.result?.structuredContent.data as { apps: { app: string }[] } | undefined)?.apps ?? []).map((a) => a.app),
    ).toContain("vault");

    const describeNotes = await client.request<ToolCallRpcResult>("tools/call", {
      name: "pol.describe",
      arguments: { app: "notes" },
    });
    expect(describeNotes.result?.isError).toBe(false);
    const notesDescData = describeNotes.result?.structuredContent.data as {
      app: string;
      tools: {
        name: string;
        description: string;
        effect: string;
        confirm: boolean;
        inputSchema: { properties?: Record<string, { type?: string }> };
        outputSchema?: Record<string, unknown>;
      }[];
    };
    expect(notesDescData.app).toBe("notes");
    expect(notesDescData.tools.map((t) => t.name).sort()).toEqual(["notes.get", "notes.list", "notes.remove", "notes.write"]);
    const notesListTool = notesDescData.tools.find((t) => t.name === "notes.list");
    expect(notesListTool?.effect).toBe("read");
    expect(notesListTool?.confirm).toBe(false);
    expect(notesListTool?.inputSchema.properties?._fields?.type).toBe("string");
    expect(notesListTool?.inputSchema.properties?._maxItems?.type).toBe("integer");
    expect(notesListTool?.inputSchema.properties?._dryRun).toBeUndefined();
    expect(notesListTool?.outputSchema).toBeDefined();

    const describeWriteExplicit = await client.request<ToolCallRpcResult>("tools/call", {
      name: "pol.describe",
      arguments: { app: "notes", command: "write" },
    });
    expect(describeWriteExplicit.result?.isError).toBe(false);
    const writeDescTools = toolData<{
      command?: string;
      tools: {
        name: string;
        effect: string;
        confirm: boolean;
        inputSchema: { properties?: Record<string, { type?: string }>; required?: string[] };
        outputSchema?: Record<string, unknown>;
      }[];
    }>(describeWriteExplicit).tools;
    expect(writeDescTools).toHaveLength(1);
    expect(writeDescTools[0]?.name).toBe("notes.write");
    expect(writeDescTools[0]?.effect).toBe("write");
    expect(writeDescTools[0]?.confirm).toBe(false);
    expect(writeDescTools[0]?.inputSchema.required).toContain("text");
    expect(writeDescTools[0]?.inputSchema.properties?._dryRun?.type).toBe("boolean");
    expect(writeDescTools[0]?.inputSchema.properties?._idempotencyKey?.type).toBe("string");
    expect(writeDescTools[0]?.inputSchema.properties?._fields?.type).toBe("string");
    expect(writeDescTools[0]?.inputSchema.properties?._maxItems?.type).toBe("integer");
    expect(writeDescTools[0]?.outputSchema).toBeDefined();

    const describeWriteDotted = await client.request<ToolCallRpcResult>("tools/call", {
      name: "pol.describe",
      arguments: { app: "notes.write" },
    });
    expect(describeWriteDotted.result?.isError).toBe(false);
    expect(describeWriteDotted.result?.structuredContent).toEqual(describeWriteExplicit.result?.structuredContent);

    const dryWrite = await client.request<ToolCallRpcResult>("tools/call", {
      name: "pol.call",
      arguments: {
        tool: "notes.write",
        arguments: { text: "Compact dry run" },
        _dryRun: true,
      },
    });
    expect(dryWrite.result?.isError).toBe(false);
    expect(dryWrite.result?.structuredContent).toEqual({
      ok: true,
      dryRun: true,
      data: {
        app: "notes",
        command: "write",
        effect: "write",
        confirm: false,
        args: { text: "Compact dry run" },
      },
    });

    const emptyCheck = await client.request<ToolCallRpcResult>("tools/call", {
      name: "pol.call",
      arguments: { tool: "notes.list" },
    });
    expect(emptyCheck.result?.isError).toBe(false);
    expect(toolData<{ notes: unknown[] }>(emptyCheck).notes).toEqual([]);

    const liveWrite1 = await client.request<ToolCallRpcResult>("tools/call", {
      name: "pol.call",
      arguments: {
        tool: "notes.write",
        arguments: { text: "First compact note" },
        _idempotencyKey: "compact-k1",
      },
    });
    expect(liveWrite1.result?.isError).toBe(false);
    expect(liveWrite1.result?.structuredContent).toEqual({ ok: true, data: { written: true, key: expect.any(String) } });

    const replayWrite1 = await client.request<ToolCallRpcResult>("tools/call", {
      name: "pol.call",
      arguments: {
        tool: "notes.write",
        arguments: { text: "First compact note" },
        _idempotencyKey: "compact-k1",
      },
    });
    expect(replayWrite1.result?.isError).toBe(false);
    expect(replayWrite1.result?.structuredContent).toEqual(liveWrite1.result?.structuredContent);

    const conflictWrite1 = await client.request<ToolCallRpcResult>("tools/call", {
      name: "pol.call",
      arguments: {
        tool: "notes.write",
        arguments: { text: "Tampered compact note" },
        _idempotencyKey: "compact-k1",
      },
    });
    expect(conflictWrite1.result?.isError).toBe(true);
    expect(conflictWrite1.result?.structuredContent.error?.code).toBe("conflict");

    const liveWrite2 = await client.request<ToolCallRpcResult>("tools/call", {
      name: "pol.call",
      arguments: {
        tool: "notes.write",
        arguments: { text: "Second compact note" },
        _idempotencyKey: "compact-k2",
      },
    });
    expect(liveWrite2.result?.isError).toBe(false);

    const shapedList = await client.request<ToolCallRpcResult>("tools/call", {
      name: "pol.call",
      arguments: {
        tool: "notes.list",
        _fields: "key,text",
        _maxItems: 1,
      },
    });
    expect(shapedList.result?.isError).toBe(false);
    expect(shapedList.result?.structuredContent.meta).toEqual({
      fields: ["key", "text"],
      maxItems: 1,
      nextCursor: "1",
      truncated: true,
      truncatedArrays: {
        notes: { shown: 1, total: 2 },
      },
    });
    const shapedNotes = toolData<{ notes: Record<string, unknown>[] }>(shapedList).notes;
    expect(shapedNotes).toHaveLength(1);
    expect(Object.keys(shapedNotes[0] ?? {}).sort()).toEqual(["key", "text"]);

    const shapedListPage2 = await client.request<ToolCallRpcResult>("tools/call", {
      name: "pol.call",
      arguments: {
        tool: "notes.list",
        _fields: "key,text",
        _maxItems: 1,
        _cursor: 1,
      },
    });
    expect(shapedListPage2.result?.isError).toBe(false);
    expect(shapedListPage2.result?.structuredContent.meta).toEqual({
      fields: ["key", "text"],
      maxItems: 1,
      cursor: 1,
      truncated: true,
      truncatedArrays: {
        notes: { shown: 1, total: 2 },
      },
    });
    const shapedNotesPage2 = toolData<{ notes: Record<string, unknown>[] }>(shapedListPage2).notes;
    expect(shapedNotesPage2).toHaveLength(1);
    expect(shapedNotesPage2[0]?.key).not.toBe(shapedNotes[0]?.key);

    const innerWinsDryRun = await client.request<ToolCallRpcResult>("tools/call", {
      name: "pol.call",
      arguments: {
        tool: "notes.write",
        arguments: { text: "Inner dryRun wins", _dryRun: true },
        _dryRun: false,
      },
    });
    expect(innerWinsDryRun.result?.isError).toBe(false);
    expect(innerWinsDryRun.result?.structuredContent.dryRun).toBe(true);

    const rotateApproval = await client.request<ToolCallRpcResult>("tools/call", {
      name: "pol.call",
      arguments: { tool: "vault.rotateKey" },
    });
    expect(rotateApproval.result?.isError).toBe(true);
    expect(rotateApproval.result?.structuredContent.error?.code).toBe("needs_approval");
    expect(typeof rotateApproval.result?.structuredContent.approval?.token).toBe("string");
    expect(rotateApproval.result?.structuredContent.error?.nextStep).toContain("pol resume ");

    const directInCompact = await client.request<ToolCallRpcResult>("tools/call", {
      name: "notes.list",
      arguments: { _maxItems: 1 },
    });
    expect(directInCompact.result?.isError).toBe(false);
    expect(toolData<{ notes: unknown[] }>(directInCompact).notes.length).toBe(1);

    const recursiveCall = await client.request<ToolCallRpcResult>("tools/call", {
      name: "pol.call",
      arguments: { tool: "pol.call", arguments: { tool: "notes.list" } },
    });
    expect(recursiveCall.result?.isError).toBe(true);
    expect(recursiveCall.result?.structuredContent.error?.code).toBe("invalid");

    const missingAppDesc = await client.request<ToolCallRpcResult>("tools/call", {
      name: "pol.describe",
      arguments: { app: "no-such-app" },
    });
    expect(missingAppDesc.result?.isError).toBe(true);
    expect(missingAppDesc.result?.structuredContent.error?.code).toBe("not_found");

    const missingCmdDesc = await client.request<ToolCallRpcResult>("tools/call", {
      name: "pol.describe",
      arguments: { app: "notes", command: "no-such-cmd" },
    });
    expect(missingCmdDesc.result?.isError).toBe(true);
    expect(missingCmdDesc.result?.structuredContent.error?.code).toBe("not_found");
  } finally {
    expect(await client.close()).toBe(0);
  }
});

test("meta-tools pol.apps, pol.describe, and pol.call also work via tools/call in non-compact mode", async () => {
  const { cityDid } = await seedCoordinator(dir);
  const client = startMcpHarness(["--local", "--dir", dir, "--city", cityDid]);

  try {
    const fullListRaw = await client.requestRaw<{ tools: { name: string }[] }>("tools/list");
    expect(Buffer.byteLength(fullListRaw.line, "utf8")).toBeGreaterThan(200_000);
    expect(fullListRaw.parsed.result?.tools.some((t) => t.name.startsWith("pol."))).toBe(false);

    const appsRes = await client.request<ToolCallRpcResult>("tools/call", {
      name: "pol.apps",
      arguments: { query: "bulletin" },
    });
    expect(appsRes.result?.isError).toBe(false);
    expect(toolData<{ apps: { app: string }[] }>(appsRes).apps.map((a) => a.app)).toContain("bulletin");

    const descRes = await client.request<ToolCallRpcResult>("tools/call", {
      name: "pol.describe",
      arguments: { app: "bulletin", command: "list" },
    });
    expect(descRes.result?.isError).toBe(false);

    const callRes = await client.request<ToolCallRpcResult>("tools/call", {
      name: "pol.call",
      arguments: { tool: "bulletin.list" },
    });
    expect(callRes.result?.isError).toBe(false);
    expect(callRes.result?.structuredContent.ok).toBe(true);
  } finally {
    expect(await client.close()).toBe(0);
  }
});

test("--apps filters tools/list, resources/list, resources/read, meta-tools, and blocks disallowed tools/call with forbidden", async () => {
  const { cityDid } = await seedCoordinator(dir);
  const client = startMcpHarness(["--local", "--dir", dir, "--city", cityDid, "--apps", " notes , bulletin "]);

  try {
    const listedTools = await client.request<{ tools: { name: string }[] }>("tools/list");
    const toolApps = [...new Set((listedTools.result?.tools ?? []).map((t) => t.name.split(".")[0] ?? ""))].sort();
    expect(toolApps).toEqual(["bulletin", "notes"]);

    const listedResources = await client.request<{ resources: { uri: string }[] }>("resources/list");
    expect((listedResources.result?.resources ?? []).map((r) => r.uri)).toEqual([
      "pol://apps",
      "pol://schema/bulletin",
      "pol://schema/notes",
    ]);

    const readCatalog = await client.request<{ contents: { text: string }[] }>("resources/read", { uri: "pol://apps" });
    const catalogApps = (JSON.parse(readCatalog.result?.contents[0]?.text ?? "{}") as { apps: { app: string }[] }).apps.map(
      (entry) => entry.app,
    );
    expect(catalogApps).toEqual(["bulletin", "notes"]);

    const readNotes = await client.request<{ contents: { uri: string }[] }>("resources/read", { uri: "pol://schema/notes" });
    expect(readNotes.result?.contents[0]?.uri).toBe("pol://schema/notes");

    const readDisallowed = await client.request("resources/read", { uri: "pol://schema/events" });
    expect(readDisallowed.error?.code).toBe(-32602);

    const appsMeta = await client.request<ToolCallRpcResult>("tools/call", {
      name: "pol.apps",
      arguments: {},
    });
    expect(appsMeta.result?.isError).toBe(false);
    expect(toolData<{ apps: { app: string }[] }>(appsMeta).apps.map((a) => a.app)).toEqual(["bulletin", "notes"]);

    const describeBlocked = await client.request<ToolCallRpcResult>("tools/call", {
      name: "pol.describe",
      arguments: { app: "events" },
    });
    expect(describeBlocked.result?.isError).toBe(true);
    expect(describeBlocked.result?.structuredContent.error?.code).toBe("forbidden");

    const directBlocked = await client.request<ToolCallRpcResult>("tools/call", {
      name: "events.list",
      arguments: {},
    });
    expect(directBlocked.result?.isError).toBe(true);
    expect(directBlocked.result?.structuredContent.error?.code).toBe("forbidden");
    expect(directBlocked.result?.structuredContent.error?.retryable).toBe(false);

    const metaCallBlocked = await client.request<ToolCallRpcResult>("tools/call", {
      name: "pol.call",
      arguments: { tool: "events.list" },
    });
    expect(metaCallBlocked.result?.isError).toBe(true);
    expect(metaCallBlocked.result?.structuredContent.error?.code).toBe("forbidden");

    const allowedCall = await client.request<ToolCallRpcResult>("tools/call", {
      name: "notes.list",
      arguments: {},
    });
    expect(allowedCall.result?.isError).toBe(false);
  } finally {
    expect(await client.close()).toBe(0);
  }
});

test("plugin settings follow the command scope in MCP discovery", async () => {
  const pass = JSON.stringify({ type: "cap/grant", allow: ["services.status"] });
  const client = startMcpHarness(["--local", "--dir", dir, "--compact", "--pass", pass]);
  try {
    const catalog = await client.request<ToolCallRpcResult>("tools/call", { name: "pol.apps", arguments: {} });
    expect(catalog.result?.structuredContent.data).toMatchObject({ apps: [{ app: "services", settings: ["status"] }] });
    const detail = await client.request<ToolCallRpcResult>("tools/call", { name: "pol.describe", arguments: { app: "services" } });
    expect(detail.result?.structuredContent.data).toMatchObject({ settings: ["status"], tools: [{ name: "services.status" }] });
    const resource = await client.request<{ contents: { text: string }[] }>("resources/read", { uri: "pol://schema/services" });
    expect(JSON.parse(resource.result?.contents[0]?.text ?? "{}")).toMatchObject({ settings: ["status"] });
  } finally {
    expect(await client.close()).toBe(0);
  }
});

test("--apps strictly intersects with --pass in both directions without widening permissions", async () => {
  const { cityDid } = await seedCoordinator(dir);
  const notesOnlyPass = JSON.stringify({ type: "cap/grant", allow: ["notes.*"] });
  const client = startMcpHarness(["--local", "--dir", dir, "--city", cityDid, "--apps=notes,bulletin", "--pass", notesOnlyPass]);

  try {
    const listedTools = await client.request<{ tools: { name: string }[] }>("tools/list");
    const toolApps = [...new Set((listedTools.result?.tools ?? []).map((t) => t.name.split(".")[0] ?? ""))];
    expect(toolApps).toEqual(["notes"]);

    const listedResources = await client.request<{ resources: { uri: string }[] }>("resources/list");
    expect((listedResources.result?.resources ?? []).map((r) => r.uri)).toEqual(["pol://apps", "pol://schema/notes"]);

    const appsMeta = await client.request<ToolCallRpcResult>("tools/call", {
      name: "pol.apps",
      arguments: {},
    });
    expect(toolData<{ apps: { app: string }[] }>(appsMeta).apps.map((a) => a.app)).toEqual(["notes"]);

    const describeBulletin = await client.request<ToolCallRpcResult>("tools/call", {
      name: "pol.describe",
      arguments: { app: "bulletin" },
    });
    expect(describeBulletin.result?.isError).toBe(true);
    expect(describeBulletin.result?.structuredContent.error?.code).toBe("forbidden");

    const directBulletinPost = await client.request<ToolCallRpcResult>("tools/call", {
      name: "bulletin.post",
      arguments: { text: "Should fail" },
    });
    expect(directBulletinPost.result?.isError).toBe(true);
    expect(directBulletinPost.result?.structuredContent.error?.code).toBe("forbidden");

    const compactBulletinPost = await client.request<ToolCallRpcResult>("tools/call", {
      name: "pol.call",
      arguments: { tool: "bulletin.post", arguments: { text: "Should fail" } },
    });
    expect(compactBulletinPost.result?.isError).toBe(true);
    expect(compactBulletinPost.result?.structuredContent.error?.code).toBe("forbidden");
  } finally {
    expect(await client.close()).toBe(0);
  }

  const widePass = JSON.stringify({ type: "cap/grant", allow: ["*.*"] });
  const reverseClient = startMcpHarness(["--local", "--dir", dir, "--city", cityDid, "--apps", "notes", "--compact", "--pass", widePass]);

  try {
    const appsMeta = await reverseClient.request<ToolCallRpcResult>("tools/call", {
      name: "pol.apps",
      arguments: {},
    });
    expect(toolData<{ apps: { app: string }[] }>(appsMeta).apps.map((a) => a.app)).toEqual(["notes"]);

    const blockedBulletin = await reverseClient.request<ToolCallRpcResult>("tools/call", {
      name: "pol.call",
      arguments: { tool: "bulletin.list" },
    });
    expect(blockedBulletin.result?.isError).toBe(true);
    expect(blockedBulletin.result?.structuredContent.error?.code).toBe("forbidden");
  } finally {
    expect(await reverseClient.close()).toBe(0);
  }
});

test("runMcpCli and runMcpServer validate --apps and document --apps and --compact in --help", async () => {
  const helpOut: string[] = [];
  const helpErr: string[] = [];
  const helpStdout = new PassThrough();
  const helpStderr = new PassThrough();
  helpStdout.on("data", (c: Buffer) => helpOut.push(c.toString("utf8")));
  helpStderr.on("data", (c: Buffer) => helpErr.push(c.toString("utf8")));
  expect(await runMcpCli(["--help"], { stdout: helpStdout, stderr: helpStderr })).toBe(0);
  expect(helpOut.join("")).toContain("--apps <a,b,c>");
  expect(helpOut.join("")).toContain("--compact");
  expect(helpErr.join("")).toBe("");

  for (const badArgv of [
    ["--apps"],
    ["--apps", ""],
    ["--apps", "   "],
    ["--apps=notes,"],
    ["--apps", ",notes"],
    ["--apps", "notes\u0000"],
  ]) {
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    let errText = "";
    stderr.on("data", (c: Buffer) => {
      errText += c.toString("utf8");
    });
    const code = await runMcpCli(["--local", "--dir", dir, ...badArgv], { stdin, stdout, stderr });
    expect(code).toBe(2);
    expect(errText).toContain("--apps");
  }

  const unknownStdin = new PassThrough();
  const unknownStdout = new PassThrough();
  const unknownStderr = new PassThrough();
  let unknownErrText = "";
  unknownStderr.on("data", (c: Buffer) => {
    unknownErrText += c.toString("utf8");
  });
  const unknownCode = await runMcpCli(["--local", "--dir", dir, "--apps", "notes,no-such-app"], {
    stdin: unknownStdin,
    stdout: unknownStdout,
    stderr: unknownStderr,
  });
  expect(unknownCode).toBe(2);
  expect(unknownErrText).toContain('"no-such-app"');
  expect(unknownErrText).toContain("Available apps:");

  const emptyServerStderr = new PassThrough();
  let emptyServerErrText = "";
  emptyServerStderr.on("data", (c: Buffer) => {
    emptyServerErrText += c.toString("utf8");
  });
  expect(await runMcpServer({ local: true, dir, apps: [], stderr: emptyServerStderr })).toBe(2);
  expect(emptyServerErrText).toContain("--apps");

  if (existsSync(POL_BIN)) {
    const compactRun = spawnSync(process.execPath, [POL_BIN, "mcp", "--local", "--dir", dir, "--compact"], {
      cwd: REPO_ROOT,
      input: `${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" })}\n`,
      encoding: "utf8",
    });
    expect(compactRun.status).toBe(0);
    const compactLine = compactRun.stdout.trim();
    expect(Buffer.byteLength(compactLine, "utf8")).toBeLessThanOrEqual(2_500);
    const parsedCompact = JSON.parse(compactLine) as { result: { tools: { name: string }[] } };
    expect(parsedCompact.result.tools.map((t) => t.name)).toEqual(["pol.apps", "pol.describe", "pol.call"]);

    const badAppsRun = spawnSync(process.execPath, [POL_BIN, "mcp", "--local", "--dir", dir, "--apps", "no-such-app"], {
      cwd: REPO_ROOT,
      input: "",
      encoding: "utf8",
    });
    expect(badAppsRun.status).toBe(2);
    expect(badAppsRun.stderr).toContain('"no-such-app"');
  }
});
