import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CommandProgressEvent } from "@pol/app-kit";
import type { Layer } from "@pol/boot";
import type { CommandSpec } from "@pol/contract/outcome";
import { createHandler, DiffSets, Storage, staticKeys } from "@pol/host";
import { bodyCid, decode, encode, fromHex, ROLE_TYPE, recordCid, secretKeySigner, signRecord } from "@pol/zu";
import { afterEach, describe, expect, test, vi } from "vitest";
import { type CliIo, runCommandCli } from "../src/command.ts";
import { type CommandRuntime, startCommandRuntime } from "../src/runtime.ts";

const tempDirs: string[] = [];
const cleanups: Array<() => Promise<void>> = [];

const CITY_SIGNER = secretKeySigner(fromHex("c5aa8df43f9f837bedb7442f31dcb7b166d38535076f094b85ce3a2e0b4458f7"));
const CITY_DID = "did:zu:q4cm5j2xk7hvn3oaz6t2wplb";
const TEST_ORIGIN = "http://city.local.test";

async function requireCommand(runtime: CommandRuntime, appName: string, commandName: string): Promise<CommandSpec> {
  const cmds = await runtime.commandsOf(appName);
  const spec = cmds?.[commandName];
  if (!spec) throw new Error(`missing command ${appName}.${commandName}`);
  return spec;
}

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function captureIo(): { readonly io: CliIo; readonly stdout: string[]; readonly stderr: string[] } {
  const stdout: string[] = [];
  const stderr: string[] = [];
  return {
    stdout,
    stderr,
    io: {
      stdout: (line) => stdout.push(line),
      stderr: (line) => stderr.push(line),
      isTTY: false,
    },
  };
}

function linkLayer(origin: string, cityDid: string): Layer {
  return {
    source: "test-inproc-host",
    patches: [
      { op: "config", id: "city", config: { city: cityDid, label: "Test City" } },
      { op: "config", id: "link", config: { origin, retryBaseMs: 15, retryMaxMs: 40, downAfterMs: 60, deadlineMs: 400 } },
      { op: "config", id: "sync", config: { bootKickMs: 60_000, settleMs: 100, firstReadMs: 1_000, live: false } },
    ],
  };
}

afterEach(async () => {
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

describe("CLI online sync barrier, streaming progress, cross-process catch-up, and idempotency", () => {
  test("a publication waits for the requested city, version, language and full image sequence before reporting success", async () => {
    const dir = makeTempDir("pol-article-");
    const page = "/archive/b/recap?article=en";
    const target = "/archive/b/title-recap";
    const image = (cid: string) => `<img src="/.well-known/rasl/${cid}">`;
    const receipt = {
      ok: true as const,
      data: {
        href: page,
        lang: "en",
        pending: true,
        delivery: { state: "verifying", body: "approved", total: 3, images: ["cover", "slide"], waiting: [], failed: [] },
      },
    };
    const requests: string[] = [];
    let version = "older";
    let language = "en";
    let images = image("cover") + image("slide");
    let redirect = target;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const req = new Request(input, init);
      const url = new URL(req.url);
      if (url.pathname.startsWith("/archive/")) requests.push(url.origin);
      if (url.pathname === "/.well-known/pol-city") return Response.json({ did: CITY_DID, name: "Test City" });
      if (url.pathname + url.search === page) return new Response(null, { status: 301, headers: { location: redirect } });
      if (url.pathname === target && req.credentials === "omit" && req.cache === "no-store")
        return new Response(`<article data-archive-body="${version}" lang="${language}">${images}</article>`, {
          headers: { "content-type": "text/html" },
        });
      return new Response(null, { status: 404 });
    });
    const runtime = await startCommandRuntime({ profile: "cli", dir, city: TEST_ORIGIN, patches: [linkLayer(TEST_ORIGIN, CITY_DID)] });
    try {
      const commands = runtime.app.ctx.commands;
      expect(commands.matchesTarget(`${TEST_ORIGIN}/`)).toBe(true);
      expect(commands.matchesTarget(CITY_DID)).toBe(true);
      expect(commands.matchesTarget("https://other.example.org/")).toBe(false);
      const read = () => commands.settlePublication(receipt);
      expect(await read()).toMatchObject({ data: { pending: true } });
      version = "approved";
      language = "zh-Hans";
      expect(await read()).toMatchObject({ data: { pending: true } });
      language = "en";
      images = image("slide") + image("cover");
      expect(await read()).toMatchObject({ data: { pending: true } });
      images = image("cover") + image("slide");
      redirect = `https://another.example.org${target}`;
      expect(await read()).toMatchObject({ data: { pending: true } });
      redirect = target;
      expect(await read()).toMatchObject({ data: { pending: false, delivery: { state: "verified", waiting: [], failed: [] } } });
      expect(new Set(requests)).toEqual(new Set([TEST_ORIGIN]));
      expect(receipt.data.pending).toBe(true);
    } finally {
      await runtime.dispose({ flush: false });
    }
  }, 30_000);

  test("online write flushes outbox on dispose, online read settles remote records, and dead host degrades gracefully", async () => {
    const hostDir = makeTempDir("pol-cli-sync-host-");
    const writerDir = makeTempDir("pol-cli-sync-writer-");
    const readerDir = makeTempDir("pol-cli-sync-reader-");
    const offlineWriterDir = makeTempDir("pol-cli-sync-offline-writer-");

    const storage = new Storage(hostDir);
    const keyMap: Record<string, string[]> = { [CITY_DID]: [CITY_SIGNER.pub] };
    const hostOpts = {
      storage,
      keys: staticKeys(keyMap),
      diffSets: new DiffSets(storage, 1_000_000),
    };
    const handler = createHandler(hostOpts);
    let hostOnline = true;

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const req = input instanceof Request ? input : new Request(input, init);
      const url = new URL(req.url);
      if (url.origin !== TEST_ORIGIN) {
        throw new TypeError(`unexpected fetch: ${req.url}`);
      }
      if (!hostOnline) {
        throw new TypeError("Failed to fetch");
      }
      if (url.pathname === "/.well-known/pol-city") {
        return Response.json({ did: CITY_DID, name: "Test City" });
      }
      return handler(req);
    });

    const attachKeys = (runtime: CommandRuntime): void => {
      runtime.app.ctx.on("store/is-key", (did, pub) => Promise.resolve(keyMap[did]?.includes(pub) ?? false));
    };

    const writer = await startCommandRuntime({
      profile: "cli",
      dir: writerDir,
      city: TEST_ORIGIN,
      local: false,
      patches: [linkLayer(TEST_ORIGIN, CITY_DID)],
      syncTimeoutMs: 2_000,
    });
    attachKeys(writer);

    const createCmd = await requireCommand(writer, "identity", "create");
    const created = await createCmd.run({ submitPlc: false }, writer.dispatchEnv("identity"));
    expect(created.ok).toBe(true);
    const coordinatorDid = created.ok ? (created.data as { readonly did: string }).did : "";
    expect(coordinatorDid).toMatch(/^did:/);

    const pubKey = writer.app.ctx.get("keys")?.pub();
    expect(pubKey).toBeDefined();
    if (pubKey) keyMap[coordinatorDid] = [pubKey];

    const identitySvc = writer.app.ctx.get("identity") as {
      readonly keysStore: () => { readonly load: () => Promise<{ readonly secret: Uint8Array } | undefined> };
    };
    const heldKey = await identitySvc.keysStore().load();
    if (!heldKey) throw new Error("missing held key");
    const coordinatorSigner = secretKeySigner(heldKey.secret);

    const now = Date.now();
    const joinBody = { who: coordinatorDid, kind: "resident", ok: true };
    const joinHeader = await signRecord(
      { by: coordinatorDid, to: CITY_DID, type: ROLE_TYPE, key: "join-1", at: now, body: bodyCid(joinBody) },
      coordinatorSigner,
    );
    const residentBody = { who: coordinatorDid, kind: "resident", ok: true };
    const residentHeader = await signRecord(
      {
        by: CITY_DID,
        to: CITY_DID,
        type: ROLE_TYPE,
        key: "r1",
        at: now + 1,
        prev: [recordCid(joinHeader)],
        body: bodyCid(residentBody),
      },
      CITY_SIGNER,
    );
    const roleBody = { who: coordinatorDid, kind: "coordinator", ok: true };
    const roleHeader = await signRecord(
      {
        by: CITY_DID,
        to: CITY_DID,
        type: ROLE_TYPE,
        key: "r2",
        at: now + 2,
        prev: [recordCid(residentHeader)],
        body: bodyCid(roleBody),
      },
      CITY_SIGNER,
    );
    const deliverRes = await handler(
      new Request(`${TEST_ORIGIN}/.well-known/zu-recs`, {
        method: "POST",
        headers: { "content-type": "application/cbor" },
        body: encode({
          recs: [joinHeader, residentHeader, roleHeader],
          blocks: {
            [bodyCid(joinBody).toString()]: joinBody,
            [bodyCid(residentBody).toString()]: residentBody,
            [bodyCid(roleBody).toString()]: roleBody,
          },
        }).slice(),
      }),
    );
    expect(deliverRes.ok).toBe(true);
    const delivered = decode(new Uint8Array(await deliverRes.arrayBuffer())) as { readonly stat: Record<string, string> };
    expect(delivered.stat).toEqual({
      [recordCid(joinHeader).toString()]: "ok",
      [recordCid(residentHeader).toString()]: "ok",
      [recordCid(roleHeader).toString()]: "ok",
    });

    const postCmd = await requireCommand(writer, "bulletin", "post");
    const preWriteSettle = await writer.settleReads({ timeoutMs: 2_000 });
    expect(preWriteSettle.settled).toBe(true);
    expect(preWriteSettle.offline).toBe(false);

    const posted = await postCmd.run({ text: "Online notice flushed to city host" }, writer.dispatchEnv("bulletin"));
    expect(posted).toMatchObject({ ok: true });

    await writer.dispose({ flush: true });

    const hostRes = await handler(
      new Request(`${TEST_ORIGIN}/.well-known/zu-recs?to=${encodeURIComponent(CITY_DID)}&type=${encodeURIComponent("notice/post")}&all=`),
    );
    expect(hostRes.ok).toBe(true);
    const hostBody = decode(new Uint8Array(await hostRes.arrayBuffer())) as unknown as { readonly recs: readonly unknown[] };
    expect(hostBody.recs.length).toBeGreaterThanOrEqual(1);
    const writerVerify = await startCommandRuntime({
      profile: "cli",
      dir: writerDir,
      local: true,
    });
    cleanups.push(async () => {
      await writerVerify.dispose({ flush: false });
    });
    expect(writerVerify.app.ctx.get("store")?.pending().length).toBe(0);

    const reader = await startCommandRuntime({
      profile: "cli",
      dir: readerDir,
      city: TEST_ORIGIN,
      local: false,
      patches: [linkLayer(TEST_ORIGIN, CITY_DID)],
      syncTimeoutMs: 2_000,
    });
    attachKeys(reader);

    const listCmd = await requireCommand(reader, "bulletin", "list");
    const settled = await reader.settleReads({ timeoutMs: 2_000 });
    expect(settled.settled).toBe(true);
    expect(settled.offline).toBe(false);

    const listed = await listCmd.run({}, reader.dispatchEnv("bulletin"));
    expect(listed).toMatchObject({ ok: true });
    if (listed.ok) {
      const notices = (listed.data as { readonly notices: readonly { readonly text: string }[] }).notices;
      expect(notices.some((n) => n.text.includes("Online notice flushed to city host"))).toBe(true);
    }
    await reader.dispose({ flush: true });

    hostOnline = false;
    const offlineReader = await startCommandRuntime({
      profile: "cli",
      dir: readerDir,
      city: TEST_ORIGIN,
      local: false,
      patches: [linkLayer(TEST_ORIGIN, CITY_DID)],
      syncTimeoutMs: 300,
    });
    cleanups.push(async () => {
      await offlineReader.dispose({ flush: false });
    });
    attachKeys(offlineReader);

    const offlineListCmd = await requireCommand(offlineReader, "bulletin", "list");
    const offlineSettle = await offlineReader.settleReads({ timeoutMs: 300 });
    expect(offlineSettle.settled).toBe(false);
    expect(offlineSettle.offline).toBe(true);

    const cachedList = await offlineListCmd.run({}, offlineReader.dispatchEnv("bulletin"));
    expect(cachedList).toMatchObject({ ok: true });
    if (cachedList.ok) {
      const notices = (cachedList.data as { readonly notices: readonly { readonly text: string }[] }).notices;
      expect(notices.some((n) => n.text.includes("Online notice flushed to city host"))).toBe(true);
    }

    const offlineWriter = await startCommandRuntime({
      profile: "cli",
      dir: offlineWriterDir,
      city: TEST_ORIGIN,
      local: false,
      patches: [linkLayer(TEST_ORIGIN, CITY_DID)],
      syncTimeoutMs: 300,
    });
    attachKeys(offlineWriter);

    const offlineCreateCmd = await requireCommand(offlineWriter, "identity", "create");
    const createdOffline = await offlineCreateCmd.run({ submitPlc: false }, offlineWriter.dispatchEnv("identity"));
    expect(createdOffline.ok).toBe(true);
    const offlineWriteCmd = await requireCommand(offlineWriter, "notes", "write");
    const wroteOffline = await offlineWriteCmd.run({ text: "Queued while host dead" }, offlineWriter.dispatchEnv("notes"));
    expect(wroteOffline.ok).toBe(true);

    const offlineFlush = await offlineWriter.flushOutbox({ timeoutMs: 300 });
    expect(offlineFlush.flushed).toBe(false);
    expect(offlineFlush.offline).toBe(true);
    expect(offlineFlush.pending).toBeGreaterThanOrEqual(1);
    await offlineWriter.dispose({ flush: true });

    const verifyOffline = await startCommandRuntime({
      profile: "cli",
      dir: offlineWriterDir,
      local: true,
    });
    cleanups.push(async () => {
      await verifyOffline.dispose({ flush: false });
    });
    expect(verifyOffline.app.ctx.get("store")?.pending().length).toBeGreaterThanOrEqual(1);
    expect(encode({ ok: true }).byteLength).toBeGreaterThan(0);
  }, 20_000);

  test("identity.receiveLogin emits login code progress immediately and aborts cleanly on AbortSignal", async () => {
    const relayHost = "http://relay.local.test";
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(null, { status: 404 }));

    const dir = makeTempDir("pol-cli-receive-login-");
    const runtime = await startCommandRuntime({
      profile: "cli",
      dir,
      local: true,
    });
    cleanups.push(async () => {
      await runtime.dispose({ flush: false });
    });

    const receiveLoginCmd = await requireCommand(runtime, "identity", "receiveLogin");
    const emitted: CommandProgressEvent[] = [];
    const controller = new AbortController();
    const startedAt = Date.now();
    const outcome = await receiveLoginCmd.run(
      { host: relayHost, timeoutMs: 60_000, intervalMs: 5_000 },
      runtime.dispatchEnv("identity", {
        signal: controller.signal,
        emit: (event) => {
          emitted.push(event);
          if (event.type === "login_code") controller.abort();
        },
      }),
    );
    const elapsedMs = Date.now() - startedAt;

    expect(emitted.length).toBeGreaterThanOrEqual(1);
    expect(emitted[0]?.type).toBe("login_code");
    expect(typeof emitted[0]?.url).toBe("string");
    expect(String(emitted[0]?.url)).toContain(relayHost);
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) {
      expect(outcome.error.code).toBe("unavailable");
      expect(outcome.error.messageKey).toBe("Login cancelled.");
    }
    expect(elapsedMs).toBeLessThan(1_000);

    const cliDir = makeTempDir("pol-cli-receive-login-io-");
    const cliController = new AbortController();
    const captured = captureIo();
    const origStderr = captured.io.stderr;
    const watchedIo: CliIo = {
      ...captured.io,
      stderr: (line) => {
        origStderr(line);
        if (line.includes('"login_code"')) cliController.abort();
      },
    };
    const exitCode = await runCommandCli(
      [
        "identity",
        "receiveLogin",
        "--host",
        relayHost,
        "--timeout-ms",
        "60000",
        "--interval-ms",
        "5000",
        "--dir",
        cliDir,
        "--local",
        "--json",
      ],
      watchedIo,
      { signal: cliController.signal },
    );
    expect(exitCode).not.toBe(0);
    expect(captured.stderr.some((line) => line.includes('"event":"progress"') && line.includes('"type":"login_code"'))).toBe(true);
    expect(captured.stdout.length).toBe(1);
    const finalJson = JSON.parse(captured.stdout[0] ?? "{}") as { ok?: boolean; error?: { messageKey?: string } };
    expect(finalJson.ok).toBe(false);
    expect(finalJson.error?.messageKey).toBe("Login cancelled.");
  }, 15_000);

  test("long-lived runtime catches up SQLite writes and identity switches made by another process", async () => {
    const dir = makeTempDir("pol-cli-crossproc-");
    const longLived: CommandRuntime = await startCommandRuntime({
      profile: "mcp",
      dir,
      local: true,
    });
    cleanups.push(async () => {
      await longLived.dispose({ flush: false });
    });

    const createCmdA = await requireCommand(longLived, "identity", "create");
    const createdA = await createCmdA.run({ submitPlc: false }, longLived.dispatchEnv("identity"));
    expect(createdA.ok).toBe(true);
    const didA = createdA.ok ? (createdA.data as { readonly did: string }).did : "";
    const writeNoteA = await requireCommand(longLived, "notes", "write");
    const listNotesA = await requireCommand(longLived, "notes", "list");
    const firstWrite = await writeNoteA.run({ text: "Note from long-lived process" }, longLived.dispatchEnv("notes"));
    expect(firstWrite.ok).toBe(true);

    const extIo = captureIo();
    const extWriteCode = await runCommandCli(
      ["notes", "write", "--text", "Note written by external process", "--dir", dir, "--local", "--json"],
      extIo.io,
    );
    expect(extWriteCode).toBe(0);

    const caught = await longLived.catchUp();
    expect(caught).toBeGreaterThanOrEqual(1);

    const listAfterCatchUp = await listNotesA.run({}, longLived.dispatchEnv("notes"));
    expect(listAfterCatchUp.ok).toBe(true);
    if (listAfterCatchUp.ok) {
      const notes = (listAfterCatchUp.data as { readonly notes: readonly { readonly text: string }[] }).notes;
      expect(notes.some((n) => n.text === "Note from long-lived process")).toBe(true);
      expect(notes.some((n) => n.text === "Note written by external process")).toBe(true);
    }

    const extIdIo = captureIo();
    const extIdCode = await runCommandCli(["identity", "create", "--no-submit-plc", "--dir", dir, "--local", "--json"], extIdIo.io);
    expect(extIdCode).toBe(0);
    const createdB = JSON.parse(extIdIo.stdout[0] ?? "{}") as { ok?: boolean; data?: { did?: string } };
    expect(createdB.ok).toBe(true);
    const didB = createdB.data?.did ?? "";
    expect(didB).not.toBe("");
    expect(didB).not.toBe(didA);

    await longLived.catchUp();
    expect(longLived.app.ctx.get("keys")?.did()).toBe(didB);
  }, 15_000);

  test("idempotency key is not poisoned by forbidden failure and succeeds after sign-in", async () => {
    const dir = makeTempDir("pol-cli-idem-poison-");
    const idemKey = "idem-signin-retry-1";

    const beforeIo = captureIo();
    const beforeCode = await runCommandCli(
      ["notes", "write", "--text", "Retry after sign-in", "--idempotency-key", idemKey, "--dir", dir, "--local", "--json"],
      beforeIo.io,
    );
    expect(beforeCode).not.toBe(0);
    const beforeJson = JSON.parse(beforeIo.stdout[0] ?? "{}") as { ok?: boolean; error?: { code?: string } };
    expect(beforeJson.ok).toBe(false);
    expect(beforeJson.error?.code).toBe("forbidden");

    const createIo = captureIo();
    const createCode = await runCommandCli(["identity", "create", "--no-submit-plc", "--dir", dir, "--local", "--json"], createIo.io);
    expect(createCode).toBe(0);

    const afterIo = captureIo();
    const afterCode = await runCommandCli(
      ["notes", "write", "--text", "Retry after sign-in", "--idempotency-key", idemKey, "--dir", dir, "--local", "--json"],
      afterIo.io,
    );
    expect(afterCode).toBe(0);
    const afterJson = JSON.parse(afterIo.stdout[0] ?? "{}") as { ok?: boolean; data?: { written?: boolean } };
    expect(afterJson.ok).toBe(true);
    expect(afterJson.data?.written).toBe(true);

    const replayIo = captureIo();
    const replayCode = await runCommandCli(
      ["notes", "write", "--text", "Retry after sign-in", "--idempotency-key", idemKey, "--dir", dir, "--local", "--json"],
      replayIo.io,
    );
    expect(replayCode).toBe(0);
    const replayJson = JSON.parse(replayIo.stdout[0] ?? "{}") as { ok?: boolean; data?: { written?: boolean } };
    expect(replayJson.ok).toBe(true);
    expect(replayJson.data?.written).toBe(true);

    const listIo = captureIo();
    const listCode = await runCommandCli(["notes", "list", "--dir", dir, "--local", "--json"], listIo.io);
    expect(listCode).toBe(0);
    const listJson = JSON.parse(listIo.stdout[0] ?? "{}") as { ok?: boolean; data?: { notes?: readonly { readonly text?: string }[] } };
    expect(listJson.ok).toBe(true);
    expect(listJson.data?.notes?.length).toBe(1);
    expect(listJson.data?.notes?.[0]?.text).toBe("Retry after sign-in");
  }, 15_000);
});
