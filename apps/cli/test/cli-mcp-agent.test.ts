import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { promisify } from "node:util";
import { APP_CATALOG } from "@pol/bundle-cli/catalog";
import { BUILTIN_CLI_TOOL_NAMES } from "@pol/command/cli-tools";
import { encodeHeld } from "@pol/contract/identity";
import { openNodeKeyringKv, openNodeRecordDb } from "@pol/device/node-storage";
import { bodyCid, encode, recordCid, secretKeySigner, signRecord, type ValueMap } from "@pol/zu";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { runCommandCli } from "../src/command.ts";
import { runMcpCli } from "../src/mcp.ts";

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pol-cli-mcp-agent-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

async function seedUser(
  dataDir: string,
  role: "coordinator" | "resident" = "coordinator",
): Promise<{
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
      ...(role === "coordinator" ? [{ h: coordH, body: coordBody }] : []),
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
  const responses: unknown[] = [];
  let buf = "";

  stdout.on("data", (chunk: Buffer) => {
    buf += chunk.toString("utf8");
    let nl = buf.indexOf("\n");
    while (nl >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (line !== "") responses.push(JSON.parse(line));
      nl = buf.indexOf("\n");
    }
  });

  const serverPromise = runMcpCli(argv, { stdin, stdout, stderr });
  let nextId = 1;

  const waitForCount = async (count: number): Promise<void> => {
    const start = Date.now();
    while (responses.length < count) {
      if (Date.now() - start > 15_000) {
        throw new Error(`timed out waiting for ${count} MCP responses (got ${responses.length})`);
      }
      await new Promise((r) => setTimeout(r, 10));
    }
  };

  return {
    async request<T = unknown>(method: string, params?: unknown) {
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
      return responses[expectedIndex] as {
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

interface ToolCallRpcResult {
  readonly isError: boolean;
  readonly content: readonly { readonly type: "text"; readonly text: string }[];
  readonly structuredContent: {
    readonly ok: boolean;
    readonly dryRun?: boolean;
    readonly data?: Record<string, unknown>;
    readonly meta?: Record<string, unknown>;
    readonly error?: {
      readonly code: string;
      readonly field?: string;
      readonly retryable: boolean;
      readonly messageKey: string;
      readonly nextStep?: string;
    };
  };
}

test("a signed-in assistant retry reaches the command without exposing its SQLite store", async () => {
  const { cityDid } = await seedUser(dir);
  const output: string[] = [];
  const io = { stdout: (line: string) => output.push(line), stderr: (line: string) => output.push(line) };
  const args = ["demos", "resume", "--local", "--city", cityDid, "--dir", dir, "--json", "--job", "missing", "--seq", "3"];
  expect(await runCommandCli([...args, "--idempotency-key", "retry-missing"], io)).toBe(1);
  expect(JSON.parse(output.join(""))).toMatchObject({ ok: false, error: { code: "not_found" } });
});

test("a guarded Post command reuses the saved receipt across CLI and MCP", async () => {
  const { cityDid } = await seedUser(dir);
  const output: string[] = [];
  const io = { stdout: (line: string) => output.push(line), stderr: (line: string) => output.push(line) };
  const device = ["--local", "--city", cityDid, "--dir", dir];
  expect(await runCommandCli(["post", "create", ...device, "--json", "--text", "Draft", "--idempotency-key", "first"], io)).toBe(0);
  const first = JSON.parse(output.join(""));
  expect(first).toMatchObject({ ok: true, data: { id: expect.any(String) } });
  const client = startMcpHarness(device);
  try {
    const create = (text: string) =>
      client.request<ToolCallRpcResult>("tools/call", { name: "post.create", arguments: { text, _idempotencyKey: "first" } });
    expect((await create("Draft")).result?.structuredContent).toMatchObject(first);
    expect((await create("Changed")).result?.structuredContent.error?.code).toBe("conflict");
  } finally {
    expect(await client.close()).toBe(0);
  }
});

test("CLI and MCP expose the choices for optional string fields and reject invalid previews", async () => {
  const output: string[] = [];
  const args = ["poap", "issue", "--local", "--json", "--dir", dir, "--dry-run", "--title", "Badge", "--frame"];
  const io = { stdout: (line: string) => output.push(line), stderr: (line: string) => output.push(line) };
  expect(await runCommandCli([...args, "unknownChoice"], io)).not.toBe(0);
  expect(JSON.parse(output.join(""))).toMatchObject({
    ok: false,
    error: { code: "invalid", messageKey: expect.stringContaining("frame") },
  });
  output.length = 0;
  expect(await runCommandCli([...args, "badge"], io)).toBe(0);
  expect(JSON.parse(output.join(""))).toMatchObject({
    dryRun: true,
    data: { schema: { inputSchema: { properties: { frame: { enum: ["stamp", "badge", "date"] } } } } },
  });

  const client = startMcpHarness(["--local", "--dir", dir]);
  try {
    const list = await client.request<{ tools: { name: string; inputSchema: unknown }[] }>("tools/list");
    expect(list.result?.tools.find((t) => t.name === "poap.issue")?.inputSchema).toMatchObject({
      properties: { frame: { enum: ["stamp", "badge", "date"] } },
    });
    const preview = await client.request<ToolCallRpcResult>("tools/call", {
      name: "poap.issue",
      arguments: { title: "Badge", frame: "unknownChoice", _dryRun: true },
    });
    expect(preview.result?.structuredContent).toMatchObject({
      ok: false,
      error: { code: "invalid", messageKey: expect.stringContaining("frame") },
    });
  } finally {
    await client.close();
  }
});

test("MCP tools expose meta-arguments and execute _dryRun without mutating state or creating approvals", async () => {
  const { cityDid } = await seedUser(dir);
  const client = startMcpHarness(["--local", "--dir", dir, "--city", cityDid]);

  try {
    const init = await client.request<{ capabilities: { tools: unknown; resources: unknown } }>("initialize", {
      protocolVersion: "2025-03-26",
    });
    expect(init.result?.capabilities.tools).toEqual({ listChanged: true });
    expect(init.result?.capabilities.resources).toEqual({ listChanged: true });

    const list = await client.request<{
      tools: { name: string; inputSchema: { properties?: Record<string, { type?: string }> } }[];
    }>("tools/list");
    const readTool = list.result?.tools.find((t) => t.name === "notes.list");
    const writeTool = list.result?.tools.find((t) => t.name === "notes.write");
    const confirmWriteTool = list.result?.tools.find((t) => t.name === "vault.rotateKey");

    expect(readTool?.inputSchema.properties?._fields?.type).toBe("string");
    expect(readTool?.inputSchema.properties?._maxItems?.type).toBe("integer");
    expect(readTool?.inputSchema.properties?._cursor?.type).toBe("integer");
    expect(readTool?.inputSchema.properties?._dryRun).toBeUndefined();
    expect(readTool?.inputSchema.properties?._idempotencyKey).toBeUndefined();

    expect(writeTool?.inputSchema.properties?._fields?.type).toBe("string");
    expect(writeTool?.inputSchema.properties?._maxItems?.type).toBe("integer");
    expect(writeTool?.inputSchema.properties?._cursor?.type).toBe("integer");
    expect(writeTool?.inputSchema.properties?._idempotencyKey?.type).toBe("string");
    expect(writeTool?.inputSchema.properties?._dryRun?.type).toBe("boolean");
    expect(confirmWriteTool?.inputSchema.properties?._dryRun?.type).toBe("boolean");

    const dryWrite = await client.request<ToolCallRpcResult>("tools/call", {
      name: "notes.write",
      arguments: { text: "Dry run only", _dryRun: true, _idempotencyKey: "k-dry" },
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
        args: { text: "Dry run only" },
      },
    });
    expect(JSON.parse(dryWrite.result?.content[0]?.text ?? "{}")).toEqual(dryWrite.result?.structuredContent);

    const notesAfterDryWrite = await client.request<ToolCallRpcResult>("tools/call", {
      name: "notes.list",
      arguments: {},
    });
    expect(notesAfterDryWrite.result?.isError).toBe(false);
    expect((notesAfterDryWrite.result?.structuredContent.data as { notes?: unknown[] } | undefined)?.notes).toEqual([]);

    const dryRotate = await client.request<ToolCallRpcResult>("tools/call", {
      name: "vault.rotateKey",
      arguments: { _dryRun: true },
    });
    expect(dryRotate.result?.isError).toBe(false);
    expect(dryRotate.result?.structuredContent).toEqual({
      ok: true,
      dryRun: true,
      data: {
        app: "vault",
        command: "rotateKey",
        effect: "write",
        confirm: true,
        args: {},
      },
    });
    expect(existsSync(join(dir, "approvals"))).toBe(false);
    expect(existsSync(join(dir, "approval-secret.key"))).toBe(false);

    const missingArgDryRun = await client.request<ToolCallRpcResult>("tools/call", {
      name: "notes.write",
      arguments: { _dryRun: true },
    });
    expect(missingArgDryRun.result?.isError).toBe(true);
    expect(missingArgDryRun.result?.structuredContent.error?.code).toBe("invalid");
    expect(missingArgDryRun.result?.structuredContent.error?.field).toBe("text");

    const wrongTypeDryRun = await client.request<ToolCallRpcResult>("tools/call", {
      name: "notes.write",
      arguments: { text: 42, _dryRun: true },
    });
    expect(wrongTypeDryRun.result?.isError).toBe(true);
    expect(wrongTypeDryRun.result?.structuredContent.error?.code).toBe("invalid");
    expect(wrongTypeDryRun.result?.structuredContent.error?.field).toBe("text");

    const badDryRunFlag = await client.request<ToolCallRpcResult>("tools/call", {
      name: "notes.write",
      arguments: { text: "bad flag", _dryRun: "yes" },
    });
    expect(badDryRunFlag.result?.isError).toBe(true);
    expect(badDryRunFlag.result?.structuredContent.error?.code).toBe("invalid");
    expect(badDryRunFlag.result?.structuredContent.error?.field).toBe("_dryRun");
  } finally {
    expect(await client.close()).toBe(0);
  }
});

test("MCP _dryRun respects --pass authorization before validating arguments", async () => {
  const { cityDid } = await seedUser(dir);
  const readOnlyPass = JSON.stringify({ type: "cap/grant", allow: ["notes.*"], effects: ["read"] });
  const client = startMcpHarness(["--local", "--dir", dir, "--city", cityDid, "--pass", readOnlyPass]);

  try {
    const deniedWithValidArgs = await client.request<ToolCallRpcResult>("tools/call", {
      name: "notes.write",
      arguments: { text: "Forbidden write", _dryRun: true },
    });
    expect(deniedWithValidArgs.result?.isError).toBe(true);
    expect(deniedWithValidArgs.result?.structuredContent.error?.code).toBe("forbidden");

    const deniedWithMissingArgs = await client.request<ToolCallRpcResult>("tools/call", {
      name: "notes.write",
      arguments: { _dryRun: true },
    });
    expect(deniedWithMissingArgs.result?.isError).toBe(true);
    expect(deniedWithMissingArgs.result?.structuredContent.error?.code).toBe("forbidden");
  } finally {
    expect(await client.close()).toBe(0);
  }
});

test("MCP _fields and _maxItems shape notes.list output, emit truncation meta, and reject invalid values", async () => {
  const { cityDid } = await seedUser(dir);
  const client = startMcpHarness(["--local", "--dir", dir, "--city", cityDid]);

  try {
    for (const text of ["First note", "Second note", "Third note"]) {
      const wrote = await client.request<ToolCallRpcResult>("tools/call", {
        name: "notes.write",
        arguments: { text },
      });
      expect(wrote.result?.isError).toBe(false);
    }

    const unshaped = await client.request<ToolCallRpcResult>("tools/call", {
      name: "notes.list",
      arguments: {},
    });
    expect(unshaped.result?.isError).toBe(false);
    expect(unshaped.result?.structuredContent.meta).toBeUndefined();
    const fullNotes = (unshaped.result?.structuredContent.data as { notes?: Record<string, unknown>[] } | undefined)?.notes ?? [];
    expect(fullNotes).toHaveLength(3);
    expect(Object.keys(fullNotes[0] ?? {})).toContain("at");

    const projectedString = await client.request<ToolCallRpcResult>("tools/call", {
      name: "notes.list",
      arguments: { _fields: "key,text" },
    });
    expect(projectedString.result?.isError).toBe(false);
    expect(projectedString.result?.structuredContent.meta).toEqual({ fields: ["key", "text"] });
    const stringNotes = (projectedString.result?.structuredContent.data as { notes?: Record<string, unknown>[] } | undefined)?.notes ?? [];
    expect(stringNotes).toHaveLength(3);
    for (const note of stringNotes) {
      expect(Object.keys(note).sort()).toEqual(["key", "text"]);
    }

    const shapedArrayAndMax = await client.request<ToolCallRpcResult>("tools/call", {
      name: "notes.list",
      arguments: { _fields: ["key", "text"], _maxItems: 2 },
    });
    expect(shapedArrayAndMax.result?.isError).toBe(false);
    expect(shapedArrayAndMax.result?.structuredContent.meta).toEqual({
      fields: ["key", "text"],
      maxItems: 2,
      nextCursor: "2",
      truncated: true,
      truncatedArrays: {
        notes: { shown: 2, total: 3 },
      },
    });
    const cappedNotes =
      (shapedArrayAndMax.result?.structuredContent.data as { notes?: Record<string, unknown>[] } | undefined)?.notes ?? [];
    expect(cappedNotes).toHaveLength(2);
    for (const note of cappedNotes) {
      expect(Object.keys(note).sort()).toEqual(["key", "text"]);
    }
    expect(JSON.parse(shapedArrayAndMax.result?.content[0]?.text ?? "{}")).toEqual(shapedArrayAndMax.result?.structuredContent);

    const shapedPage2 = await client.request<ToolCallRpcResult>("tools/call", {
      name: "notes.list",
      arguments: { _fields: ["key", "text"], _maxItems: 2, _cursor: 2 },
    });
    expect(shapedPage2.result?.isError).toBe(false);
    expect(shapedPage2.result?.structuredContent.meta).toEqual({
      fields: ["key", "text"],
      maxItems: 2,
      cursor: 2,
      truncated: true,
      truncatedArrays: {
        notes: { shown: 1, total: 3 },
      },
    });
    const page2Notes = (shapedPage2.result?.structuredContent.data as { notes?: Record<string, unknown>[] } | undefined)?.notes ?? [];
    expect(page2Notes).toHaveLength(1);

    for (const invalidCursor of [-1, 1.5, "", "bad", true]) {
      const res = await client.request<ToolCallRpcResult>("tools/call", {
        name: "notes.list",
        arguments: { _maxItems: 2, _cursor: invalidCursor },
      });
      expect(res.result?.isError).toBe(true);
      expect(res.result?.structuredContent.error?.code).toBe("invalid");
      expect(res.result?.structuredContent.error?.field).toBe("_cursor");
    }

    const nonTruncatedMax = await client.request<ToolCallRpcResult>("tools/call", {
      name: "notes.list",
      arguments: { _maxItems: 10 },
    });
    expect(nonTruncatedMax.result?.isError).toBe(false);
    expect(nonTruncatedMax.result?.structuredContent.meta).toEqual({ maxItems: 10 });

    for (const invalidFields of ["", [], [123], "key, bad field"]) {
      const res = await client.request<ToolCallRpcResult>("tools/call", {
        name: "notes.list",
        arguments: { _fields: invalidFields },
      });
      expect(res.result?.isError).toBe(true);
      expect(res.result?.structuredContent.error?.code).toBe("invalid");
      expect(res.result?.structuredContent.error?.field).toBe("_fields");
    }

    for (const invalidMax of [0, -1, 1.5, "2"]) {
      const res = await client.request<ToolCallRpcResult>("tools/call", {
        name: "notes.list",
        arguments: { _maxItems: invalidMax },
      });
      expect(res.result?.isError).toBe(true);
      expect(res.result?.structuredContent.error?.code).toBe("invalid");
      expect(res.result?.structuredContent.error?.field).toBe("_maxItems");
    }
  } finally {
    expect(await client.close()).toBe(0);
  }
});

test("a resident cannot discover or invoke the board from CLI or MCP", async () => {
  const { cityDid } = await seedUser(dir, "resident");
  const args = ["--local", "--dir", dir, "--city", cityDid];
  const output: string[] = [];
  const io = { stdout: (line: string) => output.push(line), stderr: (line: string) => output.push(line) };
  expect(await runCommandCli(["--list", ...args, "--json"], io)).toBe(0);
  expect(JSON.parse(output.join("")).apps).toEqual(APP_CATALOG);
  output.length = 0;
  expect(await runCommandCli(["board", "snapshot", ...args, "--city-id", cityDid, "--json"], io)).toBe(2);
  expect(JSON.parse(output.join(""))).toMatchObject({ ok: false, error: { code: "not_found" } });
  const client = startMcpHarness(args);
  try {
    const resources = await client.request<{ resources: { uri: string }[] }>("resources/list");
    expect(resources.result?.resources.map((r) => r.uri)).toEqual([
      "pol://apps",
      ...APP_CATALOG.map(({ app }) => `pol://schema/${app}`),
      ...BUILTIN_CLI_TOOL_NAMES.map((name) => `pol://schema/${name}`),
    ]);
    const schema = await client.request("resources/read", { uri: "pol://schema/board" });
    expect(schema.error?.code).toBe(-32602);
    const tools = await client.request<{ tools: { name: string }[] }>("tools/list");
    expect(tools.result?.tools.map((t) => t.name)).not.toContain("board.snapshot");
    const apps = await client.request<ToolCallRpcResult>("tools/call", { name: "pol.apps", arguments: {} });
    expect(apps.result?.structuredContent.data).toMatchObject({ totalApps: APP_CATALOG.length + BUILTIN_CLI_TOOL_NAMES.length });
    const call = await client.request<ToolCallRpcResult>("tools/call", { name: "board.snapshot", arguments: { cityId: cityDid } });
    expect(call.result).toMatchObject({ isError: true, structuredContent: { ok: false, error: { code: "not_found" } } });
  } finally {
    expect(await client.close()).toBe(0);
  }
});

test("MCP resources/list and resources/read expose app catalog, schemas, pass filtering, and -32602 errors", async () => {
  const { cityDid } = await seedUser(dir);
  const fullClient = startMcpHarness(["--local", "--dir", dir, "--city", cityDid]);

  try {
    const listed = await fullClient.request<{
      resources: { uri: string; name: string; description: string; mimeType: string }[];
    }>("resources/list");
    const resources = listed.result?.resources ?? [];
    expect(resources[0]).toEqual({
      uri: "pol://apps",
      name: "Pol App Catalog",
      description: "All Pol CLI/MCP apps and summaries",
      mimeType: "application/json",
    });
    const expectedSchemaUris = [
      ...[...APP_CATALOG.map((entry) => entry.app), "board"].sort().map((name) => `pol://schema/${name}`),
      ...BUILTIN_CLI_TOOL_NAMES.map((name) => `pol://schema/${name}`),
    ];
    expect(resources).toHaveLength(expectedSchemaUris.length + 1);
    expect(resources.slice(1).map((r) => r.uri)).toEqual(expectedSchemaUris);
    expect(resources.some((r) => r.uri === "pol://schema/notes")).toBe(true);
    expect(resources.some((r) => r.uri === "pol://schema/host-agent")).toBe(true);

    const appsRead = await fullClient.request<{
      contents: { uri: string; mimeType: string; text: string }[];
    }>("resources/read", { uri: "pol://apps" });
    expect(appsRead.result?.contents).toHaveLength(1);
    expect(appsRead.result?.contents[0]?.uri).toBe("pol://apps");
    expect(appsRead.result?.contents[0]?.mimeType).toBe("application/json");
    const appsPayload = JSON.parse(appsRead.result?.contents[0]?.text ?? "{}") as {
      apps: { app: string; group: string; title: string; summary: string; commandCount: number }[];
    };
    expect(appsPayload.apps.map((entry) => `pol://schema/${entry.app}`)).toEqual(expectedSchemaUris);
    const notesEntry = appsPayload.apps.find((a) => a.app === "notes");
    expect(notesEntry).toEqual({
      app: "notes",
      group: "system",
      title: "Notes",
      summary: "Personal signed notes stored on this device",
      commandCount: 4,
    });

    const schemaRead = await fullClient.request<{
      contents: { uri: string; mimeType: string; text: string }[];
    }>("resources/read", { uri: "pol://schema/notes" });
    expect(schemaRead.result?.contents[0]?.uri).toBe("pol://schema/notes");
    const notesSchema = JSON.parse(schemaRead.result?.contents[0]?.text ?? "{}") as {
      app: string;
      title: string;
      summary: string;
      commands: Record<string, unknown>;
      tools: { name: string }[];
    };
    expect(notesSchema.app).toBe("notes");
    expect(notesSchema.title).toBe("Notes");
    expect(Object.keys(notesSchema.commands).sort()).toEqual(["get", "list", "remove", "write"]);
    expect(notesSchema.tools.map((t) => t.name).sort()).toEqual(["notes.get", "notes.list", "notes.remove", "notes.write"]);

    for (const badUri of ["pol://schema/unknown-app", "pol://unknown", ""]) {
      const errRes = await fullClient.request("resources/read", { uri: badUri });
      expect(errRes.error?.code).toBe(-32602);
      expect(errRes.error?.message).toContain("Unknown resource URI");
    }
  } finally {
    expect(await fullClient.close()).toBe(0);
  }

  const scopedPass = JSON.stringify({ type: "cap/grant", allow: ["notes.*"], effects: ["read"] });
  const scopedClient = startMcpHarness(["--local", "--dir", dir, "--city", cityDid, "--pass", scopedPass]);

  try {
    const listed = await scopedClient.request<{
      resources: { uri: string }[];
    }>("resources/list");
    expect(listed.result?.resources.map((r) => r.uri)).toEqual(["pol://apps", "pol://schema/notes"]);

    const appsRead = await scopedClient.request<{
      contents: { text: string }[];
    }>("resources/read", { uri: "pol://apps" });
    const appsPayload = JSON.parse(appsRead.result?.contents[0]?.text ?? "{}") as {
      apps: { app: string; commandCount: number }[];
    };
    expect(appsPayload.apps).toEqual([
      { app: "notes", group: "system", title: "Notes", summary: "Personal signed notes stored on this device", commandCount: 2 },
    ]);

    const notesRead = await scopedClient.request<{
      contents: { text: string }[];
    }>("resources/read", { uri: "pol://schema/notes" });
    const notesSchema = JSON.parse(notesRead.result?.contents[0]?.text ?? "{}") as {
      commands: Record<string, unknown>;
      tools: { name: string }[];
    };
    expect(Object.keys(notesSchema.commands).sort()).toEqual(["get", "list"]);
    expect(notesSchema.tools.map((t) => t.name).sort()).toEqual(["notes.get", "notes.list"]);

    const deniedSchemaRead = await scopedClient.request("resources/read", { uri: "pol://schema/bulletin" });
    expect(deniedSchemaRead.error?.code).toBe(-32602);
    expect(deniedSchemaRead.error?.message).toContain("Unknown resource URI");
  } finally {
    expect(await scopedClient.close()).toBe(0);
  }
});

test("MCP accepts its declared byte input and reports offline reads", async () => {
  const fetchMock = vi.spyOn(globalThis, "fetch").mockRejectedValue(new TypeError("offline"));
  const client = startMcpHarness(["--no-local", "--city", "https://city.example.com", "--dir", dir]);
  try {
    const preview = await client.request<ToolCallRpcResult>("tools/call", {
      name: "vault.importCar",
      arguments: { bytes: { $bytes: "AQID" }, _dryRun: true },
    });
    expect(preview.result?.structuredContent).toMatchObject({ ok: true, dryRun: true, data: { args: { bytes: "AQID" } } });
    const read = await client.request<ToolCallRpcResult>("tools/call", { name: "events.list", arguments: { _maxItems: 1 } });
    expect(read.result?.structuredContent).toMatchObject({ ok: true, sync: { settled: false, offline: true } });
  } finally {
    await client.close();
    fetchMock.mockRestore();
  }
}, 30_000);

test("MCP follows external CLI switches and reads the first new note after observing an empty account", async () => {
  const { cityDid, coordDid } = await seedUser(dir);
  const options = ["--local", "--dir", dir, "--city", cityDid];
  const cli = (...args: string[]) =>
    promisify(execFile)(process.execPath, [join(import.meta.dirname, "../src/main.ts"), ...args, ...options, "--no-daemon", "--json"]);
  await cli("notes", "write", "--text", "first");
  const client = startMcpHarness(options);
  const list = async () =>
    (await client.request<ToolCallRpcResult>("tools/call", { name: "notes.list", arguments: {} })).result?.structuredContent;
  try {
    await client.request("initialize", { protocolVersion: "2025-03-26" });
    await client.request("tools/list");
    expect(await list()).toMatchObject({ ok: true, data: { notes: [{ text: "first" }] } });
    const created: { data: { did: string } } = JSON.parse((await cli("identity", "create", "--no-submit-plc")).stdout);
    expect(created.data.did).not.toBe(coordDid);
    expect(await list()).toMatchObject({ ok: true, data: { notes: [] } });
    const identity = await client.request<ToolCallRpcResult>("tools/call", { name: "identity.whoami", arguments: {} });
    expect(identity.result?.structuredContent).toMatchObject({ ok: true, data: { active: { did: created.data.did } } });
    await cli("notes", "write", "--text", "second");
    expect(await list()).toMatchObject({ ok: true, data: { notes: [{ text: "second" }] } });
    await cli("identity", "signOut");
    expect(await list()).toMatchObject({ ok: true, data: { notes: [] } });
    await cli("identity", "unlock", "--did", coordDid);
    expect(await list()).toMatchObject({ ok: true, data: { notes: [{ text: "first" }] } });
  } finally {
    await client.close();
  }
}, 30_000);
