import { existsSync, lstatSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { type App, boot, type Layer } from "@pol/boot";
import { buildCliModules } from "@pol/bundle-cli/modules";
import { runAgentCli } from "@pol/command/agent";
import { DaemonServerService } from "@pol/command/daemon";
import { probeActiveDaemon, sendSocketRequest } from "@pol/command/daemon-client";
import { DAEMON_BROKERS_FILE } from "@pol/command/pass-ops";
import { runSvcCli } from "@pol/command/svc";
import { encodeHeld } from "@pol/contract/identity";
import { openNodeKeyringKv, openNodeRecordDb } from "@pol/device/node-storage";
import { createHandler, DiffSets, deliver, LiveBus, provider, Services, Storage, staticKeys } from "@pol/host";
import { profiles } from "@pol/profiles";
import { bodyCid, decode, encode, fromHex, ROLE_TYPE, recordCid, secretKeySigner, service, signRecord, type ValueMap } from "@pol/zu";
import { afterEach, describe, expect, test, vi } from "vitest";
import { type CliIo, runCommandCli, runResumeCli } from "../src/command.ts";
import { runDaemonCli } from "../src/daemon.ts";
import { runMcpCli } from "../src/mcp.ts";
import { type CommandRuntime, startCommandRuntime } from "../src/runtime.ts";

const CITY_SIGNER = secretKeySigner(fromHex("c5aa8df43f9f837bedb7442f31dcb7b166d38535076f094b85ce3a2e0b4458f7"));
const CITY_DID = "did:zu:q4cm5j2xk7hvn3oaz6t2wplb";
const TEST_ORIGIN = "http://city.pass.local.test";

const sttDesc = service({
  $type: "svc",
  v: 1,
  name: "stt",
  doc: "Speech transcription service.",
  calls: {
    start: {
      doc: "Start transcription.",
      args: { type: "map", req: ["lang"], fields: { lang: { type: "string" } } },
      ret: { type: "map", req: ["session", "asker"], fields: { session: { type: "string" }, asker: { type: "string" } } },
    },
    admin: {
      doc: "Administrative endpoint.",
      args: { type: "map" },
      ret: { type: "map", req: ["ok"], fields: { ok: { type: "boolean" } } },
    },
  },
});

const agentDesc = service({
  $type: "svc",
  v: 1,
  name: "agent",
  doc: "Remote host agent runner.",
  calls: {
    start: {
      doc: "Start an agent job.",
      args: {
        type: "map",
        req: ["ask"],
        fields: {
          ask: { type: "string" },
          id: { type: "string" },
          slot: { type: "string" },
          think: { type: "boolean" },
          sandbox: { type: "boolean" },
          maxSteps: { type: "integer" },
        },
      },
      ret: { type: "map", req: ["job", "state"], fields: { job: { type: "string" }, state: { type: "string" } } },
    },
    get: {
      doc: "Get agent job state.",
      args: { type: "map", req: ["job"], fields: { job: { type: "string" }, after: { type: "integer" } } },
      ret: {
        type: "map",
        req: ["job", "state", "steps", "tokens", "events"],
        fields: {
          job: { type: "string" },
          state: { type: "string" },
          steps: { type: "integer" },
          tokens: { type: "integer" },
          text: { type: "string" },
          events: { type: "list" },
        },
      },
    },
    list: {
      doc: "List agent jobs.",
      args: { type: "map", fields: { limit: { type: "integer" } } },
      ret: { type: "map", req: ["jobs"], fields: { jobs: { type: "list" } } },
    },
  },
});

const llmDesc = service({
  $type: "svc",
  v: 1,
  name: "llm",
  doc: "General language model service.",
  calls: {
    chat: {
      doc: "Chat completion.",
      args: { type: "map", req: ["prompt"], fields: { prompt: { type: "string" } } },
      ret: { type: "map", req: ["reply"], fields: { reply: { type: "string" } } },
    },
  },
});

function linkLayer(origin: string, cityDid: string): Layer {
  return {
    source: "test-inproc-pass-host",
    patches: [
      { op: "config", id: "city", config: { city: cityDid, label: "Test City" } },
      { op: "config", id: "link", config: { origin, retryBaseMs: 15, retryMaxMs: 40, downAfterMs: 60, deadlineMs: 400 } },
      { op: "config", id: "sync", config: { bootKickMs: 60_000, settleMs: 100, firstReadMs: 1_000, live: false } },
    ],
  };
}

function localDaemonOverlay(dir: string, cityDid: string): Layer {
  return {
    source: "test-local-daemon",
    patches: [
      { op: "disabled", id: "sync", disabled: true },
      { op: "disabled", id: "host", disabled: true },
      { op: "config", id: "node-storage", config: { dir } },
      { op: "config", id: "city", config: { city: cityDid, label: "Test City" } },
      { op: "config", id: "commands", config: { dir, city: cityDid, local: true, target: "" } },
      { op: "config", id: "app-identity", config: { city: cityDid, local: true, registerUpgrade: true } },
      { op: "config", id: "daemon", config: { idleMs: 60_000, cityInput: "" } },
    ],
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

function createMcpSessionHarness(argv: readonly string[]) {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const lines: Record<string, unknown>[] = [];
  let buf = "";
  stdout.on("data", (chunk: Buffer) => {
    buf += chunk.toString("utf8");
    let nl = buf.indexOf("\n");
    while (nl >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (line !== "") lines.push(JSON.parse(line) as Record<string, unknown>);
      nl = buf.indexOf("\n");
    }
  });
  const done = runMcpCli(argv, { stdin, stdout, stderr });
  let nextId = 1;

  const request = async <T = Record<string, unknown>>(method: string, params?: Record<string, unknown>): Promise<T> => {
    const id = nextId++;
    stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, ...(params !== undefined ? { params } : {}) })}\n`);
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      const found = lines.find((item) => item.id === id);
      if (found) return found as T;
      await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error(`Timed out waiting for MCP response to ${method} (#${id})`);
  };

  return {
    request,
    close: async (): Promise<number> => {
      stdin.end();
      return done;
    },
  };
}

describe("CLI capability pass suite, keyring-free did:key zu-svc auth, daemon broker tokens, and MCP confirmation", () => {
  const tempDirs: string[] = [];
  const cleanups: Array<() => Promise<void>> = [];

  const makeTempDir = (prefix: string): string => {
    const dir = mkdtempSync(join(tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  };

  afterEach(async () => {
    delete process.env.POL_DAEMON_BROKER;
    vi.restoreAllMocks();
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      if (fn) await fn().catch(() => undefined);
    }
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) rmSync(dir, { recursive: true, force: true });
    }
  });

  test("pass.grant issues standalone 0o600 did:key credential authenticating pol svc and pol host-agent without keys-pol-keys.sqlite until pass.revoke", async () => {
    const hostDir = makeTempDir("pol-pass-host-");
    const ownerDir = makeTempDir("pol-pass-owner-");
    const assistantDir = makeTempDir("pol-pass-assistant-");

    const storage = new Storage(hostDir);
    const live = new LiveBus();
    const services = new Services();
    const residents = new Set<string>();
    const keyMap: Record<string, string[]> = { [CITY_DID]: [CITY_SIGNER.pub] };
    const keys = staticKeys(keyMap);

    services.load(
      CITY_DID,
      provider(
        sttDesc,
        {
          start: async (input, ctx) => ({
            session: `stt-${input.lang}`,
            asker: ctx.asker ?? "anon",
          }),
          admin: async () => ({ ok: true }),
        },
        (asker) => asker !== undefined && residents.has(asker),
      ),
    );
    services.load(
      CITY_DID,
      provider(
        agentDesc,
        {
          start: async (input, ctx) => ({
            job: `job-for-${(ctx.asker ?? "anon").slice(-6)}-${input.ask.length}`,
            state: "done",
          }),
          get: async (input) => ({
            job: input.job,
            state: "done",
            steps: 1,
            tokens: 42,
            text: "Completed under cap/grant",
            events: [],
          }),
          list: async () => ({
            jobs: [
              {
                job: "job-1",
                state: "done",
                ask: "Check schedule",
                steps: 1,
                tokens: 42,
                createdAt: 1_750_000_000_000,
                updatedAt: 1_750_000_001_000,
              },
            ],
          }),
        },
        (asker) => asker !== undefined && residents.has(asker),
      ),
    );
    services.load(
      CITY_DID,
      provider(
        llmDesc,
        {
          chat: async (input) => ({ reply: `echo:${input.prompt}` }),
        },
        (asker) => asker !== undefined && residents.has(asker),
      ),
    );

    const handler = createHandler({
      storage,
      keys,
      live,
      services,
      diffSets: new DiffSets(storage, 1_000_000),
      origins: [TEST_ORIGIN],
    });

    const mockFetch: typeof fetch = async (input, init) => {
      const req = input instanceof Request ? input : new Request(input, init);
      const url = new URL(req.url);
      if (url.origin !== TEST_ORIGIN) {
        throw new TypeError(`unexpected fetch: ${req.url}`);
      }
      if (url.pathname === "/.well-known/pol-city") {
        return Response.json({ did: CITY_DID, name: "Test City" });
      }
      return handler(req);
    };
    vi.spyOn(globalThis, "fetch").mockImplementation(mockFetch);

    const ownerRuntime: CommandRuntime = await startCommandRuntime({
      profile: "cli",
      dir: ownerDir,
      city: TEST_ORIGIN,
      local: false,
      patches: [linkLayer(TEST_ORIGIN, CITY_DID)],
      syncTimeoutMs: 2_000,
    });
    cleanups.push(() => ownerRuntime.dispose({ flush: false }));
    ownerRuntime.app.ctx.on("store/is-key", (did, pub) => Promise.resolve(keyMap[did]?.includes(pub) ?? false));

    const identityCmds = await ownerRuntime.commandsOf("identity");
    const created = await identityCmds?.create?.run({ submitPlc: false }, ownerRuntime.dispatchEnv("identity"));
    expect(created?.ok).toBe(true);
    const ownerDid = created?.ok ? (created.data as { readonly did: string }).did : "";
    const ownerPub = ownerRuntime.app.ctx.get("keys")?.pub();
    if (!ownerPub) throw new Error("missing owner pubkey");
    keyMap[ownerDid] = [ownerPub];
    residents.add(ownerDid);

    const now = Date.now();
    const resBody = { who: ownerDid, kind: "resident", ok: true };
    const resHeader = await signRecord(
      { by: CITY_DID, to: CITY_DID, type: ROLE_TYPE, key: "res-1", at: now, body: bodyCid(resBody) },
      CITY_SIGNER,
    );
    await deliver({ storage, keys, live }, decode(encode({ recs: [resHeader], blocks: { [bodyCid(resBody).toString()]: resBody } })));

    const credFile = join(assistantDir, "assistant.pass.json");
    const grantIo = captureIo();
    expect(
      await runCommandCli(
        ["pass", "grant", "--can", "stt/start,agent/*", "--key", "assistant-1", "--out", credFile, "--json"],
        grantIo.io,
        { warmRuntime: ownerRuntime },
      ),
    ).toBe(0);
    const grantJson = JSON.parse(grantIo.out.join("\n")) as {
      ok: boolean;
      data: { mode: string; cap: string; who: string; key: string; city: string; can: string[]; file: string };
    };
    expect(grantJson.ok).toBe(true);
    expect(grantJson.data.mode).toBe("service");
    expect(grantJson.data.who).toMatch(/^did:key:z6Mk/);
    expect(grantJson.data.city).toBe(CITY_DID);
    expect(grantJson.data.key).toBe("assistant-1");
    expect(grantJson.data.can).toEqual(["stt/start", "agent/*"]);
    expect(grantJson.data.file).toBe(credFile);
    expect(lstatSync(credFile).mode & 0o777).toBe(0o600);

    expect(existsSync(join(assistantDir, "keys-pol-keys.sqlite"))).toBe(false);
    expect(readdirSync(assistantDir)).toEqual(["assistant.pass.json"]);

    const listPassIo = captureIo();
    expect(await runCommandCli(["pass", "list", "--limit", "10", "--json"], listPassIo.io, { warmRuntime: ownerRuntime })).toBe(0);
    const listPassJson = JSON.parse(listPassIo.out.join("\n")) as {
      ok: boolean;
      data: { items: Array<{ kind: string; key: string; who?: string; cap?: string; can: string[] }> };
    };
    expect(listPassJson.ok).toBe(true);
    expect(listPassJson.data.items).toEqual([
      expect.objectContaining({
        kind: "cap/grant",
        key: "assistant-1",
        who: grantJson.data.who,
        cap: grantJson.data.cap,
        can: ["stt/start", "agent/*"],
      }),
    ]);

    const inspectIo = captureIo();
    expect(await runCommandCli(["pass", "inspect", "--pass", credFile, "--json"], inspectIo.io, { warmRuntime: ownerRuntime })).toBe(0);
    const inspectOutText = inspectIo.out.join("\n");
    const rawSecretInFile = (JSON.parse(readFileSync(credFile, "utf8")) as { secret: string }).secret;
    expect(inspectOutText).not.toContain(rawSecretInFile);
    expect(JSON.parse(inspectOutText)).toMatchObject({
      ok: true,
      data: {
        signed: true,
        who: grantJson.data.who,
        issuer: ownerDid,
        city: CITY_DID,
        cap: grantJson.data.cap,
        key: "assistant-1",
        allow: ["stt/start", "agent/*"],
        hasHolderKey: true,
        isBrokerToken: false,
      },
    });

    const svcListOut: string[] = [];
    const svcListErr: string[] = [];
    expect(
      await runSvcCli(["list", "--host", TEST_ORIGIN, "--dir", assistantDir, "--pass", credFile, "--json"], {
        stdout: (line) => svcListOut.push(line),
        stderr: (line) => svcListErr.push(line),
        fetch: mockFetch,
      }),
      svcListOut.join("\n") || svcListErr.join("\n"),
    ).toBe(0);
    const svcListed = JSON.parse(svcListOut.join("\n")) as {
      ok: boolean;
      data: { services: Array<{ name: string; calls: string[] }> };
    };
    expect(svcListed.ok).toBe(true);
    expect(svcListed.data.services.map((s) => ({ name: s.name, calls: s.calls }))).toEqual([
      { name: "agent", calls: ["get", "list", "start"] },
      { name: "stt", calls: ["start"] },
    ]);

    const svcCallOut: string[] = [];
    expect(
      await runSvcCli(
        ["--pass", credFile, "call", "stt", "start", "--host", TEST_ORIGIN, "--dir", assistantDir, "--input", '{"lang":"en"}', "--json"],
        {
          stdout: (line) => svcCallOut.push(line),
          stderr: () => undefined,
          fetch: mockFetch,
        },
      ),
    ).toBe(0);
    expect(JSON.parse(svcCallOut.join("\n"))).toEqual({
      ok: true,
      data: {
        session: "stt-en",
        asker: ownerDid,
      },
    });

    const ungrantedSvcOut: string[] = [];
    expect(
      await runSvcCli(
        ["call", "llm", "chat", "--host", TEST_ORIGIN, "--dir", assistantDir, "--input", '{"prompt":"hi"}', "--pass", credFile, "--json"],
        {
          stdout: (line) => ungrantedSvcOut.push(line),
          stderr: () => undefined,
          fetch: mockFetch,
        },
      ),
    ).toBe(1);
    expect(JSON.parse(ungrantedSvcOut.join("\n"))).toMatchObject({
      ok: false,
      error: { code: "forbidden" },
    });

    const agentStartOut: string[] = [];
    expect(
      await runAgentCli(["start", "--host", TEST_ORIGIN, "--dir", assistantDir, "--ask", "Draft notes", "--pass", credFile, "--json"], {
        stdout: (line) => agentStartOut.push(line),
        stderr: () => undefined,
        fetch: mockFetch,
      }),
    ).toBe(0);
    expect(JSON.parse(agentStartOut.join("\n"))).toMatchObject({
      job: expect.stringContaining("job-for-"),
      state: "done",
    });

    expect(existsSync(join(assistantDir, "keys-pol-keys.sqlite"))).toBe(false);

    const revokeNeedsApproval = captureIo();
    expect(
      await runCommandCli(["pass", "revoke", "--key", "assistant-1", "--json"], revokeNeedsApproval.io, {
        warmRuntime: ownerRuntime,
      }),
    ).toBe(1);
    const revokeApprovalJson = JSON.parse(revokeNeedsApproval.out.join("\n")) as {
      ok: boolean;
      error: { code: string };
      approval?: { token: string };
    };
    expect(revokeApprovalJson.error.code).toBe("needs_approval");

    const ownerResumeRevoke = captureIo();
    expect(
      await runResumeCli([revokeApprovalJson.approval?.token ?? "", "--json"], ownerResumeRevoke.io, {
        warmRuntime: ownerRuntime,
      }),
    ).toBe(0);
    expect(JSON.parse(ownerResumeRevoke.out.join("\n"))).toEqual({
      ok: true,
      data: { key: "assistant-1", revokedCapGrant: true, revokedBroker: false },
    });

    const afterRevokeSvcOut: string[] = [];
    expect(
      await runSvcCli(
        ["call", "stt", "start", "--host", TEST_ORIGIN, "--dir", assistantDir, "--input", '{"lang":"en"}', "--pass", credFile, "--json"],
        {
          stdout: (line) => afterRevokeSvcOut.push(line),
          stderr: () => undefined,
          fetch: mockFetch,
        },
      ),
    ).toBe(1);
    const deniedAfterRevoke = JSON.parse(afterRevokeSvcOut.join("\n")) as { ok: boolean; error: { code: string; messageKey: string } };
    expect(deniedAfterRevoke.ok).toBe(false);
    expect(deniedAfterRevoke.error.code).toBe("forbidden");
    expect(deniedAfterRevoke.error.messageKey).toContain("deny");

    const afterRevokeAgentOut: string[] = [];
    expect(
      await runAgentCli(["start", "--host", TEST_ORIGIN, "--dir", assistantDir, "--ask", "After revoke", "--pass", credFile, "--json"], {
        stdout: (line) => afterRevokeAgentOut.push(line),
        stderr: () => undefined,
        fetch: mockFetch,
      }),
    ).toBe(1);
    expect(JSON.parse(afterRevokeAgentOut.join("\n"))).toMatchObject({
      ok: false,
      error: { code: "forbidden" },
    });
  }, 30_000);

  test("pass.grant --mode broker enforces daemon socket scopes, blocks stop and resume, and forces confirm: true to needs_approval even with --yes", async () => {
    const ownerDir = makeTempDir("pol-dmn-owner-");
    const agentDir = makeTempDir("pol-dmn-agent-");

    let daemonApp: App | undefined = await boot(profiles.daemon, [localDaemonOverlay(ownerDir, CITY_DID)], {
      modules: buildCliModules(),
    });
    cleanups.push(async () => {
      await daemonApp?.dispose();
      daemonApp = undefined;
    });
    expect(daemonApp.ctx.daemon).toBeInstanceOf(DaemonServerService);
    const socketPath = daemonApp.ctx.daemon.socketPath;

    const createRes = await sendSocketRequest<{ code: number; stdout: string[] }>(
      socketPath,
      { op: "exec", argv: ["identity", "create", "--name", "DaemonOwner", "--local", "--json"] },
      10_000,
    );
    expect(createRes.code).toBe(0);

    const writeNoteRes = await sendSocketRequest<{ code: number; stdout: string[] }>(
      socketPath,
      { op: "exec", argv: ["notes", "write", "--text", "Broker visible note", "--local", "--json"] },
      10_000,
    );
    expect(writeNoteRes.code).toBe(0);

    const brokerFile = join(agentDir, "broker.pass.json");
    const grantRes = await sendSocketRequest<{ code: number; stdout: string[]; stderr: string[] }>(
      socketPath,
      {
        op: "exec",
        argv: [
          "pass",
          "grant",
          "--mode",
          "broker",
          "--can",
          "notes.list,vault.rotateKey",
          "--key",
          "broker-notes",
          "--out",
          brokerFile,
          "--local",
          "--json",
        ],
      },
      10_000,
    );
    expect(grantRes.code, grantRes.stderr.join("\n")).toBe(0);
    expect(lstatSync(brokerFile).mode & 0o777).toBe(0o600);
    expect(lstatSync(join(ownerDir, DAEMON_BROKERS_FILE)).mode & 0o777).toBe(0o600);

    const brokerJson = JSON.parse(readFileSync(brokerFile, "utf8")) as { token: string; socket: string; secret?: unknown };
    expect(brokerJson.socket).toBe(socketPath);
    expect(brokerJson.secret).toBeUndefined();
    expect(existsSync(join(agentDir, "keys-pol-keys.sqlite"))).toBe(false);

    const allowedRead = captureIo();
    expect(await runCommandCli(["notes", "list", "--local", "--json", "--dir", agentDir, "--pass", brokerFile], allowedRead.io)).toBe(0);
    const allowedReadJson = JSON.parse(allowedRead.out.join("\n")) as {
      ok: boolean;
      data: { notes: Array<{ text: string }> };
    };
    expect(allowedReadJson.ok).toBe(true);
    expect(allowedReadJson.data.notes.map((n) => n.text)).toEqual(["Broker visible note"]);
    expect(existsSync(join(agentDir, "keys-pol-keys.sqlite"))).toBe(false);

    process.env.POL_DAEMON_BROKER = brokerFile;
    const envAllowedRead = captureIo();
    expect(await runCommandCli(["notes", "list", "--local", "--json", "--dir", agentDir], envAllowedRead.io)).toBe(0);
    expect(JSON.parse(envAllowedRead.out.join("\n"))).toMatchObject({ ok: true });

    const envStopOut: string[] = [];
    expect(
      await runDaemonCli(["stop", "--dir", ownerDir, "--json"], {
        stdout: (line) => envStopOut.push(line),
        stderr: () => undefined,
      }),
    ).toBe(1);
    expect(JSON.parse(envStopOut.join("\n"))).toMatchObject({
      ok: false,
      error: { code: "forbidden" },
    });
    delete process.env.POL_DAEMON_BROKER;

    const blockedWrite = captureIo();
    expect(
      await runCommandCli(
        ["notes", "write", "--text", "Ungranted write", "--local", "--json", "--dir", agentDir, "--pass", brokerFile],
        blockedWrite.io,
      ),
    ).toBe(1);
    expect(JSON.parse(blockedWrite.out.join("\n"))).toMatchObject({
      ok: false,
      error: { code: "forbidden" },
    });

    const confirmForced = captureIo();
    expect(
      await runCommandCli(["vault", "rotateKey", "--yes", "--local", "--json", "--dir", agentDir, "--pass", brokerFile], confirmForced.io),
    ).toBe(1);
    const confirmForcedJson = JSON.parse(confirmForced.out.join("\n")) as {
      ok: boolean;
      error: { code: string };
      approval?: { token: string };
    };
    expect(confirmForcedJson.ok).toBe(false);
    expect(confirmForcedJson.error.code).toBe("needs_approval");
    const pendingToken = confirmForcedJson.approval?.token ?? "";
    expect(pendingToken.length).toBeGreaterThan(10);

    const blockedSocketResume = await sendSocketRequest<{
      ok?: boolean;
      code: number;
      message?: string;
      stdout: string[];
    }>(
      socketPath,
      {
        op: "resume",
        argv: [pendingToken, "--json"],
        brokerToken: brokerJson.token,
      },
      5_000,
    );
    expect(blockedSocketResume.code).toBe(1);
    expect(blockedSocketResume.ok).toBe(false);
    expect(blockedSocketResume.message).toBe("Broker tokens cannot stop the daemon or approve resume tokens.");

    const blockedSocketStop = await sendSocketRequest<{
      ok: boolean;
      stopped: boolean;
      message?: string;
    }>(
      socketPath,
      {
        op: "stop",
        brokerToken: brokerJson.token,
      },
      5_000,
    );
    expect(blockedSocketStop.ok).toBe(false);
    expect(blockedSocketStop.stopped).toBe(false);
    expect(blockedSocketStop.message).toBe("Broker tokens cannot stop the daemon or approve resume tokens.");
    expect((await probeActiveDaemon(ownerDir))?.ping.ok).toBe(true);

    const ownerResume = await sendSocketRequest<{ code: number; stdout: string[] }>(
      socketPath,
      { op: "resume", argv: [pendingToken, "--json"] },
      10_000,
    );
    expect(ownerResume.code).toBe(0);
    expect(JSON.parse(ownerResume.stdout.join("\n"))).toMatchObject({ ok: true });

    const revokeBroker = await sendSocketRequest<{ code: number; stdout: string[] }>(
      socketPath,
      { op: "exec", argv: ["pass", "revoke", "--key", "broker-notes", "--kind", "broker", "--yes", "--local", "--json"] },
      10_000,
    );
    expect(revokeBroker.code).toBe(0);

    const afterRevokeRead = captureIo();
    expect(await runCommandCli(["notes", "list", "--local", "--json", "--dir", agentDir, "--pass", brokerFile], afterRevokeRead.io)).toBe(
      1,
    );
    expect(JSON.parse(afterRevokeRead.out.join("\n"))).toMatchObject({
      ok: false,
      error: {
        code: "forbidden",
        messageKey: "Invalid or revoked daemon broker token.",
      },
    });
  }, 30_000);

  test("MCP session reading private me/* data or vault.status does not block subsequent writes while explicit confirm commands require resume approval", async () => {
    const dir = makeTempDir("pol-mcp-confirm-");
    const ownerSecret = new Uint8Array(32).fill(9);
    const ownerDid = "did:zu:coord0000000000000000001";
    const ownerSigner = secretKeySigner(ownerSecret);

    const kv = openNodeKeyringKv(join(dir, "keys-pol-keys.sqlite"));
    try {
      await kv.batch(
        [
          [
            `account:${ownerDid}`,
            encodeHeld({
              did: ownerDid,
              secret: ownerSecret,
              saved: 1_700_000_000_000,
              used: 1_700_000_000_000,
              name: "McpOwner",
            }),
          ],
          ["current", encode(ownerDid)],
        ],
        [],
      );
    } finally {
      kv.close();
    }

    const db = openNodeRecordDb(join(dir, "records-pol-records.sqlite"));
    try {
      const t0 = 1_700_000_000_000;
      const joinBody: ValueMap = { who: ownerDid, kind: "resident", ok: true };
      const joinH = await signRecord(
        { by: ownerDid, to: CITY_DID, type: ROLE_TYPE, key: "join-1", at: t0, body: bodyCid(joinBody) },
        ownerSigner,
      );
      const admitBody: ValueMap = { who: ownerDid, kind: "resident", ok: true };
      const admitH = await signRecord(
        {
          by: CITY_DID,
          to: CITY_DID,
          type: ROLE_TYPE,
          key: "admit-1",
          at: t0 + 1,
          prev: [recordCid(joinH)],
          body: bodyCid(admitBody),
        },
        CITY_SIGNER,
      );
      const coordBody: ValueMap = { who: ownerDid, kind: "coordinator", ok: true };
      const coordH = await signRecord(
        {
          by: CITY_DID,
          to: CITY_DID,
          type: ROLE_TYPE,
          key: "coord-1",
          at: t0 + 2,
          prev: [recordCid(admitH)],
          body: bodyCid(coordBody),
        },
        CITY_SIGNER,
      );
      const diaryBody: ValueMap = { text: "Strictly private personal diary entry" };
      const diaryH = await signRecord(
        { by: ownerDid, type: "me/diary", key: "entry-1", at: t0 + 3, body: bodyCid(diaryBody) },
        ownerSigner,
      );
      for (const { h, body } of [
        { h: joinH, body: joinBody },
        { h: admitH, body: admitBody },
        { h: coordH, body: coordBody },
        { h: diaryH, body: diaryBody },
      ]) {
        const bCid = bodyCid(body).toString();
        await db.putBody(bCid, encode(body));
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

    const mcp = createMcpSessionHarness(["--local", "--dir", dir, "--city", CITY_DID]);
    try {
      await mcp.request("initialize", { protocolVersion: "2024-11-05" });

      const privateRead = await mcp.request<{
        result: { isError: boolean; structuredContent: { ok: boolean; data?: { records: Array<{ type: string }> } } };
      }>("tools/call", {
        name: "log.query",
        arguments: { type: "me/diary" },
      });
      expect(privateRead.result.isError).toBe(false);
      expect(privateRead.result.structuredContent.ok).toBe(true);
      expect(privateRead.result.structuredContent.data?.records[0]?.type).toBe("me/diary");

      const dryRunWrite = await mcp.request<{
        result: { isError: boolean; structuredContent: { ok: boolean; dryRun?: boolean } };
      }>("tools/call", {
        name: "notes.write",
        arguments: { text: "Dry run preview", _dryRun: true },
      });
      expect(dryRunWrite.result.isError).toBe(false);
      expect(dryRunWrite.result.structuredContent.dryRun).toBe(true);

      const writeAfterDiary = await mcp.request<{
        result: {
          isError: boolean;
          structuredContent: {
            ok: boolean;
            tainted?: unknown;
            taintSources?: unknown;
          };
        };
      }>("tools/call", {
        name: "notes.write",
        arguments: { text: "Public write after reading me/diary" },
      });
      expect(writeAfterDiary.result.isError).toBe(false);
      expect(writeAfterDiary.result.structuredContent.ok).toBe(true);
      expect(writeAfterDiary.result.structuredContent.tainted).toBeUndefined();
      expect(writeAfterDiary.result.structuredContent.taintSources).toBeUndefined();

      const listedNotes = await mcp.request<{
        result: { isError: boolean; structuredContent: { ok: boolean; data?: { notes: Array<{ key: string; text: string }> } } };
      }>("tools/call", {
        name: "notes.list",
        arguments: {},
      });
      expect(listedNotes.result.isError).toBe(false);
      expect(listedNotes.result.structuredContent.data?.notes.map((n) => n.text)).toEqual(["Public write after reading me/diary"]);
      const noteKey = listedNotes.result.structuredContent.data?.notes[0]?.key ?? "";
      expect(noteKey.length).toBeGreaterThan(0);

      const confirmHalted = await mcp.request<{
        result: {
          isError: boolean;
          structuredContent: {
            ok: boolean;
            error?: { code: string; messageKey: string; nextStep: string };
            approval?: { token: string };
          };
        };
      }>("tools/call", {
        name: "notes.remove",
        arguments: { key: noteKey },
      });
      expect(confirmHalted.result.isError).toBe(true);
      expect(confirmHalted.result.structuredContent.ok).toBe(false);
      expect(confirmHalted.result.structuredContent.error?.code).toBe("needs_approval");
      const resumeToken = confirmHalted.result.structuredContent.approval?.token ?? "";
      expect(resumeToken.length).toBeGreaterThan(10);

      const humanApprovalIo = captureIo();
      expect(await runResumeCli([resumeToken, "--dir", dir, "--local", "--json"], humanApprovalIo.io)).toBe(0);
      expect(JSON.parse(humanApprovalIo.out.join("\n"))).toMatchObject({
        ok: true,
        data: { removed: true, key: noteKey },
      });

      const afterRemoveNotes = await mcp.request<{
        result: { isError: boolean; structuredContent: { ok: boolean; data?: { notes: unknown[] } } };
      }>("tools/call", {
        name: "notes.list",
        arguments: {},
      });
      expect(afterRemoveNotes.result.structuredContent.data?.notes).toEqual([]);
    } finally {
      expect(await mcp.close()).toBe(0);
    }

    const compactMcp = createMcpSessionHarness(["--local", "--dir", dir, "--city", CITY_DID, "--compact"]);
    try {
      await compactMcp.request("initialize", { protocolVersion: "2024-11-05" });
      const vaultRead = await compactMcp.request<{
        result: { isError: boolean; structuredContent: { ok: boolean } };
      }>("tools/call", {
        name: "pol.call",
        arguments: { tool: "vault.status" },
      });
      expect(vaultRead.result.isError).toBe(false);
      expect(vaultRead.result.structuredContent.ok).toBe(true);

      const compactWrite = await compactMcp.request<{
        result: {
          isError: boolean;
          structuredContent: {
            ok: boolean;
            tainted?: unknown;
            taintSources?: unknown;
          };
        };
      }>("tools/call", {
        name: "pol.call",
        arguments: { tool: "bulletin.post", arguments: { text: "Allowed after vault.status" } },
      });
      expect(compactWrite.result.isError).toBe(false);
      expect(compactWrite.result.structuredContent.ok).toBe(true);
      expect(compactWrite.result.structuredContent.tainted).toBeUndefined();
      expect(compactWrite.result.structuredContent.taintSources).toBeUndefined();

      const compactConfirm = await compactMcp.request<{
        result: {
          isError: boolean;
          structuredContent: {
            ok: boolean;
            error?: { code: string };
            approval?: { token: string };
          };
        };
      }>("tools/call", {
        name: "pol.call",
        arguments: { tool: "vault.rotateKey" },
      });
      expect(compactConfirm.result.isError).toBe(true);
      expect(compactConfirm.result.structuredContent.ok).toBe(false);
      expect(compactConfirm.result.structuredContent.error?.code).toBe("needs_approval");
    } finally {
      expect(await compactMcp.close()).toBe(0);
    }
  }, 30_000);
});
