import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { memoryQuota } from "@pol/svc-kit";
import { expect, onTestFinished, test } from "vitest";
import { agentMeter, Config } from "../src/agent.ts";
import { AgentGate, type GateRunSession, runPiInSandbox } from "../src/gate.ts";
import type { AgentChatAnswer, AgentChatRequest } from "../src/loop.ts";
import type { SandboxBackend } from "../src/sandbox.ts";
import { AgentStore, agentDbPath } from "../src/store.ts";
import { ToolRegistry } from "../src/tools.ts";

const city = "did:zu:cccccccccccccccccccccccc";
const asker = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
const gateUrl = "https://example.org/pol-agent-gate";
const answer = { text: "Delivered", tokens: 125, model: "deepseek-flash", cut: false };

function fixture(chat: (request: AgentChatRequest) => Promise<AgentChatAnswer> = async () => answer) {
  const dir = mkdtempSync(join(tmpdir(), "pi-runtime-"));
  const store = new AgentStore(agentDbPath(dir));
  onTestFinished(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const tools = new ToolRegistry();
  const { meter } = memoryQuota(() => 0).register(agentMeter(Config({})));
  const gate = new AgentGate({ city, store, tools, meter, taint: tools.taint, callModel: (_id, req) => chat(req) });
  const { job } = store.createJob({
    city,
    asker,
    owner: city,
    role: "editor",
    ask: "Write",
    slot: "writing",
    think: false,
    messages: [],
    now: 1,
  });
  const session: GateRunSession = {
    jobId: job.id,
    city,
    asker,
    owner: city,
    slot: "writing",
    think: false,
    stepCap: 5,
    tokenCap: 5000,
    defaultStepTokens: 1000,
    signal: new AbortController().signal,
    stepsUsed: 0,
    tokensUsed: 0,
  };
  const request = (body: object = {}) =>
    gate.handle(
      new Request(gateUrl + "/v1/chat/completions", {
        method: "POST",
        headers: { authorization: "Bearer " + gate.issueToken(session), "content-type": "application/json" },
        body: JSON.stringify({ messages: [{ role: "user", content: "Write" }], ...body }),
      }),
    );
  const run = (stdout: string, exitCode = 0, stageFiles?: SandboxBackend["stageFiles"]) =>
    runPiInSandbox({
      gate,
      gateUrl,
      store,
      session,
      systemPrompt: "Write",
      prompt: "Write",
      timeoutMs: 5000,
      sandbox: { name: "test", stageFiles: stageFiles ?? (async () => {}), exec: async () => ({ stdout, stderr: "", exitCode }) },
    });
  return { session, request, run, store, meter };
}

function end(content: string, stopReason: string) {
  return JSON.stringify({ type: "message_end", message: { role: "assistant", content, stopReason } }) + "\n";
}

test("a successful process must still return a final assistant message", async () => {
  const { run } = fixture();
  expect((await run("")).error).toMatch(/final/i);
  expect((await run(end("Looking up", "toolUse") + "\n[truncated 2000 chars]")).error).toMatch(/truncated/i);
  expect((await run(end("Looking up", "toolUse") + end("", "stop"))).error).toMatch(/final/i);
  expect((await run(end("Returning", "length"))).error).toMatch(/output limit/i);
  expect((await run(end("Interrupted", "aborted"))).error).toMatch(/aborted/i);
  expect((await run(end("Partial", "stop"), 1)).error).toMatch(/exited/i);
  expect(await run(end("Looking up", "toolUse") + end("Done", "stop"))).toMatchObject({ text: "Done" });
});

test("local limits are terminal for pi and never reported as upstream throttling", async () => {
  const { session, request } = fixture();
  session.stepsUsed = session.stepCap;
  expect((await request()).status).toBe(403);
  session.stepsUsed = 0;
  session.tokensUsed = session.tokenCap;
  expect((await request()).status).toBe(403);
});
