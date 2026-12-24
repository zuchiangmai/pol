import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { AssistantEntry } from "@earendil-works/pi-durable";
import { Storage } from "@pol/host";
import { KeyState, memoryQuota } from "@pol/svc-kit";
import { agentMeter, agentProvider, Config } from "../../src/agent.ts";
import { AgentStore, agentDbPath } from "../../src/store.ts";
import { createBuiltinTools, ToolRegistry } from "../../src/tools.ts";

const [root, stage, action] = process.argv.slice(2);
if (!root || !stage || !action) throw new Error("Expected a fixture directory and stage.");
const city = "did:zu:cccccccccccccccccccccccc";
const asker = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
const owner = { asker, to: city };
const storage = new Storage(root);
const store = await AgentStore.open(agentDbPath(root));
const queued: number[] = [];
let failOnce = stage === "resume" && action === "interrupt";
if (action === "resume") {
  const existing = store.listJobsForOwner(city, asker, 1)[0];
  if (existing) {
    store.onJobMetaChange(existing.id, () => {
      const current = store.getJob(existing.id);
      if (current?.state === "queued") queued.push(current.retryAt);
    });
  }
}
const config = Config({});
const { meter } = memoryQuota(() => 10000).register(agentMeter(config));
const getSandbox = () => undefined;
const tools = new ToolRegistry(createBuiltinTools({ storage, store, getSandbox, sandboxTimeoutMs: config.sandboxTimeoutMs }));
if (stage === "unsafe") {
  const write = tools.get("update_plan");
  if (!write) throw new Error("Missing write tool.");
  write.execute = async () => {
    appendFileSync(join(root, "receipts"), "written\n");
    process.kill(process.pid, "SIGKILL");
  };
}
const { provider, runner } = agentProvider({
  city,
  store,
  storage,
  config,
  meter,
  getSandbox,
  tools,
  keys: new KeyState("fixture"),
  is: () => true,
  completer: {
    provider: "Fixture",
    model: "test",
    async chat(request) {
      const last = request.messages.at(-1);
      const child = last?.content.startsWith("Brief:");
      const reply = { model: "test", tokens: 5, cut: false };
      if ((stage === "steers" || stage === "resultQueued") && last?.role === "user" && last.content !== "Please assist.") {
        const turns = request.messages.filter((m) => m.role === "user").map((m) => m.content);
        appendFileSync(join(root, "calls"), `${turns.join("|")}\n`);
        return { ...reply, text: "Combined." };
      }
      appendFileSync(join(root, "calls"), child ? "child\n" : last?.role === "tool" ? "summary\n" : "request\n");
      if (failOnce) {
        failOnce = false;
        throw new Error("Request failed.");
      }
      if (child) return { ...reply, text: "Research complete." };
      if (last?.role === "tool") return { ...reply, text: "Combined." };
      if (["answer", "retry", "resume"].includes(stage)) return { ...reply, text: "Already answered." };
      const write = {
        id: "write",
        type: "function" as const,
        function: { name: "update_plan", arguments: '{"steps":[{"title":"Review","status":"done"}]}' },
      };
      if (stage === "unsafe") return { ...reply, text: "", calls: [write] };
      if (stage === "resultShort") {
        return {
          ...reply,
          text: "Internal notes.",
          calls: [
            {
              id: "progress",
              type: "function",
              function: { name: "pol_message_user", arguments: JSON.stringify({ message: "Reading." }) },
            },
          ],
        };
      }
      const delegated = stage === "child" || stage === "named";
      const args = delegated
        ? { mode: "chain", ...(stage === "named" ? { botIds: ["reader", "reviewer"] } : {}), tasks: ["Read A", "Review {previous}"] }
        : { prompt: "Continue?", options: ["Yes", "No"] };
      return {
        ...reply,
        text: "",
        calls: [
          { id: "request", type: "function", function: { name: delegated ? "subagents" : "ask_owner", arguments: JSON.stringify(args) } },
          ...(stage === "sequential" ? [write] : []),
        ],
      };
    },
  },
});
const harness = runner.ensureHarness();
const kill = () => process.kill(process.pid, "SIGKILL");
if (action === "interrupt") {
  let queuedCount = 0;
  harness.observeCommits({
    advance: ({ changes }) => {
      for (const c of changes) {
        if (stage === "beforeApproval" && c.type === "entry" && AssistantEntry.is(c.value)) {
          const msg = c.value.model?.[0];
          if (msg?.role === "assistant" && msg.content.some((p) => p.type === "toolCall")) kill();
        }
        if (stage === "sequential" && c.type === "entry" && AssistantEntry.is(c.value)) {
          const msg = c.value.model?.[0];
          if (msg?.role === "assistant" && msg.content.some((p) => p.type === "toolCall" && p.id === "write")) kill();
        }
        if (
          ["resultLive", "resultShort", "resultQueued"].includes(stage) &&
          c.type === "entry" &&
          c.value.model?.[0]?.role === "toolResult"
        )
          kill();
        if (c.type === "submission" && c.value.status === "done") {
          if (
            stage === "result" ||
            ["answer", "retry", "resume"].includes(stage) ||
            ((stage === "child" || stage === "named") && c.value.requestId?.startsWith("child:"))
          )
            kill();
        }
        if (stage === "steers" && c.type === "submission" && c.value.status === "queued" && ++queuedCount === 2) kill();
        if (stage === "signal" && c.type === "document" && c.kind === "change" && c.record.kind === "pol.meta" && c.value.approval) kill();
      }
    },
    end: () => {},
  });
  const started = await provider.call(
    "start",
    {
      bot: "test",
      ask: "Please assist.",
      ...(stage === "resultShort"
        ? { id: "dm_" + "a".repeat(32), role: "general", continueBot: true, replyMode: "messages" }
        : { id: "crash-test" }),
      ...(stage === "named"
        ? {
            collaborators: JSON.stringify([
              { id: "reader", name: "Reader", instructions: "Review the schedule." },
              { id: "reviewer", name: "Reviewer", instructions: "Check the plan." },
            ]),
          }
        : {}),
    },
    owner,
  );
  await runner.drain();
  if (stage === "wait") kill();
  const job = store.getJob(String(started.job));
  if (stage === "resume" && job) {
    const term = store.getLastTerminal(job.id);
    const cursor = term?.entryId ?? term?.seq ?? job.inputSeq;
    runner.say(asker, job.id, `/resume ${cursor}`);
    await runner.drain();
  }
  if (!job?.pending) throw new Error("Missing approval at interruption.");
  if (stage === "resultQueued") await provider.call("say", { job: job.id, text: "/followup Later" }, owner);
  if (stage === "steers" || stage === "stop" || stage === "skip") {
    for (const text of ["Again", "Again", "/followup Later"]) await provider.call("say", { job: job.id, text }, owner);
  }
  if (stage === "skip") {
    await provider.call("approve", { job: job.id, callId: job.pending.callId, allow: false, input: '{"skip":true}' }, owner);
    kill();
  }
  if (stage === "stop") {
    await provider.call("stop", { job: job.id }, owner);
    kill();
  }
  if (stage === "decision") {
    runner.approve(asker, { job: job.id, callId: job.pending.callId, allow: true, input: '{"answer":"Yes"}' });
    kill();
  }
  await provider.call("approve", { job: job.id, callId: job.pending.callId, allow: true, input: '{"answer":"Yes"}' }, owner);
  await runner.drain();
  throw new Error("The fixture did not reach the interruption.");
}
harness.resume();
await runner.drain();
const job = store.listJobsForOwner(city, asker, 1)[0];
if (!job) throw new Error("No saved request.");
if (action === "approve") {
  if (!job.pending) throw new Error("Missing approval");
  await provider.call("approve", { job: job.id, callId: job.pending.callId, allow: true, input: '{"answer":"Yes"}' }, owner);
  await runner.drain();
}
const view = await provider.call("view", { job: job.id }, owner);
const subagentResults = view.entries
  .filter((e) => e.kind === "tool_result" && e.data)
  .map((e) => {
    try {
      const parsed = JSON.parse(e.data!);
      return parsed.results;
    } catch {
      return undefined;
    }
  })
  .filter(Boolean);
console.log(
  JSON.stringify({
    queued,
    state: view.meta.state,
    text: view.meta.text,
    plan: view.plan ?? [],
    entries: view.entries.map((e) => ({ kind: e.kind, mode: e.mode, tool: e.tool, text: e.text })),
    messages: view.entries.filter((e) => e.kind === "assistant" && e.mode === "interim" && typeof e.text === "string").map((e) => e.text),
    ...(stage === "named" ? { results: subagentResults } : {}),
  }),
);
runner.dispose();
await store.close();
storage.close();
