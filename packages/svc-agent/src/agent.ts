import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { field, fields, type Live, type LiveFields, readLive, type Volatile } from "@pol/boot/config";
import { description } from "@pol/contract/svc/agent";
import type { Services, Storage } from "@pol/host";
import type {} from "@pol/host/quota";
import {
  asArray,
  asObject,
  bearerProber,
  CityServiceHub,
  callOpenAiCompatible,
  cityKeys,
  isWho,
  type KeyState,
  type KeyStore,
  keyCalls,
  keyWards,
  type Meter,
  type MeterSpec,
  operatedCity,
  type Prober,
  type Provider,
  ProviderError,
  parseDeepSeekBalance,
  probeMsField,
  provider,
  providerJson,
  resolveArtChain,
  SvcFailure,
  timedFetch,
  type Who,
  ward,
  watchKey,
  whoField,
} from "@pol/svc-kit";
import { CAP_GRANT_TYPE, Cid, RAW, toHex, type ValueMap } from "@pol/zu";
import { type Context, createVolatile, Service, updateVolatile } from "cordis";
import { type CheckpointStore, LocalDiskCheckpointStore } from "./checkpoints.ts";
import {
  buildArchivePublishRecord,
  buildNoticePublishRecord,
  type CityRecordSigner,
  cityPassRecordKey,
  generateCityAgentKey,
  normalizeCityPassBotId,
  validateCityPassCan,
  verifyLiveCityPass,
} from "./city-pass.ts";
import { CodemodeScratchpad } from "./codemode.ts";
import { HostAttachmentStore, type TranscribeAudioFn } from "./deck-audio.ts";
import { AgentGate } from "./gate.ts";
import { type AgentCompleter, AgentRunner, type StartAttachmentInput } from "./loop.ts";
import { resolveJobOwner } from "./roles.ts";
import { RoutineScheduler } from "./routines.ts";
import { type ExeEgressPolicy, exeDevSandbox, type IronProxyConfig, parseProxyTokens, type SandboxBackend } from "./sandbox.ts";
import { type AgentRoutineRow, AgentStore, agentDbPath } from "./store.ts";
import { type ReaderScope, SessionTaintTracker } from "./taint.ts";
import {
  type AgentTool,
  createBuiltinTools,
  detectMediaMime,
  type IllustrationPicture,
  type IllustrationRequest,
  type KeptBlobRef,
  type ReadWebPageFn,
  type SearchWebFn,
  type ServiceCallSummary,
  type ServiceSummary,
  ToolRegistry,
} from "./tools.ts";

declare module "cordis" {
  interface Context {
    agent: AgentHostService;
  }
}

export const name = "agent";
export const inject = ["svc", "cities", "records", "quota"];

const EGRESS_VALUES: readonly ExeEgressPolicy[] = ["integrations", "none", "all"];
const AGENT_BLOB_SWEEP_MS = 3_600_000;
const AGENT_BLOB_KEEP_MS = 7 * 86_400_000;

function egressField(fallback: ExeEgressPolicy): (value: unknown) => ExeEgressPolicy {
  return (value: unknown) => {
    if (value === undefined) return fallback;
    if (typeof value === "string" && (EGRESS_VALUES as readonly string[]).includes(value)) return value as ExeEgressPolicy;
    throw new Error(`sandboxEgress must be one of ${EGRESS_VALUES.join(", ")}`);
  };
}

export interface Config {
  readonly base: string;
  readonly keyEnv: string;
  readonly exeBase: string;
  readonly exeTokenEnv: string;
  readonly exeImage: string;
  readonly exeBaseVm: string;
  readonly ironProxyUrl: string;
  readonly ironProxyCaFile: string;
  readonly ironProxyTokensEnv: string;
  readonly enabled: Volatile<boolean>;
  readonly who: Volatile<Who>;
  readonly model: Volatile<string>;
  readonly defaultSlot: Volatile<string>;
  readonly tokensPerDay: Volatile<number>;
  readonly cityTokensPerDay: Volatile<number>;
  readonly microsPerMillionTokens: Volatile<number>;
  readonly running: Volatile<number>;
  readonly maxPerPerson: Volatile<number>;
  readonly maxSteps: Volatile<number>;
  readonly maxTokensPerJob: Volatile<number>;
  readonly defaultStepTokens: Volatile<number>;
  readonly maxMessages: Volatile<number>;
  readonly maxChars: Volatile<number>;
  readonly wallTimeMs: Volatile<number>;
  readonly timeoutMs: Volatile<number>;
  readonly probeMs: Volatile<number>;
  readonly sandboxEnabled: Volatile<boolean>;
  readonly sandboxEgress: Volatile<ExeEgressPolicy>;
  readonly sandboxTimeoutMs: Volatile<number>;
  readonly sandboxIdleTtlMs: Volatile<number>;
  readonly sandboxAutoApprove: Volatile<boolean>;
  readonly useInVmPi: Volatile<boolean>;
  readonly exeStandalone: Volatile<boolean>;
  readonly exeIntegrations: Volatile<string>;
}

export const Config = fields<Config>({
  base: field.string("https://api.deepseek.com"),
  keyEnv: field.string("DEEPSEEK_API_KEY"),
  exeBase: field.string("https://exe.dev"),
  exeTokenEnv: field.string("EXE_TOKEN"),
  exeImage: field.string("exeuntu"),
  exeBaseVm: field.string("pol-agent-base"),
  ironProxyUrl: field.string(""),
  ironProxyCaFile: field.string(""),
  ironProxyTokensEnv: field.string("POL_IRON_PROXY_TOKENS"),
  enabled: field.volatile(field.boolean(true)),
  who: field.volatile(whoField("resident")),
  model: field.volatile(field.string("deepseek-flash")),
  defaultSlot: field.volatile(field.string("main")),
  tokensPerDay: field.volatile(field.integer(0, 1_000_000_000, 1_000_000)),
  cityTokensPerDay: field.volatile(field.integer(0, 10_000_000_000, 10_000_000)),
  microsPerMillionTokens: field.volatile(field.integer(0, 1_000_000_000, 420_000)),
  running: field.volatile(field.integer(1, 256, 8)),
  maxPerPerson: field.volatile(field.integer(1, 32, 4)),
  maxSteps: field.volatile(field.integer(1, 100, 36)),
  maxTokensPerJob: field.volatile(field.integer(1_000, 2_000_000, 240_000)),
  defaultStepTokens: field.volatile(field.integer(256, 64_000, 8_000)),
  maxMessages: field.volatile(field.integer(4, 300, 80)),
  maxChars: field.volatile(field.integer(2_000, 10_000_000, 160_000)),
  wallTimeMs: field.volatile(field.integer(5_000, 3_600_000, 600_000)),
  timeoutMs: field.volatile(field.integer(1_000, 600_000, 60_000)),
  probeMs: field.volatile(probeMsField()),
  sandboxEnabled: field.volatile(field.boolean(false)),
  sandboxEgress: field.volatile(egressField("integrations")),
  sandboxTimeoutMs: field.volatile(field.integer(1_000, 600_000, 120_000)),
  sandboxIdleTtlMs: field.volatile(field.integer(5_000, 3_600_000, 600_000)),
  sandboxAutoApprove: field.volatile(field.boolean(false)),
  useInVmPi: field.volatile(field.boolean(true)),
  exeStandalone: field.volatile(field.boolean(true)),
  exeIntegrations: field.volatile(field.string("")),
});

export function openAiCompleter(base: string, model: Live<string>, timeoutMs: Live<number>, fetcher: typeof fetch = fetch): AgentCompleter {
  const providerName = "DeepSeek";
  return {
    provider: providerName,
    get model() {
      return readLive(model);
    },
    async chat(req, key, opts) {
      const currentModel = readLive(model);
      const baseMs = readLive(timeoutMs);
      const effectiveTimeoutMs = req.timeoutMs && req.timeoutMs > 0 ? Math.max(baseMs, req.timeoutMs) : baseMs;
      const onDelta = opts?.onDelta ?? req.onDelta;
      const answer = await callOpenAiCompatible({
        providerLabel: providerName,
        baseUrl: base,
        model: currentModel,
        key,
        req: {
          messages: req.messages,
          slot: req.slot,
          maxTokens: req.maxTokens,
          think: req.think,
          ...(req.tools && req.tools.length > 0 ? { tools: req.tools } : {}),
          ...(req.user ? { user: req.user } : {}),
          ...(onDelta ? { onDelta } : {}),
        },
        timeoutMs: effectiveTimeoutMs,
        fetcher,
      });
      return {
        text: answer.text,
        ...(answer.calls && answer.calls.length > 0 ? { calls: answer.calls } : {}),
        model: answer.model,
        tokens: answer.tokens,
        cut: answer.cut,
      };
    },
  };
}

export function agentKeyProber(base: string, fetcher: typeof fetch = fetch): Prober {
  return bearerProber("DeepSeek", `${base.replace(/\/+$/, "")}/user/balance`, fetcher, parseDeepSeekBalance);
}

export function agentMeter(config: LiveFields<Config>): MeterSpec {
  return {
    service: name,
    id: "tokens",
    label: "Cloud agent",
    unit: "tokens",
    window: "day",
    perPerson: config.tokensPerDay,
    perCity: config.cityTokensPerDay,
    costMicrosPerUnit: () => readLive(config.microsPerMillionTokens) / 1_000_000,
  };
}

export function resolveExeSandboxToken(config: Pick<Config, "exeTokenEnv">, root?: string, city?: string): string | undefined {
  const envVal = config.exeTokenEnv ? process.env[config.exeTokenEnv]?.trim() : undefined;
  if (envVal && envVal.length > 0) return envVal;
  if (root && city) {
    const cityVal = cityKeys(root, city).read("exe")?.trim();
    if (cityVal && cityVal.length > 0) return cityVal;
  }
  if (root) {
    const tokenFile = join(root, "exe-agent.token");
    if (existsSync(tokenFile)) {
      try {
        const diskVal = readFileSync(tokenFile, "utf8").trim();
        if (diskVal.length > 0) return diskVal;
      } catch {
        return undefined;
      }
    }
  }
  return undefined;
}

function parseInputAttachments(raw: unknown): readonly StartAttachmentInput[] | undefined {
  const arr = asArray(raw);
  if (!arr || arr.length === 0) return undefined;
  const out: StartAttachmentInput[] = [];
  for (const item of arr) {
    const obj = asObject(item);
    if (!obj || typeof obj.name !== "string" || typeof obj.mime !== "string") continue;
    out.push({
      name: obj.name,
      mime: obj.mime,
      ...(typeof obj.text === "string" ? { text: obj.text } : {}),
      ...(typeof obj.base64 === "string" ? { base64: obj.base64 } : {}),
      ...(typeof obj.cid === "string" ? { cid: obj.cid } : {}),
    });
  }
  return out.length > 0 ? out : undefined;
}

export interface AgentProviderOptions {
  readonly config: LiveFields<Config>;
  readonly city: string;
  readonly store: AgentStore;
  readonly storage?: Storage;
  readonly checkpoints?: CheckpointStore;
  readonly closeSandboxOnDone?: boolean;
  readonly tools: ToolRegistry;
  readonly keys: KeyState;
  readonly completer: AgentCompleter;
  readonly hub?: CityServiceHub;
  readonly meter: Meter;
  readonly getSandbox: () => SandboxBackend | undefined;
  readonly gate?: AgentGate;
  readonly getPublicGateUrl?: () => string | undefined;
  readonly getCitySite?: () => string | undefined;
  readonly citySigner?: CityRecordSigner;
  readonly keepBlob?: (bytes: Uint8Array, mime: string) => Promise<KeptBlobRef> | KeptBlobRef;
  readonly drawIllustration?: (req: IllustrationRequest) => Promise<IllustrationPicture>;
  readonly attachments?: HostAttachmentStore;
  readonly transcribeAudio?: TranscribeAudioFn;
  readonly readWebPage?: ReadWebPageFn;
  readonly searchWeb?: SearchWebFn;
  readonly taint?: SessionTaintTracker;
  readonly onJobClosed?: (jobId: string) => void;
  readonly is: (asker: string | undefined, who: Who) => boolean;
  readonly storeKey?: KeyStore;
  readonly probe?: () => Promise<void>;
  readonly noted?: (by: string, on: boolean) => void;
  readonly now?: () => number;
}

function formatRoutineForRpc(r: AgentRoutineRow) {
  return {
    id: r.id,
    bot: r.bot,
    owner: r.owner,
    role: r.role,
    name: r.name,
    prompt: r.prompt,
    enabled: r.enabled,
    triggerKind: r.triggerKind,
    ...(r.schedule !== undefined ? { schedule: r.schedule } : {}),
    ...(r.timezone !== undefined ? { timezone: r.timezone } : {}),
    ...(r.eventType !== undefined ? { eventType: r.eventType } : {}),
    ...(r.plugins !== undefined ? { plugins: [...r.plugins] } : {}),
    ...(r.lastRunAt !== undefined ? { lastRunAt: r.lastRunAt } : {}),
    ...(r.lastStatus !== undefined ? { lastStatus: r.lastStatus } : {}),
    ...(r.lastJob !== undefined ? { lastJob: r.lastJob } : {}),
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  };
}

export function agentProvider(opts: AgentProviderOptions): {
  readonly provider: Provider;
  readonly runner: AgentRunner;
  readonly gate: AgentGate;
  readonly routines: RoutineScheduler;
} {
  const taint = opts.taint ?? opts.tools.taint;
  const readNow = opts.now ?? Date.now;
  const isCoordinator = (did: string): boolean => opts.is(did, "coordinator");
  let runnerRef: AgentRunner | undefined;

  const gate =
    opts.gate ??
    new AgentGate({
      city: opts.city,
      store: opts.store,
      tools: opts.tools,
      meter: opts.meter,
      taint,
      callModel: (jobId, req) => {
        if (!runnerRef) throw new Error("agent runner is not initialized");
        return runnerRef.callModelForJob(jobId, req);
      },
      setLiveDraft: (jobId, text) => runnerRef?.setLiveDraft(jobId, text),
      clearLiveDraft: (jobId) => runnerRef?.clearLiveDraft(jobId),
      is: opts.is,
      ...(opts.hub ? { hub: opts.hub } : {}),
      ...(opts.readWebPage ? { readWebPage: opts.readWebPage } : {}),
      ...(opts.searchWeb ? { searchWeb: opts.searchWeb } : {}),
      ...(opts.keepBlob ? { keepBlob: opts.keepBlob } : {}),
      ...(opts.drawIllustration ? { drawIllustration: opts.drawIllustration } : {}),
      ...(opts.attachments ? { attachments: opts.attachments } : {}),
      ...(opts.transcribeAudio ? { transcribeAudio: opts.transcribeAudio } : {}),
      ...(opts.now ? { now: opts.now } : {}),
    });

  const runner = new AgentRunner({
    city: opts.city,
    store: opts.store,
    ...(opts.storage ? { storage: opts.storage } : {}),
    ...(opts.checkpoints ? { checkpoints: opts.checkpoints } : {}),
    ...(opts.closeSandboxOnDone !== undefined ? { closeSandboxOnDone: opts.closeSandboxOnDone } : {}),
    tools: opts.tools,
    limits: {
      enabled: opts.config.enabled,
      defaultSlot: opts.config.defaultSlot,
      running: opts.config.running,
      maxPerPerson: opts.config.maxPerPerson,
      maxSteps: opts.config.maxSteps,
      maxTokensPerJob: opts.config.maxTokensPerJob,
      defaultStepTokens: opts.config.defaultStepTokens,
      maxMessages: opts.config.maxMessages,
      maxChars: opts.config.maxChars,
      wallTimeMs: opts.config.wallTimeMs,
      sandboxEnabled: opts.config.sandboxEnabled,
      sandboxTimeoutMs: opts.config.sandboxTimeoutMs,
      useInVmPi: opts.config.useInVmPi,
    },
    keys: opts.keys,
    completer: opts.completer,
    ...(opts.hub ? { hub: opts.hub } : {}),
    meter: opts.meter,
    getSandbox: opts.getSandbox,
    gate,
    ...(opts.getPublicGateUrl ? { getPublicGateUrl: opts.getPublicGateUrl } : {}),
    ...(opts.getCitySite ? { getCitySite: opts.getCitySite } : {}),
    isCoordinator: (asker) => opts.is(asker, "coordinator"),
    is: opts.is,
    ...(opts.keepBlob ? { keepBlob: opts.keepBlob } : {}),
    ...(opts.drawIllustration ? { drawIllustration: opts.drawIllustration } : {}),
    ...(opts.attachments ? { attachments: opts.attachments } : {}),
    ...(opts.transcribeAudio ? { transcribeAudio: opts.transcribeAudio } : {}),
    ...(opts.readWebPage ? { readWebPage: opts.readWebPage } : {}),
    ...(opts.searchWeb ? { searchWeb: opts.searchWeb } : {}),
    taint,
    ...(opts.onJobClosed ? { onJobClosed: opts.onJobClosed } : {}),
    ...(opts.now ? { now: opts.now } : {}),
  });
  runnerRef = runner;

  const routines = new RoutineScheduler({
    city: opts.city,
    store: opts.store,
    ...(opts.storage ? { storage: opts.storage } : {}),
    runner,
    isCoordinator,
    now: readNow,
  });
  routines.startTimer();
  runner.onDispose(() => routines.dispose());

  const requireAsker = (asker: string | undefined): string => {
    if (!asker) throw new SvcFailure("deny", "agent calls require an authenticated caller");
    return asker;
  };

  const baseKeyCalls = keyCalls({
    service: name,
    keys: opts.keys,
    store: opts.storeKey,
    provider: opts.completer.provider,
    model: () => opts.completer.model,
    is: opts.is,
    ...(opts.probe ? { probe: opts.probe } : {}),
    ...(opts.noted ? { noted: opts.noted } : {}),
  });

  const svc = provider(
    description,
    {
      ...baseKeyCalls,
      async state(input, ctx) {
        const direct = await baseKeyCalls.state(input, ctx);
        if (direct.key !== "missing" || !opts.hub) return direct;
        const activeTarget = opts.hub.aiChain("assistant")[0] ?? opts.hub.aiChain("main")[0];
        const fallbackTarget = opts.hub.routes().ai.assistant ?? opts.hub.routes().ai.main;
        const target = activeTarget ?? (opts.hub.hasConfiguredKey(fallbackTarget.provider) ? fallbackTarget : undefined);
        if (!target) return direct;
        if (input.check === true) await opts.hub.probe(target.provider);
        const snap = opts.hub.providerSnapshot(target.provider);
        return {
          key: snap.status,
          at: snap.at,
          from: snap.from,
          probed: 0,
          ...(snap.balance !== undefined ? { balance: snap.balance } : {}),
          ...(snap.currency !== undefined ? { currency: snap.currency } : {}),
          provider: snap.label,
          model: target.model,
        };
      },
      async start(input, ctx) {
        const asker = requireAsker(ctx.asker);
        const attachments = parseInputAttachments(input.attachments);
        return runner.start(asker, {
          ...(input.id !== undefined ? { id: input.id } : {}),
          ...(input.bot !== undefined ? { bot: input.bot } : {}),
          ...(input.soul !== undefined ? { soul: input.soul } : {}),
          ...(input.continueBot !== undefined ? { continueBot: input.continueBot } : {}),
          ...(input.owner !== undefined ? { owner: input.owner } : {}),
          ...(ctx.holder !== undefined ? { holder: ctx.holder } : {}),
          ...(ctx.cap !== undefined ? { cap: ctx.cap } : {}),
          ...(input.role !== undefined ? { role: input.role } : {}),
          ...(input.profile !== undefined ? { profile: input.profile } : {}),
          ...(input.uses !== undefined ? { uses: input.uses } : {}),
          ask: input.ask,
          ...(input.plugins !== undefined ? { plugins: input.plugins } : {}),
          ...(input.pluginSchemas !== undefined ? { pluginSchemas: input.pluginSchemas } : {}),
          ...(input.tainted !== undefined ? { tainted: input.tainted } : {}),
          ...(attachments ? { attachments } : {}),
          ...(input.fromJob !== undefined ? { fromJob: input.fromJob } : {}),
          ...(input.fromCheckpoint !== undefined ? { fromCheckpoint: Number(input.fromCheckpoint) } : {}),
          ...(input.slot !== undefined ? { slot: input.slot } : {}),
          ...(input.think !== undefined ? { think: input.think } : {}),
          ...(input.sandbox !== undefined ? { sandbox: input.sandbox } : {}),
          ...(input.maxSteps !== undefined ? { maxSteps: Number(input.maxSteps) } : {}),
        });
      },
      async get(input, ctx) {
        const asker = requireAsker(ctx.asker);
        const { job, events } = runner.get(asker, input.job, input.after === undefined ? 0 : Number(input.after));
        const draftText = runner.getLiveDraft(job.id);
        const pollMs = job.state === "running" ? 150 : job.state === "queued" ? 400 : 0;
        const isTainted = runner.getSessionTaint(job.id).kind === "readers" || job.taint.kind === "readers";
        const botHead = job.bot !== undefined ? opts.store.getBotHead(opts.city, job.owner, job.bot) : undefined;
        return {
          job: job.id,
          ...(job.bot !== undefined ? { bot: job.bot } : {}),
          owner: job.owner,
          ...(job.holder !== undefined ? { holder: job.holder } : {}),
          ...(job.cap !== undefined ? { cap: job.cap } : {}),
          role: job.role,
          ...(job.profile !== undefined ? { profile: job.profile } : {}),
          state: job.state,
          steps: job.stepsUsed,
          tokens: job.tokensUsed,
          ...(job.model !== undefined ? { model: job.model } : {}),
          ...(job.text !== undefined ? { text: job.text } : {}),
          ...(draftText !== undefined ? { draftText } : {}),
          pollMs,
          tainted: isTainted,
          ...(job.stopReason !== undefined ? { stopReason: job.stopReason } : {}),
          ...(job.bot !== undefined ? { unread: botHead?.unread ?? 0 } : {}),
          ...(job.error !== undefined ? { error: job.error } : {}),
          ...(job.pending
            ? {
                pending: {
                  callId: job.pending.callId,
                  tool: job.pending.tool,
                  input: job.pending.input,
                },
              }
            : {}),
          ...(job.question
            ? {
                question: {
                  callId: job.question.callId,
                  prompt: job.question.prompt,
                  options: [...job.question.options],
                },
              }
            : {}),
          ...(job.plan.length > 0
            ? {
                plan: job.plan.map((s) => ({
                  title: s.title,
                  status: s.status,
                })),
              }
            : {}),
          ...(job.checkpoints.length > 0
            ? {
                checkpoints: job.checkpoints.map((c) => ({
                  seq: c.seq,
                  label: c.label,
                  createdAt: c.createdAt,
                  bytes: c.bytes,
                })),
              }
            : {}),
          ...(job.deliverables.length > 0
            ? {
                deliverables: job.deliverables.map((d) => ({
                  id: d.id,
                  kind: d.kind,
                  title: d.title,
                  summary: d.summary,
                  body: d.body,
                  createdAt: d.createdAt,
                  ...(d.blobs && d.blobs.length > 0
                    ? {
                        blobs: d.blobs.map((b) => ({
                          path: b.path,
                          cid: b.cid,
                          mime: b.mime,
                          size: b.size,
                          ...(b.alt !== undefined ? { alt: b.alt } : {}),
                        })),
                      }
                    : {}),
                })),
              }
            : {}),
          events: events.map((ev) => ({
            seq: ev.seq,
            kind: ev.kind,
            at: ev.at,
            data: ev.data,
          })),
        };
      },
      async approve(input, ctx) {
        const asker = requireAsker(ctx.asker);
        return runner.approve(asker, {
          job: input.job,
          callId: input.callId,
          allow: input.allow,
          ...(input.input !== undefined ? { input: input.input } : {}),
        });
      },
      async say(input, ctx) {
        const asker = requireAsker(ctx.asker);
        const attachments = parseInputAttachments(input.attachments);
        return runner.say(asker, input.job, input.text, {
          ...(attachments ? { attachments } : {}),
          ...(input.soul !== undefined ? { soul: input.soul } : {}),
          ...(input.pluginSchemas !== undefined ? { pluginSchemas: input.pluginSchemas } : {}),
        });
      },
      async stop(input, ctx) {
        const asker = requireAsker(ctx.asker);
        const res = runner.stop(asker, input.job);
        await opts.getSandbox()?.closeSession?.(input.job);
        return res;
      },
      async list(input, ctx) {
        const asker = requireAsker(ctx.asker);
        const jobs = runner.list(asker, input.limit === undefined ? 20 : Number(input.limit), input.owner, input.bot);
        return {
          jobs: jobs.map((j) => ({
            job: j.id,
            ...(j.bot !== undefined ? { bot: j.bot } : {}),
            owner: j.owner,
            ...(j.holder !== undefined ? { holder: j.holder } : {}),
            ...(j.cap !== undefined ? { cap: j.cap } : {}),
            role: j.role,
            ...(j.profile !== undefined ? { profile: j.profile } : {}),
            state: j.state,
            ask: j.ask,
            steps: j.stepsUsed,
            tokens: j.tokensUsed,
            ...(j.model !== undefined ? { model: j.model } : {}),
            deliverableCount: j.deliverables.length,
            checkpointCount: j.checkpoints.length,
            createdAt: j.createdAt,
            updatedAt: j.updatedAt,
          })),
        };
      },
      async checkpoints(input, ctx) {
        const asker = requireAsker(ctx.asker);
        const res = runner.checkpointsList(asker, input.job);
        return {
          job: res.job,
          checkpoints: res.checkpoints.map((c) => ({
            seq: c.seq,
            label: c.label,
            createdAt: c.createdAt,
            bytes: c.bytes,
          })),
        };
      },
      async restore(input, ctx) {
        const asker = requireAsker(ctx.asker);
        return runner.restore(asker, {
          job: input.job,
          seq: Number(input.seq),
          ...(input.ask !== undefined ? { ask: input.ask } : {}),
        });
      },
      async "bot-home"(input, ctx) {
        const asker = requireAsker(ctx.asker);
        const bot = input.bot.trim();
        if (!bot) throw new SvcFailure("bad", "give a non-empty bot identifier");
        const owner = resolveJobOwner(opts.city, asker, input.owner, isCoordinator);
        let head = opts.store.getBotHead(opts.city, owner, bot);
        if (input.markRead === true && head && head.unread > 0) {
          head = opts.store.upsertBotHead({
            city: opts.city,
            owner,
            bot,
            markRead: true,
            updatedAt: readNow(),
          });
        }
        const homeJob = head?.homeJobId
          ? opts.store.getOwnedJob(opts.city, owner, head.homeJobId)
          : opts.store.listJobsForOwner(opts.city, owner, 1, bot)[0];
        const memoryCount = opts.store.countMemories(opts.city, owner, bot);
        const routineCount = opts.store.countRoutines(opts.city, owner, bot);
        const updatedAt = head?.updatedAt ?? homeJob?.updatedAt;
        return {
          bot,
          owner,
          ...(homeJob ? { job: homeJob.id, state: homeJob.state } : {}),
          unread: head?.unread ?? 0,
          memoryCount,
          routineCount,
          ...(head?.latestCkptSeq !== undefined ? { workspaceSeq: head.latestCkptSeq } : {}),
          ...(head?.latestCkptBytes !== undefined ? { workspaceBytes: head.latestCkptBytes } : {}),
          ...(updatedAt !== undefined ? { updatedAt } : {}),
        };
      },
      async "bots-status"(input, ctx) {
        const asker = requireAsker(ctx.asker);
        const owner = resolveJobOwner(opts.city, asker, input.owner, isCoordinator);
        const botIds = opts.store.listKnownBotsForOwner(opts.city, owner);
        const bots = botIds.map((bot) => {
          const head = opts.store.getBotHead(opts.city, owner, bot);
          const homeJob = head?.homeJobId
            ? opts.store.getOwnedJob(opts.city, owner, head.homeJobId)
            : opts.store.listJobsForOwner(opts.city, owner, 1, bot)[0];
          const memoryCount = opts.store.countMemories(opts.city, owner, bot);
          const routineCount = opts.store.countRoutines(opts.city, owner, bot);
          const lastSummary = head?.lastSummary ?? (homeJob?.text?.trim() ? homeJob.text.trim().slice(0, 280) : undefined);
          const updatedAt = Math.max(head?.updatedAt ?? 0, homeJob?.updatedAt ?? 0);
          return {
            bot,
            owner,
            ...(homeJob ? { job: homeJob.id, state: homeJob.state } : {}),
            unread: head?.unread ?? 0,
            memoryCount,
            routineCount,
            ...(lastSummary ? { lastSummary } : {}),
            updatedAt,
          };
        });
        return { bots };
      },
      async "memory-list"(input, ctx) {
        const asker = requireAsker(ctx.asker);
        const bot = input.bot.trim();
        if (!bot) throw new SvcFailure("bad", "give a non-empty bot identifier");
        const owner = resolveJobOwner(opts.city, asker, input.owner, isCoordinator);
        const items = opts.store.listMemories(opts.city, owner, bot);
        return {
          memories: items.map((m) => ({
            id: m.id,
            bot: m.bot,
            topic: m.topic,
            text: m.text,
            tainted: m.tainted,
            updatedAt: m.updatedAt,
          })),
        };
      },
      async "memory-save"(input, ctx) {
        const asker = requireAsker(ctx.asker);
        const owner = resolveJobOwner(opts.city, asker, input.owner, isCoordinator);
        const saved = opts.store.saveMemory({
          city: opts.city,
          owner,
          bot: input.bot,
          ...(input.id !== undefined ? { id: input.id } : {}),
          ...(input.topic !== undefined ? { topic: input.topic } : {}),
          text: input.text,
          now: readNow(),
        });
        return {
          memory: {
            id: saved.id,
            bot: saved.bot,
            topic: saved.topic,
            text: saved.text,
            tainted: saved.tainted,
            updatedAt: saved.updatedAt,
          },
        };
      },
      async "memory-delete"(input, ctx) {
        const asker = requireAsker(ctx.asker);
        const owner = resolveJobOwner(opts.city, asker, input.owner, isCoordinator);
        const deleted = opts.store.deleteMemory(opts.city, owner, input.bot, input.id);
        return { deleted };
      },
      async "routine-list"(input, ctx) {
        const asker = requireAsker(ctx.asker);
        const owner = resolveJobOwner(opts.city, asker, input.owner, isCoordinator);
        return {
          routines: routines.list(owner, input.bot).map(formatRoutineForRpc),
        };
      },
      async "routine-save"(input, ctx) {
        const asker = requireAsker(ctx.asker);
        const saved = routines.save(asker, {
          ...(input.id !== undefined ? { id: input.id } : {}),
          bot: input.bot,
          ...(input.owner !== undefined ? { owner: input.owner } : {}),
          ...(input.role !== undefined ? { role: input.role } : {}),
          name: input.name,
          prompt: input.prompt,
          ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
          ...(input.schedule !== undefined ? { schedule: input.schedule } : {}),
          ...(input.timezone !== undefined ? { timezone: input.timezone } : {}),
          ...(input.eventType !== undefined ? { eventType: input.eventType } : {}),
          ...(input.plugins !== undefined ? { plugins: input.plugins } : {}),
        });
        return {
          routine: formatRoutineForRpc(saved),
        };
      },
      async "routine-delete"(input, ctx) {
        const asker = requireAsker(ctx.asker);
        const deleted = routines.delete(asker, input.id, input.owner);
        return { deleted };
      },
      async "routine-run"(input, ctx) {
        const asker = requireAsker(ctx.asker);
        return routines.runNow(asker, input.id, input.owner);
      },
      async handoff(input, ctx) {
        const asker = requireAsker(ctx.asker);
        return runner.handoff(asker, {
          ...(input.fromJob !== undefined ? { fromJob: input.fromJob } : {}),
          fromBot: input.fromBot,
          toBot: input.toBot,
          ...(input.owner !== undefined ? { owner: input.owner } : {}),
          ...(input.toRole !== undefined ? { toRole: input.toRole } : {}),
          summary: input.summary,
          ask: input.ask,
          ...(input.includeWorkspace !== undefined ? { includeWorkspace: input.includeWorkspace } : {}),
        });
      },
      async "pass-grant"(input, ctx) {
        const asker = requireAsker(ctx.asker);
        if (!isCoordinator(asker)) throw new SvcFailure("deny", "only coordinators issue city agent passes");
        if (!opts.citySigner) throw new SvcFailure("busy", "city signer is not configured on this host");
        const bot = normalizeCityPassBotId(input.bot);
        const rawCan = (asArray(input.can) ?? []).filter((item): item is string => typeof item === "string");
        const can = validateCityPassCan(rawCan);
        const now = Math.trunc(readNow());
        let end: number | undefined;
        if (input.end !== undefined) {
          const parsedEnd = Math.trunc(Number(input.end));
          if (!Number.isSafeInteger(parsedEnd) || parsedEnd <= now) {
            throw new SvcFailure("bad", "end must be a future epoch millisecond timestamp");
          }
          end = parsedEnd;
        } else if (input.ttlSeconds !== undefined) {
          const ttl = Math.trunc(Number(input.ttlSeconds));
          if (!Number.isSafeInteger(ttl) || ttl < 1) {
            throw new SvcFailure("bad", "ttlSeconds must be a positive integer");
          }
          end = now + ttl * 1000;
        }
        const key = cityPassRecordKey(bot, input.key);
        const { who, secretHex } = generateCityAgentKey();
        const body: ValueMap = {
          who,
          can,
          ...(end !== undefined ? { end } : {}),
        };
        const written = await opts.citySigner.putRecord(CAP_GRANT_TYPE, key, body);
        if ((written.stat !== "ok" && written.stat !== "have") || !written.cid) {
          throw new SvcFailure("busy", `could not sign city cap/grant record (${written.stat})`);
        }
        const saved = opts.store.upsertCityPass({
          city: opts.city,
          bot,
          key,
          who,
          secretHex,
          cap: written.cid.toString(),
          can,
          ...(end !== undefined ? { end } : {}),
          now,
        });
        const live = opts.storage ? verifyLiveCityPass(opts.storage, opts.city, saved, now).active : true;
        return {
          pass: {
            bot: saved.bot,
            key: saved.key,
            who: saved.who,
            cap: saved.cap,
            can: [...saved.can],
            ...(saved.end !== undefined ? { end: saved.end } : {}),
            active: live,
            createdAt: saved.createdAt,
            updatedAt: saved.updatedAt,
          },
        };
      },
      async "pass-list"(input, ctx) {
        const asker = requireAsker(ctx.asker);
        if (!isCoordinator(asker)) throw new SvcFailure("deny", "only coordinators list city agent passes");
        const now = Math.trunc(readNow());
        const rows = opts.store.listCityPasses(opts.city, input.bot);
        return {
          passes: rows.map((row) => ({
            bot: row.bot,
            key: row.key,
            who: row.who,
            cap: row.cap,
            can: [...row.can],
            ...(row.end !== undefined ? { end: row.end } : {}),
            active: opts.storage ? verifyLiveCityPass(opts.storage, opts.city, row, now).active : row.end === undefined || row.end > now,
            createdAt: row.createdAt,
            updatedAt: row.updatedAt,
          })),
        };
      },
      async "pass-revoke"(input, ctx) {
        const asker = requireAsker(ctx.asker);
        if (!isCoordinator(asker)) throw new SvcFailure("deny", "only coordinators revoke city agent passes");
        if (!opts.citySigner) throw new SvcFailure("busy", "city signer is not configured on this host");
        const bot = normalizeCityPassBotId(input.bot);
        const existing = opts.store.getCityPass(opts.city, bot);
        if (!existing) return { revoked: false };
        const removed = await opts.citySigner.remove(CAP_GRANT_TYPE, existing.key);
        if (removed.stat !== "ok" && removed.stat !== "have") {
          throw new SvcFailure("busy", `could not revoke city cap/grant record (${removed.stat})`);
        }
        opts.store.deleteCityPass(opts.city, bot);
        return {
          revoked: true,
          ...(removed.cid ? { cid: removed.cid.toString() } : {}),
        };
      },
      async "publish-notice"(input, ctx) {
        const asker = requireAsker(ctx.asker);
        const viaCityPass = asker === opts.city && ctx.holder !== undefined && ctx.cap !== undefined;
        if (!viaCityPass && !isCoordinator(asker)) {
          throw new SvcFailure("deny", "publish-notice requires a city cap/grant pass or coordinator role");
        }
        if (!opts.citySigner) throw new SvcFailure("busy", "city signer is not configured on this host");
        const built = buildNoticePublishRecord(
          {
            text: input.text,
            ...(input.title !== undefined ? { title: input.title } : {}),
            ...(input.pinned === true ? { pinned: true } : {}),
            ...(input.key !== undefined ? { key: input.key } : {}),
            ...(input.bot !== undefined ? { bot: input.bot } : {}),
            ...(input.job !== undefined ? { job: input.job } : {}),
          },
          { agent: ctx.holder ?? asker, ...(ctx.cap !== undefined ? { cap: ctx.cap } : {}) },
        );
        const written = await opts.citySigner.putRecord("notice/post", built.key, built.body);
        if ((written.stat !== "ok" && written.stat !== "have") || !written.cid) {
          throw new SvcFailure("busy", `could not sign city notice (${written.stat})`);
        }
        return { key: built.key, cid: written.cid.toString(), type: "notice/post" };
      },
      async "publish-archive"(input, ctx) {
        const asker = requireAsker(ctx.asker);
        const viaCityPass = asker === opts.city && ctx.holder !== undefined && ctx.cap !== undefined;
        if (!viaCityPass && !isCoordinator(asker)) {
          throw new SvcFailure("deny", "publish-archive requires a city cap/grant pass or coordinator role");
        }
        if (!opts.citySigner) throw new SvcFailure("busy", "city signer is not configured on this host");
        const rawTags = asArray(input.tags)?.filter((item): item is string => typeof item === "string");
        const built = buildArchivePublishRecord(
          {
            title: input.title,
            ...(input.kind !== undefined ? { kind: input.kind } : {}),
            ...(input.text !== undefined ? { text: input.text } : {}),
            ...(input.url !== undefined ? { url: input.url } : {}),
            ...(input.about !== undefined ? { about: input.about } : {}),
            ...(input.desc !== undefined ? { desc: input.desc } : {}),
            ...(rawTags ? { tags: rawTags } : {}),
            ...(input.key !== undefined ? { key: input.key } : {}),
            ...(input.bot !== undefined ? { bot: input.bot } : {}),
            ...(input.job !== undefined ? { job: input.job } : {}),
          },
          { agent: ctx.holder ?? asker, ...(ctx.cap !== undefined ? { cap: ctx.cap } : {}) },
        );
        const written = await opts.citySigner.putRecord("arc/item", built.key, built.body);
        if ((written.stat !== "ok" && written.stat !== "have") || !written.cid) {
          throw new SvcFailure("busy", `could not sign city archive item (${written.stat})`);
        }
        return { key: built.key, cid: written.cid.toString(), type: "arc/item" };
      },
    },
    (asker) =>
      asker === opts.city || (runner.hasModelBackend() ? opts.is(asker, readLive(opts.config.who)) : opts.is(asker, "coordinator")),
    {
      ...keyWards(opts.is),
      "pass-grant": ward(opts.is, ["coordinator"], "only coordinators issue city agent passes"),
      "pass-list": ward(opts.is, ["coordinator"], "only coordinators list city agent passes"),
      "pass-revoke": ward(opts.is, ["coordinator"], "only coordinators revoke city agent passes"),
    },
  );

  return { provider: svc, runner, gate, routines };
}

export function summarizeCityServices(services: Services | undefined, city: string, asker: string): readonly ServiceSummary[] {
  if (!services) return [];
  const out: ServiceSummary[] = [];
  for (const p of services.of(city)) {
    if (p.description.name === name) continue;
    if (p.allows && !p.allows(asker)) continue;
    const calls: ServiceCallSummary[] = [];
    for (const [callName, callDesc] of Object.entries(p.description.calls)) {
      const ward = p.wards?.[callName];
      if (ward && !ward.allows(asker)) continue;
      const errsObj = asObject(callDesc.errs);
      const errs: Record<string, string> = {};
      if (errsObj) {
        for (const [ew, et] of Object.entries(errsObj)) {
          if (typeof et === "string") errs[ew] = et;
        }
      }
      calls.push({
        name: callName,
        ...(typeof callDesc.doc === "string" ? { doc: callDesc.doc } : {}),
        ...(callDesc.args !== undefined ? { args: callDesc.args } : {}),
        ...(callDesc.ret !== undefined ? { ret: callDesc.ret } : {}),
        ...(Object.keys(errs).length > 0 ? { errs } : {}),
      });
    }
    calls.sort((a, b) => a.name.localeCompare(b.name));
    out.push({
      name: p.description.name,
      ...(typeof p.description.doc === "string" ? { doc: p.description.doc } : {}),
      calls,
    });
  }
  out.sort((a, b) => a.name.localeCompare(b.name));
  return out;
}

export class AgentHostService extends Service {
  private readonly tools: ToolRegistry;
  private sandbox: SandboxBackend | undefined;
  private readonly fallbackSandbox: SandboxBackend | undefined;

  constructor(ctx: Context, tools: ToolRegistry, defaultSandbox: SandboxBackend | undefined) {
    super(ctx, "agent");
    this.tools = tools;
    this.fallbackSandbox = defaultSandbox;
    this.sandbox = defaultSandbox;
  }

  registerTool(tool: AgentTool): () => void {
    const dispose = this.tools.register(tool);
    this.ctx.effect(() => dispose, `agent.tool(${tool.name})`);
    return dispose;
  }

  setSandbox(backend: SandboxBackend): () => void {
    const prev = this.sandbox;
    this.sandbox = backend;
    const restore = (): void => {
      if (this.sandbox === backend) this.sandbox = prev ?? this.fallbackSandbox;
      if (backend !== this.fallbackSandbox) {
        void backend.dispose?.().catch(() => undefined);
      }
    };
    this.ctx.effect(() => restore, `agent.sandbox(${backend.name})`);
    return restore;
  }

  getSandbox(): SandboxBackend | undefined {
    return this.sandbox;
  }

  getSessionTaint(jobId: string): ReaderScope {
    return this.tools.taint.current(jobId);
  }

  listServices(city: string, asker: string): readonly ServiceSummary[] {
    return summarizeCityServices(this.ctx.get("svc")?.services, city, asker);
  }
}

function readIronProxyConfig(config: LiveFields<Config>): IronProxyConfig | undefined {
  const proxyUrl = config.ironProxyUrl.trim();
  const caFile = config.ironProxyCaFile.trim();
  const rawTokens = config.ironProxyTokensEnv ? process.env[config.ironProxyTokensEnv] : undefined;
  const proxyTokens = parseProxyTokens(rawTokens);
  if (!proxyUrl && !caFile && Object.keys(proxyTokens).length === 0) return undefined;
  return {
    ...(proxyUrl ? { proxyUrl } : {}),
    ...(caFile ? { caFile } : {}),
    ...(Object.keys(proxyTokens).length > 0 ? { proxyTokens } : {}),
  };
}

function parseIntegrationList(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

function createHostSandbox(
  config: LiveFields<Config>,
  root: string,
  city: string,
  egressLive: Live<ExeEgressPolicy>,
  onCleanupError?: (vmName: string, err: unknown) => void,
): SandboxBackend {
  return exeDevSandbox({
    baseUrl: config.exeBase,
    token: () => resolveExeSandboxToken(config, root, city),
    image: config.exeImage,
    baseVm: config.exeBaseVm,
    egress: egressLive,
    sessionIdleTtlMs: config.sandboxIdleTtlMs,
    ...(onCleanupError ? { onCleanupError } : {}),
    standalone: () => {
      const envVal = process.env.EXE_STANDALONE?.trim().toLowerCase();
      if (envVal === "0" || envVal === "false") return false;
      if (envVal === "1" || envVal === "true") return true;
      return readLive(config.exeStandalone);
    },
    integrations: () => {
      const configured = parseIntegrationList(readLive(config.exeIntegrations));
      if (configured.length > 0) return configured;
      return parseIntegrationList(process.env.EXE_INTEGRATIONS);
    },
    ironProxy: () => readIronProxyConfig(config),
  });
}

function createCityIllustrator(hub: CityServiceHub, timeoutMs: Live<number>): (req: IllustrationRequest) => Promise<IllustrationPicture> {
  return async (req: IllustrationRequest): Promise<IllustrationPicture> => {
    const target = resolveArtChain(hub.routes(), (p) => hub.hasUsableKey(p))[0];
    const ms = readLive(timeoutMs);
    if (target?.provider === "openai") {
      const openaiKey = hub.keyOf("openai");
      if (openaiKey) {
        const res = await timedFetch(
          "OpenAI",
          fetch,
          "https://api.openai.com/v1/images/generations",
          {
            method: "POST",
            headers: { "content-type": "application/json", authorization: `Bearer ${openaiKey}` },
            body: JSON.stringify({
              model: target.model || "gpt-image-1",
              prompt: req.prompt,
              n: 1,
              response_format: "b64_json",
              user: req.user,
            }),
          },
          ms,
        );
        const first = asObject(asArray(asObject(await providerJson("OpenAI", res))?.data)?.[0]);
        const b64 = typeof first?.b64_json === "string" ? first.b64_json : "";
        if (!b64) throw new ProviderError("OpenAI", 502, "the answer has no picture");
        const bytes = new Uint8Array(Buffer.from(b64, "base64"));
        const mime = detectMediaMime(bytes);
        if (!mime.startsWith("image/")) throw new ProviderError("OpenAI", 502, "the answer is not a valid image");
        return { bytes, mime };
      }
    }

    const openrouterKey = hub.keyOf("openrouter") ?? process.env.OPENROUTER_API_KEY?.trim();
    if (openrouterKey) {
      const model = target?.provider === "openrouter" && target.model ? target.model : "google/gemini-2.5-flash-image";
      const res = await timedFetch(
        "OpenRouter",
        fetch,
        "https://openrouter.ai/api/v1/images",
        {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${openrouterKey}` },
          body: JSON.stringify({
            model,
            prompt: req.prompt,
            n: 1,
            aspect_ratio: req.aspect,
            resolution: "1K",
            response_format: "b64_json",
            user: req.user,
          }),
        },
        ms,
      );
      const first = asObject(asArray(asObject(await providerJson("OpenRouter", res))?.data)?.[0]);
      const b64 = typeof first?.b64_json === "string" ? first.b64_json : "";
      if (!b64) throw new ProviderError("OpenRouter", 502, "the answer has no picture");
      const bytes = new Uint8Array(Buffer.from(b64, "base64"));
      const mime = detectMediaMime(bytes);
      if (!mime.startsWith("image/")) throw new ProviderError("OpenRouter", 502, "the answer is not a valid image");
      return { bytes, mime };
    }

    throw new Error(
      "no image generation provider key (OpenRouter or OpenAI) is configured for this city; render an SVG or matplotlib figure in /workspace instead",
    );
  };
}

function writeLocalAgentBlob(root: string, bytes: Uint8Array, at: number): Cid {
  const cid = Cid.of(RAW, bytes);
  const target = join(root, "blobs", toHex(cid.digest.subarray(0, 1)), cid.toString());
  if (!existsSync(target)) {
    const tmpDir = join(root, "blobs", "tmp");
    mkdirSync(tmpDir, { recursive: true });
    const tmp = join(tmpDir, randomBytes(16).toString("hex"));
    writeFileSync(tmp, bytes, { flag: "wx" });
    mkdirSync(dirname(target), { recursive: true });
    chmodSync(tmp, 0o444);
    renameSync(tmp, target);
  }
  const markDir = join(root, "agent");
  mkdirSync(markDir, { recursive: true });
  writeFileSync(join(markDir, cid.toString()), String(at));
  return cid;
}

export function apply(ctx: Context, config: Config): void {
  const city = operatedCity(ctx, name);
  const storage: Storage = ctx.records.storage;
  const root = storage.root;
  const store = new AgentStore(agentDbPath(root));
  const checkpoints = new LocalDiskCheckpointStore(root);
  store.recoverRunning(city, storage.now());
  const log = ctx.logger(name);

  const {
    keys,
    store: keyStore,
    probe,
  } = watchKey(ctx, name, {
    keyEnv: config.keyEnv,
    probeMs: config.probeMs,
    prober: agentKeyProber(config.base),
    root,
    city,
  });
  const hub = new CityServiceHub({ root, city, timeoutMs: config.timeoutMs });
  hub.bindContext(ctx);
  const meter = ctx.quota.meter(agentMeter(config));
  const agentBlobs = ctx.records.madeBlobs
    ? ctx.records.madeBlobs("agent")
    : {
        put: (bytes: Uint8Array, at: number) => writeLocalAgentBlob(root, bytes, at),
        sweep: () => undefined,
      };

  ctx.effect(() => {
    const sweep = () => {
      try {
        agentBlobs.sweep(storage.now() - AGENT_BLOB_KEEP_MS);
      } catch (err) {
        log.warn("could not sweep unreferenced agent blobs: %s", err instanceof Error ? err.message : String(err));
      }
    };
    sweep();
    const timer = setInterval(sweep, AGENT_BLOB_SWEEP_MS);
    timer.unref?.();
    return () => clearInterval(timer);
  }, "agent blob sweep");

  const rawCfg = asObject(ctx.fiber.rawConfig);
  const computeAutoSandbox = (): boolean =>
    process.env.POL_AGENT_SANDBOX_ENABLED === "1" || Boolean(resolveExeSandboxToken(config, root, city));
  const sandboxEnabledLive = createVolatile<boolean>(
    rawCfg?.sandboxEnabled === undefined ? computeAutoSandbox() || readLive(config.sandboxEnabled) : readLive(config.sandboxEnabled),
  );
  const sandboxAutoApproveLive = createVolatile<boolean>(
    rawCfg?.sandboxAutoApprove === undefined && computeAutoSandbox() ? true : readLive(config.sandboxAutoApprove),
  );
  const sandboxEgressLive = createVolatile<ExeEgressPolicy>(
    rawCfg?.sandboxEgress === undefined && computeAutoSandbox() ? "all" : readLive(config.sandboxEgress),
  );
  const syncSandboxVolatiles = (): void => {
    const autoOn = computeAutoSandbox();
    updateVolatile(
      sandboxEnabledLive,
      createVolatile(rawCfg?.sandboxEnabled === undefined ? autoOn || readLive(config.sandboxEnabled) : readLive(config.sandboxEnabled)),
    );
    updateVolatile(
      sandboxAutoApproveLive,
      createVolatile(rawCfg?.sandboxAutoApprove === undefined && autoOn ? true : readLive(config.sandboxAutoApprove)),
    );
    updateVolatile(
      sandboxEgressLive,
      createVolatile<ExeEgressPolicy>(rawCfg?.sandboxEgress === undefined && autoOn ? "all" : readLive(config.sandboxEgress)),
    );
  };
  ctx.on("svc/config", (changedCity) => {
    if (changedCity === city) syncSandboxVolatiles();
  });
  ctx.on("loader/volatile-update", () => syncSandboxVolatiles());

  const defaultSandbox = createHostSandbox(config, root, city, sandboxEgressLive, (vmName, err) => {
    log.warn("sandbox cleanup failed for %s: %s", vmName, err instanceof Error ? err.message : String(err));
  });
  const scratchpad = new CodemodeScratchpad();
  const taint = new SessionTaintTracker();
  const attachments = new HostAttachmentStore(root);
  let hostSvc: AgentHostService | undefined;
  const getSandbox = (): SandboxBackend | undefined => hostSvc?.getSandbox() ?? defaultSandbox;
  const keepBlob = (bytes: Uint8Array): KeptBlobRef => {
    const cid = agentBlobs.put(bytes, storage.now());
    return { cid: cid.toString(), size: bytes.byteLength };
  };
  const drawIllustration = createCityIllustrator(hub, config.timeoutMs);

  const citySigner: CityRecordSigner = {
    putRecord: (type, key, body) => ctx.cities.putRecord(type, key, body),
    remove: (type, key) => ctx.cities.remove(type, key),
  };

  const tools = new ToolRegistry(
    createBuiltinTools({
      storage,
      store,
      hub,
      attachments,
      getSandbox,
      sandboxTimeoutMs: config.sandboxTimeoutMs,
      sandboxAutoApprove: sandboxAutoApproveLive,
      listServices: (asker) => (hostSvc ? hostSvc.listServices(city, asker) : summarizeCityServices(ctx.svc.services, city, asker)),
      keepBlob,
      drawIllustration,
      is: (asker, who) => isWho(ctx, city, asker, who),
      citySigner,
      now: storage.now,
      scratchpad,
      taint,
    }),
    taint,
    attachments,
  );

  hostSvc = new AgentHostService(ctx, tools, defaultSandbox);

  const {
    provider: svc,
    runner,
    gate,
  } = agentProvider({
    config: {
      ...config,
      sandboxEnabled: sandboxEnabledLive,
      sandboxAutoApprove: sandboxAutoApproveLive,
      sandboxEgress: sandboxEgressLive,
    },
    city,
    store,
    storage,
    checkpoints,
    tools,
    keys,
    hub,
    meter,
    completer: openAiCompleter(config.base, config.model, config.timeoutMs),
    getSandbox,
    getPublicGateUrl: () => {
      if (!resolveExeSandboxToken(config, root, city)) return undefined;
      const site = ctx.cities.site()?.trim();
      if (!site) return undefined;
      return `${site.replace(/\/+$/, "")}/.well-known/pol-agent-gate`;
    },
    getCitySite: () => ctx.cities.site()?.trim(),
    citySigner,
    keepBlob,
    drawIllustration,
    attachments,
    taint,
    onJobClosed: (jobId) => {
      scratchpad.deleteJob(jobId);
      taint.deleteSession(jobId);
    },
    is: (asker, who) => isWho(ctx, city, asker, who),
    storeKey: keyStore,
    probe: () => probe.now(),
    noted: (by, on) => void ctx.cities.put("pol/keys", name, { by, on }),
    now: storage.now,
  });

  ctx.inject(["http"], (httpCtx) => {
    httpCtx.http.mount(gate.route());
  });

  ctx.svc.provide(city, svc);
  ctx.effect(
    () => () => {
      runner.dispose();
      void defaultSandbox.dispose?.().catch(() => undefined);
      store.close();
    },
    "agent store and runner",
  );
}

export type { ValueMap };
export { description };
