import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runAgentCli } from "@pol/command/agent";
import { Services, svcCall, svcList } from "@pol/host";
import { AgentStore, agentDbPath, agentMeter, agentProvider, Config, createBuiltinTools, ToolRegistry } from "@pol/svc-agent";
import { createPiVm } from "@pol/svc-agent/testing";
import { KeyState, memoryQuota } from "@pol/svc-kit";
import { NonceStore, randomSecretKey, secretKeySigner, toHex } from "@pol/zu";
import { expect, test } from "vitest";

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
  const host = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const capture = async (argv: string[]) => {
    const out: string[] = [];
    const err: string[] = [];
    const code = await runAgentCli(argv, {
      stdout: (line) => out.push(line),
      stderr: (line) => err.push(line),
    });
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
