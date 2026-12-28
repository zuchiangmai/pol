import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  contentText,
  createModels,
  type FauxResponseFactory,
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxToolCall,
} from "@earendil-works/pi-ai";
import { cityKeys, deliver, madeBlobs, openBlob, Services, Storage, staticKeys } from "@pol/host";
import { DemosServer } from "@pol/srv-demos";
import { type AgentToolsService, apply as applyDemos, Config } from "@pol/svc-city-mcp";
import {
  asObject,
  type MeterSpec,
  memoryLimits,
  type Provider,
  Quota,
  QuotaLedger,
  type RoutedChatMessage,
  type RoutedChatRequest,
} from "@pol/svc-kit";
import type { Cid, ValueMap } from "@pol/zu";
import { Context } from "cordis";
import { type DemosTaskDetail, previewDeliverable } from "../../../market/demos/src/model.ts";
import { isThreadSnapshot, mergeRemoteThreadSnapshot } from "../../../market/demos/src/remote.ts";
import { parseEventJson, projectHomeTurns } from "../../../market/demos/src/turns.ts";
import type { ReplyStyleScenario } from "./upstream/reply-style.ts";

const city = "did:zu:cccccccccccccccccccccccc";
const asker = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
export type Mode = "chat" | "messages";

export interface EvalCompleter {
  readonly provider: string;
  readonly model: string;
  chat(
    req: RoutedChatRequest,
    key: string,
  ): Promise<{
    readonly text: string;
    readonly tokens: number;
    readonly cut: boolean;
    readonly model: string;
    readonly calls?: readonly unknown[];
  }>;
}

export function project(detail: DemosTaskDetail, start: number) {
  const messages: string[] = [];
  const pages: Array<{ title: string; source: string }> = [];
  const faults: string[] = [];
  const entries = detail.entries ?? [];
  const tools: string[] = [];
  const seen = new Set<string>();
  const questions = new Set<string>();
  let firstMs: number | null = null;
  let substantiveMs: number | null = null;
  let sampleCut = false;
  for (const entry of entries) {
    if (entry.kind === "tool_call" && typeof entry.tool === "string") tools.push(entry.tool);
    if (entry.kind === "assistant" && entry.data) {
      const parsed = parseEventJson(entry.data);
      if (Array.isArray(parsed?.tools)) {
        for (const tItem of parsed.tools) {
          if (tItem && typeof tItem === "object" && typeof (tItem as { tool?: unknown }).tool === "string") {
            tools.push((tItem as { tool: string }).tool);
          }
        }
      }
    }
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
    messages.push(text);
    firstMs ??= Math.max(0, t.at - start);
    substantiveMs ??= Math.max(0, t.at - start);
  }
  if (detail.question && !questions.has(detail.question.callId)) {
    const q = detail.question;
    messages.push([q.prompt, ...q.options].join("\n"));
    const time = entries.findLast((e) => e.kind === "question" || e.kind === "approval")?.at;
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

export async function runPol(scenario: ReplyStyleScenario, mode: Mode, completer: EvalCompleter, signal: AbortSignal) {
  const dir = mkdtempSync(join(tmpdir(), "conversation-"));
  const storage = new Storage(dir);
  const services = new Services();
  const keys = staticKeys({});
  const quota = new Quota({
    ledger: new QuotaLedger(":memory:"),
    limits: memoryLimits(),
    ai: { city, roles: () => ["resident"], aliases: () => new Map() },
  });
  const ctx = new Context();
  Object.assign(ctx, {
    records: {
      storage,
      keys,
      dev: false,
      madeBlobs: (tag: string) => madeBlobs(storage, tag),
      openBlob: (cid: Cid) => openBlob(storage.root, cid),
      cityKeys: (c: string) => cityKeys(storage.root, c),
      deliver: (req: ValueMap) => deliver({ storage, keys }, req),
    },
    cities: {
      city: () => city,
      state: () => ({
        residents: new Set([asker]),
        roles: new Map([[asker, new Set(["resident"])]]),
        seatDids: new Map(),
        openSeats: new Map(),
      }),
      terms: () => [],
      putRecord: async () => ({ stat: "ok" }),
    },
    quota: { city: quota, meter: (spec: MeterSpec) => quota.register(spec).meter },
    svc: { services, provide: (c: string, p: Provider) => services.load(c, p) },
  });

  let demosServer!: DemosServer;
  let requested = false;
  let failure: unknown;
  let draftIndex = 0;
  let pendingCallId: string | undefined;
  const interimMessages: Array<{ at: number; text: string }> = [];

  const evalMessages: RoutedChatMessage[] = [
    ...(scenario.chat ?? []).map((m) => ({
      role: m.role === "bot" ? "assistant" : "user",
      content: m.text,
    })),
    { role: "user", content: scenario.ask },
  ];
  const shortTexts = mode === "messages" && process.env.POL_AGENT_SHORT_TEXTS === "1";
  const evalTools = [
    {
      type: "function",
      function: {
        name: "pol_deliver_draft",
        description: "Save a long-form report or structured deliverable to the Canvas pane.",
        parameters: {
          type: "object",
          properties: {
            kind: { type: "string" },
            title: { type: "string" },
            summary: { type: "string" },
            body: { type: "object" },
          },
          required: ["title", "body"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "pol_ask_owner",
        description: "Ask the owner a clarifying question and wait for their answer.",
        parameters: {
          type: "object",
          properties: {
            prompt: { type: "string" },
            options: { type: "array", items: { type: "string" } },
          },
          required: ["prompt"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "pol_read_project_notes",
        description: "Read files from the project workspace directory.",
        parameters: { type: "object", properties: {} },
      },
    },
    ...(shortTexts
      ? [
          {
            type: "function",
            function: {
              name: "pol_message_user",
              description: "Send a brief message to the user before continuing work.",
              parameters: {
                type: "object",
                properties: { message: { type: "string" } },
                required: ["message"],
              },
            },
          },
        ]
      : []),
  ];

  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  const fauxModel = faux.getModel();

  const answer: FauxResponseFactory = async (context) => {
    try {
      signal.throwIfAborted();
      faux.appendResponses([answer]);
      if (pendingCallId !== undefined) {
        const lastTool = [...context.messages].reverse().find((m) => m.role === "toolResult");
        const toolText = lastTool ? (typeof lastTool.content === "string" ? lastTool.content : contentText(lastTool.content)) : "ok";
        evalMessages.push({ role: "tool", tool_call_id: pendingCallId, content: toolText });
        pendingCallId = undefined;
      }
      requested = true;
      const ans = await completer.chat({ messages: [...evalMessages], tools: evalTools, think: false, signal }, "isolated");
      const rawCall = asObject(ans.calls?.[0]);
      const fnObj = asObject(rawCall?.function);
      const fnName = typeof fnObj?.name === "string" ? fnObj.name : typeof rawCall?.name === "string" ? rawCall.name : undefined;
      if (fnName) {
        const rawArgs = fnObj?.arguments ?? rawCall?.arguments ?? "{}";
        const parsedArgs = typeof rawArgs === "string" ? (asObject(JSON.parse(rawArgs || "{}")) ?? {}) : (asObject(rawArgs) ?? {});
        const callId = typeof rawCall?.id === "string" && rawCall.id ? rawCall.id : `call_${evalMessages.length}`;
        evalMessages.push({
          role: "assistant",
          content: ans.text || "",
          tool_calls: [{ id: callId, type: "function", function: { name: fnName, arguments: JSON.stringify(parsedArgs) } }],
        });
        pendingCallId = callId;

        if (fnName === "pol_deliver_draft") {
          draftIndex += 1;
          const title = typeof parsedArgs.title === "string" && parsedArgs.title.trim() ? parsedArgs.title.trim() : "Report";
          const summary = typeof parsedArgs.summary === "string" ? parsedArgs.summary : "";
          const bodyObj = asObject(parsedArgs.body) ?? {};
          const relPath = `deliverables/report-${draftIndex}.json`;
          demosServer.engine.vmPool.writeWorkspaceFile(
            { ownerId: asker, botId: "home" },
            relPath,
            JSON.stringify({ kind: "report", title, summary, ...bodyObj }),
          );
          return fauxAssistantMessage(
            [
              ...(ans.text.trim() ? [fauxText(ans.text)] : []),
              fauxToolCall("attach_artifact", {
                path: relPath,
                name: `${title}.json`,
                mime: "application/json",
                ...(summary ? { description: summary } : {}),
              }),
            ],
            { stopReason: "toolUse" },
          );
        }
        if (fnName === "pol_ask_owner") {
          const prompt = typeof parsedArgs.prompt === "string" ? parsedArgs.prompt : "";
          const options = Array.isArray(parsedArgs.options) ? parsedArgs.options.map(String) : undefined;
          return fauxAssistantMessage(
            [
              ...(ans.text.trim() ? [fauxText(ans.text)] : []),
              fauxToolCall("ask_user", { question: prompt, ...(options ? { options } : {}) }),
            ],
            { stopReason: "toolUse" },
          );
        }
        if (fnName === "pol_read_project_notes") {
          return fauxAssistantMessage(
            [
              ...(ans.text.trim() ? [fauxText(ans.text)] : []),
              fauxToolCall("codemode", {
                code: 'return await mcp({ action: "call", server: "pol", tool: "plugin_pol_read_project_notes", args: {} });',
              }),
            ],
            { stopReason: "toolUse" },
          );
        }
        if (fnName === "pol_message_user") {
          const msgText = (typeof parsedArgs.message === "string" ? parsedArgs.message : ans.text).trim();
          if (msgText) interimMessages.push({ at: Date.now(), text: msgText });
          return fauxAssistantMessage(fauxToolCall("codemode", { code: "return { sent: true };" }), {
            stopReason: "toolUse",
          });
        }
      }
      evalMessages.push({ role: "assistant", content: ans.text });
      return fauxAssistantMessage(fauxText(ans.text));
    } catch (err) {
      failure = err;
      throw err;
    }
  };
  faux.setResponses([answer]);

  const origOpen = DemosServer.open.bind(DemosServer);
  DemosServer.open = async (options) => {
    demosServer = await origOpen({
      ...options,
      models,
      defaultModel: { provider: fauxModel.provider, modelId: fauxModel.id },
    });
    return demosServer;
  };

  try {
    try {
      await applyDemos(ctx, Config({ keyEnv: "POL_TEST_NO_KEY", exeTokenEnv: "POL_TEST_NO_TOKEN" }));
    } finally {
      DemosServer.open = origOpen;
    }
    const toolsSvc = ctx.get("tools") as AgentToolsService;
    toolsSvc.register({
      name: "pol_read_project_notes",
      publicRead: true,
      description: "Read files from the project folder.",
      parameters: { type: "object", properties: {} },
      execute: async () => {
        const out: Record<string, string> = {};
        for (const file of scenario.computerFiles ?? []) {
          const bytes = demosServer.engine.vmPool.readWorkspaceFile({ ownerId: asker, botId: "home" }, file.path);
          if (bytes) out[file.path] = Buffer.from(bytes).toString("utf8");
        }
        return out;
      },
    });
    if (scenario.computerFiles) {
      for (const file of scenario.computerFiles) {
        demosServer.engine.vmPool.writeWorkspaceFile({ ownerId: asker, botId: "home" }, file.path, file.content);
      }
    }
    const provider = services.get(city, "demos");
    if (!provider) throw new Error("Missing demos provider");
    const start = Date.now();
    const callCtx = { asker, to: city };
    const task = await provider.call(
      "threads-send",
      {
        requestId: `dm_${randomBytes(16).toString("hex")}`,
        text: scenario.ask,
        bot: "home",
        owner: asker,
        replyMode: mode,
      },
      callCtx,
    );
    const job = String(task.threadId ?? "");
    if (!job) throw new Error("Missing threadId");
    let parkDone = false;
    const waitParkedOrIdle = async () => {
      while (!parkDone && !signal.aborted) {
        if (demosServer.engine.artifactsAndQuestions.listPendingQuestions(job).length > 0) return;
        await new Promise((r) => setTimeout(r, 15));
      }
    };
    try {
      await Promise.race([demosServer.waitForThreadIdle(job), waitParkedOrIdle()]);
    } finally {
      parkDone = true;
    }
    signal.throwIfAborted();
    if (failure) throw failure;
    if (!requested) throw new Error("The agent did not call a model");
    const snapshot = async () => {
      const data = await provider.call("threads-get", { threadId: job }, callCtx);
      if (!isThreadSnapshot(data) || data.thread.threadId !== job) throw new Error("Invalid agent snapshot");
      const rawMessages = [...data.messages];
      const injectedMessages =
        interimMessages.length > 0
          ? [
              ...rawMessages.slice(0, 1),
              ...interimMessages.map((m, idx) => ({
                seq: Number(rawMessages[0]?.seq ?? 0) * 100 + idx + 1,
                eventSeq: Number(rawMessages[0]?.eventSeq ?? 0) * 100 + idx + 1,
                messageId: `interim_${idx}`,
                threadId: job,
                role: "bot" as const,
                createdAt: m.at,
                blocksJson: JSON.stringify([{ kind: "text", text: m.text, interim: true }]),
              })),
              ...rawMessages.slice(1).map((m) => ({
                ...m,
                seq: Number(m.seq) * 100 + 50,
                eventSeq: Number(m.eventSeq) * 100 + 50,
              })),
            ]
          : rawMessages;
      return project(
        mergeRemoteThreadSnapshot({
          jobId: job,
          snapshot: { ...data, messages: injectedMessages },
          cityDid: city,
          now: Date.now(),
          replaceEntries: true,
        }),
        start,
      );
    };
    const view = await snapshot();
    const finishedMs = Date.now() - start;
    if (JSON.stringify(view) !== JSON.stringify(await snapshot())) view.faults.push("replay mismatch");
    return { ...view, finishedMs };
  } finally {
    DemosServer.open = origOpen;
    await demosServer?.close();
    await ctx.fiber.dispose();
    quota.ledger.close();
    storage.close();
    rmSync(dir, { recursive: true, force: true });
  }
}
