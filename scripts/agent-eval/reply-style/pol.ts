import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { asObject, KeyState, memoryQuota } from "@pol/svc-kit";
import { type DemosTaskDetail, previewDeliverable } from "../../../market/demos/src/model.ts";
import { mergeRemoteTaskSnapshot, type RemoteAgentGetPayload } from "../../../market/demos/src/remote.ts";
import { parseEventJson, projectHomeTurns } from "../../../market/demos/src/turns.ts";
import { agentMeter, agentProvider, Config } from "../../../packages/svc-agent/src/agent.ts";
import type { AgentCompleter } from "../../../packages/svc-agent/src/runner.ts";
import { AgentStore, agentDbPath } from "../../../packages/svc-agent/src/store.ts";
import { createBuiltinTools, ToolRegistry } from "../../../packages/svc-agent/src/tools.ts";
import type { ReplyStyleScenario } from "./upstream/reply-style.ts";

const city = "did:zu:cccccccccccccccccccccccc";
const asker = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
export type Mode = "chat" | "messages";

export function project(detail: DemosTaskDetail, start: number) {
  const messages: string[] = [];
  const pages: Array<{ title: string; source: string }> = [];
  const faults: string[] = [];
  const events = detail.events;
  const tools: string[] = [];
  const seen = new Set<string>();
  const questions = new Set<string>();
  let firstMs: number | null = null;
  let substantiveMs: number | null = null;
  let sampleCut = false;
  for (const event of events) {
    const data = parseEventJson(event.data);
    if (event.kind === "tool_call" && typeof data?.tool === "string") tools.push(data.tool);
  }
  for (const t of projectHomeTurns(detail)) {
    if (t.kind === "deliverable") {
      const d = t.deliverable;
      if (d.kind !== "report") {
        faults.push("unexpected deliverable");
        continue;
      }
      if (seen.has(d.id)) continue;
      seen.add(d.id);
      const body = parseEventJson(d.body);
      const original = body?.text || body?.markdown || (!body ? d.body : undefined);
      const page = previewDeliverable(d);
      if (page.kind !== "report" || typeof original !== "string" || !original.trim() || page.text.trim() !== original.trim()) {
        faults.push("missing or truncated report");
        continue;
      }
      sampleCut ||= page.text.length > 20_000;
      pages.push({ title: page.title, source: page.text.slice(0, 20000).replace(/[\ud800-\udbff]$/, "") });
      substantiveMs ??= Math.max(0, t.at - start);
    }
    if (t.kind !== "assistant" && t.kind !== "ask_card") continue;
    if (t.kind === "assistant" && t.streaming) {
      faults.push("working draft");
      continue;
    }
    if (t.kind === "ask_card") questions.add(t.callId);
    const text = t.kind === "ask_card" ? [t.prompt, ...t.options].join("\n") : t.text.trim();
    if (!text) continue;
    const event = events.find((e) => e.seq === t.seq);
    const data = event && parseEventJson(event.data);
    const interim = event?.kind === "tool_result" && typeof data?.visibleMessage === "string";
    if (t.kind === "assistant" && !interim && data?.verified !== true) faults.push("unverified message");
    if (text === messages.at(-1)) faults.push("duplicate reply");
    messages.push(text);
    firstMs ??= Math.max(0, t.at - start);
    if (!interim) substantiveMs ??= Math.max(0, t.at - start);
  }
  if (detail.question && !questions.has(detail.question.callId)) {
    const q = detail.question;
    messages.push([q.prompt, ...q.options].join("\n"));
    const time = events.findLast((e) => e.kind === "question" || e.kind === "approval_req")?.at;
    if (time !== undefined) {
      firstMs ??= Math.max(0, time - start);
      substantiveMs ??= Math.max(0, time - start);
    }
  }
  if (!messages.length) faults.push("empty reply");
  if (detail.state !== "done" && !detail.question) faults.push("incomplete task");
  if (detail.deliverables.length !== pages.length) faults.push("undelivered page");
  return { messages, pages, faults, tools, sampleCut, firstMs, substantiveMs, state: detail.state };
}

function agentSnapshot(value: unknown): value is RemoteAgentGetPayload {
  const data = asObject(value);
  return (
    typeof data?.job === "string" &&
    typeof data.state === "string" &&
    Number.isSafeInteger(data.tokens) &&
    Number.isSafeInteger(data.steps) &&
    Array.isArray(data.events) &&
    data.events.every((item) => {
      const event = asObject(item);
      return (
        Number.isSafeInteger(event?.seq) &&
        typeof event?.kind === "string" &&
        Number.isSafeInteger(event.at) &&
        typeof event.data === "string"
      );
    })
  );
}

export async function runPol(scenario: ReplyStyleScenario, mode: Mode, completer: AgentCompleter, signal: AbortSignal) {
  const dir = mkdtempSync(join(tmpdir(), "conversation-"));
  const store = await AgentStore.open(agentDbPath(dir));
  const getSandbox = () => undefined;
  const config = Config({});
  const { meter } = memoryQuota(() => 500_000).register(agentMeter(config));
  const tools = new ToolRegistry(
    createBuiltinTools({ store, getSandbox, sandboxTimeoutMs: config.sandboxTimeoutMs }).filter((t) =>
      ["ask_owner", "deliver_draft", "message_user"].includes(t.name),
    ),
  );
  const files = scenario.computerFiles;
  let readFiles = false;
  if (files)
    tools.register({
      name: "read_project_notes",
      description: "Read the text files in projects/ from the current workspace. Returns every file with its path and contents.",
      parameters: { type: "object", properties: {}, additionalProperties: false },
      async execute() {
        readFiles = true;
        return { files };
      },
    });
  let requested = false;
  let failure: unknown;
  const { provider, runner } = agentProvider({
    city,
    config,
    store,
    meter,
    tools,
    getSandbox,
    keys: new KeyState("isolated"),
    is: (did, who) => who === "anyone" || did === asker,
    completer: {
      ...completer,
      async chat(req, key, opts) {
        try {
          signal.throwIfAborted();
          if (failure) throw failure;
          if (!requested) {
            const offered = req.tools?.some((t) => t.function.name === "pol_message_user") ?? false;
            if (offered !== (mode === "messages")) throw new Error("Reply mode and tool availability differ");
            requested = true;
          }
          const messages = [...req.messages];
          const index = messages.findIndex((m) => m.role === "user");
          if (index >= 0 && scenario.chat)
            messages.splice(index, 0, ...scenario.chat.map((m) => ({ role: m.role === "bot" ? "assistant" : "user", content: m.text })));
          return await completer.chat({ ...req, messages, signal: req.signal ? AbortSignal.any([signal, req.signal]) : signal }, key, opts);
        } catch (error) {
          failure = error;
          throw error;
        }
      },
    },
  });
  try {
    const start = Date.now();
    const ctx = { asker, to: city };
    const task = await provider.call(
      "start",
      {
        id: `dm_${randomBytes(16).toString("hex")}`,
        ask: scenario.ask,
        bot: "home",
        owner: asker,
        role: "general",
        replyMode: mode,
        think: false,
        maxSteps: 8,
      },
      ctx,
    );
    await runner.drain();
    signal.throwIfAborted();
    if (failure) throw failure;
    if (!requested || typeof task.job !== "string") throw new Error("The agent did not call a model");
    const job = task.job;
    const snapshot = async () => {
      const data = await provider.call("get", { job, after: 0 }, ctx);
      if (!agentSnapshot(data) || data.job !== job) throw new Error("Invalid agent snapshot");
      return project(mergeRemoteTaskSnapshot({ jobId: job, remote: data, cityDid: city, now: Date.now(), appendEvents: false }), start);
    };
    const view = await snapshot();
    const finishedMs = Date.now() - start;
    if (JSON.stringify(view) !== JSON.stringify(await snapshot())) view.faults.push("replay mismatch");
    if (files && !readFiles) view.faults.push("no file read");
    return { ...view, finishedMs };
  } finally {
    await runner.dispose();
    await store.close();
    rmSync(dir, { recursive: true, force: true });
  }
}
