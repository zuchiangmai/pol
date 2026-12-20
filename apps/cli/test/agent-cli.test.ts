import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHostAgentCommands, runAgentCli } from "@pol/command/agent";
import { streamAgentGet } from "@pol/device/agent-watch";
import { Services, svcCall, svcList } from "@pol/host";
import { AgentStore, agentDbPath, agentMeter, agentProvider, Config, createBuiltinTools, ToolRegistry } from "@pol/svc-agent";
import { createPiVm } from "@pol/svc-agent/testing";
import { KeyState, memoryQuota } from "@pol/svc-kit";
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

  const vm = createPiVm(join(dir, "vms"));
  const sandbox = vm.sandbox();
  const store = await AgentStore.open(agentDbPath(dir));
  const cfg = Config({});
  const { meter } = memoryQuota(() => 20_000).register(agentMeter(cfg));
  let step = 0;
  const { provider, runner, gate } = agentProvider({
    config: cfg,
    city: CITY,
    store,
    tools: new ToolRegistry(
      createBuiltinTools({
        getSandbox: () => sandbox,
        sandboxTimeoutMs: cfg.sandboxTimeoutMs,
      }),
    ),
    keys: new KeyState("sk-cli-test"),
    completer: {
      provider: "Mock",
      model: "mock-cli",
      async chat() {
        step++;
        if (step === 1) {
          return {
            text: "Proposing draft",
            model: "mock-cli",
            tokens: 50,
            cut: false,
            calls: [
              {
                id: "call_1",
                type: "function",
                function: {
                  name: "propose_draft",
                  arguments: JSON.stringify({ type: "note/item", key: "cli-1", summary: "CLI Draft", body: { ok: true } }),
                },
              },
            ],
          };
        }
        return { text: "All done via CLI.", model: "mock-cli", tokens: 30, cut: false };
      },
    },
    meter,
    getSandbox: () => sandbox,
    getPublicGateUrl: vm.getPublicGateUrl,
    is: (asker) => asker === ALICE,
    now: () => 20_000,
  });
  vm.attach(gate);

  const services = new Services();
  services.load(CITY, provider);
  const nonces = new NonceStore();
  const keys = {
    isCurrentKey: (by: string, pub: string) => by === ALICE && pub === signer.pub,
    isKeyOf: (by: string, pub: string) => by === ALICE && pub === signer.pub,
  };

  const watchResponses: string[] = [];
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
    const response =
      path === "zu-svc"
        ? await svcList.handle(webReq, "", { services, keys, nonces })
        : path.startsWith("zu-svc/")
          ? await svcCall.handle(webReq, path.slice("zu-svc/".length), { services, keys, nonces })
          : new Response("not found", { status: 404 });
    if (path === "zu-svc/agent/get") watchResponses.push(response.headers.get("content-type")?.split(";")[0] ?? "");
    res.statusCode = response.status;
    response.headers.forEach((v, k) => {
      res.setHeader(k, v);
    });
    if (!response.body) return void res.end();
    const reader = response.body.getReader();
    res.once("close", () => void reader.cancel());
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      res.write(value);
    }
    res.end();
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
      streamAgentGet,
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

    const watched2 = await capture(["watch", "--host", host, "--key-file", keyFile, "--job", job, "--interval", "50"]);
    expect(watched2.code, watched2.err.join("\n")).toBe(0);
    expect(watched2.out.join("\n")).toContain("state=done");
    expect(watched2.out.join("\n")).toContain("All done via CLI.");

    expect(watchResponses).toEqual(["text/event-stream", "text/event-stream"]);

    const listed = await capture(["list", "--host", host, "--key-file", keyFile, "--json"]);
    expect(listed.code).toBe(0);
    const parsedList = JSON.parse(listed.out[0] ?? "{}") as { jobs: Array<{ job: string; state: string }> };
    expect(parsedList.jobs[0]).toMatchObject({ job, state: "done" });
  } finally {
    runner.dispose();
    await store.close();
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

test.each(["CBOR", "404", "406"])("signed watch resumes a legacy %s host at the last emitted event", async (mode) => {
  const { dir, keyFile, host } = testAccount();
  const out: string[] = [];
  const requests: unknown[] = [];
  const event = { seq: 3, kind: "user", at: 0, data: "{}" };
  const end = { seq: 4, kind: "done", at: 1, data: "{}" };
  const target = ["--host", host, "--city", CITY, "--dir", dir, "--key-file", keyFile];
  const result = await runAgentCli(
    ["watch", ...target, "--job", "j", "--after", "2", "--interval", "50", "--json"],
    {
      stdout: (line) => out.push(line),
      stderr: (line) => out.push(line),
      fetch: async (input, init) => {
        const request = new Request(input, init);
        expect(request.headers.has("authorization")).toBe(true);
        expect(new URL(request.url).searchParams.get("to")).toBe(CITY);
        requests.push([request.headers.get("accept"), decode(new Uint8Array(await request.arrayBuffer()))]);
        if (mode !== "CBOR" && requests.length === 1) return new Response(null, { status: Number(mode) });
        const current =
          requests.length === (mode === "CBOR" ? 1 : 2) ? { state: "running", events: [event] } : { state: "done", events: [event, end] };
        return new Response(encode({ job: "j", steps: 1, tokens: 2, ...current }).slice(), {
          headers: { "content-type": "application/cbor" },
        });
      },
    },
    streamAgentGet,
  );
  expect(result, out.join("\n")).toBe(0);
  expect(requests).toEqual([
    ["text/event-stream", { job: "j", after: 2 }],
    ...(mode === "CBOR" ? [] : [[null, { job: "j", after: 2 }]]),
    [null, { job: "j", after: 3 }],
  ]);
  expect(out.map((line) => JSON.parse(line))).toEqual([event, end, { job: "j", state: "done", steps: 1, tokens: 2, events: [] }]);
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
  const commands = createHostAgentCommands({ stream: streamAgentGet, getFetch: () => mock, getDataDir: () => dir });
  const outcome = await commands.watch?.run({ host, keyFile, job: "j" }, { signal: controller.signal });
  expect(signals).toHaveLength(1);
  expect(signals[0]?.aborted).toBe(mode === "cancel");
  expect(outcome).toMatchObject({
    ok: false,
    error: mode === "deny" ? { code: "forbidden", retryable: false } : { code: "unavailable", messageKey: "Agent watch was cancelled." },
  });
});
