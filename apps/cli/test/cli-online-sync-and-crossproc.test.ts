import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { type CommandProgressEvent, recapBlockId } from "@pol/app-kit";
import type { Layer } from "@pol/boot";
import { createApprovalToken } from "@pol/command/resume";
import type { CommandSpec } from "@pol/contract/outcome";
import { createHandler, DiffSets, Storage, staticKeys } from "@pol/host";
import { bodyCid, Cid, decode, encode, fromHex, isValueMap, ROLE_TYPE, recordCid, secretKeySigner, signRecord } from "@pol/zu";
import { afterEach, describe, expect, test, vi } from "vitest";
import { type CliIo, runCommandCli, runResumeCli } from "../src/command.ts";
import { runMcpCli } from "../src/mcp.ts";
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

const recapPage = (lang: string, body: string, images: readonly string[]) =>
  new Response(
    `<article data-archive-body="${body}" lang="${lang}">${images.map((cid) => `<img src="/.well-known/rasl/${cid}">`).join("")}</article>`,
    { headers: { "content-type": "text/html" } },
  );

const pageFaults = ["only English", "old Thai", "old English", "language", "missing", "order", "wrong image", "409", "redirect", "timeout"];

function respondToEdition(problem: string, lang: string, body: string, images: readonly string[]) {
  if (problem === "only English" && lang !== "en") return new Response(null, { status: 404 });
  if (problem === "old English" && lang === "en") return recapPage(lang, "previous", images);

  if (lang === "th") {
    if (problem === "old Thai") return recapPage(lang, "previous", images);
    if (problem === "language") return recapPage("en", body, images);
    if (problem === "missing") return recapPage(lang, body, images.slice(0, -1));
    if (problem === "order") return recapPage(lang, body, [...images].reverse());
    if (problem === "wrong image") return recapPage(lang, body, [...images.slice(0, -1), "wrong"]);
    if (problem === "409") return new Response(null, { status: 409 });
    if (problem === "redirect") return new Response(null, { status: 302, headers: { location: "https://other.invalid/archive/b/field" } });
  }
  return recapPage(lang, body, images);
}

test("Recap settlement checks the whole batch once and never carries a matching edition into another round", async () => {
  const edition = (lang: string, images: string[]) => ({ lang, href: `/archive/b/field?article=${lang}`, body: `body-${lang}`, images });
  const en = edition("en", ["cover", "slide"]);
  const zh = edition("zh-Hans", ["cover", "slide"]);
  const th = edition("th", ["cover", "slide", "room", "slide"]);
  const editions = [en, zh, th];
  const ids = [en.body, "cover", "slide", zh.body, th.body, "room"];
  const delivery = { state: "uploading", editions, total: 6, waiting: ids, failed: [] };
  const keys = ["field:en", "field:zh-Hans", "field:th", "field-fig-1", "field-fig-2", "field-fig-3"];
  const data = { keys, standalone: true, pending: true, delivery };
  const pages: string[] = [];
  const controller = new AbortController();
  let problem = "";
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const req = new Request(input, init);
    const url = new URL(req.url);
    if (url.pathname === "/.well-known/pol-city") return Response.json({ did: CITY_DID, name: "Test City" });
    if (!url.pathname.startsWith("/archive/")) return new Response(null, { status: 404 });
    pages.push(req.url);
    const target = editions.find((item) => item.href === url.pathname + url.search);
    if (!target || req.credentials !== "omit" || req.cache !== "no-store" || req.redirect !== "manual")
      return new Response(null, { status: 400 });
    if (problem === "cancel" && target.lang === "en") controller.abort();
    if (problem === "timeout" && target.lang === "th") {
      await new Promise<void>((resolve) => req.signal.addEventListener("abort", () => resolve(), { once: true }));
    }
    return respondToEdition(problem, target.lang, target.body, target.images);
  });
  const runtime = await startCommandRuntime({
    profile: "cli",
    dir: makeTempDir("pol-editions-"),
    city: TEST_ORIGIN,
    patches: [linkLayer(TEST_ORIGIN, CITY_DID)],
    syncTimeoutMs: 250,
  });
  cleanups.push(() => runtime.dispose({ flush: false }));
  const { commands, files, link } = runtime.app.ctx;
  const fetchPage = vi.spyOn(link, "fetch");
  let flushed = true;
  let offline = false;
  const flush = vi.spyOn(commands, "flushOutbox").mockImplementation(async () => ({ flushed, offline, pending: flushed ? 0 : 1 }));
  const states = new Map<string, "pending" | "sent" | "absent" | "refused">([["unrelated", "refused"]]);
  const state = vi.spyOn(files, "state").mockImplementation(async (cid) => {
    if (problem === "unknown" && cid === th.body) throw new Error("File state unavailable");
    return states.get(cid) ?? "sent";
  });
  const settle = async (fault: string, count: number, signal?: AbortSignal) => {
    problem = fault;
    pages.length = 0;
    fetchPage.mockClear();
    state.mockClear();
    flush.mockClear();
    const out = await commands.settlePublication({ ok: true, data }, signal);
    expect(flush, fault).toHaveBeenCalledTimes(1);
    expect(state.mock.calls.flat(), fault).toEqual(ids);
    expect(pages, fault).toEqual(editions.slice(0, count).map((item) => TEST_ORIGIN + item.href));
    if (count) {
      const budgets = fetchPage.mock.calls.filter(([path]) => String(path).includes("/archive/")).map(([, init]) => init?.signal);
      expect(budgets[0]).toBeDefined();
      expect(new Set(budgets).size).toBe(1);
    }
    return out;
  };
  const expected = (state: string, waiting: string[] = [], failed: string[] = []) => ({
    ok: true,
    data: { ...data, pending: state !== "verified", delivery: { ...delivery, state, waiting, failed } },
  });
  for (const fault of pageFaults) {
    expect(await settle(fault, 3), fault).toEqual(expected("verifying"));
  }
  states.set(zh.body, "refused");
  expect(await settle("Chinese refused", 0)).toEqual(expected("failed", [], [zh.body]));
  states.set("room", "pending");
  expect(await settle("refusal", 0)).toEqual(expected("failed", ["room"], [zh.body]));
  states.clear();
  expect(await settle("unknown", 0)).toEqual(expected("uploading", [th.body]));
  for (const cid of ids) {
    states.set(cid, "pending");
    expect(await settle(cid, 0)).toEqual(expected("uploading", [cid]));
    states.clear();
  }
  flush.mockRejectedValueOnce(new Error("Sync unavailable"));
  expect(await settle("sync error", 0)).toEqual(expected("saved"));
  flushed = false;
  expect(await settle("records pending", 0)).toEqual(expected("saved"));
  flushed = true;
  offline = true;
  expect(await settle("offline", 0)).toEqual(expected("saved"));
  offline = false;
  states.set("room", "absent");
  expect(await settle("available on host", 3)).toEqual(expected("verified"));
  states.clear();
  expect(await settle("all sent", 3)).toEqual(expected("verified"));
  expect(await settle("cancel", 1, controller.signal)).toEqual(expected("verifying"));
  expect(data.delivery.waiting).toEqual(ids);

  const single = { body: en.body, images: en.images, waiting: [], failed: [], state: "verifying", total: 3 };
  const legacy = { ...data, delivery: single, href: en.href, lang: en.lang };
  const { keys: _, ...noKeys } = data;
  const { pending: _pending, ...noPending } = data;
  const { standalone: _standalone, ...noStandalone } = data;
  const invalid = [
    legacy,
    { ...data, standalone: false },
    { ...data, delivery: { ...delivery, waiting: ["unrelated"] } },
    { ...data, delivery: { ...delivery, failed: [zh.body] } },
    { ...data, delivery: { ...delivery, editions: undefined } },
    noKeys,
    noPending,
    noStandalone,
    { ...data, href: en.href },
    { ...data, lang: en.lang },
    { ...data, body: en.body },
    { ...data, delivery: { ...delivery, href: en.href } },
    { ...legacy, editions },
    { ...data, delivery: undefined },
    { ...data, keys: [] },
    { ...legacy, delivery: { ...delivery, ...single } },
    { ...data, delivery: { ...delivery, body: en.body } },
    { ...data, delivery: { ...delivery, images: en.images } },
    { ...data, delivery: { ...delivery, total: 4 } },
    ...[
      [],
      [en, zh],
      [en, en, th],
      [en, zh, { ...zh, lang: "zh", href: "/archive/b/field?article=zh" }],
      [en, zh, { ...th, href: "/archive/b/other?article=th" }],
      [en, zh, { ...th, href: en.href }],
      [en, zh, { ...th, images: undefined }],
      [en, zh, { ...th, body: "" }],
      Array(21).fill(en),
    ].map((editions) => ({ ...data, delivery: { ...delivery, editions } })),
  ];
  pages.length = 0;
  flush.mockClear();
  state.mockClear();
  for (const broken of invalid) {
    const out = await commands.settlePublication({ ok: true, data: broken });
    expect(out.ok).toBe(false);
  }
  expect(pages).toEqual([]);
  expect(flush).not.toHaveBeenCalled();
  expect(state).not.toHaveBeenCalled();
  const article = { ok: true as const, data: { keys, standalone: true } };
  expect(await commands.settlePublication(article)).toBe(article);
  const feed = { ok: true as const, data: { lang: "en", editions } };
  expect(await commands.settlePublication(feed)).toBe(feed);
}, 30_000);

test("CLI write, CLI resume and MCP confirm the actual adopted Recap pages without writing the same records twice", async () => {
  const dir = makeTempDir("pol-recap-device-");
  const storage = new Storage(makeTempDir("pol-recap-city-"));
  cleanups.push(async () => storage.close());
  const keyMap: Record<string, string[]> = { [CITY_DID]: [CITY_SIGNER.pub] };
  const handler = createHandler({ storage, keys: staticKeys(keyMap), diffSets: new DiffSets(storage, 1_000_000) });
  const pages: string[] = [];
  let problem = "old Thai";
  let cancel: () => void;
  const work = "recap-longevity-day";
  const code = recapBlockId(`work:${work}`).slice(0, 10);
  const href = (lang: string) => `/archive/b/${code}?article=${lang}`;
  const langs = ["en", "zh-Hans", "th"];
  const blobs: { path: string; cid: string; mime: string; size: number }[] = [];
  let did = "";
  const uploads = new Map<string, () => void>();
  const referenced = (cid: string) => storage.existing(did)?.referring(Cid.parse(cid)).length;
  const bodyOf = (lang: string) => {
    const cid = storage.existing(did)?.current("arc/article", `${work}:${lang}`)?.header.body;
    const bytes = cid && storage.block(cid);
    const article = bytes && decode(bytes);
    if (!isValueMap(article) || article.lang !== lang || typeof article.file !== "string") throw new Error(`No ${lang} article in host`);
    return article.file;
  };
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const req = input instanceof Request ? input : new Request(input, init);
    const url = new URL(req.url);
    if (url.origin !== TEST_ORIGIN) throw new Error("Unexpected city");
    if (url.pathname === "/.well-known/pol-city") return Response.json({ did: CITY_DID, name: "Test City" });
    if (url.pathname === "/.well-known/zu-live") return new Response(null, { status: 404 });
    if (req.method === "PUT" && url.pathname.startsWith("/.well-known/zu-blob/")) {
      const cid = url.pathname.slice("/.well-known/zu-blob/".length);
      if (!referenced(cid)) await new Promise<void>((resolve) => uploads.set(cid, resolve));
    }
    if (req.method === "POST" && url.pathname === "/.well-known/zu-recs") {
      const response = await handler(req);
      for (const [cid, resume] of uploads) {
        if (referenced(cid)) {
          uploads.delete(cid);
          resume();
        }
      }
      return response;
    }
    if (!url.pathname.startsWith("/archive/")) return handler(req);
    pages.push(url.pathname + url.search);
    const lang = url.searchParams.get("article") ?? "";
    if (problem === "timeout" && lang === "th") throw new DOMException("Page timed out", "TimeoutError");
    if (problem === "cancel" && lang === "en") cancel();
    return respondToEdition(problem, lang, bodyOf(lang), blobs.map((b) => b.cid).slice(0, lang === "ja" ? 2 : 3));
  });
  const seed = await startCommandRuntime({ profile: "cli", dir, local: true, city: CITY_DID });
  try {
    const create = await requireCommand(seed, "identity", "create");
    expect(await create.run({ submitPlc: false }, seed.dispatchEnv("identity"))).toMatchObject({ ok: true });
    const ctx = seed.app.ctx;
    did = ctx.keys.did() ?? "";
    const pub = ctx.keys.pub();
    if (!did || !pub) throw new Error("Missing local test identity");
    keyMap[did] = [pub];
    const source = ctx.intercept("files", { write: ["image/png"] });
    for (const png of [
      "iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAADUlEQVR4nGP4z8DAwAAABQAB/6P8sQAAAABJRU5ErkJggg==",
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAACCAIAAAD91JpzAAAADUlEQVR4nGNgYGD4DwAAggEA/8b6XwAAAABJRU5ErkJggg==",
      "iVBORw0KGgoAAAANSUhEUgAAAAMAAAACCAYAAACddGYaAAAADklEQVR4nGP4z8BQDwAEgAF/QualzQAAAABJRU5ErkJggg==",
    ]) {
      const image = await source.files.put(Uint8Array.from(Buffer.from(png, "base64")), "image/png");
      blobs.push({ cid: image.cid, path: `image-${blobs.length}.png`, mime: image.type, size: image.size });
    }
  } finally {
    await seed.dispose({ flush: false });
  }
  const edition = (lang: string) => ({
    lang,
    title: `Longevity Day (${lang})`,
    blocks: [
      { kind: "paragraph", text: "Resistance training and metabolic reserve." },
      ...blobs.slice(0, lang === "ja" ? 2 : 3).map((b, i) => ({ kind: "image", cid: b.cid, cover: i === 0 })),
    ],
  });
  const request = (japanese = false) => ({
    prefix: "demos-77777777777777777777777777777777",
    deliverable: {
      id: "longevity-day",
      kind: "post_article",
      title: "Longevity Day",
      summary: "Recap",
      blobs,
      body: JSON.stringify({ workKind: "recap", work, ...(japanese ? edition("ja") : { editions: ["en", "zh", "th"].map(edition) }) }),
    },
  });
  const device = ["--dir", dir, "--city", TEST_ORIGIN, "--no-local"];
  const execute = async (mode: "write" | "resume" | "mcp" | "local" | "local MCP", args: Record<string, unknown>): Promise<unknown> => {
    pages.length = 0;
    const flags = mode === "local" || mode === "local MCP" ? ["--dir", dir, "--city", CITY_DID, "--local"] : device;
    if (mode === "mcp" || mode === "local MCP") {
      const input = JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "archive.adoptDeliverable", arguments: args },
      });
      const stdout = new PassThrough();
      const stderr = new PassThrough();
      const stdin = new PassThrough();
      stdin.write(`${input}\n`);
      cancel = () => stdin.end(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 1 } })}\n`);
      if (problem !== "cancel") stdin.end();
      const status = await runMcpCli(flags, { stdin, stdout, stderr });
      expect(status, stderr.read()?.toString()).toBe(0);
      const reply = stdout.read();
      return reply && JSON.parse(reply.toString()).result.structuredContent;
    }
    const captured = captureIo();
    const controller = new AbortController();
    cancel = () => controller.abort();
    const options = { signal: controller.signal };
    const status =
      mode === "resume"
        ? await runResumeCli(
            [
              createApprovalToken(dir, { app: "archive", command: "adoptDeliverable", args, city: TEST_ORIGIN, local: false }).token,
              ...flags,
              "--json",
            ],
            captured.io,
            options,
          )
        : await runCommandCli(["archive", "adoptDeliverable", "--input", JSON.stringify(args), ...flags, "--json"], captured.io, options);
    expect(status, captured.stdout.join("") + captured.stderr.join("")).toBe(0);
    return JSON.parse(captured.stdout.join(""));
  };
  const expected = (languages: string[], verified: boolean) => {
    const images = blobs.slice(0, languages.includes("ja") ? 2 : 3).map((b) => b.cid);
    const keys = [...languages.map((lang) => `${work}:${lang}`), ...images.map((_, i) => `${work}-fig-${i + 1}`)];
    const editions = languages.map((lang) => ({ lang, href: href(lang), body: bodyOf(lang), images }));
    return {
      ok: true,
      data: {
        keys,
        standalone: true,
        pending: !verified,
        delivery: {
          state: verified ? "verified" : "verifying",
          editions,
          total: languages.length + images.length,
          waiting: [],
          failed: [],
        },
      },
    };
  };
  const initial = await execute("write", request());
  expect(pages, JSON.stringify(initial)).toEqual(langs.map(href));
  expect(initial).toEqual(expected(langs, false));
  const recovery = { ...request(), recovering: true, priorKeys: expected(langs, false).data.keys };
  for (const mode of ["resume", "mcp", "write"] as const) {
    for (const fault of pageFaults) {
      problem = fault;
      expect(await execute(mode, recovery), `${mode} ${fault}`).toEqual(expected(langs, false));
      expect(pages).toEqual(langs.map(href));
    }
    problem = "cancel";
    expect(await execute(mode, recovery)).toEqual(mode === "mcp" ? null : expected(langs, false));
    expect(pages).toEqual([href("en")]);
    problem = "";
    expect(await execute(mode, recovery)).toEqual(expected(langs, true));
    expect(pages).toEqual(langs.map(href));
  }
  for (const mode of ["local", "local MCP"] as const) {
    expect(await execute(mode, recovery)).toMatchObject({ ok: true, data: { pending: true } });
    expect(pages).toEqual([]);
  }
  const ja = await execute("mcp", request(true));
  expect(ja).toEqual(expected(["ja"], true));
  expect(pages).toEqual([href("ja")]);
  const person = storage.existing(did);
  const paths = person?.paths().filter(({ type }) => type === "arc/file" || type === "arc/article") ?? [];
  expect(paths).toHaveLength(7);
  for (const { type, key } of paths) expect(person?.atPath(type, key)).toHaveLength(1);
}, 60_000);
