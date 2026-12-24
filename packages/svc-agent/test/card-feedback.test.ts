import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Storage } from "@pol/host";
import { CityServiceHub, KeyState, memoryQuota } from "@pol/svc-kit";
import { expect, onTestFinished, test } from "vitest";
import { agentMeter, agentProvider, Config } from "../src/agent.ts";
import { LocalDiskCheckpointStore } from "../src/checkpoints.ts";
import type { AgentChatRequest } from "../src/runner.ts";
import { AgentStore, agentDbPath } from "../src/store.ts";
import { createBuiltinTools, ToolRegistry } from "../src/tools.ts";

const city = "did:zu:cccccccccccccccccccccccc";
const asker = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
const other = "did:zu:bbbbbbbbbbbbbbbbbbbbbbbb";
const owner = { asker, to: city };
const bot = "planner";
const ask = "Help me plan a workshop.";
const open = { bot, ask, continueBot: true, plugins: ["spaces", "events"] };

async function setup() {
  const root = mkdtempSync(join(tmpdir(), "pol-card-feedback-"));
  const storage = new Storage(root);
  const store = await AgentStore.open(agentDbPath(root));
  const config = Config({ who: "anyone" });
  const { meter } = memoryQuota(() => 100_000).register(agentMeter(config));
  const getSandbox = () => undefined;
  const requests: AgentChatRequest[] = [];
  const { provider, runner } = agentProvider({
    city,
    config,
    storage,
    store,
    meter,
    getSandbox,
    checkpoints: new LocalDiskCheckpointStore(root),
    hub: new CityServiceHub({ root, city, env: {} }),
    keys: new KeyState("mock"),
    tools: new ToolRegistry(createBuiltinTools({ storage, store, getSandbox, sandboxTimeoutMs: config.sandboxTimeoutMs })),
    is: () => true,
    completer: {
      provider: "Mock",
      model: "test",
      async chat(req) {
        requests.push(req);
        return { model: "test", tokens: 8, cut: false, text: "Ready." };
      },
    },
  });
  onTestFinished(async () => {
    runner.dispose();
    await runner.drain();
    await store.close();
    storage.close();
    rmSync(root, { recursive: true, force: true });
  });
  const next = async (job: string) => {
    await runner.drain();
    expect(store.getJob(job)?.state).toBe("done");
    const request = requests.at(-1);
    if (!request) throw new Error("Expected a model request");
    return request.messages;
  };
  return { provider, requests, next };
}

function feedback(job: string, entries: readonly unknown[], target = bot) {
  return JSON.stringify({ bot: target, job, entries });
}
function observations(messages: AgentChatRequest["messages"]): unknown {
  const last = messages.findLast((m) => m.role === "user")?.content;
  if (!last) throw new Error("Expected owner input");
  expect(last).toContain("untrusted");
  return JSON.parse(last.split("\n").at(-1) ?? "");
}

test("start and say add only this owner's current card observations and keep form responses and Telegram content private", async () => {
  const { provider, next, requests } = await setup();
  const channel = { app: "telegram", command: "send", phase: "succeeded" };
  const report = { app: "report", command: "select", phase: "selected", surface: "chart-1", choice: "Workshop" };
  const privateText = "private message with private account";
  const token = "123456789:AAExampleTestCredentialForLocalTesting";
  const interactionContext = feedback("", [
    {
      ...channel,
      surface: "privateSurface",
      action: "privateAction",
      choice: "privateChoice",
      reason: "privateAccountHandle",
      text: privateText,
      values: { body: privateText, token },
      result: { id: "recipientIdentifier", code: "secretCode" },
    },
    report,
  ]);
  const job = String((await provider.call("start", { ...open, interactionContext }, owner)).job);
  const first = await next(job);
  expect(observations(first)).toEqual([channel, report]);
  expect(JSON.stringify(first)).not.toContain(privateText);
  const scope = { app: "spaces", command: "book", surface: "reserve", action: "room" };
  const selected = { ...scope, phase: "selected", choice: "pm" };
  const edited = { ...scope, phase: "edited", values: { title: "Reading session", space: "Library", start: 4000, end: 8000 } };
  const uncertain = { ...scope, phase: "uncertain", reason: "outcome_unknown" };
  const cancelled = { ...scope, phase: "cancelled" };
  const resumed = { ...scope, phase: "resumed" };
  const failed = { ...scope, phase: "failed", reason: "conflict" };
  const confirmed = { ...scope, phase: "confirmed" };
  const done = { ...scope, phase: "succeeded", result: { id: "slot12", state: "requested" } };
  const signup = { app: "events", command: "join", phase: "succeeded", values: { event: "e42" }, result: { status: "accepted" } };
  const fields = { answers: { phone: "privatePhone" }, email: "privateEmail", note: "privateNote" };
  await provider.call(
    "say",
    {
      job,
      text: "Summarize the outcome.",
      interactionContext: feedback(job, [
        selected,
        { ...edited, values: { ...edited.values, ...fields } },
        cancelled,
        resumed,
        confirmed,
        { ...failed, result: { id: "notBooked" } },
        { ...uncertain, result: { id: "stillNotBooked" } },
        done,
        { ...signup, values: { ...signup.values, ...fields, title: token }, result: { ...signup.result, ...fields } },
      ]),
    },
    owner,
  );
  const second = await next(job);
  expect(observations(second)).toEqual([selected, edited, cancelled, resumed, confirmed, failed, uncertain, done, signup]);
  expect(JSON.stringify(second)).not.toContain("chart-1");
  await provider.call("say", { job, text: "What should I bring?" }, owner);
  const third = await next(job);
  expect(third.filter((m) => m.role === "user").map((m) => m.content)).toEqual([ask, "Summarize the outcome.", "What should I bring?"]);
  expect(JSON.stringify(third)).not.toContain("slot12");
  const history = JSON.stringify(await provider.call("view", { job }, owner));
  expect(history).not.toContain("slot12");
  expect(history).not.toContain("chart-1");
  expect(JSON.stringify(requests.map((r) => r.messages)) + history).not.toMatch(
    /privatePhone|privateEmail|privateNote|recipientIdentifier|AAExampleTestCredential|secretCode/,
  );
});

test("invalid, mismatched or delegated card observations are refused before the model runs", async () => {
  const { provider, next, requests } = await setup();
  const entry = { app: "spaces", command: "book", phase: "cancelled" };
  for (const interactionContext of [
    feedback("", [entry], "other-bot"),
    feedback("", [{ app: "telegram", command: "privateAccountHandle", phase: "succeeded" }]),
    feedback("", [{ app: "embassy", command: "setKey", phase: "edited" }]),
    feedback("", [{ ...entry, surface: "x".repeat(6100) }]),
    feedback("other-job", [entry]),
    "bad json",
    feedback("", Array(13).fill(entry)),
    feedback("", [{ ...entry, phase: "autoRun" }]),
  ]) {
    await expect(provider.call("start", { ...open, interactionContext }, owner)).rejects.toThrow();
  }
  expect(requests).toHaveLength(0);
  const job = String((await provider.call("start", open, owner)).job);
  await next(job);
  const say = { job, text: "Continue.", interactionContext: feedback(job, [entry]) };
  await expect(provider.call("say", { ...say, interactionContext: feedback(job, [entry], "other-bot") }, owner)).rejects.toThrow();
  await expect(provider.call("say", { ...say, interactionContext: feedback("other-job", [entry]) }, owner)).rejects.toThrow();
  await expect(provider.call("say", say, { ...owner, asker: other })).rejects.toThrow();
  await expect(provider.call("say", say, { ...owner, holder: other })).rejects.toThrow();
  await expect(provider.call("say", { ...say, botGrants: { bot, plugins: ["events"], uses: [] } }, owner)).rejects.toThrow();
  expect(requests).toHaveLength(1);
});

test("a caller cannot present card feedback for a plugin removed by the city's profile", async () => {
  const { provider, requests } = await setup();
  const interactionContext = feedback("", [{ app: "spaces", command: "book", phase: "succeeded", result: { id: "notAllowed" } }]);
  await expect(provider.call("start", { ...open, profile: "writing", interactionContext }, owner)).rejects.toThrow();
  expect(requests).toHaveLength(0);
});
