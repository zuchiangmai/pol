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
import { provider as createSvcProvider } from "@pol/svc-kit";
import { decode, encode, NonceStore, randomSecretKey, secretKeySigner, toHex } from "@pol/zu";
import { expect, onTestFinished, test } from "vitest";

const CITY = "did:zu:cccccccccccccccccccccccc";
const ALICE = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";

test("pol host-agent CLI drives start, watch, approve, and list over authenticated zu-svc HTTP", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pol-cli-agent-"));
  const secret = randomSecretKey();
  const signer = secretKeySigner(secret);
  const keyFile = join(dir, "alice.json");
  writeFileSync(keyFile, JSON.stringify({ did: ALICE, secret: toHex(secret) }));

  let jobState: "waiting_approval" | "done" = "waiting_approval";
  const jobId = "ag_cli_1";
  const allEntries = () => [
    { entryId: 1, kind: "user" as const, at: 20_000, text: "Draft a CLI note" },
    { entryId: 2, kind: "tool_call" as const, at: 20_001, callId: "call_1", tool: "propose_draft", text: "CLI Draft" },
    { entryId: 3, kind: "approval" as const, at: 20_002, callId: "call_1", tool: "propose_draft", text: "Approve CLI Draft" },
    ...(jobState === "done"
      ? [
          { entryId: 4, kind: "tool_result" as const, at: 20_003, callId: "call_1", tool: "propose_draft", text: "Approved" },
          { entryId: 5, kind: "assistant" as const, at: 20_004, text: "All done via CLI." },
        ]
      : []),
  ];
  const sliceEntries = (args: { limit?: number | bigint; afterEntryId?: number | bigint; fromEntryId?: number | bigint }) => {
    const entries = allEntries();
    const max = Math.max(1, Number(args.limit ?? 100));
    if (args.afterEntryId !== undefined) {
      const afterId = Number(args.afterEntryId);
      const filtered = entries.filter((e) => e.entryId > afterId);
      return {
        entries: filtered.slice(0, max),
        hasMoreBefore: entries.some((e) => e.entryId <= afterId),
        hasMoreAfter: filtered.length > max,
      };
    }
    const from = args.fromEntryId !== undefined ? Number(args.fromEntryId) : undefined;
    const filtered = from !== undefined ? entries.filter((e) => e.entryId >= from) : entries;
    const window = from !== undefined ? filtered.slice(0, max) : filtered.slice(-max);
    return {
      entries: window,
      hasMoreBefore: from !== undefined ? entries.some((e) => e.entryId < from) : entries.length > max,
      hasMoreAfter: from !== undefined ? filtered.length > max : false,
    };
  };
  const buildView = (args: { job: string; limit?: number | bigint; fromEntryId?: number | bigint }) => {
    if (args.job !== jobId) throw new SvcFailure("none", "no such job");
    const sliced = sliceEntries(args);
    return {
      job: jobId,
      revision: jobState === "done" ? 2 : 1,
      meta: {
        state: jobState,
        owner: ALICE,
        bot: "demos",
        role: "general" as const,
        steps: 1,
        tokens: jobState === "done" ? 80 : 50,
        createdAt: 20_000,
        updatedAt: 20_004,
        ...(jobState === "done" ? { text: "All done via CLI." } : {}),
      },
      entries: sliced.entries,
      hasMoreBefore: sliced.hasMoreBefore,
      ...(sliced.hasMoreAfter ? { hasMoreAfter: true } : {}),
      ...(jobState === "waiting_approval" ? { pending: { callId: "call_1", tool: "propose_draft", input: '{"key":"cli-1"}' } } : {}),
    };
  };
  const stubHandlers = new Proxy({} as Parameters<typeof createSvcProvider<typeof demosDescription>>[1], {
    get(_target, prop) {
      if (prop === "start") {
        return async () => ({ job: jobId, state: "waiting_approval" as const, bot: "demos", owner: ALICE, role: "general" as const });
      }
      if (prop === "view") {
        return async (args: { job: string; limit?: number | bigint; fromEntryId?: number | bigint }) => buildView(args);
      }
      if (prop === "entries") {
        return async (args: { job: string; limit?: number | bigint; fromEntryId?: number | bigint }) => ({
          job: args.job,
          ...sliceEntries(args),
        });
      }
      if (prop === "approve") {
        return async () => {
          jobState = "done";
          return { job: jobId, state: "done" as const };
        };
      }
      if (prop === "list") {
        return async () => ({
          jobs: [
            {
              job: jobId,
              bot: "demos",
              owner: ALICE,
              role: "general" as const,
              state: jobState,
              ask: "Draft a CLI note",
              steps: 1,
              tokens: 80,
              createdAt: 20_000,
              updatedAt: 20_004,
            },
          ],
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
    async *view(args) {
      yield buildView(args);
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
    if (path === "zu-svc/demos/view" && webReq.headers.get("accept") === "text/event-stream") {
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
    expect(job).toMatch(/^ag_/);

    const watched1 = await capture(["watch", "--host", host, "--key-file", keyFile, "--job", job, "--interval", "50"]);
    expect(watched1.code, watched1.err.join("\n")).toBe(0);
    expect(watched1.out.join("\n")).toContain("state=waiting_approval");
    expect(watched1.out.join("\n")).toContain("call=call_1");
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
      "call_1",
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
    expect(watched2.out.join("\n")).toContain("state=done");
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
    expect(parsedGet).toMatchObject({ job, state: "done", text: "All done via CLI." });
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
    expect(calledPaths.includes("zu-svc/demos/entries")).toBe(true);
    expect(calledPaths.includes("zu-svc/demos/get")).toBe(false);

    const listed = await capture(["list", "--host", host, "--key-file", keyFile, "--json"]);
    expect(listed.code).toBe(0);
    const parsedList = JSON.parse(listed.out[0] ?? "{}") as { jobs: Array<{ job: string; state: string }> };
    expect(parsedList.jobs[0]).toMatchObject({ job, state: "done" });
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

test.each(["CBOR", "406"])("signed watch resumes a non-streaming agent/view (%s) host at the last emitted entry", async (mode) => {
  const { dir, keyFile, host } = testAccount();
  const out: string[] = [];
  const requests: unknown[] = [];
  const entry1 = { entryId: 3, kind: "user", at: 0, text: "hello" };
  const entry2 = { entryId: 4, kind: "assistant", at: 1, text: "world" };
  const target = ["--host", host, "--city", CITY, "--dir", dir, "--key-file", keyFile];
  const result = await runAgentCli(
    ["watch", ...target, "--job", "j", "--after", "2", "--interval", "50", "--json"],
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
        const state = firstPoll ? "running" : "done";
        const entries = firstPoll ? [entry1] : [entry1, entry2];
        return new Response(
          encode({
            job: "j",
            revision: firstPoll ? 1 : 2,
            meta: {
              state,
              owner: ALICE,
              role: "general",
              steps: 1,
              tokens: 2,
              createdAt: 0,
              updatedAt: 1,
            },
            entries,
            hasMoreBefore: true,
          }).slice(),
          { headers: { "content-type": "application/cbor" } },
        );
      },
    },
    streamAgentView,
  );
  expect(result, out.join("\n")).toBe(0);
  expect(requests).toEqual([
    ["/.well-known/zu-svc/demos/view", "text/event-stream", { job: "j", fromEntryId: 3 }],
    ...(mode === "CBOR" ? [] : [["/.well-known/zu-svc/demos/view", null, { job: "j", fromEntryId: 3 }]]),
    ["/.well-known/zu-svc/demos/view", null, { job: "j", fromEntryId: 4 }],
  ]);
  expect(out.map((line) => JSON.parse(line))).toEqual([
    entry1,
    entry2,
    { job: "j", state: "done", steps: 1, tokens: 2, entries: [], hasMoreBefore: true },
  ]);
});

test.each(["x-zu-svc-missing", "406"])("signed watch falls back to legacy agent/get on older host (%s)", async (mode) => {
  const { dir, keyFile, host } = testAccount();
  const out: string[] = [];
  const requests: unknown[] = [];
  const legacy1 = { seq: 3, kind: "user", at: 0, data: "{}" };
  const legacy2 = { seq: 4, kind: "done", at: 1, data: "{}" };
  const target = ["--host", host, "--city", CITY, "--dir", dir, "--key-file", keyFile];
  const result = await runAgentCli(
    ["watch", ...target, "--job", "j", "--after", "2", "--interval", "50", "--json"],
    {
      stdout: (line) => out.push(line),
      stderr: (line) => out.push(line),
      fetch: async (input, init) => {
        const request = new Request(input, init);
        const path = new URL(request.url).pathname;
        requests.push([path, request.headers.get("accept"), decode(new Uint8Array(await request.arrayBuffer()))]);
        if (path.endsWith("/demos/view")) {
          if (mode === "406") return new Response(null, { status: 406 });
          return new Response(encode({ err: "none" }).slice(), {
            status: 404,
            headers: { "content-type": "application/cbor", "x-zu-svc-missing": "1" },
          });
        }
        const getCalls = requests.filter((r) => (r as string[])[0] === "/.well-known/zu-svc/demos/get").length;
        const current = getCalls === 1 ? { state: "running", events: [legacy1] } : { state: "done", events: [legacy1, legacy2] };
        return new Response(encode({ job: "j", steps: 1, tokens: 2, ...current }).slice(), {
          headers: { "content-type": "application/cbor" },
        });
      },
    },
    streamAgentView,
  );
  expect(result, out.join("\n")).toBe(0);
  expect(requests).toEqual([
    ["/.well-known/zu-svc/demos/view", "text/event-stream", { job: "j", fromEntryId: 3 }],
    ...(mode === "406" ? [["/.well-known/zu-svc/demos/view", null, { job: "j", fromEntryId: 3 }]] : []),
    ["/.well-known/zu-svc/demos/get", null, { job: "j", after: 2 }],
    ["/.well-known/zu-svc/demos/get", null, { job: "j", after: 3 }],
  ]);
  expect(out.map((line) => JSON.parse(line))).toEqual([
    { entryId: 3, kind: "user", at: 0, data: "{}" },
    { entryId: 4, kind: "done", at: 1, data: "{}" },
    { job: "j", state: "done", steps: 1, tokens: 2, entries: [] },
  ]);
});

test("host-agent get falls back to legacy agent/get on x-zu-svc-missing but does not mask real 404 job-not-found", async () => {
  const { dir, keyFile, host } = testAccount();
  const fallbackOut: string[] = [];
  const fallbackPaths: string[] = [];
  const fallbackCode = await runAgentCli(
    ["get", "--host", host, "--dir", dir, "--key-file", keyFile, "--job", "j", "--after", "1", "--json"],
    {
      stdout: (line) => fallbackOut.push(line),
      stderr: (line) => fallbackOut.push(line),
      fetch: async (input) => {
        const path = new URL(input instanceof Request ? input.url : String(input)).pathname;
        fallbackPaths.push(path);
        if (path.endsWith("/demos/view")) {
          return new Response(encode({ err: "none" }).slice(), {
            status: 404,
            headers: { "content-type": "application/cbor", "x-zu-svc-missing": "1" },
          });
        }
        return new Response(
          encode({
            job: "j",
            state: "done",
            steps: 1,
            tokens: 5,
            text: "Legacy ok",
            events: [{ seq: 2, kind: "assistant", at: 1, data: "{}" }],
          }).slice(),
          { headers: { "content-type": "application/cbor" } },
        );
      },
    },
    streamAgentView,
  );
  expect(fallbackCode, fallbackOut.join("\n")).toBe(0);
  expect(fallbackPaths).toEqual(["/.well-known/zu-svc/demos/view", "/.well-known/zu-svc/demos/get"]);
  expect(JSON.parse(fallbackOut[0] ?? "{}")).toMatchObject({
    job: "j",
    state: "done",
    text: "Legacy ok",
    entries: [{ entryId: 2, kind: "assistant", at: 1, data: "{}" }],
  });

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
        return new Response(encode({ err: "none", text: "no such job" }).slice(), {
          status: 404,
          headers: { "content-type": "application/cbor" },
        });
      },
    },
    streamAgentView,
  );
  expect(notFoundCode).toBe(1);
  expect(notFoundPaths).toEqual(["/.well-known/zu-svc/demos/view"]);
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
  const outcome = await commands.watch?.run({ host, keyFile, job: "j" }, { signal: controller.signal });
  expect(signals).toHaveLength(1);
  expect(signals[0]?.aborted).toBe(mode === "cancel");
  expect(outcome).toMatchObject({
    ok: false,
    error: mode === "deny" ? { code: "forbidden", retryable: false } : { code: "unavailable", messageKey: "Agent watch was cancelled." },
  });
});
