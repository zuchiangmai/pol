import { execFile, execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Services, svcCall, svcList } from "@pol/host";
import {
  base64urlEncode,
  bodyCid,
  encode,
  NonceStore,
  randomSecretKey,
  secretKeySigner,
  service,
  signRecord,
  toHex,
  type ValueMap,
} from "@pol/zu";
import { afterEach, beforeAll, beforeEach, expect, test } from "vitest";

const REPO_ROOT = resolve(import.meta.dirname, "..", "..", "..");
const POL_BIN = join(REPO_ROOT, "apps", "cli", "dist", "pol.mjs");
const TEST_CITY_DID = "did:zu:city00000000000000000001";
const REQUIRED_APPS = ["identity", "notes", "events", "bulletin", "vault", "log", "services"] as const;

interface CliRunResult {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

function isolatedEnvFor(rootDir: string): NodeJS.ProcessEnv {
  return {
    ...process.env,
    HOME: join(rootDir, "home"),
    XDG_DATA_HOME: join(rootDir, "xdg"),
  };
}

function runPol(rootDir: string, args: readonly string[], opts?: { readonly input?: string }): CliRunResult {
  const result = spawnSync(process.execPath, [POL_BIN, ...args], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    env: isolatedEnvFor(rootDir),
    ...(opts?.input !== undefined ? { input: opts.input } : {}),
    maxBuffer: 10 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  return {
    status: result.status,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
  };
}

function runPolAsync(rootDir: string, args: readonly string[]): Promise<CliRunResult> {
  return new Promise((resolveRun, rejectRun) => {
    execFile(
      process.execPath,
      [POL_BIN, ...args],
      { cwd: REPO_ROOT, encoding: "utf8", env: isolatedEnvFor(rootDir), maxBuffer: 10 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err && typeof (err as { code?: unknown }).code !== "number") {
          rejectRun(err);
          return;
        }
        const status = err && typeof (err as { code?: unknown }).code === "number" ? (err as { code: number }).code : 0;
        resolveRun({
          status,
          stdout: stdout ?? "",
          stderr: stderr ?? "",
        });
      },
    );
  });
}

function assertNoStackTraces(stderr: string): void {
  expect(stderr).not.toContain("node:internal");
  expect(stderr).not.toContain("at parseArgs");
  expect(stderr).not.toContain("SyntaxError");
  expect(stderr).not.toContain("TypeError:");
}

function parseJson<T>(raw: string, label: string): T {
  try {
    return JSON.parse(raw) as T;
  } catch (err) {
    throw new Error(`Expected valid JSON for ${label}, got: ${raw}\n${String(err)}`);
  }
}

async function createSignedPass(opts: {
  readonly allow: readonly string[];
  readonly effects?: readonly string[];
  readonly until: number;
  readonly key?: string;
}): Promise<string> {
  const issuerSecret = randomSecretKey();
  const issuerSigner = secretKeySigner(issuerSecret);
  const issuerDid = "did:zu:issuer000000000000000001";
  const body: ValueMap = {
    to: "did:zu:agent0000000000000000001",
    allow: [...opts.allow],
    ...(opts.effects ? { effects: [...opts.effects] } : {}),
    until: opts.until,
  };
  const header = await signRecord(
    {
      by: issuerDid,
      type: "cap/grant",
      key: opts.key ?? "blind-eval-pass",
      at: Date.now(),
      body: bodyCid(body),
    },
    issuerSigner,
  );
  return `zu-pass:${base64urlEncode(encode({ header, body }))}`;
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
let stateDir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pol-cli-blind-eval-"));
  stateDir = join(dir, "state");
  mkdirSync(stateDir, { recursive: true });
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

test("journey 1: zero-knowledge discovery, schema-driven self-correction, and stdin --input - execution", () => {
  const versionRes = runPol(dir, ["--version", "--json"]);
  expect(versionRes.status, versionRes.stderr).toBe(0);
  expect(versionRes.stderr).toBe("");
  const versionJson = parseJson<{ name: string; version: string }>(versionRes.stdout, "--version --json");
  expect(versionJson.name).toBe("pol");
  expect(versionJson.version).toMatch(/^\d+\.\d+\.\d+/);

  const listRes = runPol(dir, ["--list", "--json"]);
  expect(listRes.status, listRes.stderr).toBe(0);
  expect(listRes.stderr).toBe("");
  const listJson = parseJson<{ apps: Array<{ app: string; group: string; title: string; summary: string }> }>(
    listRes.stdout,
    "--list --json",
  );
  expect(listJson.apps.length).toBeGreaterThanOrEqual(31);
  const discoveredApps = listJson.apps.map((entry) => entry.app);
  for (const requiredApp of REQUIRED_APPS) {
    expect(discoveredApps).toContain(requiredApp);
  }
  expect(discoveredApps.filter((name) => name === "health" || name.startsWith("health-"))).toEqual([]);

  const notesSchemaRes = runPol(dir, ["notes", "--schema"]);
  expect(notesSchemaRes.status, notesSchemaRes.stderr).toBe(0);
  expect(notesSchemaRes.stderr).toBe("");
  const notesSchema = parseJson<{
    app: string;
    commands: Record<
      string,
      {
        effect: string;
        args: { fields?: Record<string, { type: string }>; req?: string[] };
      }
    >;
  }>(notesSchemaRes.stdout, "notes --schema");
  expect(notesSchema.app).toBe("notes");
  expect(notesSchema.commands.write?.effect).toBe("write");
  expect(notesSchema.commands.write?.args.req).toContain("text");
  expect(notesSchema.commands.write?.args.fields?.text?.type).toBe("string");

  const eventsSchemaRes = runPol(dir, ["events", "--schema"]);
  expect(eventsSchemaRes.status, eventsSchemaRes.stderr).toBe(0);
  expect(eventsSchemaRes.stderr).toBe("");
  const eventsSchema = parseJson<{
    app: string;
    commands: Record<
      string,
      {
        effect: string;
        args: { fields?: Record<string, { type: string }>; req?: string[] };
      }
    >;
  }>(eventsSchemaRes.stdout, "events --schema");
  expect(eventsSchema.app).toBe("events");
  expect(eventsSchema.commands.create?.effect).toBe("write");
  expect(eventsSchema.commands.create?.args.req).toContain("title");
  expect(eventsSchema.commands.create?.args.req).toContain("start");
  expect(eventsSchema.commands.create?.args.fields?.title?.type).toBe("string");
  expect(eventsSchema.commands.create?.args.fields?.start?.type).toBe("integer");

  const badEventRes = runPol(dir, ["events", "create", "--local", "--json", "--dir", stateDir, "--city", TEST_CITY_DID, "--input", "-"], {
    input: JSON.stringify({ title: "Incomplete Blind Event" }),
  });
  expect(badEventRes.status).toBe(2);
  expect(badEventRes.stderr).toBe("");
  assertNoStackTraces(badEventRes.stderr);
  const badEventJson = parseJson<{ ok: boolean; error: { code: string; messageKey: string; nextStep: string } }>(
    badEventRes.stdout,
    "events create invalid input",
  );
  expect(badEventJson.ok).toBe(false);
  expect(badEventJson.error.code).toBe("invalid");
  expect(badEventJson.error.nextStep).toContain("pol events create --help");

  const badNoteRes = runPol(dir, ["notes", "write", "--local", "--json", "--dir", stateDir, "--input", "-"], {
    input: JSON.stringify({ text: 42 }),
  });
  expect(badNoteRes.status).toBe(2);
  expect(badNoteRes.stderr).toBe("");
  assertNoStackTraces(badNoteRes.stderr);
  const badNoteJson = parseJson<{ ok: boolean; error: { code: string; nextStep: string } }>(badNoteRes.stdout, "notes write invalid type");
  expect(badNoteJson.ok).toBe(false);
  expect(badNoteJson.error.code).toBe("invalid");
  expect(badNoteJson.error.nextStep).toContain("pol notes write --help");

  const identityRes = runPol(dir, ["identity", "create", "--local", "--json", "--dir", stateDir]);
  expect(identityRes.status, identityRes.stderr).toBe(0);
  const identityJson = parseJson<{ ok: boolean; data: { did: string; recoveryKey: string } }>(identityRes.stdout, "identity create");
  expect(identityJson.ok).toBe(true);
  expect(identityJson.data.did).toMatch(/^did:zu:/);

  const eventPayload: Record<string, unknown> = {};
  for (const field of eventsSchema.commands.create?.args.req ?? []) {
    const type = eventsSchema.commands.create?.args.fields?.[field]?.type;
    eventPayload[field] = type === "integer" ? 1_790_000_000_000 : "Blind Eval Summit";
  }
  const fixedEventRes = runPol(dir, ["events", "create", "--local", "--json", "--dir", stateDir, "--city", TEST_CITY_DID, "--input", "-"], {
    input: JSON.stringify(eventPayload),
  });
  expect(fixedEventRes.status, fixedEventRes.stderr).toBe(0);
  expect(fixedEventRes.stderr).toBe("");
  const fixedEventJson = parseJson<{ ok: boolean; data: { id: string; code: string; slug: string } }>(
    fixedEventRes.stdout,
    "events create self-corrected",
  );
  expect(fixedEventJson.ok).toBe(true);
  expect(fixedEventJson.data.slug).toContain("blind-eval-summit");

  const notePayload: Record<string, unknown> = {};
  for (const field of notesSchema.commands.write?.args.req ?? []) {
    notePayload[field] = "Discovered required schema via pol.mjs";
  }
  const fixedNoteRes = runPol(dir, ["notes", "write", "--local", "--json", "--dir", stateDir, "--input", "-"], {
    input: JSON.stringify(notePayload),
  });
  expect(fixedNoteRes.status, fixedNoteRes.stderr).toBe(0);
  expect(fixedNoteRes.stderr).toBe("");
  expect(parseJson<{ ok: boolean; data: { written: boolean; key: string } }>(fixedNoteRes.stdout, "notes write stdin")).toEqual({
    ok: true,
    data: { written: true, key: expect.any(String) },
  });
}, 60_000);

test("journey 2: safe mutation loop with --dry-run, --idempotency-key replay/conflict, and --fields/--max-items", () => {
  const created = runPol(dir, ["identity", "create", "--name", "blindagent", "--local", "--json", "--dir", stateDir]);
  expect(created.status, created.stderr).toBe(0);

  const dryRun = runPol(dir, ["notes", "write", "--text", "Dry run preview", "--dry-run", "--local", "--json", "--dir", stateDir]);
  expect(dryRun.status, dryRun.stderr).toBe(0);
  expect(dryRun.stderr).toBe("");
  const dryRunJson = parseJson<{
    ok: boolean;
    dryRun: boolean;
    data: { app: string; command: string; effect: string; args: { text: string } };
  }>(dryRun.stdout, "notes write dry-run");
  expect(dryRunJson).toMatchObject({
    ok: true,
    dryRun: true,
    data: { app: "notes", command: "write", effect: "write", args: { text: "Dry run preview" } },
  });

  const beforeNotes = runPol(dir, ["notes", "list", "--local", "--json", "--dir", stateDir]);
  expect(beforeNotes.status, beforeNotes.stderr).toBe(0);
  expect(parseJson<{ ok: boolean; data: { notes: unknown[] } }>(beforeNotes.stdout, "notes list after dry-run").data.notes).toEqual([]);

  for (let i = 1; i <= 5; i += 1) {
    const res = runPol(dir, [
      "notes",
      "write",
      "--text",
      `Blind Note ${i}`,
      "--idempotency-key",
      `blind-key-${i}`,
      "--local",
      "--json",
      "--dir",
      stateDir,
    ]);
    expect(res.status, res.stderr).toBe(0);
    expect(parseJson<{ ok: boolean; data: { written: boolean; key: string } }>(res.stdout, `notes write ${i}`)).toEqual({
      ok: true,
      data: { written: true, key: expect.any(String) },
    });
  }

  const replay = runPol(dir, [
    "notes",
    "write",
    "--text",
    "Blind Note 3",
    "--idempotency-key",
    "blind-key-3",
    "--local",
    "--json",
    "--dir",
    stateDir,
  ]);
  expect(replay.status, replay.stderr).toBe(0);
  expect(replay.stderr).toBe("");
  expect(parseJson<{ ok: boolean; data: { written: boolean; key: string } }>(replay.stdout, "notes write replay")).toEqual({
    ok: true,
    data: { written: true, key: expect.any(String) },
  });

  const conflict = runPol(dir, [
    "notes",
    "write",
    "--text",
    "Mutated Note 3",
    "--idempotency-key",
    "blind-key-3",
    "--local",
    "--json",
    "--dir",
    stateDir,
  ]);
  expect(conflict.status).toBe(1);
  expect(conflict.stderr).toBe("");
  const conflictJson = parseJson<{ ok: boolean; error: { code: string } }>(conflict.stdout, "notes write conflict");
  expect(conflictJson.ok).toBe(false);
  expect(conflictJson.error.code).toBe("conflict");

  const shaped = runPol(dir, ["notes", "list", "--fields", "text", "--max-items", "2", "--local", "--json", "--dir", stateDir]);
  expect(shaped.status, shaped.stderr).toBe(0);
  expect(shaped.stderr).toBe("");
  const shapedJson = parseJson<{
    ok: boolean;
    data: { notes: Record<string, unknown>[] };
    meta: {
      fields: string[];
      maxItems: number;
      truncated: boolean;
      truncatedArrays: Record<string, { shown: number; total: number }>;
    };
  }>(shaped.stdout, "notes list shaped");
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
    truncatedArrays: { notes: { shown: 2, total: 5 } },
  });
}, 60_000);

test("journey 3: human-in-the-loop approval via pol resume and signed cap/grant --pass guardrails", async () => {
  const created = runPol(dir, ["identity", "create", "--name", "alice", "--local", "--json", "--dir", stateDir]);
  expect(created.status, created.stderr).toBe(0);

  const seedNote = runPol(dir, ["notes", "write", "--text", "Readable under pass", "--local", "--json", "--dir", stateDir]);
  expect(seedNote.status, seedNote.stderr).toBe(0);

  const rotatePrompt = runPol(dir, ["vault", "rotateKey", "--local", "--json", "--dir", stateDir]);
  expect(rotatePrompt.status).toBe(1);
  expect(rotatePrompt.stderr).toBe("");
  const rotateJson = parseJson<{
    ok: boolean;
    error: { code: string };
    approval?: { token: string };
  }>(rotatePrompt.stdout, "vault rotateKey needs_approval");
  expect(rotateJson.ok).toBe(false);
  expect(rotateJson.error.code).toBe("needs_approval");
  const token = rotateJson.approval?.token ?? "";
  expect(token.length).toBeGreaterThan(0);

  const resumed = runPol(dir, ["resume", token, "--dir", stateDir, "--json"]);
  expect(resumed.status, resumed.stderr).toBe(0);
  expect(resumed.stderr).toBe("");
  const resumedJson = parseJson<{ ok: boolean; data: { currentKv: number; versions: number } }>(resumed.stdout, "pol resume");
  expect(resumedJson.ok).toBe(true);
  expect(resumedJson.data.currentKv).toBeGreaterThanOrEqual(2);
  expect(resumedJson.data.versions).toBeGreaterThanOrEqual(2);

  const replayToken = runPol(dir, ["resume", token, "--dir", stateDir, "--json"]);
  expect(replayToken.status).toBe(1);
  expect(replayToken.stderr).toBe("");
  const replayJson = parseJson<{ ok: boolean; error: { code: string } }>(replayToken.stdout, "pol resume replay");
  expect(replayJson.ok).toBe(false);
  expect(replayJson.error.code).toBe("conflict");

  const readNotesPass = await createSignedPass({
    allow: ["notes.*"],
    effects: ["read"],
    until: Date.now() + 60_000,
    key: "notes-read-pass",
  });
  const passFile = join(dir, "notes-read.pass");
  writeFileSync(passFile, readNotesPass, { mode: 0o600 });

  const allowedRead = runPol(dir, ["notes", "list", "--local", "--json", "--dir", stateDir, "--pass", passFile]);
  expect(allowedRead.status, allowedRead.stderr).toBe(0);
  const readJson = parseJson<{ ok: boolean; data: { notes: Array<{ text: string }> } }>(allowedRead.stdout, "notes list with read pass");
  expect(readJson.ok).toBe(true);
  expect(readJson.data.notes.map((n) => n.text)).toContain("Readable under pass");

  const blockedWrite = runPol(dir, [
    "notes",
    "write",
    "--text",
    "Blocked by read-only pass",
    "--local",
    "--json",
    "--dir",
    stateDir,
    "--pass",
    passFile,
  ]);
  expect(blockedWrite.status).toBe(1);
  expect(blockedWrite.stderr).toBe("");
  expect(parseJson<{ ok: boolean; error: { code: string } }>(blockedWrite.stdout, "notes write blocked").error.code).toBe("forbidden");

  const blockedEvents = runPol(dir, [
    "events",
    "list",
    "--local",
    "--json",
    "--dir",
    stateDir,
    "--city",
    TEST_CITY_DID,
    "--pass",
    passFile,
  ]);
  expect(blockedEvents.status).toBe(1);
  expect(blockedEvents.stderr).toBe("");
  expect(parseJson<{ ok: boolean; error: { code: string } }>(blockedEvents.stdout, "events list blocked").error.code).toBe("forbidden");

  const expiredPass = await createSignedPass({
    allow: ["notes.*"],
    effects: ["read"],
    until: Date.now() - 60_000,
    key: "notes-expired-pass",
  });
  const expiredRead = runPol(dir, ["notes", "list", "--local", "--json", "--dir", stateDir, "--pass", expiredPass]);
  expect(expiredRead.status).toBe(1);
  expect(expiredRead.stderr).toBe("");
  expect(parseJson<{ ok: boolean; error: { code: string } }>(expiredRead.stdout, "expired pass blocked").error.code).toBe("forbidden");
}, 60_000);

test("journey 4: live zu-svc discovery, dry-run, shaped calls, and read-only host status without leaking secrets", async () => {
  const callerDid = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
  const callerSecret = randomSecretKey();
  const callerSecretHex = toHex(callerSecret);
  const callerSigner = secretKeySigner(callerSecret);
  const keyFile = join(dir, "caller.json");
  writeFileSync(keyFile, JSON.stringify({ did: callerDid, secret: callerSecretHex }), { mode: 0o600 });

  const catalogDesc = service({
    $type: "svc",
    v: 1,
    name: "catalog",
    doc: "Catalog query service",
    calls: {
      search: {
        doc: "Search items",
        args: { type: "map", fields: { query: { type: "string", doc: "Query text" } }, req: ["query"] },
        ret: {
          type: "map",
          fields: {
            echo: { type: "string" },
            items: {
              type: "list",
              items: {
                type: "map",
                fields: { id: { type: "string" }, title: { type: "string" }, internalNote: { type: "string" } },
              },
            },
          },
        },
      },
    },
  });

  const services = new Services();
  services.load(TEST_CITY_DID, {
    description: catalogDesc,
    call: async (_call, input, ctx) => {
      const q = typeof input.query === "string" ? input.query : "";
      return {
        echo: `${q}:${ctx.asker ?? "anon"}`,
        items: [
          { id: "c1", title: "Item One", internalNote: "secret-note-1" },
          { id: "c2", title: "Item Two", internalNote: "secret-note-2" },
          { id: "c3", title: "Item Three", internalNote: "secret-note-3" },
        ],
      } satisfies ValueMap;
    },
  });

  const nonces = new NonceStore();
  const keys = {
    isCurrentKey: (by: string, pub: string) => by === callerDid && pub === callerSigner.pub,
    isKeyOf: (by: string, pub: string) => by === callerDid && pub === callerSigner.pub,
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
  const hostUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    const svcListRes = await runPolAsync(dir, ["svc", "list", "--host", hostUrl, "--json"]);
    expect(svcListRes.status, svcListRes.stderr).toBe(0);
    expect(svcListRes.stderr).toBe("");
    const svcListJson = parseJson<{ ok: boolean; data: { services: Array<{ name: string; calls: string[] }> } }>(
      svcListRes.stdout,
      "pol svc list",
    );
    expect(svcListJson.ok).toBe(true);
    expect(svcListJson.data.services[0]).toMatchObject({ name: "catalog", calls: ["search"] });

    const svcSchemaRes = await runPolAsync(dir, ["svc", "schema", "catalog", "--host", hostUrl, "--json"]);
    expect(svcSchemaRes.status, svcSchemaRes.stderr).toBe(0);
    expect(svcSchemaRes.stderr).toBe("");
    const svcSchemaJson = parseJson<{
      ok: boolean;
      data: { service: string; calls: { search: { args: { required: string[] } } } };
    }>(svcSchemaRes.stdout, "pol svc schema");
    expect(svcSchemaJson.ok).toBe(true);
    expect(svcSchemaJson.data.service).toBe("catalog");
    expect(svcSchemaJson.data.calls.search.args.required).toEqual(["query"]);

    const requestsBeforeDryRun = requests;
    const svcDryRes = await runPolAsync(dir, [
      "svc",
      "call",
      "catalog",
      "search",
      "--host",
      hostUrl,
      "--input",
      '{"query":"zuzalu"}',
      "--key-file",
      keyFile,
      "--dry-run",
      "--json",
    ]);
    expect(svcDryRes.status, svcDryRes.stderr).toBe(0);
    expect(svcDryRes.stderr).toBe("");
    expect(requests).toBe(requestsBeforeDryRun);
    expect(svcDryRes.stdout).not.toContain(callerSecretHex);
    expect(
      parseJson<{ ok: boolean; dryRun: boolean; data: { as: string; input: { query: string } } }>(svcDryRes.stdout, "pol svc call dry-run"),
    ).toMatchObject({ ok: true, dryRun: true, data: { as: callerDid, input: { query: "zuzalu" } } });

    const svcCallRes = await runPolAsync(dir, [
      "svc",
      "call",
      "catalog",
      "search",
      "--host",
      hostUrl,
      "--input",
      '{"query":"zuzalu"}',
      "--key-file",
      keyFile,
      "--fields",
      "id,title",
      "--max-items",
      "2",
      "--json",
    ]);
    expect(svcCallRes.status, svcCallRes.stderr).toBe(0);
    expect(svcCallRes.stderr).toBe("");
    expect(svcCallRes.stdout).not.toContain(callerSecretHex);
    const svcCallJson = parseJson<{
      ok: boolean;
      data: { echo: string; items: Record<string, unknown>[] };
      meta: { truncated: boolean; truncatedArrays: Record<string, { shown: number; total: number }> };
    }>(svcCallRes.stdout, "pol svc call live");
    expect(svcCallJson.ok).toBe(true);
    expect(svcCallJson.data).toEqual({
      echo: `zuzalu:${callerDid}`,
      items: [
        { id: "c1", title: "Item One" },
        { id: "c2", title: "Item Two" },
      ],
    });
    expect(svcCallJson.meta.truncated).toBe(true);
    expect(svcCallJson.meta.truncatedArrays.items).toEqual({ shown: 2, total: 3 });
  } finally {
    await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
  }

  const hostDir = join(dir, "host-data");
  mkdirSync(hostDir, { recursive: true });
  const db = new DatabaseSync(join(hostDir, "host.sqlite"));
  db.exec(`
    create table heads (cid blob not null, by_did text not null, type text not null, key text not null, at integer not null);
    create table bodies (cid blob primary key, bytes blob not null);
  `);
  const insertHead = db.prepare("insert into heads (cid, by_did, type, key, at) values (?, ?, ?, ?, ?)");
  insertHead.run(new Uint8Array([1]), "did:zu:actor000000000000000001", "note/item", "n1", 1000);
  insertHead.run(new Uint8Array([2]), "did:zu:actor000000000000000001", "note/item", "n2", 2000);
  insertHead.run(new Uint8Array([3]), "did:zu:actor000000000000000002", "note/item", "n3", 3000);
  insertHead.run(new Uint8Array([4]), "did:zu:actor000000000000000002", "note/item", "n4", 4000);
  db.close();

  const citySecretHex = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
  const rotationSecretHex = "fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210";
  writeFileSync(
    join(hostDir, "city.json"),
    JSON.stringify({
      did: TEST_CITY_DID,
      secret: citySecretHex,
      rotation: { curve: "p256", secret: rotationSecretHex },
    }),
  );

  mkdirSync(join(hostDir, "blobs", "12"), { recursive: true });
  mkdirSync(join(hostDir, "blobs", "tmp"), { recursive: true });
  writeFileSync(join(hostDir, "blobs", "12", "bafkreia"), "a");
  writeFileSync(join(hostDir, "blobs", "12", "bafkreib"), "b");
  writeFileSync(join(hostDir, "blobs", "12", "bafkreic"), "c");
  writeFileSync(join(hostDir, "blobs", "tmp", "partial"), "tmp");

  const hostStatus = runPol(dir, ["host", "status", "--dir", hostDir, "--json"]);
  expect(hostStatus.status, hostStatus.stderr).toBe(0);
  expect(hostStatus.stderr).toBe("");
  expect(hostStatus.stdout).not.toContain(citySecretHex);
  expect(hostStatus.stdout).not.toContain(rotationSecretHex);
  expect(hostStatus.stderr).not.toContain(citySecretHex);
  expect(hostStatus.stderr).not.toContain(rotationSecretHex);
  expect(parseJson<{ ok: boolean; data: Record<string, unknown> }>(hostStatus.stdout, "pol host status")).toEqual({
    ok: true,
    data: {
      dir: hostDir,
      dbExists: true,
      cityKeyExists: true,
      cityDid: TEST_CITY_DID,
      tables: ["bodies", "heads"],
      actors: 2,
      records: 4,
      blobs: 3,
    },
  });
}, 60_000);

test("journey 5: subprocess pol mcp stdio JSON-RPC session handles tools, idempotency, conflict, and clean EOF exit", async () => {
  const created = runPol(dir, ["identity", "create", "--name", "mcpagent", "--local", "--json", "--dir", stateDir]);
  expect(created.status, created.stderr).toBe(0);

  const child = spawn(process.execPath, [POL_BIN, "mcp", "--local", "--dir", stateDir], {
    cwd: REPO_ROOT,
    env: isolatedEnvFor(dir),
    stdio: ["pipe", "pipe", "pipe"],
  });

  const lines: string[] = [];
  let stdoutBuf = "";
  let stderrText = "";
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    stdoutBuf += chunk;
    let nl = stdoutBuf.indexOf("\n");
    while (nl >= 0) {
      const line = stdoutBuf.slice(0, nl).trim();
      stdoutBuf = stdoutBuf.slice(nl + 1);
      if (line !== "") lines.push(line);
      nl = stdoutBuf.indexOf("\n");
    }
  });
  child.stderr.on("data", (chunk: string) => {
    stderrText += chunk;
  });

  const exitPromise = new Promise<{ readonly code: number | null; readonly signal: NodeJS.Signals | null }>((resolveExit) => {
    child.once("close", (code, signal) => resolveExit({ code, signal }));
  });

  const waitForResponses = async (count: number): Promise<void> => {
    const start = Date.now();
    while (lines.length < count) {
      if (child.exitCode !== null) {
        throw new Error(`pol mcp exited prematurely (${child.exitCode}) waiting for ${count} responses: ${stderrText}`);
      }
      if (Date.now() - start > 15_000) {
        throw new Error(`Timed out waiting for ${count} MCP responses (got ${lines.length}): ${stderrText}`);
      }
      await new Promise((r) => setTimeout(r, 15));
    }
  };

  try {
    child.stdin.write(
      `${JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "blind-agent", version: "1.0.0" } },
      })}\n`,
    );
    await waitForResponses(1);
    const initRes = parseJson<{
      jsonrpc: string;
      id: number;
      result: { protocolVersion: string; capabilities: { tools: unknown }; serverInfo: { name: string } };
    }>(lines[0] ?? "", "MCP initialize");
    expect(initRes.id).toBe(1);
    expect(initRes.result.capabilities.tools).toBeDefined();
    expect(initRes.result.serverInfo.name).toBe("pol");

    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" })}\n`);
    await waitForResponses(2);
    const listRes = parseJson<{
      id: number;
      result: {
        tools: Array<{
          name: string;
          inputSchema: { properties?: Record<string, unknown> };
          annotations: { readOnlyHint: boolean; destructiveHint: boolean };
        }>;
      };
    }>(lines[1] ?? "", "MCP tools/list");
    expect(listRes.id).toBe(2);
    const appSet = new Set(listRes.result.tools.map((t) => t.name.split(".")[0] ?? ""));
    expect(appSet.size).toBeGreaterThanOrEqual(31);
    for (const requiredApp of REQUIRED_APPS) {
      expect(appSet.has(requiredApp)).toBe(true);
    }
    expect([...appSet].filter((name) => name === "health" || name.startsWith("health-"))).toEqual([]);

    const notesWriteTool = listRes.result.tools.find((t) => t.name === "notes.write");
    const notesListTool = listRes.result.tools.find((t) => t.name === "notes.list");
    expect(notesWriteTool?.inputSchema.properties?._idempotencyKey).toBeDefined();
    expect(notesWriteTool?.annotations.readOnlyHint).toBe(false);
    expect(notesListTool?.inputSchema.properties?._idempotencyKey).toBeUndefined();
    expect(notesListTool?.annotations.readOnlyHint).toBe(true);

    const callTool = async (expectedCount: number, id: number, name: string, args: Record<string, unknown>) => {
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } })}\n`);
      await waitForResponses(expectedCount);
      return parseJson<{
        id: number;
        result: { isError: boolean; structuredContent: { ok: boolean; data?: Record<string, unknown>; error?: { code: string } } };
      }>(lines[expectedCount - 1] ?? "", `MCP tools/call ${name}`);
    };

    const writeFirst = await callTool(3, 3, "notes.write", { text: "MCP blind note", _idempotencyKey: "mcp-blind-1" });
    expect(writeFirst.id).toBe(3);
    expect(writeFirst.result.isError).toBe(false);
    expect(writeFirst.result.structuredContent).toEqual({ ok: true, data: { written: true, key: expect.any(String) } });

    const writeReplay = await callTool(4, 4, "notes.write", { text: "MCP blind note", _idempotencyKey: "mcp-blind-1" });
    expect(writeReplay.id).toBe(4);
    expect(writeReplay.result.isError).toBe(false);
    expect(writeReplay.result.structuredContent).toEqual(writeFirst.result.structuredContent);

    const writeConflict = await callTool(5, 5, "notes.write", { text: "Tampered MCP note", _idempotencyKey: "mcp-blind-1" });
    expect(writeConflict.id).toBe(5);
    expect(writeConflict.result.isError).toBe(true);
    expect(writeConflict.result.structuredContent.ok).toBe(false);
    expect(writeConflict.result.structuredContent.error?.code).toBe("conflict");

    const listNotes = await callTool(6, 6, "notes.list", {});
    expect(listNotes.id).toBe(6);
    expect(listNotes.result.isError).toBe(false);
    expect(listNotes.result.structuredContent.ok).toBe(true);
    const notes = (listNotes.result.structuredContent.data as { notes: Array<{ text: string }> }).notes;
    expect(notes).toHaveLength(1);
    expect(notes[0]?.text).toBe("MCP blind note");

    child.stdin.end();
    const exited = await exitPromise;
    expect(exited.code).toBe(0);
    expect(exited.signal).toBeNull();
    expect(stderrText).toBe("");
  } finally {
    if (child.exitCode === null) {
      child.kill("SIGTERM");
    }
  }
}, 60_000);
