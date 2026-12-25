import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createModels, fauxAssistantMessage, fauxProvider, fauxText } from "@earendil-works/pi-ai";
import { cityKeys, deliver, madeBlobs, openBlob, Services, Storage, staticKeys } from "@pol/host";
import { DemosServer } from "@pol/srv-demos";
import { apply as applyDemos, Config } from "@pol/svc-city-mcp";
import { type MeterSpec, memoryLimits, type Provider, Quota, QuotaLedger } from "@pol/svc-kit";
import type { Cid, ValueMap } from "@pol/zu";
import { Context } from "cordis";
import { type DemosTaskDetail, previewDeliverable } from "../../../market/demos/src/model.ts";
import { isAgentViewPayload, mergeRemoteViewSnapshot } from "../../../market/demos/src/remote.ts";
import { parseEventJson, projectHomeTurns } from "../../../market/demos/src/turns.ts";
import type { ReplyStyleScenario } from "./upstream/reply-style.ts";

const city = "did:zu:cccccccccccccccccccccccc";
const asker = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
export type Mode = "chat" | "messages";

export interface EvalCompleter {
  readonly provider: string;
  readonly model: string;
  chat(
    req: { readonly messages: readonly { readonly role: string; readonly content: string }[]; readonly signal?: AbortSignal },
    key: string,
  ): Promise<{ readonly text: string; readonly tokens: number; readonly cut: boolean; readonly model: string }>;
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

  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  const fauxModel = faux.getModel();
  let requested = false;
  let failure: unknown;

  faux.setResponses([
    async () => {
      signal.throwIfAborted();
      requested = true;
      const history = (scenario.chat ?? []).map((m) => ({
        role: m.role === "bot" ? "assistant" : "user",
        content: m.text,
      }));
      const ans = await completer.chat({ messages: [...history, { role: "user", content: scenario.ask }], signal }, "isolated");
      return fauxAssistantMessage(fauxText(ans.text));
    },
  ]);

  let demosServer!: DemosServer;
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
    await applyDemos(ctx, Config({ keyEnv: "POL_TEST_NO_KEY", exeTokenEnv: "POL_TEST_NO_TOKEN" }));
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
      callCtx,
    );
    const job = String(task.job ?? "");
    if (!job) throw new Error("Missing job id");
    await demosServer.waitForThreadIdle(job);
    signal.throwIfAborted();
    if (failure) throw failure;
    if (!requested) throw new Error("The agent did not call a model");
    const snapshot = async () => {
      const data = await provider.call("view", { job }, callCtx);
      if (!isAgentViewPayload(data) || data.job !== job) throw new Error("Invalid agent snapshot");
      return project(mergeRemoteViewSnapshot({ jobId: job, view: data, cityDid: city, now: Date.now(), replaceEntries: true }), start);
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
