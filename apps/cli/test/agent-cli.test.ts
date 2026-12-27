import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { createHostAgentCommands, runAgentCli } from "@pol/command/agent";
import { description as demosDescription } from "@pol/contract/svc/demos";
import { streamAgentView } from "@pol/device/agent-watch";
import { Services, SvcFailure, svcCall, svcList } from "@pol/host";
import { DemosServer } from "@pol/srv-demos";
import { provider as createSvcProvider } from "@pol/svc-kit";
import { decode, encode, NonceStore, randomSecretKey, secretKeySigner, toHex } from "@pol/zu";
import { expect, onTestFinished, test } from "vitest";
import { say, scripted } from "../../../packages/srv-demos/test/support.ts";

const CITY = "did:zu:cccccccccccccccccccccccc";
const ALICE = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";

function msg(seq: number, role: "user" | "bot" | "system", blocks: unknown[], createdAt: number, threadId = "thr_cli_1") {
  return {
    seq,
    eventSeq: seq,
    messageId: `msg_${seq}`,
    threadId,
    role,
    blocksJson: JSON.stringify(blocks),
    createdAt,
  };
}

test("pol host-agent CLI drives threads-send, threads-subscribe, devices-submit, threads-get, and threads-list over zu-svc HTTP", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pol-cli-agent-"));
  const secret = randomSecretKey();
  const signer = secretKeySigner(secret);
  const keyFile = join(dir, "alice.json");
  writeFileSync(keyFile, JSON.stringify({ did: ALICE, secret: toHex(secret) }));

  let threadState: "waiting_input" | "idle" = "waiting_input";
  const threadId = "thr_cli_1";
  const allMessages = () => [
    msg(1, "user", [{ kind: "text", text: "Draft a CLI note" }], 20_000),
    msg(2, "bot", [{ kind: "tool", callId: "tc_1", tool: "propose_draft", status: "done", summary: "CLI Draft" }], 20_001),
    msg(
      3,
      "bot",
      [
        {
          kind: "device_work",
          workId: "dw_cli_1",
          connector: "pol",
          action: "propose_draft",
          summary: "Approve CLI Draft",
          status: threadState === "idle" ? "submitted" : "pending",
          payloadJson: '{"key":"cli-1"}',
        },
      ],
      20_002,
    ),
    ...(threadState === "idle"
      ? [
          msg(4, "system", [{ kind: "text", text: "Approved" }], 20_003),
          msg(5, "bot", [{ kind: "text", text: "All done via CLI." }], 20_004),
        ]
      : []),
  ];
  const sliceMessages = (args: { limit?: number | bigint; afterSeq?: number | bigint }) => {
    const messages = allMessages();
    const max = Math.max(0, Number(args.limit ?? 100));
    if (args.afterSeq !== undefined) {
      const afterId = Number(args.afterSeq);
      const filtered = messages.filter((m) => m.seq > afterId);
      return {
        messages: filtered.slice(0, max),
        hasMoreBefore: messages.some((m) => m.seq <= afterId),
        hasMoreAfter: filtered.length > max,
      };
    }
    const window = max === 0 ? [] : messages.slice(-max);
    return {
      messages: window,
      hasMoreBefore: messages.length > window.length,
      hasMoreAfter: false,
    };
  };
  const threadSummary = () => ({
    threadId,
    botId: "demos",
    ownerDid: ALICE,
    title: "Draft a CLI note",
    state: threadState,
    tokens: 80,
    artifactCount: 0,
    createdAt: 20_000,
    updatedAt: 20_004,
  });
  const buildSubscribe = (args: { threadId: string; afterSeq?: number | bigint; limit?: number | bigint }) => {
    if (args.threadId !== threadId) throw new SvcFailure("none", "no such thread");
    const sliced = sliceMessages(args);
    return {
      threadId,
      state: threadState,
      cursor: allMessages().at(-1)?.seq ?? 0,
      messages: sliced.messages,
      events: [],
      thread: threadSummary(),
    };
  };
  const stubHandlers = new Proxy({} as Parameters<typeof createSvcProvider<typeof demosDescription>>[1], {
    get(_target, prop) {
      if (prop === "threads-send") {
        return async () => ({ threadId, state: "waiting_input" as const });
      }
      if (prop === "threads-get") {
        return async (args: { threadId: string; limit?: number | bigint; afterSeq?: number | bigint }) => {
          if (args.threadId !== threadId) throw new SvcFailure("none", "no such thread");
          const sliced = sliceMessages(args);
          return {
            thread: threadSummary(),
            messages: sliced.messages,
            cursor: allMessages().at(-1)?.seq ?? 0,
            hasMoreBefore: sliced.hasMoreBefore,
            hasMoreAfter: sliced.hasMoreAfter,
            queued: [],
          };
        };
      }
      if (prop === "threads-subscribe") {
        return async (args: { threadId: string; afterSeq?: number | bigint; limit?: number | bigint }) => buildSubscribe(args);
      }
      if (prop === "devices-submit") {
        return async (args: { workId: string }) => {
          threadState = "idle";
          return {
            item: {
              workId: args.workId,
              threadId,
              botId: "demos",
              connector: "pol",
              action: "propose_draft",
              summary: "Approve CLI Draft",
              payloadJson: '{"key":"cli-1"}',
              status: "submitted",
              createdAt: 20_002,
              updatedAt: 20_003,
            },
          };
        };
      }
      if (prop === "threads-list") {
        return async () => ({
          threads: [threadSummary()],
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
  const provider = createSvcProvider(demosDescription, stubHandlers, (asker) => asker === ALICE, undefined, {
    async *"threads-subscribe"(args) {
      yield buildSubscribe(args);
    },
  });

  const services = new Services();
  services.load(CITY, provider);
  const nonces = new NonceStore();
  const keys = {
    isCurrentKey: (by: string, pub: string) => by === ALICE && pub === signer.pub,
    isKeyOf: (by: string, pub: string) => by === ALICE && pub === signer.pub,
  };

  const watchResponses: string[] = [];
  const calledPaths: string[] = [];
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
    calledPaths.push(path);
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

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const host = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const capture = async (argv: string[]) => {
    const out: string[] = [];
    const err: string[] = [];
    const code = await runAgentCli(
      argv,
      {
        stdout: (line) => out.push(line),
        stderr: (line) => err.push(line),
      },
      streamAgentView,
    );
    return { code, out, err };
  };

  try {
    const started = await capture(["start", "--host", host, "--key-file", keyFile, "--ask", "Draft a CLI note", "--json"]);
    expect(started.code, started.err.join("\n")).toBe(0);
    const { job } = JSON.parse(started.out[0] ?? "{}") as { job: string };
    expect(job).toBe(threadId);

    const watched1 = await capture(["watch", "--host", host, "--key-file", keyFile, "--job", job, "--interval", "50"]);
    expect(watched1.code, watched1.err.join("\n")).toBe(0);
    expect(watched1.out.join("\n")).toContain("state=waiting_input");
    expect(watched1.out.join("\n")).toContain("call=dw_cli_1");
    const entryIdsBeforeApproval = watched1.out
      .map((line) => /^\[#(\d+)\s+/.exec(line)?.[1])
      .filter((id): id is string => id !== undefined)
      .map((id) => Number.parseInt(id, 10));
    expect(entryIdsBeforeApproval.length).toBeGreaterThan(0);
    for (let i = 1; i < entryIdsBeforeApproval.length; i++) {
      expect(entryIdsBeforeApproval[i]).toBeGreaterThan(entryIdsBeforeApproval[i - 1] ?? 0);
    }
    const lastEntryBeforeApproval = entryIdsBeforeApproval.at(-1) ?? 0;
    expect(lastEntryBeforeApproval).toBeGreaterThan(0);

    const approved = await capture([
      "approve",
      "--host",
      host,
      "--key-file",
      keyFile,
      "--job",
      job,
      "--call",
      "dw_cli_1",
      "--allow",
      "--json",
    ]);
    expect(approved.code, approved.err.join("\n")).toBe(0);

    const watched2 = await capture([
      "watch",
      "--host",
      host,
      "--key-file",
      keyFile,
      "--job",
      job,
      "--after",
      String(lastEntryBeforeApproval),
      "--interval",
      "50",
    ]);
    expect(watched2.code, watched2.err.join("\n")).toBe(0);
    expect(watched2.out.join("\n")).toContain("state=idle");
    expect(watched2.out.join("\n")).toContain("All done via CLI.");
    const entryIdsAfterApproval = watched2.out
      .map((line) => /^\[#(\d+)\s+/.exec(line)?.[1])
      .filter((id): id is string => id !== undefined)
      .map((id) => Number.parseInt(id, 10));
    expect(entryIdsAfterApproval.length).toBeGreaterThan(0);
    expect(entryIdsAfterApproval[0]).toBeGreaterThan(lastEntryBeforeApproval);

    expect(watchResponses).toEqual(["text/event-stream", "text/event-stream"]);

    const fetched = await capture(["get", "--host", host, "--key-file", keyFile, "--job", job, "--json"]);
    expect(fetched.code, fetched.err.join("\n")).toBe(0);
    const parsedGet = JSON.parse(fetched.out[0] ?? "{}") as {
      job: string;
      state: string;
      text: string;
      entries: Array<{ entryId: number; kind: string }>;
    };
    expect(parsedGet).toMatchObject({ job, state: "idle", text: "All done via CLI." });
    expect(parsedGet.entries.length).toBeGreaterThanOrEqual(4);

    const page1 = await capture(["get", "--host", host, "--key-file", keyFile, "--job", job, "--limit", "2", "--json"]);
    expect(page1.code, page1.err.join("\n")).toBe(0);
    const parsedPage1 = JSON.parse(page1.out[0] ?? "{}") as {
      entries: Array<{ entryId: number }>;
      nextCursor?: string;
    };
    expect(parsedPage1.entries).toHaveLength(2);
    expect(typeof parsedPage1.nextCursor).toBe("string");

    const page2 = await capture([
      "get",
      "--host",
      host,
      "--key-file",
      keyFile,
      "--job",
      job,
      "--limit",
      "2",
      "--cursor",
      parsedPage1.nextCursor ?? "",
      "--json",
    ]);
    expect(page2.code, page2.err.join("\n")).toBe(0);
    const parsedPage2 = JSON.parse(page2.out[0] ?? "{}") as {
      entries: Array<{ entryId: number }>;
    };
    expect(parsedPage2.entries.length).toBeGreaterThan(0);
    expect(parsedPage2.entries[0]?.entryId).toBeGreaterThan(parsedPage1.entries.at(-1)?.entryId ?? 0);
    expect(calledPaths.includes("zu-svc/demos/threads-get")).toBe(true);
    expect(calledPaths.includes("zu-svc/demos/entries")).toBe(false);
    expect(calledPaths.includes("zu-svc/demos/get")).toBe(false);

    const listed = await capture(["list", "--host", host, "--key-file", keyFile, "--json"]);
    expect(listed.code).toBe(0);
    const parsedList = JSON.parse(listed.out[0] ?? "{}") as { jobs: Array<{ job: string; state: string }> };
    expect(parsedList.jobs[0]).toMatchObject({ job, state: "idle" });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  }
});

function testAccount() {
  const dir = mkdtempSync(join(tmpdir(), "pol-cli-observe-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const keyFile = join(dir, "test.json");
  writeFileSync(keyFile, JSON.stringify({ did: ALICE, secret: toHex(randomSecretKey()) }));
  return { dir, keyFile, host: "https://test.invalid" };
}

test.each(["CBOR", "406"])(
  "signed watch resumes a non-streaming demos/threads-subscribe (%s) host at the last emitted message",
  async (mode) => {
    const { dir, keyFile, host } = testAccount();
    const out: string[] = [];
    const requests: unknown[] = [];
    const msg1 = msg(3, "user", [{ kind: "text", text: "hello" }], 0, "thr_j");
    const msg2 = msg(4, "bot", [{ kind: "text", text: "world" }], 1, "thr_j");
    const target = ["--host", host, "--city", CITY, "--dir", dir, "--key-file", keyFile];
    const result = await runAgentCli(
      ["watch", ...target, "--job", "thr_j", "--after", "2", "--interval", "50", "--json"],
      {
        stdout: (line) => out.push(line),
        stderr: (line) => out.push(line),
        fetch: async (input, init) => {
          const request = new Request(input, init);
          const path = new URL(request.url).pathname;
          expect(request.headers.has("authorization")).toBe(true);
          expect(new URL(request.url).searchParams.get("to")).toBe(CITY);
          requests.push([path, request.headers.get("accept"), decode(new Uint8Array(await request.arrayBuffer()))]);
          if (mode === "406" && requests.length === 1) return new Response(null, { status: 406 });
          const firstPoll = requests.length === (mode === "CBOR" ? 1 : 2);
          const state = firstPoll ? "running" : "idle";
          const messages = firstPoll ? [msg1] : [msg1, msg2];
          return new Response(
            encode({
              threadId: "thr_j",
              state,
              cursor: firstPoll ? 3 : 4,
              messages,
              events: [],
            }).slice(),
            { headers: { "content-type": "application/cbor" } },
          );
        },
      },
      streamAgentView,
    );
    expect(result, out.join("\n")).toBe(0);
    expect(requests).toEqual([
      ["/.well-known/zu-svc/demos/threads-subscribe", "text/event-stream", { threadId: "thr_j", afterSeq: 2 }],
      ...(mode === "CBOR" ? [] : [["/.well-known/zu-svc/demos/threads-subscribe", null, { threadId: "thr_j", afterSeq: 2 }]]),
      ["/.well-known/zu-svc/demos/threads-subscribe", null, { threadId: "thr_j", afterSeq: 3 }],
    ]);
    expect(out.map((line) => JSON.parse(line))).toEqual([
      { entryId: 3, kind: "user", at: 0, text: "hello" },
      { entryId: 4, kind: "assistant", at: 1, text: "world" },
      { job: "thr_j", state: "idle", steps: 0, tokens: 0, text: "world", entries: [] },
    ]);
  },
);

test("host-agent get reports real 404 thread-not-found directly from demos/threads-get", async () => {
  const { dir, keyFile, host } = testAccount();
  const notFoundOut: string[] = [];
  const notFoundPaths: string[] = [];
  const notFoundCode = await runAgentCli(
    ["get", "--host", host, "--dir", dir, "--key-file", keyFile, "--job", "missing", "--json"],
    {
      stdout: (line) => notFoundOut.push(line),
      stderr: (line) => notFoundOut.push(line),
      fetch: async (input) => {
        const path = new URL(input instanceof Request ? input.url : String(input)).pathname;
        notFoundPaths.push(path);
        return new Response(encode({ err: "none", text: "no such thread" }).slice(), {
          status: 404,
          headers: { "content-type": "application/cbor" },
        });
      },
    },
    streamAgentView,
  );
  expect(notFoundCode).toBe(1);
  expect(notFoundPaths).toEqual(["/.well-known/zu-svc/demos/threads-get"]);
  expect(JSON.parse(notFoundOut[0] ?? "{}")).toMatchObject({ ok: false, error: { code: "not_found" } });
});

test.each(["cancel", "deny"])("MCP watch does not poll after %s", async (mode) => {
  const { dir, keyFile, host } = testAccount();
  const controller = new AbortController();
  const signals: (AbortSignal | null | undefined)[] = [];
  const mock: typeof fetch = async (_input, init) => {
    signals.push(init?.signal);
    expect(new Headers(init?.headers).get("accept")).toBe("text/event-stream");
    if (mode === "deny") return new Response(null, { status: 403 });
    controller.abort();
    init?.signal?.throwIfAborted();
    throw new Error("Missing cancellation signal");
  };
  const commands = createHostAgentCommands({ stream: streamAgentView, getFetch: () => mock, getDataDir: () => dir });
  const outcome = await commands.watch?.run({ host, keyFile, job: "thr_j" }, { signal: controller.signal });
  expect(signals).toHaveLength(1);
  expect(signals[0]?.aborted).toBe(mode === "cancel");
  expect(outcome).toMatchObject({
    ok: false,
    error: mode === "deny" ? { code: "forbidden", retryable: false } : { code: "unavailable", messageKey: "Agent watch was cancelled." },
  });
});

test("pol host-agent say preserves non-default bot on existing thread while keeping default and explicit --bot targets intact", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pol-cli-bot-preserve-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const secret = randomSecretKey();
  const signer = secretKeySigner(secret);
  const keyFile = join(dir, "alice.json");
  writeFileSync(keyFile, JSON.stringify({ did: ALICE, secret: toHex(secret) }));

  const seenSystems: string[] = [];
  const demos = await DemosServer.open({
    dataDir: join(dir, "demos"),
    ...scripted((seen) => {
      seenSystems.push(seen.system);
      return say("OK");
    }),
  });
  onTestFinished(() => demos.close());

  demos.bots.save({ ownerId: ALICE, botId: "writer", displayName: "Writer", soul: "CLI_WRITER_SOUL_42" });
  demos.bots.save({ ownerId: ALICE, botId: "editor", displayName: "Editor", soul: "CLI_EDITOR_SOUL_43" });
  const writerThread = demos.threads.create({ ownerId: ALICE, botId: "writer", title: "Writer thread" }).threadId;

  const sentArgs: Record<string, unknown>[] = [];
  const handlers = new Proxy({} as Parameters<typeof createSvcProvider<typeof demosDescription>>[1], {
    get(_target, prop) {
      if (prop === "threads-send") {
        return async (args: { threadId?: string; bot?: string; text: string; requestId?: string }) => {
          sentArgs.push({ ...args });
          const explicitBot = args.bot?.trim() || undefined;
          const res = await demos.threads.send({
            ownerId: ALICE,
            askerId: ALICE,
            text: args.text,
            ...(args.threadId !== undefined ? { threadId: args.threadId } : {}),
            ...(explicitBot !== undefined ? { botId: explicitBot } : {}),
            ...(args.requestId !== undefined ? { requestId: args.requestId } : {}),
          });
          await demos.waitForThreadIdle(res.threadId);
          return { threadId: res.threadId, state: "idle" as const };
        };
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

  const services = new Services();
  services.load(
    CITY,
    createSvcProvider(demosDescription, handlers, (asker) => asker === ALICE),
  );
  const nonces = new NonceStore();
  const keys = {
    isCurrentKey: (by: string, pub: string) => by === ALICE && pub === signer.pub,
    isKeyOf: (by: string, pub: string) => by === ALICE && pub === signer.pub,
  };
  const customFetch: typeof fetch = async (input, init) => {
    const req = new Request(input, init);
    const path = new URL(req.url).pathname.replace(/^\/\.well-known\//, "");
    if (path === "zu-svc") return svcList.handle(req, "", { services, keys, nonces });
    if (path.startsWith("zu-svc/")) return svcCall.handle(req, path.slice("zu-svc/".length), { services, keys, nonces });
    return new Response("not found", { status: 404 });
  };

  const out: string[] = [];
  const err: string[] = [];
  const cliSayCode = await runAgentCli(
    [
      "say",
      "--host",
      "https://test.invalid",
      "--city",
      CITY,
      "--dir",
      dir,
      "--key-file",
      keyFile,
      "--job",
      writerThread,
      "--text",
      "CLI follow-up",
      "--json",
    ],
    { stdout: (line) => out.push(line), stderr: (line) => err.push(line), fetch: customFetch },
    streamAgentView,
  );
  expect(cliSayCode, err.join("\n")).toBe(0);
  expect(sentArgs.at(-1)).toEqual({ threadId: writerThread, text: "CLI follow-up" });
  expect(seenSystems.at(-1)).toContain("CLI_WRITER_SOUL_42");

  const commands = createHostAgentCommands({ stream: streamAgentView, getFetch: () => customFetch, getDataDir: () => dir });
  const cmdSay = await commands.say?.run({
    host: "https://test.invalid",
    city: CITY,
    keyFile,
    job: writerThread,
    text: "MCP follow-up",
  });
  expect(cmdSay?.ok).toBe(true);
  expect(sentArgs.at(-1)).toEqual({ threadId: writerThread, text: "MCP follow-up" });
  expect(seenSystems.at(-1)).toContain("CLI_WRITER_SOUL_42");

  const defaultStart = await commands.start?.run({
    host: "https://test.invalid",
    city: CITY,
    keyFile,
    ask: "Default start",
  });
  expect(defaultStart?.ok).toBe(true);
  expect(sentArgs.at(-1)).toEqual({ text: "Default start" });
  const defaultThreadId = defaultStart?.ok ? String((defaultStart.data as { job?: unknown }).job ?? "") : "";
  expect(demos.engine.collab.getThread(defaultThreadId)?.botId).toBe("demos");

  const explicitStart = await runAgentCli(
    [
      "start",
      "--host",
      "https://test.invalid",
      "--city",
      CITY,
      "--dir",
      dir,
      "--key-file",
      keyFile,
      "--bot",
      "editor",
      "--ask",
      "Editor task",
      "--json",
    ],
    { stdout: (line) => out.push(line), stderr: (line) => err.push(line), fetch: customFetch },
    streamAgentView,
  );
  expect(explicitStart, err.join("\n")).toBe(0);
  expect(sentArgs.at(-1)).toEqual({ text: "Editor task", bot: "editor" });
  expect(seenSystems.at(-1)).toContain("CLI_EDITOR_SOUL_43");
});
