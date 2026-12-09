import { execFile, execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { APP_CATALOG } from "@pol/bundle-cli/catalog";
import { runAgentCli } from "@pol/command/agent";
import { AGENT_SUBS, HOST_AGENT_SUBS, HOST_SUBS, runCompletionCli } from "@pol/command/completion";
import { runHostCli } from "@pol/command/host-ops";
import { containsControlChar, parseCursorFlag, parseFieldsFlag, parseMaxItemsFlag, shapeOutputData } from "@pol/command/shaping";
import { runSvcCli } from "@pol/command/svc";
import { Services, svcCall, svcList } from "@pol/host";
import { NonceStore, randomSecretKey, secretKeySigner, service, toHex, type ValueMap } from "@pol/zu";
import { afterEach, beforeAll, beforeEach, expect, test } from "vitest";

const REPO_ROOT = resolve(import.meta.dirname, "..", "..", "..");
const POL_BIN = join(REPO_ROOT, "apps", "cli", "dist", "pol.mjs");
const CLI_PKG_PATH = join(REPO_ROOT, "apps", "cli", "package.json");

function runPol(
  args: readonly string[],
  opts?: { readonly env?: Readonly<Record<string, string>>; readonly input?: string },
): { readonly status: number | null; readonly stdout: string; readonly stderr: string } {
  const result = spawnSync(process.execPath, [POL_BIN, ...args], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    env: opts?.env ? { ...process.env, ...opts.env } : process.env,
    ...(opts?.input !== undefined ? { input: opts.input } : {}),
    maxBuffer: 10 * 1024 * 1024,
  });
  return {
    status: result.status,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
  };
}

function runPolAsync(args: readonly string[]): Promise<{ readonly status: number; readonly stdout: string; readonly stderr: string }> {
  return new Promise((resolveRun) => {
    execFile(
      process.execPath,
      [POL_BIN, ...args],
      { cwd: REPO_ROOT, encoding: "utf8", maxBuffer: 10 * 1024 * 1024 },
      (err, stdout, stderr) => {
        const code = err && typeof (err as { code?: unknown }).code === "number" ? (err as { code: number }).code : err ? 1 : 0;
        resolveRun({ status: code, stdout: stdout ?? "", stderr: stderr ?? "" });
      },
    );
  });
}

beforeAll(() => {
  if (!existsSync(POL_BIN)) {
    execFileSync(join(REPO_ROOT, "node_modules", ".bin", "rolldown"), ["-c", "apps/cli/rolldown.config.mjs"], {
      cwd: REPO_ROOT,
      stdio: "pipe",
    });
  }
}, 60_000);

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pol-cli-shaping-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

test("apps/cli declares executable pol bin and supports --version / -V in text and JSON", () => {
  const pkg = JSON.parse(readFileSync(CLI_PKG_PATH, "utf8")) as {
    version: string;
    bin?: Record<string, string>;
  };
  expect(pkg.bin).toEqual({ pol: "./bin/pol.mjs" });
  const binEntry = join(REPO_ROOT, "apps", "cli", "bin", "pol.mjs");
  expect(existsSync(binEntry)).toBe(true);
  expect(readFileSync(binEntry, "utf8").startsWith("#!/usr/bin/env node")).toBe(true);
  expect(existsSync(POL_BIN)).toBe(true);
  expect(readFileSync(POL_BIN, "utf8").startsWith("#!/usr/bin/env node")).toBe(true);

  const binVer = spawnSync(process.execPath, [binEntry, "--version"], { cwd: REPO_ROOT, encoding: "utf8" });
  expect(binVer.status, binVer.stderr).toBe(0);
  expect(binVer.stdout.trim()).toBe(`pol ${pkg.version}`);

  const longVer = runPol(["--version"]);
  expect(longVer.status).toBe(0);
  expect(longVer.stdout.trim()).toBe(`pol ${pkg.version}`);

  const shortVer = runPol(["-V"]);
  expect(shortVer.status).toBe(0);
  expect(shortVer.stdout.trim()).toBe(`pol ${pkg.version}`);

  const jsonVer = runPol(["--version", "--json"]);
  expect(jsonVer.status).toBe(0);
  expect(JSON.parse(jsonVer.stdout)).toEqual({ name: "pol", version: pkg.version });

  const badVer = runPol(["--version", "--unknown"]);
  expect(badVer.status).toBe(2);
  expect(badVer.stderr).toContain('unknown option "--unknown"');
});

test("browser-only profiles allow --dump and reject Node execution cleanly with exit 2", () => {
  for (const name of ["device", "page", "health"] as const) {
    const dumped = runPol(["--profile", name, "--dump"]);
    expect(dumped.status, dumped.stderr).toBe(0);
    expect(dumped.stdout).toContain("log  @pol/boot/log");

    const rejected = runPol(["--profile", name]);
    expect(rejected.status).toBe(2);
    expect(rejected.stderr).toContain(`the ${name} profile starts in the browser (apps/web), not here`);
    expect(rejected.stderr).not.toContain("ERR_UNKNOWN_FILE_EXTENSION");
    expect(rejected.stderr).not.toContain("SyntaxError");
  }

  for (const [name, expectedRow] of [
    ["cli", "cli-runner  @pol/command/cli-runner"],
    ["mcp", "mcp  @pol/command/mcp"],
    ["daemon", "daemon  @pol/command/daemon"],
  ] as const) {
    const dumped = runPol(["--profile", name, "--dump"]);
    expect(dumped.status, dumped.stderr).toBe(0);
    expect(dumped.stdout).toContain("commands  @pol/command");
    expect(dumped.stdout).toContain(expectedRow);
  }
}, 30_000);

test("pol host-agent supports --help on all subcommands and emits structured JSON errors on failure", async () => {
  const subcommands = ["start", "get", "watch", "approve", "say", "stop", "list"] as const;
  for (const sub of subcommands) {
    const out: string[] = [];
    const err: string[] = [];
    const code = await runAgentCli([sub, "--help"], {
      stdout: (line) => out.push(line),
      stderr: (line) => err.push(line),
    });
    expect(code).toBe(0);
    expect(out.join("\n")).toContain(`pol host-agent ${sub}`);
    expect(err).toEqual([]);
  }

  const runCap = async (argv: readonly string[], fetchImpl?: typeof fetch) => {
    const out: string[] = [];
    const err: string[] = [];
    const code = await runAgentCli(argv, {
      stdout: (line) => out.push(line),
      stderr: (line) => err.push(line),
      ...(fetchImpl ? { fetch: fetchImpl } : {}),
    });
    return { code, out, err };
  };

  const missingHost = await runCap(["list", "--json"]);
  expect(missingHost.code).toBe(2);
  expect(missingHost.err).toEqual([]);
  const missingHostJson = JSON.parse(missingHost.out[0] ?? "{}") as {
    ok: boolean;
    error: { code: string; retryable: boolean; messageKey: string; nextStep: string };
  };
  expect(missingHostJson).toMatchObject({
    ok: false,
    error: { code: "invalid", retryable: false },
  });
  expect(missingHostJson.error.messageKey).toContain("--host");
  expect(missingHostJson.error.nextStep).toContain("pol host-agent list --help");

  const missingAsk = await runCap(["start", "--host", "http://127.0.0.1:9999", "--json"]);
  expect(missingAsk.code).toBe(2);
  expect(JSON.parse(missingAsk.out[0] ?? "{}")).toMatchObject({
    ok: false,
    error: { code: "invalid", retryable: false },
  });

  const bogusFlag = await runCap(["list", "--bogus-flag", "--json"]);
  expect(bogusFlag.code).toBe(2);
  expect(JSON.parse(bogusFlag.out[0] ?? "{}")).toMatchObject({
    ok: false,
    error: { code: "invalid", retryable: false },
  });

  const svcDenied = await runCap(["list", "--host", "http://127.0.0.1:9999", "--json"], async () => {
    return new Response("forbidden", { status: 403 });
  });
  expect(svcDenied.code).toBe(1);
  expect(svcDenied.err).toEqual([]);
  expect(JSON.parse(svcDenied.out[0] ?? "{}")).toMatchObject({
    ok: false,
    error: { code: "forbidden", retryable: false },
  });
});

test("shaping helpers parse flags, project smartly with dot-paths, and cap arrays with truncation metadata", () => {
  expect(containsControlChar("hello\x00world")).toBe(true);
  expect(containsControlChar("hello\x1b[31m")).toBe(true);
  expect(containsControlChar("hello\x7f")).toBe(true);
  expect(containsControlChar("hello\tworld\n")).toBe(false);

  expect(parseFieldsFlag("id, title, author.name, id")).toEqual(["id", "title", "author.name"]);
  expect(() => parseFieldsFlag("")).toThrow();
  expect(() => parseFieldsFlag("id,,title")).toThrow();
  expect(() => parseFieldsFlag("id\x00")).toThrow();
  expect(() => parseFieldsFlag(".id")).toThrow();

  expect(parseMaxItemsFlag("5")).toBe(5);
  expect(() => parseMaxItemsFlag("0")).toThrow();
  expect(() => parseMaxItemsFlag("-2")).toThrow();
  expect(() => parseMaxItemsFlag("3.5")).toThrow();

  expect(parseCursorFlag("0")).toBe(0);
  expect(parseCursorFlag("5")).toBe(5);
  expect(() => parseCursorFlag("-1")).toThrow();
  expect(() => parseCursorFlag("")).toThrow();
  expect(() => parseCursorFlag("1.5")).toThrow();
  expect(() => parseCursorFlag("abc")).toThrow();
  expect(() => parseCursorFlag("2\x00")).toThrow();

  const untouched = shapeOutputData({ a: 1, b: [1, 2, 3] }, {});
  expect(untouched).toEqual({ data: { a: 1, b: [1, 2, 3] } });
  expect(untouched.meta).toBeUndefined();

  const smartWrapped = shapeOutputData(
    {
      events: [
        { id: "e1", title: "Alpha", body: "long text", author: { name: "Alice", secret: "nope" } },
        { id: "e2", title: "Beta", body: "more text", author: { name: "Bob", secret: "nope" } },
        { id: "e3", title: "Gamma", body: "third text", author: { name: "Cara", secret: "nope" } },
      ],
      total: 50,
    },
    { fields: ["id", "title", "author.name"], maxItems: 2 },
  );
  expect(smartWrapped.data).toEqual({
    events: [
      { id: "e1", title: "Alpha", author: { name: "Alice" } },
      { id: "e2", title: "Beta", author: { name: "Bob" } },
    ],
    total: 50,
  });
  expect(smartWrapped.meta).toEqual({
    fields: ["id", "title", "author.name"],
    maxItems: 2,
    nextCursor: "2",
    truncated: true,
    truncatedArrays: { events: { shown: 2, total: 3 } },
  });

  const smartPage2 = shapeOutputData(
    {
      events: [
        { id: "e1", title: "Alpha", body: "long text" },
        { id: "e2", title: "Beta", body: "more text" },
        { id: "e3", title: "Gamma", body: "third text" },
      ],
      total: 50,
    },
    { fields: ["id", "title"], maxItems: 2, cursor: 2 },
  );
  expect(smartPage2.data).toEqual({
    events: [{ id: "e3", title: "Gamma" }],
    total: 50,
  });
  expect(smartPage2.meta).toEqual({
    fields: ["id", "title"],
    maxItems: 2,
    cursor: 2,
    truncated: true,
    truncatedArrays: { events: { shown: 1, total: 3 } },
  });

  const topLevelOnly = shapeOutputData({ id: "1", meta: { id: "m1", hidden: "x" }, extra: "drop" }, { fields: ["id", "meta.id"] });
  expect(topLevelOnly.data).toEqual({ id: "1", meta: { id: "m1" } });

  const arrayTop = shapeOutputData(
    [
      { id: 1, name: "one", extra: true },
      { id: 2, name: "two", extra: true },
    ],
    { fields: ["name"], maxItems: 1 },
  );
  expect(arrayTop.data).toEqual([{ name: "one" }]);
  expect(arrayTop.meta).toEqual({
    fields: ["name"],
    maxItems: 1,
    nextCursor: "1",
    truncated: true,
    truncatedArrays: { $: { shown: 1, total: 2 } },
  });
});

test("--fields and --max-items shape real notes list and events list outputs via built pol.mjs", () => {
  const created = runPol(["identity", "create", "--name", "Alice", "--local", "--json", "--dir", dir]);
  expect(created.status, created.stderr).toBe(0);

  for (const text of ["Note one", "Note two", "Note three"]) {
    const written = runPol(["notes", "write", "--text", text, "--local", "--json", "--dir", dir]);
    expect(written.status, written.stderr).toBe(0);
  }

  const plainNotes = runPol(["notes", "list", "--local", "--json", "--dir", dir]);
  expect(plainNotes.status, plainNotes.stderr).toBe(0);
  const plainJson = JSON.parse(plainNotes.stdout) as { ok: boolean; data: { notes: Record<string, unknown>[] }; meta?: unknown };
  expect(plainJson.ok).toBe(true);
  expect(plainJson.meta).toBeUndefined();
  expect(plainJson.data.notes).toHaveLength(3);

  const shapedNotes = runPol(["notes", "list", "--local", "--json", "--fields", "text", "--max-items", "2", "--dir", dir]);
  expect(shapedNotes.status, shapedNotes.stderr).toBe(0);
  const shapedJson = JSON.parse(shapedNotes.stdout) as {
    ok: boolean;
    data: { notes: Record<string, unknown>[] };
    meta: { fields: string[]; maxItems: number; truncated: boolean; truncatedArrays: Record<string, { shown: number; total: number }> };
  };
  expect(shapedJson.ok).toBe(true);
  expect(shapedJson.data.notes).toHaveLength(2);
  for (const item of shapedJson.data.notes) {
    expect(Object.keys(item)).toEqual(["text"]);
  }
  expect(shapedJson.meta).toEqual({
    fields: ["text"],
    maxItems: 2,
    nextCursor: "2",
    truncated: true,
    truncatedArrays: { notes: { shown: 2, total: 3 } },
  });

  const page2Notes = runPol(["notes", "list", "--local", "--json", "--fields", "text", "--max-items", "2", "--cursor", "2", "--dir", dir]);
  expect(page2Notes.status, page2Notes.stderr).toBe(0);
  const page2Json = JSON.parse(page2Notes.stdout) as {
    ok: boolean;
    data: { notes: Record<string, unknown>[] };
    meta: {
      fields: string[];
      maxItems: number;
      cursor: number;
      nextCursor?: string;
      truncated: boolean;
      truncatedArrays: Record<string, { shown: number; total: number }>;
    };
  };
  expect(page2Json.ok).toBe(true);
  expect(page2Json.data.notes).toHaveLength(1);
  expect(page2Json.meta).toEqual({
    fields: ["text"],
    maxItems: 2,
    cursor: 2,
    truncated: true,
    truncatedArrays: { notes: { shown: 1, total: 3 } },
  });
  expect(page2Json.data.notes[0]?.text).not.toBe(shapedJson.data.notes[0]?.text);
  expect(page2Json.data.notes[0]?.text).not.toBe(shapedJson.data.notes[1]?.text);

  const badCursor = runPol(["notes", "list", "--local", "--json", "--max-items", "2", "--cursor", "-1", "--dir", dir]);
  expect(badCursor.status).toBe(2);

  const cityDid = "did:zu:city00000000000000000001";
  for (const [title, start] of [
    ["Event Alpha", "1790000000000"],
    ["Event Beta", "1790003600000"],
    ["Event Gamma", "1790007200000"],
  ] as const) {
    const ev = runPol(["events", "create", "--title", title, "--start", start, "--local", "--json", "--dir", dir, "--city", cityDid]);
    expect(ev.status, ev.stderr).toBe(0);
  }

  const shapedEvents = runPol([
    "events",
    "list",
    "--local",
    "--json",
    "--fields",
    "title,start",
    "--max-items",
    "2",
    "--dir",
    dir,
    "--city",
    cityDid,
  ]);
  expect(shapedEvents.status, shapedEvents.stderr).toBe(0);
  const eventsJson = JSON.parse(shapedEvents.stdout) as {
    ok: boolean;
    data: { total: number; items: Record<string, unknown>[] };
    meta: { truncated: boolean; truncatedArrays: Record<string, { shown: number; total: number }> };
  };
  expect(eventsJson.ok).toBe(true);
  expect(eventsJson.data.total).toBe(3);
  expect(eventsJson.data.items).toHaveLength(2);
  for (const item of eventsJson.data.items) {
    expect(Object.keys(item).sort()).toEqual(["start", "title"]);
  }
  expect(eventsJson.meta.truncated).toBe(true);
  expect(eventsJson.meta.truncatedArrays.items).toEqual({ shown: 2, total: 3 });

  const helpMain = runPol(["--help"]);
  expect(helpMain.stdout).toContain("--fields");
  expect(helpMain.stdout).toContain("--max-items");
  expect(helpMain.stdout).toContain("--cursor");
  const helpCmd = runPol(["notes", "list", "--help"]);
  expect(helpCmd.stdout).toContain("--fields");
  expect(helpCmd.stdout).toContain("--max-items");
  expect(helpCmd.stdout).toContain("--cursor");
}, 30_000);

test("control characters are rejected with exit 2 across protected flags and names", () => {
  const cases: readonly (readonly string[])[] = [
    ["notes", "write", "--text", "hi", "--idempotency-key", "k1\x07", "--local", "--json", "--dir", dir],
    ["notes", "list", "--fields", "id\x1b", "--local", "--json", "--dir", dir],
    ["notes", "list", "--dir", `${dir}\x08`, "--local", "--json"],
    ["notes", "list", "--city", "did:zu:abc\x7f", "--local", "--json", "--dir", dir],
    ["notes", "list", "--pass", "tok\x01en", "--local", "--json", "--dir", dir],
    ["notes\x1b", "list", "--local", "--json", "--dir", dir],
    ["notes", "list\x07", "--local", "--json", "--dir", dir],
  ];

  for (const args of cases) {
    const res = runPol(args);
    expect(res.status, `args=${JSON.stringify(args)} stdout=${res.stdout} stderr=${res.stderr}`).toBe(2);
    const parsed = JSON.parse(res.stdout) as { ok: boolean; error: { code: string; messageKey: string; nextStep: string } };
    expect(parsed.ok).toBe(false);
    expect(parsed.error.code).toBe("invalid");
    expect(parsed.error.messageKey).toContain("control characters");
    expect(parsed.error.nextStep.length).toBeGreaterThan(0);
  }
}, 30_000);

test("pol svc list, schema, call, and --dry-run work against a live zu-svc HTTP server", async () => {
  const CITY = "did:zu:cccccccccccccccccccccccc";
  const ALICE = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
  const secret = randomSecretKey();
  const signer = secretKeySigner(secret);
  const keyFile = join(dir, "alice.json");
  writeFileSync(keyFile, JSON.stringify({ did: ALICE, secret: toHex(secret) }));

  const demoDesc = service({
    $type: "svc",
    v: 1,
    name: "demo",
    doc: "Demo host service for CLI testing",
    calls: {
      ping: {
        doc: "Echo greeting",
        args: { type: "map", fields: { who: { type: "string", doc: "Name to greet" } }, req: ["who"] },
        ret: {
          type: "map",
          fields: {
            items: {
              type: "list",
              items: { type: "map", fields: { id: { type: "string" }, label: { type: "string" }, extra: { type: "string" } } },
            },
            greeting: { type: "string" },
          },
        },
      },
    },
  });

  const services = new Services();
  services.load(CITY, {
    description: demoDesc,
    call: async (_call, input, ctx) => {
      const name = typeof input.who === "string" ? input.who : "guest";
      return {
        greeting: `hello ${name} (${ctx.asker ?? "anon"})`,
        items: [
          { id: "i1", label: "First", extra: "skip1" },
          { id: "i2", label: "Second", extra: "skip2" },
          { id: "i3", label: "Third", extra: "skip3" },
        ],
      } satisfies ValueMap;
    },
  });
  const nonces = new NonceStore();
  const keys = {
    isCurrentKey: (by: string, pub: string) => by === ALICE && pub === signer.pub,
    isKeyOf: (by: string, pub: string) => by === ALICE && pub === signer.pub,
  };

  let requests = 0;
  const server = createServer(async (req, res) => {
    requests += 1;
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}${req.url ?? "/"}`;
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(Buffer.from(c));
    const webReq = new Request(url, {
      method: req.method ?? "GET",
      headers: req.headers as Record<string, string>,
      ...(req.method !== "GET" && req.method !== "HEAD" ? { body: Buffer.concat(chunks) } : {}),
    });
    const path = new URL(url).pathname.replace(/^\/\.well-known\//, "");
    const response =
      path === "zu-svc"
        ? await svcList.handle(webReq, "", { services, keys, nonces })
        : path.startsWith("zu-svc/")
          ? await svcCall.handle(webReq, path.slice("zu-svc/".length), { services, keys, nonces })
          : new Response("not found", { status: 404 });
    res.statusCode = response.status;
    response.headers.forEach((v, k) => {
      res.setHeader(k, v);
    });
    res.end(Buffer.from(await response.arrayBuffer()));
  });

  await new Promise<void>((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
  const host = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const captureSvc = async (argv: readonly string[], stdinText?: string) => {
    const out: string[] = [];
    const err: string[] = [];
    const code = await runSvcCli(argv, {
      stdout: (line) => out.push(line),
      stderr: (line) => err.push(line),
      ...(stdinText !== undefined ? { readStdin: () => stdinText } : {}),
    });
    return { code, out, err };
  };

  try {
    expect((await captureSvc(["--help"])).code).toBe(0);
    expect((await captureSvc(["list", "--help"])).code).toBe(0);
    expect((await captureSvc(["schema", "--help"])).code).toBe(0);
    expect((await captureSvc(["call", "--help"])).code).toBe(0);

    const dryRun = await captureSvc([
      "call",
      "demo",
      "ping",
      "--host",
      host,
      "--input",
      '{"who":"world"}',
      "--key-file",
      keyFile,
      "--dry-run",
      "--json",
    ]);
    expect(dryRun.code, dryRun.err.join("\n")).toBe(0);
    expect(requests).toBe(0);
    const dryJson = JSON.parse(dryRun.out[0] ?? "{}") as { ok: boolean; dryRun: boolean; data: { as: string; input: { who: string } } };
    expect(dryJson).toMatchObject({ ok: true, dryRun: true, data: { as: ALICE, input: { who: "world" } } });
    expect(dryRun.out.join("\n")).not.toContain(toHex(secret));

    const badDryRun = await captureSvc(["call", "BAD_NAME", "ping", "--host", host, "--dry-run", "--json"]);
    expect(badDryRun.code).toBe(2);
    expect(requests).toBe(0);

    const listed = await captureSvc(["list", "--host", host, "--key-file", keyFile, "--json"]);
    expect(listed.code, listed.err.join("\n")).toBe(0);
    const listedJson = JSON.parse(listed.out[0] ?? "{}") as {
      ok: boolean;
      data: { services: { name: string; calls: string[]; doc: string }[] };
    };
    expect(listedJson.ok).toBe(true);
    expect(listedJson.data.services[0]).toMatchObject({
      name: "demo",
      calls: ["ping"],
      doc: "Demo host service for CLI testing",
    });

    const schemaRes = await captureSvc(["schema", "demo", "--host", host, "--key-file", keyFile, "--json"]);
    expect(schemaRes.code, schemaRes.err.join("\n")).toBe(0);
    const schemaJson = JSON.parse(schemaRes.out[0] ?? "{}") as {
      ok: boolean;
      data: {
        service: string;
        calls: { ping: { args: { type: string; required: string[]; properties: { who: { type: string } } } } };
      };
    };
    expect(schemaJson.ok).toBe(true);
    expect(schemaJson.data.service).toBe("demo");
    expect(schemaJson.data.calls.ping.args).toMatchObject({
      type: "object",
      required: ["who"],
      properties: { who: { type: "string" } },
    });

    const called = await captureSvc(
      ["call", "demo", "ping", "--host", host, "--input", "-", "--key-file", keyFile, "--fields", "id,label", "--max-items", "2", "--json"],
      '{"who":"alice"}',
    );
    expect(called.code, called.err.join("\n")).toBe(0);
    const calledJson = JSON.parse(called.out[0] ?? "{}") as {
      ok: boolean;
      data: { greeting: string; items: { id: string; label: string }[] };
      meta: { truncated: boolean; truncatedArrays: Record<string, { shown: number; total: number }> };
    };
    expect(calledJson.ok).toBe(true);
    expect(calledJson.data).toEqual({
      greeting: `hello alice (${ALICE})`,
      items: [
        { id: "i1", label: "First" },
        { id: "i2", label: "Second" },
      ],
    });
    expect(calledJson.meta.truncated).toBe(true);
    expect(calledJson.meta.truncatedArrays.items).toEqual({ shown: 2, total: 3 });

    const calledPage2 = await captureSvc(
      [
        "call",
        "demo",
        "ping",
        "--host",
        host,
        "--input",
        "-",
        "--key-file",
        keyFile,
        "--fields",
        "id,label",
        "--max-items",
        "2",
        "--cursor",
        "2",
        "--json",
      ],
      '{"who":"alice"}',
    );
    expect(calledPage2.code, calledPage2.err.join("\n")).toBe(0);
    const calledPage2Json = JSON.parse(calledPage2.out[0] ?? "{}") as {
      ok: boolean;
      data: { greeting: string; items: { id: string; label: string }[] };
      meta: { cursor: number; nextCursor?: string; truncated: boolean };
    };
    expect(calledPage2Json.data.items).toEqual([{ id: "i3", label: "Third" }]);
    expect(calledPage2Json.meta.cursor).toBe(2);
    expect(calledPage2Json.meta.nextCursor).toBeUndefined();

    const viaBin = await runPolAsync(["svc", "list", "--host", host, "--key-file", keyFile]);
    expect(viaBin.status, viaBin.stderr).toBe(0);
    expect(viaBin.stdout).toContain("demo");
    expect(viaBin.stdout).toContain("ping");
  } finally {
    await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
  }
});

test("pol host status inspects host.sqlite, city.json, and blobs read-only without ever leaking secrets", async () => {
  const dbPath = join(dir, "host.sqlite");
  const db = new DatabaseSync(dbPath);
  db.exec(`
    create table heads (cid blob not null, by_did text not null, type text not null, key text not null, at integer not null);
    create table bodies (cid blob primary key, bytes blob not null);
  `);
  db.prepare("insert into heads (cid, by_did, type, key, at) values (?, ?, ?, ?, ?)").run(
    new Uint8Array([1]),
    "did:zu:alice0000000000000000001",
    "note/item",
    "k1",
    1000,
  );
  db.prepare("insert into heads (cid, by_did, type, key, at) values (?, ?, ?, ?, ?)").run(
    new Uint8Array([2]),
    "did:zu:alice0000000000000000001",
    "note/item",
    "k2",
    2000,
  );
  db.prepare("insert into heads (cid, by_did, type, key, at) values (?, ?, ?, ?, ?)").run(
    new Uint8Array([3]),
    "did:zu:bob000000000000000000002",
    "note/item",
    "k3",
    3000,
  );
  db.close();

  const citySecret = "deadbeef00112233445566778899aabbccddeeff00112233445566778899aabb";
  const rotationSecret = "cafebabe99887766554433221100ffeeddccbbaa99887766554433221100ffee";
  const cityDid = "did:zu:cityhost0000000000000001";
  writeFileSync(
    join(dir, "city.json"),
    JSON.stringify({
      did: cityDid,
      secret: citySecret,
      rotation: { curve: "p256", secret: rotationSecret },
    }),
  );

  mkdirSync(join(dir, "blobs", "ab"), { recursive: true });
  mkdirSync(join(dir, "blobs", "tmp"), { recursive: true });
  writeFileSync(join(dir, "blobs", "ab", "bafkrei1"), "one");
  writeFileSync(join(dir, "blobs", "ab", "bafkrei2"), "two");
  writeFileSync(join(dir, "blobs", "tmp", "inflight"), "ignore");

  const helpOut: string[] = [];
  expect(await runHostCli(["--help"], { stdout: (l) => helpOut.push(l), stderr: () => {} })).toBe(0);
  expect(helpOut.join("\n")).toContain("pol host status --dir");

  const jsonRes = runPol(["host", "status", "--dir", dir, "--json"]);
  expect(jsonRes.status, jsonRes.stderr).toBe(0);
  expect(jsonRes.stdout).not.toContain(citySecret);
  expect(jsonRes.stdout).not.toContain(rotationSecret);
  expect(jsonRes.stderr).not.toContain(citySecret);
  expect(jsonRes.stderr).not.toContain(rotationSecret);
  const parsed = JSON.parse(jsonRes.stdout) as {
    ok: boolean;
    data: {
      dir: string;
      dbExists: boolean;
      cityKeyExists: boolean;
      cityDid: string;
      tables: string[];
      actors: number;
      records: number;
      blobs: number;
    };
  };
  expect(parsed).toEqual({
    ok: true,
    data: {
      dir,
      dbExists: true,
      cityKeyExists: true,
      cityDid,
      tables: ["bodies", "heads"],
      actors: 2,
      records: 3,
      blobs: 2,
    },
  });

  const humanRes = runPol(["host", "status", "--dir", dir]);
  expect(humanRes.status, humanRes.stderr).toBe(0);
  expect(humanRes.stdout).toContain(cityDid);
  expect(humanRes.stdout).not.toContain(citySecret);
  expect(humanRes.stdout).not.toContain(rotationSecret);

  const missingDir = runPol(["host", "status", "--dir", join(dir, "nope"), "--json"]);
  expect(missingDir.status).toBe(1);
  expect(JSON.parse(missingDir.stdout)).toMatchObject({ ok: false, error: { code: "not_found" } });
});

test("pol completion generates bash, zsh, and fish scripts covering built-ins, all 32 apps, level-2 subcommands, and global flags", () => {
  const builtins = ["host-agent", "resume", "mcp", "svc", "host", "plugin", "completion"] as const;
  const expectedFlags = [
    "--help",
    "--version",
    "--list",
    "--schema",
    "--local",
    "--json",
    "--dry-run",
    "--fields",
    "--max-items",
    "--cursor",
    "--idempotency-key",
    "--pass",
    "--dir",
    "--city",
    "--yes",
    "--input",
  ] as const;

  for (const shell of ["bash", "zsh", "fish"] as const) {
    const res = runPol(["completion", shell]);
    expect(res.status, res.stderr).toBe(0);
    for (const builtin of builtins) {
      expect(res.stdout).toContain(builtin);
    }
    for (const sub of HOST_SUBS) {
      expect(res.stdout).toContain(sub);
    }
    for (const sub of HOST_AGENT_SUBS) {
      expect(res.stdout).toContain(sub);
    }
    for (const sub of AGENT_SUBS) {
      expect(res.stdout).toContain(sub);
    }
    for (const app of APP_CATALOG) {
      expect(res.stdout).toContain(app.app);
    }
    for (const flag of expectedFlags) {
      const needle = shell === "fish" ? flag.slice(2) : flag;
      expect(res.stdout).toContain(needle);
    }
    if (shell === "bash" || shell === "zsh") {
      const check = spawnSync(shell, ["-n"], { input: res.stdout, encoding: "utf8" });
      if ((check.error as NodeJS.ErrnoException | undefined)?.code !== "ENOENT") {
        expect(check.status, check.stderr).toBe(0);
      }
    }
  }

  const out: string[] = [];
  const err: string[] = [];
  expect(runCompletionCli(["--help"], { stdout: (l) => out.push(l), stderr: (l) => err.push(l) })).toBe(0);
  expect(out.join("\n")).toContain("pol completion <bash|zsh|fish>");

  const unsupported = runPol(["completion", "powershell"]);
  expect(unsupported.status).toBe(2);
  expect(unsupported.stderr).toContain('unsupported shell "powershell"');
});
