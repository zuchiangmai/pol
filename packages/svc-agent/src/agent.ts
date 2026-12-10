import { field, fields, type Live, type LiveFields, readLive, type Volatile } from "@pol/boot/config";
import { description } from "@pol/contract/svc/agent";
import type { Services, Storage } from "@pol/host";
import type {} from "@pol/host/quota";
import {
  asArray,
  asObject,
  bearerProber,
  CityServiceHub,
  int,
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
  probeMsField,
  provider,
  providerJson,
  SvcFailure,
  timedFetch,
  type Who,
  watchKey,
  whoField,
} from "@pol/svc-kit";
import type { ValueMap } from "@pol/zu";
import { type Context, Service } from "cordis";
import { CodemodeScratchpad } from "./codemode.ts";
import { type AgentCompleter, AgentRunner } from "./loop.ts";
import { type ExeEgressPolicy, exeDevSandbox, type IronProxyConfig, parseProxyTokens, type SandboxBackend } from "./sandbox.ts";
import { AgentStore, agentDbPath } from "./store.ts";
import { type ReaderScope, SessionTaintTracker } from "./taint.ts";
import { type AgentTool, createBuiltinTools, type ServiceCallSummary, type ServiceSummary, ToolRegistry } from "./tools.ts";

declare module "cordis" {
  interface Context {
    agent: AgentHostService;
  }
}

export const name = "agent";
export const inject = ["svc", "cities", "records", "quota"];

const EGRESS_VALUES: readonly ExeEgressPolicy[] = ["integrations", "none", "all"];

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
  readonly exeStandalone: Volatile<boolean>;
  readonly exeIntegrations: Volatile<string>;
}

export const Config = fields<Config>({
  base: field.string("https://api.deepseek.com"),
  keyEnv: field.string("DEEPSEEK_API_KEY"),
  exeBase: field.string("https://exe.dev"),
  exeTokenEnv: field.string("EXE_TOKEN"),
  exeImage: field.string("exeuntu"),
  ironProxyUrl: field.string(""),
  ironProxyCaFile: field.string(""),
  ironProxyTokensEnv: field.string("POL_IRON_PROXY_TOKENS"),
  enabled: field.volatile(field.boolean(true)),
  who: field.volatile(whoField("resident")),
  model: field.volatile(field.string("deepseek-flash")),
  defaultSlot: field.volatile(field.string("main")),
  tokensPerDay: field.volatile(field.integer(0, 1_000_000_000, 500_000)),
  cityTokensPerDay: field.volatile(field.integer(0, 10_000_000_000, 3_000_000)),
  microsPerMillionTokens: field.volatile(field.integer(0, 1_000_000_000, 420_000)),
  running: field.volatile(field.integer(1, 256, 8)),
  maxPerPerson: field.volatile(field.integer(1, 16, 2)),
  maxSteps: field.volatile(field.integer(1, 50, 12)),
  maxTokensPerJob: field.volatile(field.integer(1_000, 1_000_000, 60_000)),
  defaultStepTokens: field.volatile(field.integer(256, 64_000, 4_000)),
  maxMessages: field.volatile(field.integer(4, 200, 48)),
  maxChars: field.volatile(field.integer(2_000, 10_000_000, 80_000)),
  wallTimeMs: field.volatile(field.integer(5_000, 3_600_000, 120_000)),
  timeoutMs: field.volatile(field.integer(1_000, 600_000, 60_000)),
  probeMs: field.volatile(probeMsField()),
  sandboxEnabled: field.volatile(field.boolean(false)),
  sandboxEgress: field.volatile(egressField("integrations")),
  sandboxTimeoutMs: field.volatile(field.integer(1_000, 300_000, 30_000)),
  sandboxIdleTtlMs: field.volatile(field.integer(5_000, 3_600_000, 600_000)),
  sandboxAutoApprove: field.volatile(field.boolean(false)),
  exeStandalone: field.volatile(field.boolean(true)),
  exeIntegrations: field.volatile(field.string("")),
});

export function openAiCompleter(base: string, model: Live<string>, timeoutMs: Live<number>, fetcher: typeof fetch = fetch): AgentCompleter {
  const providerName = "DeepSeek";
  const post = async (body: Record<string, unknown>, key: string): Promise<unknown> => {
    const res = await timedFetch(
      providerName,
      fetcher,
      `${base.replace(/\/+$/, "")}/chat/completions`,
      {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
        body: JSON.stringify(body),
      },
      readLive(timeoutMs),
    );
    return providerJson(providerName, res);
  };
  return {
    provider: providerName,
    get model() {
      return readLive(model);
    },
    async chat(req, key) {
      const currentModel = readLive(model);
      const body: Record<string, unknown> = {
        model: currentModel,
        messages: req.messages,
        max_tokens: req.maxTokens,
        user_id: req.user,
        ...(req.tools ? { tools: req.tools, tool_choice: "auto" } : {}),
      };
      let answer: unknown;
      try {
        answer = await post(req.think ? body : { ...body, thinking: { type: "disabled" } }, key);
      } catch (err) {
        if (req.think || !(err instanceof ProviderError) || err.status !== 400) throw err;
        answer = await post({ ...body, reasoning_effort: "low" }, key);
      }
      const choice = asObject(asArray(asObject(answer)?.choices)?.[0]);
      const message = asObject(choice?.message);
      if (!message) throw new ProviderError(providerName, 502, "the answer has no message");
      const rawCalls = asArray(message.tool_calls);
      const calls = rawCalls && rawCalls.length > 0 ? rawCalls : undefined;
      return {
        text: typeof message.content === "string" ? message.content : "",
        ...(calls ? { calls } : {}),
        model: typeof asObject(answer)?.model === "string" ? String(asObject(answer)?.model) : currentModel,
        tokens: int(asObject(asObject(answer)?.usage)?.total_tokens),
        cut: choice?.finish_reason === "length",
      };
    },
  };
}

export function agentKeyProber(base: string, fetcher: typeof fetch = fetch): Prober {
  return bearerProber("DeepSeek", `${base.replace(/\/+$/, "")}/user/balance`, fetcher, (answer) => {
    const o = asObject(answer);
    const info = asObject(asArray(o?.balance_infos)?.[0]);
    return {
      ...(o?.is_available === false ? { empty: true } : {}),
      ...(info && typeof info.total_balance === "string" ? { balance: info.total_balance } : {}),
      ...(info && typeof info.currency === "string" ? { currency: info.currency } : {}),
    };
  });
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

export interface AgentProviderOptions {
  readonly config: LiveFields<Config>;
  readonly city: string;
  readonly store: AgentStore;
  readonly tools: ToolRegistry;
  readonly keys: KeyState;
  readonly completer: AgentCompleter;
  readonly hub?: CityServiceHub;
  readonly meter: Meter;
  readonly getSandbox: () => SandboxBackend | undefined;
  readonly taint?: SessionTaintTracker;
  readonly onJobClosed?: (jobId: string) => void;
  readonly is: (asker: string | undefined, who: Who) => boolean;
  readonly storeKey?: KeyStore;
  readonly probe?: () => Promise<void>;
  readonly noted?: (by: string, on: boolean) => void;
  readonly now?: () => number;
}

export function agentProvider(opts: AgentProviderOptions): { readonly provider: Provider; readonly runner: AgentRunner } {
  const runner = new AgentRunner({
    city: opts.city,
    store: opts.store,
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
    },
    keys: opts.keys,
    completer: opts.completer,
    ...(opts.hub ? { hub: opts.hub } : {}),
    meter: opts.meter,
    getSandbox: opts.getSandbox,
    ...(opts.taint ? { taint: opts.taint } : {}),
    ...(opts.onJobClosed ? { onJobClosed: opts.onJobClosed } : {}),
    ...(opts.now ? { now: opts.now } : {}),
  });

  const requireAsker = (asker: string | undefined): string => {
    if (!asker) throw new SvcFailure("deny", "agent calls require an authenticated caller");
    return asker;
  };

  const svc = provider(
    description,
    {
      ...keyCalls({
        service: name,
        keys: opts.keys,
        store: opts.storeKey,
        provider: opts.completer.provider,
        model: () => opts.completer.model,
        is: opts.is,
        ...(opts.probe ? { probe: opts.probe } : {}),
        ...(opts.noted ? { noted: opts.noted } : {}),
      }),
      async start(input, ctx) {
        const asker = requireAsker(ctx.asker);
        return runner.start(asker, {
          ...(input.id !== undefined ? { id: input.id } : {}),
          ask: input.ask,
          ...(input.slot !== undefined ? { slot: input.slot } : {}),
          ...(input.think !== undefined ? { think: input.think } : {}),
          ...(input.sandbox !== undefined ? { sandbox: input.sandbox } : {}),
          ...(input.maxSteps !== undefined ? { maxSteps: Number(input.maxSteps) } : {}),
        });
      },
      async get(input, ctx) {
        const asker = requireAsker(ctx.asker);
        const { job, events } = runner.get(asker, input.job, input.after === undefined ? 0 : Number(input.after));
        return {
          job: job.id,
          state: job.state,
          steps: job.stepsUsed,
          tokens: job.tokensUsed,
          ...(job.model !== undefined ? { model: job.model } : {}),
          ...(job.text !== undefined ? { text: job.text } : {}),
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
        return runner.say(asker, input.job, input.text);
      },
      async stop(input, ctx) {
        const asker = requireAsker(ctx.asker);
        const res = runner.stop(asker, input.job);
        await opts.getSandbox()?.closeSession?.(input.job);
        return res;
      },
      async list(input, ctx) {
        const asker = requireAsker(ctx.asker);
        const jobs = runner.list(asker, input.limit === undefined ? 20 : Number(input.limit));
        return {
          jobs: jobs.map((j) => ({
            job: j.id,
            state: j.state,
            ask: j.ask,
            steps: j.stepsUsed,
            tokens: j.tokensUsed,
            ...(j.model !== undefined ? { model: j.model } : {}),
            createdAt: j.createdAt,
            updatedAt: j.updatedAt,
          })),
        };
      },
    },
    (asker) => (runner.hasModelBackend() ? opts.is(asker, readLive(opts.config.who)) : opts.is(asker, "coordinator")),
    keyWards(opts.is),
  );

  return { provider: svc, runner };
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

function createHostSandbox(config: LiveFields<Config>, onCleanupError?: (vmName: string, err: unknown) => void): SandboxBackend {
  return exeDevSandbox({
    baseUrl: config.exeBase,
    token: () => {
      const value = config.exeTokenEnv ? process.env[config.exeTokenEnv]?.trim() : undefined;
      return value && value.length > 0 ? value : undefined;
    },
    image: config.exeImage,
    egress: config.sandboxEgress,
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

export function apply(ctx: Context, config: Config): void {
  const city = operatedCity(ctx, name);
  const storage: Storage = ctx.records.storage;
  const root = storage.root;
  const store = new AgentStore(agentDbPath(root));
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

  const defaultSandbox = createHostSandbox(config, (vmName, err) => {
    log.warn("sandbox cleanup failed for %s: %s", vmName, err instanceof Error ? err.message : String(err));
  });
  const scratchpad = new CodemodeScratchpad();
  const taint = new SessionTaintTracker();
  let hostSvc: AgentHostService | undefined;
  const getSandbox = (): SandboxBackend | undefined => hostSvc?.getSandbox() ?? defaultSandbox;
  const tools = new ToolRegistry(
    createBuiltinTools({
      storage,
      getSandbox,
      sandboxTimeoutMs: config.sandboxTimeoutMs,
      sandboxAutoApprove: config.sandboxAutoApprove,
      listServices: (asker) => (hostSvc ? hostSvc.listServices(city, asker) : summarizeCityServices(ctx.svc.services, city, asker)),
      scratchpad,
      taint,
    }),
    taint,
  );

  hostSvc = new AgentHostService(ctx, tools, defaultSandbox);

  const sandboxEnabledLive: Live<boolean> = process.env.POL_AGENT_SANDBOX_ENABLED === "1" ? true : config.sandboxEnabled;

  const { provider: svc, runner } = agentProvider({
    config: { ...config, sandboxEnabled: sandboxEnabledLive },
    city,
    store,
    tools,
    keys,
    hub,
    meter,
    completer: openAiCompleter(config.base, config.model, config.timeoutMs),
    getSandbox,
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
