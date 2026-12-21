import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Storage } from "@pol/host";
import { KeyState, memoryQuota } from "@pol/svc-kit";
import { expect, onTestFinished, test } from "vitest";
import { agentMeter, agentProvider, Config } from "../src/agent.ts";
import type { AgentChatRequest } from "../src/runner.ts";
import { AgentStore, agentDbPath } from "../src/store.ts";
import { createBuiltinTools, ToolRegistry } from "../src/tools.ts";

const city = "did:zu:cccccccccccccccccccccccc";
const owner = { asker: "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa", to: city };
const steps = [
  { prompt: "Which day?", options: ["Friday", "Saturday"] },
  { prompt: "Where?", options: ["Library", "Studio"] },
];
const question = { prompt: "Plan the meeting", steps };
const answer = "Which day? Friday\nWhere? Library";

async function session(declaration: unknown, interactive = true) {
  const root = mkdtempSync(join(tmpdir(), "pol-owner-steps-"));
  const storage = new Storage(root);
  const store = await AgentStore.open(agentDbPath(root));
  const config = Config({});
  const { meter } = memoryQuota(() => 10000).register(agentMeter(config));
  const getSandbox = () => undefined;
  const requests: AgentChatRequest[] = [];
  const { provider, runner } = agentProvider({
    city,
    storage,
    store,
    config,
    meter,
    getSandbox,
    keys: new KeyState("test"),
    is: () => true,
    tools: new ToolRegistry(createBuiltinTools({ storage, store, getSandbox, sandboxTimeoutMs: config.sandboxTimeoutMs })),
    completer: {
      provider: "Fixture",
      model: "test",
      async chat(req) {
        requests.push(req);
        const base = { model: "test", tokens: 5, cut: false };
        if (requests.length > 1) return { ...base, text: "Done" };
        return {
          ...base,
          text: "",
          calls: [{ id: "question", type: "function", function: { name: "ask_owner", arguments: JSON.stringify(declaration) } }],
        };
      },
    },
  });
  onTestFinished(async () => {
    runner.dispose();
    await store.close();
    storage.close();
    rmSync(root, { recursive: true, force: true });
  });
  const job = String(
    (
      await provider.call(
        "start",
        { bot: "pol", ask: "Plan", ...(interactive ? { role: "general", plugins: ["events"], uses: ["records"] } : {}) },
        owner,
      )
    ).job,
  );
  await runner.drain();
  const read = () => provider.call("get", { job }, owner);
  const decide = (input?: string, allow = true) =>
    provider.call("approve", { job, callId: "question", allow, ...(input !== undefined ? { input } : {}) }, owner);
  return { read, decide, requests, runner };
}
test("Pi keeps the step declaration and delivers one owner answer for the entire card", async () => {
  const { read, decide, requests, runner } = await session(question);
  const first = await read();
  expect(first).toMatchObject({ state: "waiting_approval", question: { prompt: question.prompt, options: [] } });
  const pending = first.pending as { input: string };
  expect(JSON.parse(pending.input)).toEqual(question);
  const events = first.events as { kind: string; data: string }[];
  for (const kind of ["tool_call", "approval_req"]) {
    const input = JSON.parse(events.find((e) => e.kind === kind)?.data ?? "{}").input;
    expect(typeof input === "string" ? JSON.parse(input) : input).toEqual(question);
  }
  await expect(decide()).rejects.toThrow();
  await expect(decide(JSON.stringify({ answer: "  " }))).rejects.toThrow();
  await expect(decide(JSON.stringify({ answer: 42 }))).rejects.toThrow();
  await expect(decide(JSON.stringify({ answer: `Which day? ${"a".repeat(301)}\nWhere? Library` }))).rejects.toThrow();
  await expect(decide(JSON.stringify({ answer, waitForApps: ["events"] }))).rejects.toThrow();
  await decide(JSON.stringify({ answer }));
  await runner.drain();
  await expect(decide(JSON.stringify({ answer }))).rejects.toThrow();
  const result = await read();
  expect(result.state).toBe("done");
  expect(
    (result.events as { kind: string; data: string }[]).filter((e) => e.kind === "approval_res").map((e) => JSON.parse(e.data).answer),
  ).toEqual([answer]);
  expect(requests).toHaveLength(2);
  expect(requests[1]?.messages.at(-1)?.content).toContain("Which day? Friday");
});
test("a regular one-question prompt still works outside Demos", async () => {
  const { read, decide, runner } = await session({ prompt: "Which day?", options: ["Friday", "Saturday"] }, false);
  expect((await read()).state).toBe("waiting_approval");
  await decide(JSON.stringify({ answer: "Friday" }));
  await runner.drain();
  expect((await read()).state).toBe("done");
});
test.each([
  ["outside Demos", question, false],
  ["connected app request", { ...question, waitForApps: ["spaces"] }, true],
  ["file request", { ...question, waitForFiles: ["outline.txt"] }, true],
  ["top choices", { ...question, options: ["Fri", "Sat"] }, true],
  ["duplicate choices", { ...question, steps: [steps[0], { prompt: "Where?", options: ["Here", " Here "] }] }, true],
  ["one step", { ...question, steps: steps.slice(0, 1) }, true],
  ["oversized step", { ...question, steps: [steps[0], { prompt: "x".repeat(161), options: ["A", "B"] }] }, true],
] as const)("invalid multi-step question does not park or grant access: %s", async (_name, input, interactive) => {
  const { read } = await session(input, interactive);
  const end = await read();
  expect(end.pending).toBeUndefined();
  expect((end.events as { kind: string }[]).some((e) => e.kind === "approval_req")).toBe(false);
});

test("an owner can respond to the same multi-step question with ordinary prose", async () => {
  const { read, decide, requests, runner } = await session(question);
  const text = "Pick either day. Please use the library.";
  await decide(JSON.stringify({ answer: text }));
  await runner.drain();
  expect((await read()).state).toBe("done");
  expect(requests[1]?.messages.at(-1)?.content).toContain(text);
});
test("a multi-step question can be declined without accepting any defaults", async () => {
  const { read, decide, runner } = await session(question);
  await decide(undefined, false);
  await runner.drain();
  expect((await read()).pending).toBeUndefined();
});
