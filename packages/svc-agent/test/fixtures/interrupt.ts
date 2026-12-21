import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { Storage } from "@pol/host";
import { KeyState, memoryQuota } from "@pol/svc-kit";
import { agentMeter, agentProvider, Config } from "../../src/agent.ts";
import { DisplayEntry, ThreadDoc } from "../../src/pi-control.ts";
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
if (action === "resume")
  store.runtime.harness.observeCommits({
    advance: ({ changes }) => {
      for (const change of changes) {
        if (change.type === "document" && change.kind === "change" && change.record.kind === ThreadDoc.definition.kind) {
          const doc = change.value.state as { job?: { state?: string; retryAt: number } } | undefined;
          if (doc?.job?.state === "queued") queued.push(doc.job.retryAt);
        }
      }
    },
    end: () => {},
  });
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
      if (["answer", "missing", "shown", "retry", "resume"].includes(stage)) return { ...reply, text: "Already answered." };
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
  if (stage === "missing" || stage === "unsafe" || stage.startsWith("result")) {
    const append = store.appendEvent.bind(store);
    store.appendEvent = (job, kind, payload, at) =>
      kind === (stage === "missing" ? "user" : stage === "unsafe" ? "tool_call" : "tool_result")
        ? { seq: 1, kind, data: JSON.stringify(payload), at }
        : append(job, kind, payload, at);
  }
  let queued = 0;
  harness.observeCommits({
    advance: ({ changes }) => {
      for (const c of changes) {
        if (stage === "beforeApproval" && c.type === "entry" && DisplayEntry.is(c.value) && c.value.data.kind === "tool_call") kill();
        if (stage === "sequential" && c.type === "entry" && DisplayEntry.is(c.value) && c.value.data.payload.callId === "write") kill();
        if (
          ["resultLive", "resultShort", "resultQueued"].includes(stage) &&
          c.type === "entry" &&
          c.value.model?.[0]?.role === "toolResult"
        )
          kill();
        if (c.type === "submission" && c.value.status === "done") {
          if (
            stage === "result" ||
            ["answer", "missing", "retry", "resume"].includes(stage) ||
            ((stage === "child" || stage === "named") && c.value.requestId?.startsWith("child:"))
          )
            kill();
        }
        if (
          (stage === "shown" || stage === "resultShown") &&
          c.type === "entry" &&
          DisplayEntry.is(c.value) &&
          c.value.data.kind === "assistant" &&
          c.value.data.payload.verified
        )
          kill();
        if (stage === "steers" && c.type === "submission" && c.value.status === "queued" && ++queued === 2) kill();
        if (stage === "decision" && c.type === "entry" && DisplayEntry.is(c.value) && c.value.data.kind === "approval_res") kill();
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
    runner.say(asker, job.id, `/resume ${store.maxEventSeq(job.id)}`);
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
const frame = await runner.get(asker, job.id);
console.log(
  JSON.stringify({
    queued,
    state: frame.job.state,
    text: frame.job.text,
    events: frame.events.map((e) => e.kind),
    messages: frame.events
      .filter((e) => e.kind === "tool_result")
      .map((e) => JSON.parse(e.data).visibleMessage)
      .filter(Boolean),
    ...(stage === "named"
      ? { results: frame.events.filter((e) => e.kind === "tool_result").map((e) => JSON.parse(e.data).result.results) }
      : {}),
  }),
);
runner.dispose();
await store.close();
storage.close();
