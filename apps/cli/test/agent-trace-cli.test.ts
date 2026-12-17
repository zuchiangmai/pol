import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runAgentCli } from "@pol/command/agent";
import { Services, svcCall, svcList } from "@pol/host";
import { AgentStore, agentDbPath, agentMeter, agentProvider, Config, createBuiltinTools, ToolRegistry } from "@pol/svc-agent";
import { KeyState, memoryQuota } from "@pol/svc-kit";
import { NonceStore, randomSecretKey, secretKeySigner, toHex } from "@pol/zu";
import { expect, onTestFinished, test } from "vitest";

const CITY = "did:zu:cccccccccccccccccccccccc";
const ALICE = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";

async function serve() {
  const dir = mkdtempSync(join(tmpdir(), "pol-cli-trace-"));
  const secret = randomSecretKey();
  const signer = secretKeySigner(secret);
  const keyFile = join(dir, "alice.json");
  writeFileSync(keyFile, JSON.stringify({ did: ALICE, secret: toHex(secret) }));
  const store = new AgentStore(agentDbPath(dir));
  const cfg = Config({});
  const { meter } = memoryQuota(() => 20_000).register(agentMeter(cfg));
  const writes: string[] = [];
  const prompts: string[] = [];
  let step = 0;
  const { provider, runner, proactive } = agentProvider({
    config: cfg,
    city: CITY,
    store,
    tools: new ToolRegistry(createBuiltinTools({ getSandbox: () => undefined, sandboxTimeoutMs: 10_000 })),
    agentTools: {
      async listAvailableTools() {
        return [
          { name: "list_events", description: "List recent events.", effect: "read", inputSchema: { type: "object" } },
          { name: "post_note", description: "Post a note.", effect: "write", inputSchema: { type: "object" } },
        ];
      },
      async invoke(_ctx, call, opts) {
        if (call.name === "list_events") {
          return {
            kind: "ok",
            uiPayload: { events: [{ id: "ev1", title: "Night market walk" }] },
            modelSummary: "1 event: Night market walk.",
          };
        }
        if (!opts?.approved) {
          return {
            kind: "needs_approval",
            callId: call.callId,
            preview: { title: "Post a note", summary: "Night market moved", input: "{}" },
          };
        }
        writes.push(opts.approved.idempotencyKey);
        return { kind: "ok", uiPayload: { posted: "note-9" }, modelSummary: "Posted note-9." };
      },
    },
    keys: new KeyState("sk-cli-trace"),
    completer: {
      provider: "Mock",
      model: "mock-trace",
      async chat(req) {
        prompts.push(JSON.stringify(req.messages));
        step++;
        if (step === 1) {
          return {
            text: "",
            model: "mock-trace",
            tokens: 20,
            cut: false,
            calls: [{ id: "r1", type: "function", function: { name: "list_events", arguments: '{"limit":5}' } }],
          };
        }
        if (step === 2) {
          return {
            text: "",
            model: "mock-trace",
            tokens: 20,
            cut: false,
            calls: [{ id: "w1", type: "function", function: { name: "post_note", arguments: '{"text":"moved"}' } }],
          };
        }
        req.onDelta?.("Posted it.");
        return { text: "Posted it.", model: "mock-trace", tokens: 10, cut: false };
      },
    },
    meter,
    getSandbox: () => undefined,
    is: (asker) => asker === ALICE,
  });
  const services = new Services();
  services.load(CITY, provider);
  const nonces = new NonceStore();
  const keys = {
    isCurrentKey: (by: string, pub: string) => by === ALICE && pub === signer.pub,
    isKeyOf: (by: string, pub: string) => by === ALICE && pub === signer.pub,
  };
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
    res.statusCode = response.status;
    response.headers.forEach((v, k) => {
      res.setHeader(k, v);
    });
    res.end(Buffer.from(await response.arrayBuffer()));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  onTestFinished(async () => {
    runner.dispose();
    store.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  });
  return { host: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, keyFile, writes, prompts, proactive, dir };
}

async function capture(argv: string[], answers: string[] = []) {
  const out: string[] = [];
  const err: string[] = [];
  const asked: string[] = [];
  const code = await runAgentCli(argv, {
    stdout: (line) => out.push(line),
    stderr: (line) => err.push(line),
    prompt: async (question) => {
      asked.push(question);
      return answers.shift();
    },
  });
  return { code, out: out.join("\n"), err: err.join("\n"), asked };
}

test("pol host-agent --trace prints each step and approves a paused write from the terminal", async () => {
  const { host, keyFile, writes } = await serve();
  const run = await capture(["--trace", "列出最近的活动", "--host", host, "--key-file", keyFile, "--interval", "50"], ["y"]);
  expect(run.code, run.err).toBe(0);
  expect(run.out).toContain("› user: 列出最近的活动");
  expect(run.out).toContain('→ tool list_events call=r1 args={"limit":5}');
  expect(run.out).toContain('raw: {"events":[{"id":"ev1","title":"Night market walk"}]}');
  expect(run.out).toContain("toModelOutput: 1 event: Night market walk.");
  expect(run.out).toMatch(/· step 1 model=mock-trace ttft=\d+ms tokens=20 .* cost=0µ\$ vmAcquired=false/);
  expect(run.out).toContain("‼ approval needed: Post a note — Night market moved call=w1 tool=post_note");
  expect(run.asked).toEqual(['approve post_note {"text":"moved"}? [y]es / [n]o / enter to leave it waiting: ']);
  expect(run.out).toContain(`✓ approved call=w1 by=${ALICE}`);
  expect(run.out).toContain("toModelOutput: Posted note-9.");
  expect(run.out).toMatch(/state=done steps=3 tokens=50/);
  expect(run.out).toContain("trace: toolCalls=2 vmAcquired=false vmUsedMs=0 costMicros=0 memories=none");
  expect(run.out).toContain("Posted it.");
  expect(writes).toHaveLength(1);

  const job = /job=(\S+) state=done/.exec(run.out)?.[1] ?? "";
  const got = await capture(["get", "--host", host, "--key-file", keyFile, "--job", job, "--json"]);
  const parsed = JSON.parse(got.out) as { scope: string; trace: { toolCalls: number }; events: { kind: string }[] };
  expect(parsed).toMatchObject({ scope: "self", trace: { toolCalls: 2, vmAcquired: false } });

  const bad = await capture(["say", "--host", host, "--key-file", keyFile, "--job", job, "--text", "x", "--mode", "later"]);
  expect(bad.code).toBe(2);
});

test("pol host-agent --trace leaves a paused write waiting when the terminal answer is empty", async () => {
  const { host, keyFile, writes } = await serve();
  const run = await capture(["--trace", "post it", "--host", host, "--key-file", keyFile, "--interval", "50", "--scope", "self"], [""]);
  expect(run.code, run.err).toBe(0);
  expect(run.out).toMatch(/state=waiting_approval/);
  expect(run.out).toContain("approval required: call=w1 tool=post_note");
  expect(writes).toEqual([]);
});

test("pol host-agent --profile and --note reach the model for this turn only and the trace shows only their size", async () => {
  const { host, keyFile, prompts, dir } = await serve();
  const profile = "Writes in a warm voice 喜欢温暖的语气";
  const run = await capture(
    [
      "--trace",
      "post it",
      "--host",
      host,
      "--key-file",
      keyFile,
      "--interval",
      "50",
      "--profile",
      profile,
      "--note",
      "Night market moved to Friday",
    ],
    [""],
  );
  expect(run.code, run.err).toBe(0);
  expect(run.out).toContain(`◆ memory injected role=user ids= ephemeral profile=${profile.length}chars notes=1 (RAM only)`);
  expect(run.out).not.toContain(profile);
  expect(prompts[0]).toContain(profile);
  expect(prompts[0]).toContain("Night market moved to Friday");
  expect(readFileSync(agentDbPath(dir)).toString("utf8")).not.toContain(profile);
});

test("pol host-agent items lists the city's shared work and item claims it at a version, once", async () => {
  const { host, keyFile, proactive } = await serve();
  const run = await capture(["--trace", "post it", "--host", host, "--key-file", keyFile, "--interval", "50", "--scope", "city"], [""]);
  expect(run.code, run.err).toBe(0);
  expect(run.out).toMatch(/state=waiting_approval/);
  const job = /job=(\S+) state=waiting_approval/.exec(run.out)?.[1] ?? "";
  await proactive.sweep();

  const listed = await capture(["items", "--host", host, "--key-file", keyFile]);
  expect(listed.code, listed.err).toBe(0);
  expect(listed.out).toMatch(/^wi_\S+ {2}state: new {2}pending_review {2}v1 {2}Approve: Post a note$/);
  const id = listed.out.split(/\s+/)[0] ?? "";
  const json = JSON.parse((await capture(["items", "--host", host, "--key-file", keyFile, "--state", "new", "--json"])).out);
  expect(JSON.parse(json.items[0].about)).toEqual({ job, state: "waiting_approval" });

  const claimed = await capture(["item", "--host", host, "--key-file", keyFile, "--item", id, "--action", "claim", "--version", "1"]);
  expect(claimed.code, claimed.err).toBe(0);
  expect(claimed.out).toBe(`item=${id} state=doing v2 assignee=${ALICE}`);
  const stale = await capture(["item", "--host", host, "--key-file", keyFile, "--item", id, "--action", "claim", "--version", "1"]);
  expect(stale.code).toBe(1);
  expect(stale.err).toContain("conflict");
  expect((await capture(["items", "--host", host, "--key-file", keyFile, "--state", "done"])).out).toBe("no city items");
  expect((await capture(["item", "--host", host, "--key-file", keyFile, "--item", id])).code).toBe(2);
});
