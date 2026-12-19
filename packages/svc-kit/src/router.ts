import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  type AssistantMessage,
  type AssistantMessageEvent,
  type AssistantMessageEventStream,
  normalizeContext,
  type ThinkingContent,
} from "@earendil-works/pi-ai";
import { stream as streamAnthropicMessages } from "@earendil-works/pi-ai/api/anthropic-messages";
import { stream as streamOpenAiCompletions } from "@earendil-works/pi-ai/api/openai-completions";
import { decodeThinkingSignature } from "@earendil-works/pi-ai/api/openai-completions-reasoning";
import { type ServerSentEvent, SseDecoder } from "@earendil-works/pi-ai/utils/sse";
import { type Live, readLive } from "@pol/boot/config";
import type { Context } from "cordis";
import { type AiBilling, AiPreflightError, billingAttempt } from "./ai-execution.ts";
import {
  AI_ACCESS_STANDINGS,
  AI_CAPABILITY_PROFILE_IDS,
  AI_CAPABILITY_PROFILES,
  type AiAccessStanding,
  type AiCapabilityPolicy,
  type AiCapabilityProfileId,
  type AiQueryablePlugin,
  type AiSlot,
  type AiSubCapability,
  type CapabilityId,
  type CityRoutes,
  type CustomProviderDef,
  dedicatedAiTarget,
  defaultCityRoutes,
  type ModelTarget,
  PROVIDER_BY_ID,
  PROVIDER_CATALOG,
  type ProviderMeta,
  type ResolvedAiCapabilityProfile,
  resolveAiCapabilityProfile,
  resolveAiChain,
  supportsVision,
} from "./catalog.ts";
import { chatAttempt, type StreamUsage } from "./chat-billing.ts";
import { chatParameters, modelMetadata } from "./model-metadata.ts";
import { type ModelUsage, meterChat, projectedInput, useHighDetail } from "./model-usage.ts";
import {
  adaptJsonProxyResponseToSse,
  fetchWithSplitTimeouts,
  modelStreamIdleTimeoutMs,
  modelStreamTimeoutMs,
  resolveCompletionMaxTokens,
} from "./pi-stream.ts";
import { SvcFailure } from "./provider.ts";
import { StateFile } from "./state-file.ts";
import {
  asArray,
  asFailure,
  asObject,
  balanceOf,
  bearerProber,
  cityKeys,
  contextRejected,
  KeyProbe,
  type KeyReport,
  KeyState,
  type KeyStore,
  type ProbeAnswer,
  type Prober,
  ProviderError,
  providerJson,
  readKey,
  timedFetch,
} from "./svc-kit.ts";

declare module "cordis" {
  interface Events {
    "svc/config"(city: string): void;
  }
}

export interface RoutedToolCallDelta {
  readonly index: number;
  readonly id?: string;
  readonly name?: string;
  readonly argumentsDelta?: string;
}

/** Chat message payload shared across routed LLM providers. */
export interface RoutedChatMessage {
  readonly role: string;
  readonly content: string;
  readonly images?: readonly string[];
  readonly thinking?: readonly ThinkingContent[];
  readonly tool_calls?: unknown;
  readonly tool_call_id?: string;
}

/** Input to a routed multi-model chat call. */
export interface RoutedChatRequest {
  readonly billing?: AiBilling;
  readonly messages: readonly RoutedChatMessage[];
  readonly slot?: AiSlot;
  readonly turnRoutes?: Map<AiSlot, ModelTarget>;
  readonly liveDraft?: boolean;
  readonly onAttempt?: (phase: "start" | "headers" | "body" | "success" | "failed" | "cancelled") => void;
  readonly signal?: AbortSignal;
  readonly json?: boolean;
  readonly maxTokens?: number;
  readonly think?: boolean;
  readonly tools?: readonly unknown[];
  readonly temperature?: number;
  readonly timeoutMs?: number;
  readonly idleTimeoutMs?: number;
  readonly user?: string;
  readonly onDelta?: (delta: string) => void;
  readonly onThinkingDelta?: (delta: string) => void;
  readonly onToolCallDelta?: (delta: RoutedToolCallDelta) => void;
  readonly onPiAiEvent?: (event: AssistantMessageEvent) => void;
}

const COMPLEX_PROMPT_BYTES = 16_384;
const CHAT_RECHECK_MS = 60_000;

function complexStep(req: RoutedChatRequest): boolean {
  if (req.think) return true;
  let bytes = 0;
  for (const message of req.messages) {
    if (message.images?.length) return true;
    if (message.role === "user") {
      bytes += Buffer.byteLength(message.content);
      if (bytes >= COMPLEX_PROMPT_BYTES) return true;
    }
  }
  return false;
}

function automaticUpgrade(chain: readonly ModelTarget[], req: RoutedChatRequest) {
  const first = chain[0];
  if (!first || !PROVIDER_BY_ID.get(first.provider)?.models?.fast?.includes(first.model) || !complexStep(req)) return;
  return chain.find(({ provider, model }) => {
    const models = PROVIDER_BY_ID.get(provider)?.models;
    return models?.writing?.includes(model) && !models.fast?.includes(model);
  });
}

function mergeModelChains(primary: readonly ModelTarget[], extra: readonly ModelTarget[]): ModelTarget[] {
  const seen = new Set<string>();
  const out: ModelTarget[] = [];
  for (const item of [...primary, ...extra]) {
    const sig = `${item.provider.trim()}\u0000${item.model.trim()}`;
    if (seen.has(sig)) continue;
    seen.add(sig);
    out.push(item);
  }
  return out;
}

function routeCandidates(
  chain: readonly ModelTarget[],
  slot: AiSlot,
  req: RoutedChatRequest,
  automatic: boolean,
  slotChain: readonly ModelTarget[] = chain,
) {
  const bytes = req.turnRoutes ? Buffer.byteLength(JSON.stringify([req.messages, req.tools])) : 0;
  const vision = req.messages.some((m) => Boolean(m.images?.length));
  const targets = vision ? chain.filter(supportsVision) : chain;
  const upgradePool = vision ? slotChain.filter(supportsVision) : slotChain;
  const preferred = req.turnRoutes?.get(slot) ?? (automatic ? automaticUpgrade(upgradePool, req) : undefined);
  if (!targets.length) throw new SvcFailure("busy", "No configured route accepts images.", { kind: "images" });
  const candidates = targets.map((target) => {
    const capabilities = modelMetadata(target);
    const window = capabilities.contextWindow;
    const remaining = window === undefined ? Infinity : window - projectedInput(target, req, bytes, 3, true);
    const limit = Math.min(req.maxTokens ?? Infinity, capabilities.maxTokens ?? Infinity);
    const request = req.turnRoutes
      ? {
          ...req,
          ...(req.maxTokens !== undefined ? { maxTokens: Math.min(limit, remaining > 0 ? remaining : Infinity) } : {}),
          ...(capabilities.reasoning === false ? { think: false } : {}),
        }
      : req;
    const priority = preferred?.provider === target.provider && preferred.model === target.model ? 0 : 1;
    const tooSmall = window !== undefined && (remaining <= 0 || remaining < Math.min(limit, 4096));
    return { target, request, priority, tooSmall };
  });
  if (!req.turnRoutes) return candidates;
  const fits = candidates.filter((item) => !item.tooSmall);
  if (!fits.length) throw new SvcFailure("big", "Context length exceeded.", { kind: "context" });
  return fits.sort((a, b) => a.priority - b.priority).slice(0, 3);
}

/** Standardized output from a routed multi-model chat call. */
export interface RoutedChatAnswer {
  readonly text: string;
  readonly thinking?: readonly ThinkingContent[];
  readonly calls?: unknown[];
  readonly provider: string;
  readonly model: string;
  readonly tokens: number;
  readonly usage?: ModelUsage;
  readonly cut: boolean;
}

/** Alias for routed multi-model chat input. */
export type AiChatRequest = RoutedChatRequest;

/** Alias for standardized routed multi-model chat output. */
export type AiChatResult = RoutedChatAnswer;

function safeCityFile(city: string): string {
  return `${city.replace(/[^A-Za-z0-9._-]/g, "_")}.json`;
}

function parseTarget(raw: unknown): ModelTarget | undefined {
  const o = asObject(raw);
  if (!o || typeof o.provider !== "string" || typeof o.model !== "string") return undefined;
  const provider = o.provider.trim();
  const model = o.model.trim();
  if (!provider || !model) return undefined;
  return { provider, model, ...(o.zdr === true ? { zdr: true } : {}) };
}

function parseCustomProvider(raw: unknown): CustomProviderDef | undefined {
  const o = asObject(raw);
  if (!o || typeof o.id !== "string" || typeof o.label !== "string" || typeof o.baseUrl !== "string") return undefined;
  const id = o.id
    .trim()
    .replace(/[^a-z0-9_-]/gi, "")
    .toLowerCase()
    .slice(0, 32);
  const label = o.label.trim().slice(0, 64);
  const baseUrl = o.baseUrl.trim().replace(/\/+$/, "");
  if (!id || !label || !/^https?:\/\//i.test(baseUrl)) return undefined;
  const models = (asArray(o.models) ?? [])
    .filter((m): m is string => typeof m === "string" && m.trim() !== "")
    .map((m) => m.trim().slice(0, 120))
    .slice(0, 24);
  if (models.length === 0) return undefined;
  return { id, label, baseUrl, models };
}

const LEGACY_ASSISTANT_DEFAULT_PLUGINS: readonly AiQueryablePlugin[] = [
  "events",
  "spaces",
  "archive",
  "bulletin",
  "who",
  "embassy",
  "post",
  "role",
  "live",
];

function parseCapabilityProfiles(raw: unknown): Readonly<Partial<Record<AiCapabilityProfileId, AiCapabilityPolicy>>> | undefined {
  const o = asObject(raw);
  if (!o) return undefined;
  const out: Partial<Record<AiCapabilityProfileId, AiCapabilityPolicy>> = {};
  let count = 0;
  for (const id of AI_CAPABILITY_PROFILE_IDS) {
    const rawPolicy = asObject(o[id]);
    if (!rawPolicy) continue;
    const spec = AI_CAPABILITY_PROFILES[id];
    const who =
      typeof rawPolicy.who === "string" && (AI_ACCESS_STANDINGS as readonly string[]).includes(rawPolicy.who)
        ? (rawPolicy.who as AiAccessStanding)
        : undefined;
    const think = typeof rawPolicy.think === "boolean" ? rawPolicy.think : undefined;
    const rawCaps = asArray(rawPolicy.capabilities);
    const capabilities: readonly AiSubCapability[] | undefined = rawCaps
      ? spec.defaultUses.maxCapabilities.filter((cap) => rawCaps.some((x) => typeof x === "string" && x.trim().toLowerCase() === cap))
      : undefined;
    const rawPlugins = asArray(rawPolicy.plugins);
    const parsedPlugins: readonly AiQueryablePlugin[] | undefined = rawPlugins
      ? spec.defaultUses.maxPlugins.filter((pl) => rawPlugins.some((x) => typeof x === "string" && x.trim().toLowerCase() === pl))
      : undefined;
    const isLegacyFullAssistant =
      id === "assistant" &&
      parsedPlugins !== undefined &&
      parsedPlugins.length === LEGACY_ASSISTANT_DEFAULT_PLUGINS.length &&
      LEGACY_ASSISTANT_DEFAULT_PLUGINS.every((pl) => parsedPlugins.includes(pl));
    const plugins = isLegacyFullAssistant ? undefined : parsedPlugins;
    if (who !== undefined || think !== undefined || capabilities !== undefined || plugins !== undefined) {
      out[id] = {
        ...(who !== undefined ? { who } : {}),
        ...(think !== undefined ? { think } : {}),
        ...(capabilities !== undefined ? { capabilities } : {}),
        ...(plugins !== undefined ? { plugins } : {}),
      };
      count += 1;
    }
  }
  return count > 0 ? out : undefined;
}

/** Validates and normalizes persisted `CityRoutes` JSON. */
export function parseCityRoutes(raw: unknown): CityRoutes | undefined {
  const base = defaultCityRoutes();
  const o = asObject(raw);
  if (!o) return undefined;
  const aiObj = asObject(o.ai);
  const main = parseTarget(aiObj?.main) ?? base.ai.main;
  const fallbacks = (asArray(aiObj?.fallbacks) ?? []).flatMap((x) => {
    const t = parseTarget(x);
    return t ? [t] : [];
  });
  const fast = parseTarget(aiObj?.fast);
  const vision = parseTarget(aiObj?.vision);
  const writing = parseTarget(aiObj?.writing);
  const assistant = parseTarget(aiObj?.assistant);
  const curation = parseTarget(aiObj?.curation);
  const operations = parseTarget(aiObj?.operations);
  const art = parseTarget(o.art) ?? base.art;
  const stt = parseTarget(o.stt) ?? base.stt;
  const customProviders = (asArray(o.customProviders) ?? []).flatMap((x) => {
    const c = parseCustomProvider(x);
    return c ? [c] : [];
  });
  const profiles = parseCapabilityProfiles(o.profiles);
  return {
    ai: {
      main,
      fallbacks,
      ...(fast ? { fast } : {}),
      ...(vision ? { vision } : {}),
      ...(writing ? { writing } : {}),
      ...(assistant ? { assistant } : {}),
      ...(curation ? { curation } : {}),
      ...(operations ? { operations } : {}),
    },
    art,
    stt,
    customProviders,
    ...(profiles ? { profiles } : {}),
  };
}

/** Opens the non-secret city routing state file (`<root>/svc-config/<city>.json`). */
export function cityRoutesStore(root: string, city: string, warn?: (msg: string) => void): StateFile<CityRoutes> {
  return new StateFile<CityRoutes>(join(root, "svc-config", safeCityFile(city)), {
    read: parseCityRoutes,
    empty: defaultCityRoutes,
    ...(warn ? { warn } : {}),
  });
}

/** Extracts the active currency balance from DeepSeek `/user/balance` (`balance_infos` lists USD before CNY). */
export function parseDeepSeekBalance(answer: unknown): ProbeAnswer {
  const o = asObject(answer);
  const infos = (asArray(o?.balance_infos) ?? []).map(asObject).filter((x): x is Record<string, unknown> => x !== undefined);
  const info =
    infos.find((x) => {
      const b = balanceOf(x.total_balance);
      return b !== undefined && Number(b) > 0;
    }) ??
    infos.find((x) => {
      const b = balanceOf(x.total_balance);
      return b !== undefined && Number(b) !== 0;
    }) ??
    infos[0];
  const balance = balanceOf(info?.total_balance);
  return {
    ...(o?.is_available === false ? { empty: true } : {}),
    ...(balance !== undefined ? { balance } : {}),
    ...(info && typeof info.currency === "string" ? { currency: info.currency } : {}),
  };
}

/** Builds a lightweight zero-cost key prober for known providers. */
export function proberForProvider(id: string, baseUrl: string | undefined, fetcher: typeof fetch = fetch): Prober | undefined {
  if (id.startsWith("custom:")) {
    if (!baseUrl) return undefined;
    return bearerProber(id, `${baseUrl.replace(/\/+$/, "")}/models`, fetcher);
  }
  const meta = PROVIDER_BY_ID.get(id);
  const base = (baseUrl || meta?.defaultBase || "").replace(/\/+$/, "");
  if (!meta) return undefined;
  switch (meta.id) {
    case "deepseek":
      return bearerProber("DeepSeek", `${base}/user/balance`, fetcher, parseDeepSeekBalance);
    case "openrouter":
      return bearerProber("OpenRouter", `${base}/key`, fetcher, (answer) => {
        const data = asObject(asObject(answer)?.data);
        const left = data?.limit_remaining;
        if (typeof left !== "number") return {};
        const balance = balanceOf(left);
        return { ...(left <= 0 ? { empty: true } : {}), ...(balance ? { balance, currency: "USD" } : {}) };
      });
    case "soniox":
      return bearerProber("Soniox", `${base}/v1/models`, fetcher);
    case "openai":
    case "groq":
    case "zhipu":
    case "gemini":
      return bearerProber(meta.label, `${base}/models`, fetcher);
    case "anthropic":
      return {
        provider: "Anthropic",
        async probe(key, ms) {
          const res = await timedFetch(
            "Anthropic",
            fetcher,
            `${base}/v1/models`,
            { headers: { "x-api-key": key, "anthropic-version": "2023-06-01" } },
            ms,
          );
          await providerJson("Anthropic", res);
          return {};
        },
      };
    case "elevenlabs":
      return {
        provider: "ElevenLabs",
        async probe(key, ms) {
          const res = await timedFetch("ElevenLabs", fetcher, `${base}/v1/user`, { headers: { "xi-api-key": key } }, ms);
          await providerJson("ElevenLabs", res);
          return {};
        },
      };
    case "github":
      return bearerProber("GitHub", `${base}/rate_limit`, fetcher);
    case "exe":
      return {
        provider: "exe.xyz",
        async probe(key, ms) {
          const res = await timedFetch(
            "exe.xyz",
            fetcher,
            `${base}/exec`,
            {
              method: "POST",
              headers: {
                authorization: `Bearer ${key}`,
                accept: "application/x-ndjson",
                "content-type": "text/plain; charset=utf-8",
              },
              body: "ls",
            },
            ms,
          );
          if (!res.ok) {
            const text = (await res.text().catch(() => "")).trim().slice(0, 200);
            throw new ProviderError("exe.xyz", res.status, text);
          }
          return {};
        },
      };
    default:
      return undefined;
  }
}

/** Snapshot of one provider's credential standing returned to coordinators (never raw secret values). */
export interface ProviderStatusSnapshot {
  readonly id: string;
  readonly label: string;
  readonly category: string;
  readonly summary: string;
  readonly custom: boolean;
  readonly baseUrl?: string;
  readonly status: "ok" | "missing" | "invalid" | "empty" | "unknown" | "unreachable";
  readonly from: "city" | "host" | "";
  readonly at: number;
  readonly balance?: string;
  readonly currency?: string;
  readonly fields: readonly {
    readonly name: string;
    readonly label: string;
    readonly envName: string;
    readonly set: boolean;
    readonly from: "city" | "host" | "";
  }[];
  readonly powers: readonly CapabilityId[];
}

/** Options for creating a `CityServiceHub`. */
export interface CityServiceHubOptions {
  readonly root: string;
  readonly city: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly fetcher?: typeof fetch;
  readonly now?: () => number;
  readonly probeMs?: Live<number>;
  readonly timeoutMs?: Live<number> | (() => number);
  readonly idleTimeoutMs?: Live<number> | (() => number);
  readonly warn?: (msg: string) => void;
  readonly keyStore?: KeyStore;
}

function readStoredField(
  store: KeyStore,
  field: { readonly storeKey: string; readonly legacyKeys?: readonly string[] },
): string | undefined {
  const primary = store.read(field.storeKey)?.trim();
  if (primary) return primary;
  for (const legacy of field.legacyKeys ?? []) {
    const val = store.read(legacy)?.trim();
    if (val) return val;
  }
  return undefined;
}

function readExeDiskToken(root: string): string | undefined {
  try {
    const val = readFileSync(join(root, "exe-agent.token"), "utf8").trim();
    return val.length > 0 ? val : undefined;
  } catch {
    return undefined;
  }
}

function writeStoredField(
  store: KeyStore,
  field: { readonly storeKey: string; readonly legacyKeys?: readonly string[] },
  value: string | undefined,
): void {
  store.write(field.storeKey, value);
  for (const legacy of field.legacyKeys ?? []) {
    if (value === undefined) store.write(legacy, undefined);
    else if (store.read(legacy) !== undefined) store.write(legacy, value);
  }
}

/**
 * Central host-side vault and multi-model router for one city.
 * Separates secrets (`svc-keys/<city>.json`) from non-secret routing (`svc-config/<city>.json`)
 * and executes Hermes-style `Main + Auxiliary Auto-Chain + Fallbacks`.
 */
export class CityServiceHub {
  readonly city: string;
  readonly keyStore: KeyStore;
  readonly fetcher: typeof fetch;
  routesFile: StateFile<CityRoutes>;
  private readonly root: string;
  private readonly warn: ((msg: string) => void) | undefined;
  private readonly procEnv: NodeJS.ProcessEnv;
  private readonly now: () => number;
  private readonly probeMs: Live<number>;
  private readonly timeoutMs: Live<number> | (() => number);
  private readonly idleTimeoutMs: Live<number> | (() => number);
  private readonly fieldStates = new Map<string, KeyState>();
  private readonly fieldHostValues = new Map<string, string | undefined>();
  private readonly probes = new Map<string, KeyProbe>();
  private readonly probeStops = new Map<string, () => void>();
  private startedProbes = false;

  constructor(opts: CityServiceHubOptions) {
    this.root = opts.root;
    this.warn = opts.warn;
    this.city = opts.city;
    this.keyStore = opts.keyStore ?? cityKeys(opts.root, opts.city);
    this.routesFile = cityRoutesStore(opts.root, opts.city, opts.warn);
    this.procEnv = opts.env ?? process.env;
    this.fetcher = opts.fetcher ?? fetch;
    this.now = opts.now ?? Date.now;
    this.probeMs = opts.probeMs ?? 0;
    this.timeoutMs = opts.timeoutMs ?? modelStreamTimeoutMs;
    this.idleTimeoutMs = opts.idleTimeoutMs ?? modelStreamIdleTimeoutMs;
    this.reloadKeys();
  }

  private registerProbe(id: string, state: KeyState, prober: Prober): void {
    const probe = new KeyProbe(state, prober, {
      probeMs: this.probeMs,
      ...(this.warn ? { log: this.warn } : {}),
    });
    this.probes.set(id, probe);
    if (this.startedProbes) {
      this.probeStops.set(id, probe.start());
    }
  }

  /** Starts periodic and startup key probing for all configured probables; returns a stop callback. */
  startProbes(): () => void {
    this.startedProbes = true;
    this.reloadKeys();
    for (const [id, probe] of this.probes) {
      if (!this.probeStops.has(id)) {
        this.probeStops.set(id, probe.start());
      }
    }
    return () => {
      this.startedProbes = false;
      for (const stop of this.probeStops.values()) stop();
      this.probeStops.clear();
    };
  }

  /** Reloads all provider credentials from `keyStore` and `procEnv`, preserving probe standings for unchanged keys. */
  reloadKeys(): void {
    const routes = this.routes();
    const activeCustom = new Set<string>();
    for (const meta of PROVIDER_CATALOG) {
      let changed = false;
      for (const field of meta.fields) {
        const entryKey = `${meta.id}:${field.name}`;
        const envVal = readKey(field.envName, this.procEnv) ?? (meta.id === "exe" ? readExeDiskToken(this.root) : undefined);
        const ownVal = readStoredField(this.keyStore, field);
        let state = this.fieldStates.get(entryKey);
        const prevHost = this.fieldHostValues.get(entryKey);
        if (!state || prevHost !== envVal) {
          this.fieldHostValues.set(entryKey, envVal);
          state = new KeyState(envVal, this.now);
          state.setOwn(ownVal);
          this.fieldStates.set(entryKey, state);
          const oldStop = this.probeStops.get(meta.id);
          if (oldStop) {
            oldStop();
            this.probeStops.delete(meta.id);
          }
          this.probes.delete(meta.id);
          if (prevHost !== undefined || envVal !== undefined) changed = true;
        } else if (state.key !== (ownVal ?? envVal)) {
          state.setOwn(ownVal);
          changed = true;
        }
      }
      if (meta.fields.length === 1 && meta.probeSupported && !this.probes.has(meta.id)) {
        const state = this.fieldStates.get(`${meta.id}:key`);
        const prober = proberForProvider(meta.id, meta.defaultBase, this.fetcher);
        if (state && prober) {
          this.registerProbe(meta.id, state, prober);
        }
      }
      if (changed) this.probes.get(meta.id)?.changed();
    }
    for (const custom of routes.customProviders) {
      const pid = `custom:${custom.id}`;
      activeCustom.add(pid);
      const entryKey = `${pid}:key`;
      const ownVal = this.keyStore.read(`custom.${custom.id}`)?.trim();
      let state = this.fieldStates.get(entryKey);
      let changed = false;
      if (!state) {
        state = new KeyState(undefined, this.now);
        state.setOwn(ownVal);
        this.fieldStates.set(entryKey, state);
      } else if (state.key !== ownVal) {
        state.setOwn(ownVal);
        changed = true;
      }
      if (!this.probes.has(pid)) {
        const prober = proberForProvider(pid, custom.baseUrl, this.fetcher);
        if (prober) this.registerProbe(pid, state, prober);
      }
      if (changed) this.probes.get(pid)?.changed();
    }
    for (const pid of [...this.probes.keys()]) {
      if (pid.startsWith("custom:") && !activeCustom.has(pid)) {
        this.probeStops.get(pid)?.();
        this.probeStops.delete(pid);
        this.probes.delete(pid);
      }
    }
  }

  /** Attaches Cordis event listeners so changes through legacy or unified calls stay synchronized. */
  bindContext(ctx: Context): void {
    ctx.on("svc/key", () => this.reloadKeys());
    ctx.on("svc/config", (changedCity) => {
      if (changedCity !== this.city) return;
      this.routesFile = cityRoutesStore(this.root, this.city, this.warn);
      this.reloadKeys();
    });
    ctx.on("loader/volatile-update", () => {
      for (const probe of this.probes.values()) probe.reschedule();
    });
  }

  /** Reads the current non-secret routing table for this city. */
  routes(): CityRoutes {
    try {
      return this.routesFile.load();
    } catch {
      return defaultCityRoutes();
    }
  }

  /** Saves updated non-secret routes and reloads custom provider bindings. */
  saveRoutes(next: CityRoutes, ctx?: Context): CityRoutes {
    const normalized = parseCityRoutes(next) ?? defaultCityRoutes();
    this.routesFile.save(normalized);
    this.reloadKeys();
    ctx?.emit("svc/config", this.city);
    return normalized;
  }

  /** Returns the active secret value for `provider` (and `fieldName`, defaulting to `"key"`). */
  keyOf(provider: string, fieldName = "key"): string | undefined {
    this.reloadKeys();
    return this.fieldStates.get(`${provider}:${fieldName}`)?.key;
  }

  /** Alias for `keyOf`, returning the active secret value for `provider` (and `fieldName`, defaulting to `"key"`). */
  key(provider: string, fieldName = "key"): string | undefined {
    return this.keyOf(provider, fieldName);
  }

  private isProviderSatisfied(meta: ProviderMeta, isReady: (providerId: string, fieldName: string) => boolean): boolean {
    if (meta.id === "ins") {
      const hasOwnId = isReady("ins", "appId");
      const hasOwnSecret = isReady("ins", "appSecret");
      if (hasOwnId && hasOwnSecret) return true;
      if (hasOwnId || hasOwnSecret) return false;
      return isReady("fb", "appId") && isReady("fb", "appSecret");
    }
    return meta.fields.every((f) => isReady(meta.id, f.name));
  }

  /** Whether `provider` has all required credentials configured (regardless of current balance or probe standing). */
  hasConfiguredKey(provider: string): boolean {
    this.reloadKeys();
    if (provider.startsWith("custom:")) {
      const st = this.fieldStates.get(`${provider}:key`);
      return st?.key !== undefined;
    }
    const meta = PROVIDER_BY_ID.get(provider);
    if (!meta) return false;
    return this.isProviderSatisfied(meta, (pid, fname) => this.fieldStates.get(`${pid}:${fname}`)?.key !== undefined);
  }

  /** Whether `provider` currently has all required credentials configured and not known-invalid/empty. */
  hasUsableKey(provider: string): boolean {
    this.reloadKeys();
    if (provider.startsWith("custom:")) {
      const st = this.fieldStates.get(`${provider}:key`);
      const word = st?.get().key;
      return st?.key !== undefined && word !== "invalid" && word !== "empty";
    }
    const meta = PROVIDER_BY_ID.get(provider);
    if (!meta) return false;
    return this.isProviderSatisfied(meta, (pid, fname) => {
      const st = this.fieldStates.get(`${pid}:${fname}`);
      const word = st?.get().key;
      return st?.key !== undefined && word !== "invalid" && word !== "empty";
    });
  }

  /** Sets or clears credentials for `provider`, notifies sibling host services, and runs a live probe when supported. */
  async setCredentials(provider: string, values: Readonly<Record<string, string>>, ctx?: Context): Promise<ProviderStatusSnapshot> {
    if (provider.startsWith("custom:")) {
      const id = provider.slice(7);
      const custom = this.routes().customProviders.find((c) => c.id === id);
      if (!custom) throw new SvcFailure("bad", `unknown custom provider ${provider}`);
      const raw = values.key?.trim() ?? "";
      if (raw.length > 500 || /\s/.test(raw)) throw new SvcFailure("bad", "a key has no spaces and at most 500 characters");
      const val = raw === "" ? undefined : raw;
      this.keyStore.write(`custom.${id}`, val);
      this.reloadKeys();
      ctx?.emit("svc/key", `custom.${id}`);
      if (val !== undefined) await this.probes.get(provider)?.now();
      return this.providerSnapshot(provider);
    }

    const meta = PROVIDER_BY_ID.get(provider);
    if (!meta) throw new SvcFailure("bad", `unknown provider ${provider}`);
    const emitted = new Set<string>();
    for (const field of meta.fields) {
      if (!(field.name in values)) continue;
      const raw = (values[field.name] ?? "").trim();
      if (raw.length > 500 || /\s/.test(raw)) throw new SvcFailure("bad", "a key has no spaces and at most 500 characters");
      const val = raw === "" ? undefined : raw;
      writeStoredField(this.keyStore, field, val);
      emitted.add(field.storeKey);
      for (const leg of field.legacyKeys ?? []) emitted.add(leg);
    }
    if (meta.id === "neynar" && "key" in values) {
      const raw = (values.key ?? "").trim();
      const val = raw === "" ? undefined : raw;
      this.keyStore.write("echo.neynar", val);
      emitted.add("echo.neynar");
    }
    this.reloadKeys();
    for (const keyName of emitted) ctx?.emit("svc/key", keyName);
    if (this.hasConfiguredKey(meta.id)) await this.probes.get(meta.id)?.now();
    return this.providerSnapshot(meta.id);
  }

  /** Probes one provider (or all configured probables when `provider` is omitted). */
  async probe(provider?: string): Promise<void> {
    this.reloadKeys();
    if (provider) {
      await this.probes.get(provider)?.now();
      return;
    }
    await Promise.all([...this.probes.entries()].filter(([id]) => this.hasConfiguredKey(id)).map(([, p]) => p.now()));
  }

  /** Builds a key-free status snapshot for `provider`. */
  providerSnapshot(provider: string): ProviderStatusSnapshot {
    this.reloadKeys();
    if (provider.startsWith("custom:")) {
      const id = provider.slice(7);
      const custom = this.routes().customProviders.find((c) => c.id === id);
      if (!custom) throw new SvcFailure("bad", `unknown custom provider ${provider}`);
      const st = this.fieldStates.get(`${provider}:key`)?.get();
      return {
        id: provider,
        label: custom.label,
        category: "ai",
        summary: `自定义兼容端点 · ${custom.baseUrl}`,
        custom: true,
        baseUrl: custom.baseUrl,
        status: st?.key ?? "missing",
        from: st?.from ?? "",
        at: st?.at ?? 0,
        ...(st?.balance ? { balance: st.balance } : {}),
        ...(st?.currency ? { currency: st.currency } : {}),
        fields: [
          {
            name: "key",
            label: "API Key",
            envName: `CUSTOM_${id.toUpperCase()}_KEY`,
            set: (st?.key ?? "missing") !== "missing",
            from: st?.from ?? "",
          },
        ],
        powers: ["ai", "echo", "zutalk"],
      };
    }

    const meta = PROVIDER_BY_ID.get(provider);
    if (!meta) throw new SvcFailure("bad", `unknown provider ${provider}`);
    return this.metaSnapshot(meta);
  }

  /** Lists snapshots for all built-in and custom providers. */
  listProviders(): ProviderStatusSnapshot[] {
    this.reloadKeys();
    const builtIn = PROVIDER_CATALOG.map((meta) => this.metaSnapshot(meta));
    const custom = this.routes().customProviders.map((c) => this.providerSnapshot(`custom:${c.id}`));
    return [...builtIn, ...custom];
  }

  private metaSnapshot(meta: ProviderMeta): ProviderStatusSnapshot {
    const fieldSnaps = meta.fields.map((f) => {
      const rep: KeyReport | undefined = this.fieldStates.get(`${meta.id}:${f.name}`)?.get();
      return {
        name: f.name,
        label: f.label,
        envName: f.envName,
        set: rep !== undefined && rep.key !== "missing",
        from: rep?.from ?? ("" as const),
        rep,
      };
    });
    const allSet = this.isProviderSatisfied(meta, (pid, fname) => {
      const rep = this.fieldStates.get(`${pid}:${fname}`)?.get();
      return rep !== undefined && rep.key !== "missing";
    });
    const firstRep = fieldSnaps[0]?.rep;
    const from: "city" | "host" | "" = fieldSnaps.some((f) => f.from === "city")
      ? "city"
      : fieldSnaps.some((f) => f.from === "host")
        ? "host"
        : "";
    const status: ProviderStatusSnapshot["status"] = !allSet ? "missing" : fieldSnaps.length === 1 && firstRep ? firstRep.key : "ok";
    return {
      id: meta.id,
      label: meta.label,
      category: meta.category,
      summary: meta.summary,
      custom: false,
      ...(meta.defaultBase ? { baseUrl: meta.defaultBase } : {}),
      status,
      from,
      at: firstRep?.at ?? 0,
      ...(firstRep?.balance ? { balance: firstRep.balance } : {}),
      ...(firstRep?.currency ? { currency: firstRep.currency } : {}),
      fields: fieldSnaps.map(({ name, label, envName, set, from: fFrom }) => ({ name, label, envName, set, from: fFrom })),
      powers: meta.powers,
    };
  }

  /** Resolves the active AI execution chain for `slot`. */
  aiChain(slot: AiSlot = "main"): ModelTarget[] {
    return resolveAiChain(
      this.routes(),
      slot,
      (p) => this.hasUsableKey(p),
      (p) => this.hasConfiguredKey(p),
    );
  }

  /** Resolves an Embassy-governed AI capability profile with monotonic sub-capability ceilings. */
  capabilityProfile(id: AiCapabilityProfileId): ResolvedAiCapabilityProfile {
    return resolveAiCapabilityProfile(
      this.routes(),
      id,
      (p) => this.hasUsableKey(p),
      (p) => this.hasConfiguredKey(p),
    );
  }

  private shouldRecheckProvider(provider: string): boolean {
    const report = this.fieldStates.get(`${provider}:key`)?.get();
    return (report?.key === "invalid" || report?.key === "empty") && this.now() - Math.max(report.at, report.probed) >= CHAT_RECHECK_MS;
  }

  /** Executes a multi-model chat completion across the resolved primary + fallback chain. */
  async chat(req: RoutedChatRequest): Promise<RoutedChatAnswer> {
    req.signal?.throwIfAborted();
    const slot: AiSlot = req.slot ?? "main";
    const hasImages = req.messages.some((m) => Boolean(m.images?.length));
    const routes = this.routes();
    const preferred = dedicatedAiTarget(routes, slot) ?? routes.ai.main;
    if (this.shouldRecheckProvider(preferred.provider)) {
      await this.probe(preferred.provider);
    }
    if ((hasImages || slot === "vision") && (!supportsVision(preferred) || !this.hasUsableKey(preferred.provider))) {
      const visionPreferred = resolveAiChain(routes, "vision", (p) => this.hasConfiguredKey(p))[0];
      if (visionPreferred && visionPreferred.provider !== preferred.provider && this.shouldRecheckProvider(visionPreferred.provider)) {
        await this.probe(visionPreferred.provider);
      }
    }
    const slotChain = this.aiChain(slot);
    const chain = hasImages && slot !== "vision" ? mergeModelChains(slotChain, this.aiChain("vision")) : slotChain;
    if (chain.length === 0) {
      const primary = this.routes().ai.main.provider;
      const standing = this.fieldStates.get(`${primary}:key`)?.get().key;
      if (standing === "invalid" || standing === "empty") {
        void this.probe(primary);
        const label = PROVIDER_BY_ID.get(primary)?.label ?? primary;
        throw new SvcFailure(
          "busy",
          standing === "invalid" ? `this city's ${label} key was refused` : `this city's ${label} account has no balance`,
          standing === "invalid" ? { kind: "provider_setup" } : { kind: "provider", status: 402 },
        );
      }
      throw new SvcFailure("busy", "no AI provider key is configured for this city", { kind: "provider_setup" });
    }

    let lastErr: unknown;
    if (req.billing) req = { ...req, billing: billingAttempt(req.billing) };
    const automatic =
      !!req.turnRoutes && slot !== "main" && slot !== "vision" && slot !== "fast" && !dedicatedAiTarget(this.routes(), slot);
    const candidates = routeCandidates(chain, slot, req, automatic, slotChain);
    for (const { target, request } of candidates) {
      const key = this.keyOf(target.provider);
      if (!key) continue;
      const state = this.fieldStates.get(`${target.provider}:key`);
      const hasStreamCallbacks = hasStreamHooks(req);
      const isolateStream = candidates.length > 1 && hasStreamCallbacks && !req.liveDraft;
      const bufferPreCommitPiAi = !isolateStream && Boolean(req.onPiAiEvent) && (candidates.length > 1 || Boolean(req.turnRoutes));
      try {
        const routed = lastErr && request.billing ? { ...request, billing: billingAttempt(request.billing, "fallback") } : request;
        const bufferedPiAi: AssistantMessageEvent[] = [];
        let streamedVisible = false;
        const flushBufferedPiAi = () => {
          while (bufferedPiAi.length > 0) {
            const queued = bufferedPiAi.shift();
            if (queued) emitPiAiEvent(req, queued);
          }
        };
        const attemptReq = isolateStream
          ? {
              ...routed,
              ...(routed.onDelta ? { onDelta: () => {} } : {}),
              ...(routed.onThinkingDelta ? { onThinkingDelta: () => {} } : {}),
              ...(routed.onToolCallDelta ? { onToolCallDelta: () => {} } : {}),
              ...(routed.onPiAiEvent
                ? {
                    onPiAiEvent: (ev: AssistantMessageEvent) => {
                      if (ev.type === "start") bufferedPiAi.length = 0;
                      bufferedPiAi.push(clonePiAiEvent(ev));
                    },
                  }
                : {}),
            }
          : bufferPreCommitPiAi
            ? {
                ...routed,
                ...(routed.liveDraft
                  ? {
                      onDelta: (delta: string) => {
                        if (!streamedVisible && delta.trim()) {
                          streamedVisible = true;
                          flushBufferedPiAi();
                        }
                        routed.onDelta?.(delta);
                      },
                    }
                  : {}),
                onPiAiEvent: (ev: AssistantMessageEvent) => {
                  if (streamedVisible) {
                    emitPiAiEvent(req, ev);
                    return;
                  }
                  if (ev.type === "start") bufferedPiAi.length = 0;
                  bufferedPiAi.push(clonePiAiEvent(ev));
                },
              }
            : routed;
        const answer = await this.invokeTarget(target, attemptReq, key);
        req.signal?.throwIfAborted();
        if (req.turnRoutes && !answer.text.trim() && !answer.calls?.length && !answer.cut) {
          lastErr = new SvcFailure("busy", "The model returned no answer.", { kind: "empty_answer" });
          continue;
        }
        state?.worked();
        if (answer.cut) req.turnRoutes?.delete(slot);
        else req.turnRoutes?.set(slot, target);
        if (isolateStream) {
          flushBufferedPiAi();
          if (answer.thinking) {
            for (const block of answer.thinking) {
              if (block.thinking) emitThinkingDelta(req, block.thinking);
            }
          }
          if (answer.text) emitDelta(req, answer.text);
        } else if (bufferPreCommitPiAi) {
          flushBufferedPiAi();
        }
        return answer;
      } catch (err) {
        req.signal?.throwIfAborted();
        lastErr = err;
        if (err instanceof AiPreflightError) continue;
        if (err instanceof ProviderError) {
          state?.failed(err.status, asFailure(err).word);
          const provider = target.provider.startsWith("custom:") ? "custom" : target.provider;
          this.warn?.(`AI request failed (slot=${slot}, provider=${provider}, status=${err.status})`);
          continue;
        }
        throw asFailure(err);
      }
    }
    if (req.turnRoutes && contextRejected(lastErr)) throw new SvcFailure("big", "Context length exceeded.", { kind: "context" });
    throw asFailure(lastErr);
  }

  private async invokeTarget(target: ModelTarget, req: RoutedChatRequest, key: string): Promise<RoutedChatAnswer> {
    const baseTimeoutMs = typeof this.timeoutMs === "function" ? this.timeoutMs() : readLive(this.timeoutMs);
    const timeoutMs = req.timeoutMs && req.timeoutMs > 0 ? Math.max(baseTimeoutMs, req.timeoutMs) : baseTimeoutMs;
    const baseIdleTimeoutMs = typeof this.idleTimeoutMs === "function" ? this.idleTimeoutMs() : readLive(this.idleTimeoutMs);
    const idleTimeoutMs = req.idleTimeoutMs !== undefined && req.idleTimeoutMs >= 0 ? req.idleTimeoutMs : baseIdleTimeoutMs;
    if (target.provider.startsWith("custom:")) {
      const id = target.provider.slice(7);
      const custom = this.routes().customProviders.find((c) => c.id === id);
      if (!custom) throw new ProviderError(target.provider, 502, "missing custom endpoint");
      return callOpenAiCompatible({
        providerLabel: custom.label,
        providerId: target.provider,
        baseUrl: custom.baseUrl,
        model: target.model,
        key,
        req,
        timeoutMs,
        idleTimeoutMs,
        fetcher: this.fetcher,
      });
    }

    const meta = PROVIDER_BY_ID.get(target.provider);
    if (!meta) throw new ProviderError(target.provider, 502, "unknown provider");
    if (meta.transport === "anthropic") {
      return callAnthropic({
        baseUrl: meta.defaultBase ?? "https://api.anthropic.com",
        model: target.model,
        key,
        req,
        timeoutMs,
        idleTimeoutMs,
        fetcher: this.fetcher,
      });
    }
    return callOpenAiCompatible({
      providerLabel: meta.label,
      providerId: target.provider,
      baseUrl: meta.defaultBase ?? "https://openrouter.ai/api/v1",
      model: target.model,
      key,
      req,
      timeoutMs,
      idleTimeoutMs,
      fetcher: this.fetcher,
      ...(meta.id === "openrouter" && target.zdr ? { openRouterZdr: true } : {}),
    });
  }
}

const PI_EMPTY_CONTEXT = normalizeContext({ messages: [] });
const PI_STREAM_WALL_TIMEOUT_MS = 3_600_000;

function hasStreamHooks(req: RoutedChatRequest): boolean {
  return (
    typeof req.onDelta === "function" ||
    typeof req.onThinkingDelta === "function" ||
    typeof req.onToolCallDelta === "function" ||
    typeof req.onPiAiEvent === "function"
  );
}

function cloneJson<T>(value: T): T {
  if (Array.isArray(value)) return value.map(cloneJson) as T;
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = cloneJson(v);
    return out as T;
  }
  return value;
}

function clonePiAiMessage(msg: AssistantMessage): AssistantMessage {
  return {
    ...msg,
    content: msg.content.map((b) => (b.type === "toolCall" ? { ...b, arguments: cloneJson(b.arguments) } : { ...b })),
  };
}

function clonePiAiEvent(ev: AssistantMessageEvent): AssistantMessageEvent {
  if ("partial" in ev) {
    const partial = clonePiAiMessage(ev.partial);
    return ev.type === "toolcall_end"
      ? { ...ev, toolCall: { ...ev.toolCall, arguments: cloneJson(ev.toolCall.arguments) }, partial }
      : { ...ev, partial };
  }
  if (ev.type === "done") return { ...ev, message: clonePiAiMessage(ev.message) };
  if (ev.type === "error") return { ...ev, error: clonePiAiMessage(ev.error) };
  return ev;
}

function postProviderJson(opts: {
  readonly url: string;
  readonly headers: Record<string, string>;
  readonly body: Record<string, unknown>;
  readonly providerLabel: string;
  readonly fetcher: typeof fetch;
  readonly timeoutMs: number;
  readonly idleTimeoutMs?: number;
  readonly signal?: AbortSignal;
}): Promise<Response> {
  return fetchWithSplitTimeouts(
    opts.url,
    {
      method: "POST",
      headers: opts.headers,
      body: JSON.stringify(opts.body),
      signal: opts.signal ?? null,
    },
    {
      providerLabel: opts.providerLabel,
      fetcher: opts.fetcher,
      headerTimeoutMs: opts.timeoutMs,
      ...(opts.idleTimeoutMs !== undefined ? { idleTimeoutMs: opts.idleTimeoutMs } : {}),
      ...(opts.signal ? { signal: opts.signal } : {}),
    },
  );
}

async function sendChatAttempt(options: Parameters<typeof chatAttempt>[0]): Promise<RoutedChatAnswer> {
  const { signal, onDelta, onAttempt, liveDraft, onPiAiEvent } = options.req;
  signal?.throwIfAborted();
  let started = false;
  let visible = false;
  let leading = "";
  const trackVisible = Boolean(onDelta || onPiAiEvent);
  const baseReq =
    !onDelta && !options.req.onThinkingDelta && !options.req.onToolCallDelta && onPiAiEvent
      ? { ...options.req, onDelta: () => {} }
      : options.req;
  const req =
    trackVisible && (liveDraft || onAttempt)
      ? {
          ...baseReq,
          onDelta(delta: string) {
            if (!visible) {
              if (!delta.trim()) {
                if (liveDraft) leading += delta;
                else onDelta?.(delta);
                return;
              }
              visible = true;
              onAttempt?.("body");
            }
            onDelta?.(leading + delta);
            leading = "";
          },
        }
      : baseReq;
  try {
    const answer = await chatAttempt({
      ...options,
      req,
      send: async (body) => {
        started = true;
        onAttempt?.("start");
        const response = await options.send(body);
        onAttempt?.("headers");
        return response;
      },
    });
    signal?.throwIfAborted();
    onAttempt?.("success");
    return answer;
  } catch (error) {
    if (started) onAttempt?.(signal?.aborted ? "cancelled" : "failed");
    signal?.throwIfAborted();
    if (liveDraft && visible && !(error instanceof SvcFailure)) throw new SvcFailure("busy", "The reply was interrupted.");
    throw error;
  }
}

function emitDelta(req: RoutedChatRequest, text: string): void {
  if (!req.signal?.aborted) req.onDelta?.(text);
}

function emitThinkingDelta(req: RoutedChatRequest, text: string): void {
  if (!req.signal?.aborted) req.onThinkingDelta?.(text);
}

function emitToolCallDelta(req: RoutedChatRequest, delta: RoutedToolCallDelta): void {
  if (!req.signal?.aborted) req.onToolCallDelta?.(delta);
}

function emitPiAiEvent(req: RoutedChatRequest, event: AssistantMessageEvent): void {
  if (!req.signal?.aborted) req.onPiAiEvent?.(event);
}

function serializeOpenAiAssistantThinking(
  thinking: readonly ThinkingContent[] | undefined,
  isDeepSeek: boolean,
  thinkActive: boolean,
  hasToolCalls: boolean,
): Record<string, unknown> {
  if (!thinking || thinking.length === 0) {
    return isDeepSeek && thinkActive && hasToolCalls ? { reasoning_content: "" } : {};
  }
  const thinkingText = thinking
    .map((b) => b.thinking)
    .filter((t) => t.length > 0)
    .join("\n");
  for (const block of thinking) {
    const decoded = decodeThinkingSignature(block.thinkingSignature);
    if (decoded?.kind === "details") {
      return {
        reasoning_details: decoded.details,
        ...(isDeepSeek && thinkActive && hasToolCalls ? { reasoning_content: thinkingText } : {}),
      };
    }
    if (decoded?.kind === "opaque") {
      const field = decoded.field ?? (isDeepSeek ? "reasoning_content" : "reasoning");
      return {
        reasoning_opaque: decoded.opaque,
        ...(thinkingText ? { [field]: thinkingText } : isDeepSeek && thinkActive && hasToolCalls ? { reasoning_content: "" } : {}),
      };
    }
    if (decoded?.kind === "field") {
      return { [decoded.field]: thinkingText };
    }
  }
  return { [isDeepSeek ? "reasoning_content" : "reasoning"]: thinkingText };
}

interface SseInspection {
  sawFrame: boolean;
  sawDone: boolean;
  transportError?: unknown;
  errorUsage?: Record<string, unknown>;
  streamError?: { readonly code: number; readonly message: string };
}

function inspectSseResponse(response: Response): { readonly response: Response; readonly state: SseInspection } {
  const state: SseInspection = { sawFrame: false, sawDone: false };
  if (!response.body) return { response, state };
  const reader = response.body.getReader();
  const decoder = new SseDecoder();
  const encoder = new TextEncoder();
  const forwardFrames = (frames: Iterable<ServerSentEvent>, out: string[]) => {
    for (const ev of frames) {
      const trimmed = ev.data.trim();
      if (!trimmed) continue;
      if (trimmed === "[DONE]") {
        state.sawFrame = true;
        state.sawDone = true;
        out.push("data: [DONE]\n\n");
        continue;
      }
      if (!trimmed.startsWith("{")) continue;
      if (ev.event === "error" || trimmed.includes('"error"')) {
        try {
          const parsed = asObject(JSON.parse(trimmed));
          const errObj = asObject(parsed?.error);
          if (parsed && (errObj || parsed.type === "error" || ev.event === "error")) {
            const usage = asObject(parsed.usage);
            if (usage) state.errorUsage = { ...state.errorUsage, ...usage };
            const code = typeof errObj?.code === "number" && errObj.code >= 400 && errObj.code < 600 ? Math.round(errObj.code) : 502;
            state.streamError = { code, message: typeof errObj?.message === "string" ? errObj.message.slice(0, 200) : "stream error" };
          }
        } catch {}
      }
      out.push(`${ev.event ? `event: ${ev.event}\n` : ""}data: ${trimmed}\n\n`);
    }
  };
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      while (true) {
        let chunk: ReadableStreamReadResult<Uint8Array>;
        try {
          chunk = await reader.read();
        } catch (err) {
          state.transportError = err;
          controller.error(err);
          return;
        }
        const out: string[] = [];
        forwardFrames(chunk.done ? decoder.end() : decoder.push(chunk.value), out);
        if (out.length > 0) controller.enqueue(encoder.encode(out.join("")));
        if (chunk.done) {
          controller.close();
          return;
        }
        if (out.length > 0) return;
      }
    },
    cancel(reason) {
      return reader.cancel(reason);
    },
  });
  return {
    response: new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers }),
    state,
  };
}

async function consumePiAiResponse(opts: {
  readonly api: "openai-completions" | "anthropic-messages";
  readonly provider: string;
  readonly providerLabel: string;
  readonly baseUrl: string;
  readonly model: string;
  readonly req: RoutedChatRequest;
  readonly res: Response;
  readonly jsonData: Record<string, unknown> | undefined;
  readonly report: StreamUsage;
  readonly emitStreamCallbacks: boolean;
}): Promise<RoutedChatAnswer> {
  const isPreReadJson = opts.jsonData !== undefined;
  let sourceResponse = opts.res;
  if (isPreReadJson) {
    const adapted = adaptJsonProxyResponseToSse(opts.res, JSON.stringify(opts.jsonData), opts.api);
    if (!adapted) throw new ProviderError(opts.providerLabel, 502, "the answer has no message");
    sourceResponse = adapted;
  }

  const inspected = inspectSseResponse(sourceResponse);
  const liveSignal = isPreReadJson ? undefined : opts.req.signal;
  const streamController = new AbortController();
  const onCallerAbort = () => {
    if (!streamController.signal.aborted) streamController.abort(liveSignal?.reason);
  };
  if (liveSignal?.aborted) streamController.abort(liveSignal.reason);
  else liveSignal?.addEventListener("abort", onCallerAbort, { once: true });

  const onProviderStreamEvent = (rawEvent: unknown) => {
    const obj = asObject(rawEvent);
    if (!obj) return;
    if (opts.api === "anthropic-messages") {
      if (typeof obj.type === "string") inspected.state.sawFrame = true;
      const src = obj.type === "message_start" ? asObject(obj.message) : obj.type === "message_delta" ? obj : undefined;
      if (typeof src?.id === "string") opts.report.id = src.id;
      Object.assign(opts.report.usage, asObject(src?.usage) ?? {});
      return;
    }
    if (typeof obj.id === "string") opts.report.id = obj.id;
    if (typeof obj.created === "number") opts.report.created = obj.created;
    const usage = asObject(obj.usage) ?? asObject(asObject(asArray(obj.choices)?.[0])?.usage);
    if (usage) Object.assign(opts.report.usage, usage);
    if (usage || Array.isArray(obj.choices)) inspected.state.sawFrame = true;
  };

  const baseModel = {
    id: opts.model,
    name: opts.model,
    baseUrl: opts.baseUrl,
    reasoning: true,
    input: ["text", "image"] as ("text" | "image")[],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 200_000,
    maxTokens: 32_768,
  };
  const sharedStreamOpts = {
    apiKey: "pi-stream",
    maxRetries: 0,
    timeoutMs: PI_STREAM_WALL_TIMEOUT_MS,
    signal: streamController.signal,
    fetch: async () => inspected.response,
    onProviderStreamEvent,
  };
  const piStream: AssistantMessageEventStream =
    opts.api === "anthropic-messages"
      ? streamAnthropicMessages(
          { ...baseModel, api: "anthropic-messages", provider: "anthropic", compat: { supportsMessageThreads: false } },
          PI_EMPTY_CONTEXT,
          { ...sharedStreamOpts, claudeCodeToolNames: false },
        )
      : streamOpenAiCompletions(
          { ...baseModel, api: "openai-completions", provider: opts.provider, compat: { supportsFinishReason: false } },
          PI_EMPTY_CONTEXT,
          sharedStreamOpts,
        );

  let finalMessage: AssistantMessage | undefined;
  let streamFailure: AssistantMessage | undefined;
  let emittedThinkingDelta = false;
  let pendingStart: AssistantMessageEvent | undefined;
  const flushPendingStart = () => {
    if (!pendingStart) return;
    const startEv = pendingStart;
    pendingStart = undefined;
    if (opts.emitStreamCallbacks) emitPiAiEvent(opts.req, startEv);
  };
  const toolStates = new Map<number, { ordinal: number; sentId: string; sentName: string; rawArgs: string }>();

  try {
    for await (const ev of piStream) {
      if (ev.type === "start") {
        pendingStart = opts.emitStreamCallbacks ? clonePiAiEvent(ev) : undefined;
      } else if (ev.type === "thinking_start") {
        const b = ev.partial.content[ev.contentIndex];
        if (b?.type === "thinking" && b.redacted) b.thinking = "";
        if (opts.emitStreamCallbacks) {
          flushPendingStart();
          emitPiAiEvent(opts.req, ev);
        }
      } else if (ev.type === "thinking_delta") {
        if (opts.emitStreamCallbacks) {
          flushPendingStart();
          if (ev.delta.length > 0) {
            emittedThinkingDelta = true;
            emitThinkingDelta(opts.req, ev.delta);
          }
          emitPiAiEvent(opts.req, ev);
        }
        liveSignal?.throwIfAborted();
      } else if (ev.type === "thinking_end") {
        if (opts.emitStreamCallbacks) flushPendingStart();
        const b = ev.partial.content[ev.contentIndex];
        let endEv: AssistantMessageEvent = ev;
        if (b?.type === "thinking") {
          if (b.redacted) {
            b.thinking = "";
            endEv = { ...ev, content: "" };
          } else if (b.thinking === "" && b.thinkingSignature) {
            const decoded = decodeThinkingSignature(b.thinkingSignature);
            if (decoded?.kind === "details") {
              const recovered = decoded.details.flatMap((d) => (d.type === "reasoning.text" && d.text.length > 0 ? [d.text] : [])).join("");
              if (recovered.length > 0) {
                b.thinking = recovered;
                endEv = { ...ev, content: recovered };
                if (opts.emitStreamCallbacks && !emittedThinkingDelta) {
                  emittedThinkingDelta = true;
                  emitThinkingDelta(opts.req, recovered);
                  emitPiAiEvent(opts.req, { type: "thinking_delta", contentIndex: ev.contentIndex, delta: recovered, partial: ev.partial });
                }
              }
            }
          }
        }
        if (opts.emitStreamCallbacks) emitPiAiEvent(opts.req, endEv);
      } else if (ev.type === "text_delta") {
        if (opts.emitStreamCallbacks) {
          flushPendingStart();
          if (ev.delta.length > 0) emitDelta(opts.req, ev.delta);
          emitPiAiEvent(opts.req, ev);
        }
        liveSignal?.throwIfAborted();
      } else if (ev.type === "toolcall_start" || ev.type === "toolcall_delta") {
        const b = ev.partial.content[ev.contentIndex];
        let st = toolStates.get(ev.contentIndex);
        if (!st) {
          st = { ordinal: toolStates.size, sentId: "", sentName: "", rawArgs: "" };
          toolStates.set(ev.contentIndex, st);
        }
        const argsDelta = ev.type === "toolcall_delta" && ev.delta.length > 0 ? ev.delta : undefined;
        if (argsDelta) st.rawArgs += argsDelta;
        const newId = b?.type === "toolCall" && b.id && !st.sentId ? b.id : undefined;
        const newName = b?.type === "toolCall" && b.name && !st.sentName ? b.name : undefined;
        if (newId) st.sentId = newId;
        if (newName) st.sentName = newName;
        if (opts.emitStreamCallbacks) {
          flushPendingStart();
          if (newId || newName || argsDelta) {
            emitToolCallDelta(opts.req, {
              index: st.ordinal,
              ...(newId ? { id: newId } : {}),
              ...(newName ? { name: newName } : {}),
              ...(argsDelta ? { argumentsDelta: argsDelta } : {}),
            });
          }
          emitPiAiEvent(opts.req, ev);
        }
        liveSignal?.throwIfAborted();
      } else if (ev.type === "done") {
        finalMessage = ev.message;
      } else if (ev.type === "error") {
        streamFailure = ev.error;
      } else if (opts.emitStreamCallbacks) {
        flushPendingStart();
        emitPiAiEvent(opts.req, ev);
      }
    }
  } finally {
    liveSignal?.removeEventListener("abort", onCallerAbort);
    if (!streamController.signal.aborted) streamController.abort();
    void piStream.result().catch(() => undefined);
  }

  if (inspected.state.errorUsage) Object.assign(opts.report.usage, inspected.state.errorUsage);
  liveSignal?.throwIfAborted();
  if (inspected.state.transportError !== undefined) {
    if (inspected.state.transportError instanceof ProviderError) throw inspected.state.transportError;
    throw new ProviderError(
      opts.providerLabel,
      0,
      inspected.state.transportError instanceof Error ? inspected.state.transportError.message : "",
    );
  }
  if (inspected.state.streamError !== undefined) {
    throw new ProviderError(opts.providerLabel, inspected.state.streamError.code, inspected.state.streamError.message);
  }
  if (!inspected.state.sawFrame) throw new ProviderError(opts.providerLabel, 502, "the stream had no frames");
  if (streamFailure || !finalMessage) {
    throw new ProviderError(opts.providerLabel, 502, (streamFailure?.errorMessage ?? "stream error").slice(0, 200));
  }
  if (
    opts.api === "openai-completions" &&
    (opts.req.turnRoutes || opts.req.liveDraft) &&
    !inspected.state.sawDone &&
    !finalMessage.rawStopReason
  ) {
    throw new ProviderError(opts.providerLabel, 502, "the stream ended early");
  }

  if (
    opts.emitStreamCallbacks &&
    (finalMessage.stopReason === "stop" ||
      finalMessage.stopReason === "length" ||
      finalMessage.stopReason === "toolUse" ||
      finalMessage.stopReason === "deferred")
  ) {
    flushPendingStart();
    emitPiAiEvent(opts.req, { type: "done", reason: finalMessage.stopReason, message: finalMessage });
  }

  const resolvedModel = finalMessage.responseModel?.trim() || opts.model;
  const textParts: string[] = [];
  const thinkingBlocks: ThinkingContent[] = [];
  const calls: Array<Record<string, unknown>> = [];

  for (let i = 0; i < finalMessage.content.length; i++) {
    const block = finalMessage.content[i];
    if (!block) continue;
    if (block.type === "text") {
      textParts.push(block.text);
    } else if (block.type === "thinking") {
      const thinkingText = block.redacted ? "" : block.thinking;
      const sig = block.thinkingSignature || undefined;
      if (thinkingText.length > 0 || sig || block.redacted) {
        thinkingBlocks.push({
          type: "thinking",
          thinking: thinkingText,
          ...(sig ? { thinkingSignature: sig } : {}),
          ...(block.redacted ? { redacted: true } : {}),
        });
      }
    } else if (block.type === "toolCall" && block.name !== "") {
      const st = toolStates.get(i);
      const args =
        opts.api === "anthropic-messages"
          ? block.argumentsError
            ? st?.rawArgs.trim() || "{}"
            : JSON.stringify(block.arguments ?? {})
          : st && st.rawArgs.length > 0
            ? st.rawArgs
            : JSON.stringify(block.arguments ?? {});
      const fallbackId = opts.api === "anthropic-messages" ? `call_${calls.length + 1}` : `call_${calls.length}`;
      calls.push({ id: block.id || fallbackId, type: "function", function: { name: block.name, arguments: args } });
    }
  }

  const text = textParts.join("");
  const outCalls = calls.length > 0 ? calls : undefined;
  return {
    text,
    ...(thinkingBlocks.length > 0 ? { thinking: thinkingBlocks } : {}),
    ...(outCalls ? { calls: outCalls } : {}),
    provider: opts.providerLabel,
    model: resolvedModel,
    ...meterChat({ provider: opts.provider, model: resolvedModel }, opts.req, text, outCalls, opts.report.usage, opts.report.created),
    cut: finalMessage.stopReason === "length",
  };
}

/** Shared OpenAI-compatible chat completions driver supporting DeepSeek, OpenRouter (with ZDR), OpenAI, Gemini, Groq, Zhipu, and Ollama. */
export async function callOpenAiCompatible(opts: {
  readonly providerId?: string;
  readonly providerLabel: string;
  readonly baseUrl: string;
  readonly model: string;
  readonly key: string;
  readonly req: RoutedChatRequest;
  readonly timeoutMs: number;
  readonly idleTimeoutMs?: number;
  readonly fetcher?: typeof fetch;
  readonly openRouterZdr?: boolean;
}): Promise<RoutedChatAnswer> {
  const fetcher = opts.fetcher ?? fetch;
  const base = opts.baseUrl.replace(/\/+$/, "");
  const provider = opts.providerId ?? PROVIDER_CATALOG.find((meta) => meta.defaultBase === base)?.id ?? "custom";
  const url = `${base}/chat/completions`;
  const wantStream = hasStreamHooks(opts.req);
  const idleTimeoutMs = opts.req.idleTimeoutMs ?? opts.idleTimeoutMs;
  const postResponse = (body: Record<string, unknown>): Promise<Response> =>
    postProviderJson({
      url,
      headers: {
        "content-type": "application/json",
        ...(opts.key ? { authorization: `Bearer ${opts.key}` } : {}),
      },
      body,
      providerLabel: opts.providerLabel,
      fetcher,
      timeoutMs: opts.timeoutMs,
      ...(idleTimeoutMs !== undefined ? { idleTimeoutMs } : {}),
      ...(opts.req.signal ? { signal: opts.req.signal } : {}),
    });

  const isDeepSeek = opts.providerLabel === "DeepSeek" || opts.baseUrl.includes("deepseek.com");
  const openRouterExplicitCache = provider === "openrouter" && /^(?:anthropic|google)\//i.test(opts.model);
  let lastUserIndex = -1;
  const systemIndices: number[] = [];
  if (openRouterExplicitCache) {
    for (let i = 0; i < opts.req.messages.length; i++) {
      const m = opts.req.messages[i];
      if (!m) continue;
      if (m.role === "user" && m.content.trim() !== "") lastUserIndex = i;
      else if (m.role === "system" && m.content.trim() !== "") systemIndices.push(i);
    }
  }
  const cachedSystemIndices = new Set(systemIndices.slice(-2));
  const detail = useHighDetail({ provider, model: opts.model }) ? "high" : undefined;
  const meta = modelMetadata({ provider, model: opts.model });
  const paramReq =
    opts.req.maxTokens === undefined && opts.req.think
      ? {
          ...opts.req,
          maxTokens: resolveCompletionMaxTokens(meta.maxTokens, undefined, undefined, meta.reasoning !== false, meta.contextWindow),
        }
      : opts.req;
  const baseBody: Record<string, unknown> = {
    model: opts.model,
    messages: opts.req.messages.map(({ images, thinking, ...message }, index) => {
      const cacheText =
        openRouterExplicitCache && message.content.trim() !== "" && (cachedSystemIndices.has(index) || index === lastUserIndex);
      const extraAssistant =
        message.role === "assistant"
          ? serializeOpenAiAssistantThinking(
              thinking,
              isDeepSeek,
              opts.req.think === true,
              Array.isArray(message.tool_calls) && message.tool_calls.length > 0,
            )
          : {};
      if (images?.length) {
        return {
          ...message,
          ...extraAssistant,
          content: [
            ...(message.content
              ? [{ type: "text", text: message.content, ...(cacheText ? { cache_control: { type: "ephemeral" } } : {}) }]
              : []),
            ...images.map((imgUrl) => ({ type: "image_url", image_url: { url: imgUrl, detail } })),
          ],
        };
      }
      if (cacheText) {
        return {
          ...message,
          ...extraAssistant,
          content: [{ type: "text", text: message.content, cache_control: { type: "ephemeral" } }],
        };
      }
      return Object.keys(extraAssistant).length > 0 ? { ...message, ...extraAssistant } : message;
    }),
    ...(wantStream ? { stream: true } : {}),
    ...(wantStream && provider === "openai" ? { stream_options: { include_usage: true } } : {}),
    ...chatParameters({ provider, model: opts.model }, paramReq),
    ...(opts.req.user
      ? isDeepSeek
        ? { user_id: opts.req.user }
        : provider === "openrouter"
          ? { user: opts.req.user, session_id: opts.req.user.slice(0, 256) }
          : { user: opts.req.user }
      : {}),
    ...(opts.req.json ? { response_format: { type: "json_object" } } : {}),
    ...(opts.req.tools && opts.req.tools.length > 0 ? { tools: opts.req.tools, tool_choice: "auto" } : {}),
    ...(opts.openRouterZdr ? { provider: { zdr: true, data_collection: "deny" } } : {}),
  };

  const parse = (
    res: Response,
    answer: Record<string, unknown> | undefined,
    report: StreamUsage,
    req: RoutedChatRequest,
  ): Promise<RoutedChatAnswer> =>
    consumePiAiResponse({
      api: "openai-completions",
      provider,
      providerLabel: opts.providerLabel,
      baseUrl: base,
      model: opts.model,
      req,
      res,
      jsonData: answer,
      report,
      emitStreamCallbacks: wantStream,
    });
  const req = opts.req.billing ? { ...opts.req, billing: billingAttempt(opts.req.billing) } : opts.req;
  const attempt = (body: Record<string, unknown>, compatibility = false) =>
    sendChatAttempt({ provider, label: opts.providerLabel, model: opts.model, req, body, send: postResponse, parse, compatibility });
  if (!isDeepSeek) return attempt(baseBody);
  if (opts.req.think) {
    try {
      return await attempt(baseBody);
    } catch (err) {
      if (!(err instanceof ProviderError) || err.status !== 400 || !/thinking|reasoning_effort/i.test(err.said) || contextRejected(err))
        throw err;
      const fallbackBody = { ...baseBody };
      delete fallbackBody.thinking;
      delete fallbackBody.reasoning_effort;
      return attempt(fallbackBody, true);
    }
  }
  try {
    return await attempt({ ...baseBody, thinking: { type: "disabled" } });
  } catch (err) {
    if (!(err instanceof ProviderError) || err.status !== 400 || !/thinking|reasoning_effort/i.test(err.said) || contextRejected(err))
      throw err;
    return attempt({ ...baseBody, reasoning_effort: meta.thinkingLevelMap?.off ?? "low" }, true);
  }
}

export async function callAnthropic(opts: {
  readonly baseUrl: string;
  readonly model: string;
  readonly key: string;
  readonly req: RoutedChatRequest;
  readonly timeoutMs: number;
  readonly idleTimeoutMs?: number;
  readonly fetcher: typeof fetch;
}): Promise<RoutedChatAnswer> {
  const wantStream = hasStreamHooks(opts.req);
  const systemParts: string[] = [];
  const messages: Array<{ role: "user" | "assistant"; content: string | Array<Record<string, unknown>> }> = [];
  for (const m of opts.req.messages) {
    if (m.role === "system") {
      if (m.content.trim() !== "") systemParts.push(m.content);
      continue;
    }
    if (m.role === "assistant") {
      const rawCalls = asArray(m.tool_calls);
      const hasThinking = Boolean(m.thinking && m.thinking.length > 0);
      if (hasThinking || (rawCalls && rawCalls.length > 0)) {
        const blocks: Array<Record<string, unknown>> = [];
        for (const tb of m.thinking ?? []) {
          if (tb.redacted && tb.thinkingSignature) {
            blocks.push({ type: "redacted_thinking", data: tb.thinkingSignature });
          } else if (tb.thinkingSignature && tb.thinkingSignature.trim() !== "") {
            blocks.push({ type: "thinking", thinking: tb.thinking, signature: tb.thinkingSignature });
          } else if (tb.thinking.trim() !== "") {
            blocks.push({ type: "text", text: tb.thinking });
          }
        }
        if (m.content.trim() !== "") blocks.push({ type: "text", text: m.content });
        for (const rawCall of rawCalls ?? []) {
          const callObj = asObject(rawCall);
          const fnObj = asObject(callObj?.function);
          const id = typeof callObj?.id === "string" && callObj.id.trim() !== "" ? callObj.id : "call_0";
          const name = typeof fnObj?.name === "string" ? fnObj.name : "";
          if (!name) continue;
          let parsedInput: Record<string, unknown> = {};
          if (typeof fnObj?.arguments === "string" && fnObj.arguments.trim() !== "") {
            try {
              parsedInput = asObject(JSON.parse(fnObj.arguments)) ?? {};
            } catch {
              parsedInput = {};
            }
          } else if (asObject(fnObj?.arguments)) {
            parsedInput = asObject(fnObj?.arguments) ?? {};
          }
          blocks.push({ type: "tool_use", id, name, input: parsedInput });
        }
        messages.push({ role: "assistant", content: blocks.length > 0 ? blocks : m.content });
      } else {
        messages.push({ role: "assistant", content: m.content });
      }
      continue;
    }
    const content = m.images?.length
      ? [
          ...(m.content ? [{ type: "text", text: m.content }] : []),
          ...m.images.map((url) => ({
            type: "image",
            source: { type: "base64", media_type: url.slice(5, url.indexOf(";")), data: url.slice(url.indexOf(",") + 1) },
          })),
        ]
      : m.content;
    if (m.role === "tool" && typeof m.tool_call_id === "string" && m.tool_call_id.trim() !== "") {
      const resultBlock = {
        type: "tool_result",
        tool_use_id: m.tool_call_id,
        content,
      };
      const prev = messages.at(-1);
      if (prev && prev.role === "user" && Array.isArray(prev.content)) {
        prev.content.push(resultBlock);
      } else {
        messages.push({ role: "user", content: [resultBlock] });
      }
      continue;
    }
    messages.push({ role: "user", content });
  }
  if (opts.req.json) systemParts.push("Respond strictly with a single valid JSON object and no surrounding prose.");
  const anthropicTools: Array<Record<string, unknown>> = (opts.req.tools ?? []).flatMap((rawTool) => {
    const tObj = asObject(rawTool);
    const fn = asObject(tObj?.function);
    const name = typeof fn?.name === "string" ? fn.name.trim() : "";
    if (!name) return [];
    const schema = asObject(fn?.parameters) ?? { type: "object", properties: {} };
    return [
      {
        name,
        ...(typeof fn?.description === "string" && fn.description.trim() !== "" ? { description: fn.description } : {}),
        input_schema: schema.type ? schema : { type: "object", ...schema },
      },
    ];
  });
  const lastTool = anthropicTools.at(-1);
  if (lastTool) {
    anthropicTools[anthropicTools.length - 1] = { ...lastTool, cache_control: { type: "ephemeral" } };
  }
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i];
    if (msg?.role !== "user") continue;
    if (typeof msg.content === "string") {
      if (msg.content.trim() === "") continue;
      msg.content = [{ type: "text", text: msg.content, cache_control: { type: "ephemeral" } }];
      break;
    }
    let attached = false;
    for (let j = msg.content.length - 1; j >= 0; j--) {
      const block = msg.content[j];
      if (!block) continue;
      if (block.type === "text" && (typeof block.text !== "string" || block.text.trim() === "")) continue;
      msg.content[j] = { ...block, cache_control: { type: "ephemeral" } };
      attached = true;
      break;
    }
    if (attached) break;
  }
  const systemText = systemParts.join("\n\n");
  const anthropicMeta = modelMetadata({ provider: "anthropic", model: opts.model });
  const maxTokens = resolveCompletionMaxTokens(
    anthropicMeta.maxTokens,
    opts.req.maxTokens,
    undefined,
    opts.req.think === true && anthropicMeta.reasoning !== false,
    anthropicMeta.contextWindow,
  );
  const adaptive = /^claude-(sonnet|haiku|opus)-5-5$/.test(opts.model);
  const thinkingBudget = !adaptive && opts.req.think && maxTokens >= 4_096 ? Math.min(8_192, Math.floor(maxTokens / 2)) : 0;
  const requestBody: Record<string, unknown> = {
    model: opts.model,
    max_tokens: opts.req.turnRoutes ? maxTokens : maxTokens + thinkingBudget,
    ...(wantStream ? { stream: true } : {}),
    ...(systemText !== "" ? { system: [{ type: "text", text: systemText, cache_control: { type: "ephemeral" } }] } : {}),
    ...(anthropicTools.length > 0 ? { tools: anthropicTools } : {}),
    ...(thinkingBudget >= 1_024 ? { thinking: { type: "enabled", budget_tokens: thinkingBudget } } : {}),
    ...(adaptive && !opts.req.think ? { output_config: { effort: "low" } } : {}),
    ...(opts.model === "claude-sonnet-5-5" && !opts.req.think ? { thinking: { type: "between_tools" } } : {}),
    ...(opts.model === "claude-haiku-5-5" && !opts.req.think ? { thinking: { type: "disabled" } } : {}),
    messages: messages.length > 0 ? messages : [{ role: "user", content: "" }],
  };
  const base = opts.baseUrl.replace(/\/+$/, "");
  const idleTimeoutMs = opts.req.idleTimeoutMs ?? opts.idleTimeoutMs;
  const send = (body: Record<string, unknown>) =>
    postProviderJson({
      url: `${base}/v1/messages`,
      headers: {
        "content-type": "application/json",
        "x-api-key": opts.key,
        "anthropic-version": "2023-06-01",
      },
      body,
      providerLabel: "Anthropic",
      fetcher: opts.fetcher,
      timeoutMs: opts.timeoutMs,
      ...(idleTimeoutMs !== undefined ? { idleTimeoutMs } : {}),
      ...(opts.req.signal ? { signal: opts.req.signal } : {}),
    });
  const parse = (
    res: Response,
    answer: Record<string, unknown> | undefined,
    report: StreamUsage,
    req: RoutedChatRequest,
  ): Promise<RoutedChatAnswer> =>
    consumePiAiResponse({
      api: "anthropic-messages",
      provider: "anthropic",
      providerLabel: "Anthropic",
      baseUrl: base,
      model: opts.model,
      req,
      res,
      jsonData: answer,
      report,
      emitStreamCallbacks: wantStream,
    });
  const attempt = (body: Record<string, unknown>, compatibility = false) =>
    sendChatAttempt({ provider: "anthropic", label: "Anthropic", model: opts.model, req: opts.req, body, send, parse, compatibility });
  try {
    return await attempt(requestBody);
  } catch (err) {
    if (
      !(err instanceof ProviderError) ||
      err.status !== 400 ||
      thinkingBudget < 1024 ||
      !/thinking|budget_tokens/i.test(err.said) ||
      contextRejected(err)
    )
      throw err;
    const fallbackBody: Record<string, unknown> = { ...requestBody, max_tokens: maxTokens };
    delete fallbackBody.thinking;
    return attempt(fallbackBody, true);
  }
}

export interface OpenAiChatCompleterOptions {
  readonly billing?: AiBilling;
  readonly onDelta?: (delta: string) => void;
  readonly onThinkingDelta?: (delta: string) => void;
  readonly onToolCallDelta?: (delta: RoutedToolCallDelta) => void;
  readonly onPiAiEvent?: (event: AssistantMessageEvent) => void;
}

export interface OpenAiChatCompleter {
  readonly provider: string;
  readonly model: string;
  readonly metersAttempts: true;
  chat(req: RoutedChatRequest, key: string, opts?: AiBilling | OpenAiChatCompleterOptions): Promise<RoutedChatAnswer>;
}

function isAiBillingOption(value: AiBilling | OpenAiChatCompleterOptions | undefined): value is AiBilling {
  return value !== undefined && "ledger" in value;
}

export function openAiCompleter(
  base: string,
  model: Live<string>,
  timeoutMs: Live<number>,
  fetcher: typeof fetch = fetch,
): OpenAiChatCompleter {
  const providerLabel = "DeepSeek";
  return {
    provider: providerLabel,
    metersAttempts: true,
    get model() {
      return readLive(model);
    },
    async chat(req, key, opts) {
      const billing = isAiBillingOption(opts) ? opts : opts?.billing;
      const onDelta = !isAiBillingOption(opts) && opts?.onDelta ? opts.onDelta : req.onDelta;
      const onThinkingDelta = !isAiBillingOption(opts) && opts?.onThinkingDelta ? opts.onThinkingDelta : req.onThinkingDelta;
      const onToolCallDelta = !isAiBillingOption(opts) && opts?.onToolCallDelta ? opts.onToolCallDelta : req.onToolCallDelta;
      const onPiAiEvent = !isAiBillingOption(opts) && opts?.onPiAiEvent ? opts.onPiAiEvent : req.onPiAiEvent;
      const baseMs = readLive(timeoutMs);
      const effectiveTimeoutMs = req.timeoutMs && req.timeoutMs > 0 ? Math.max(baseMs, req.timeoutMs) : baseMs;
      return callOpenAiCompatible({
        providerLabel,
        providerId: "deepseek",
        baseUrl: base,
        model: readLive(model),
        key,
        req: {
          ...req,
          ...(billing ? { billing } : {}),
          ...(onDelta ? { onDelta } : {}),
          ...(onThinkingDelta ? { onThinkingDelta } : {}),
          ...(onToolCallDelta ? { onToolCallDelta } : {}),
          ...(onPiAiEvent ? { onPiAiEvent } : {}),
        },
        timeoutMs: effectiveTimeoutMs,
        fetcher,
      });
    },
  };
}

export function deepseekProber(base: string, fetcher: typeof fetch = fetch): Prober {
  return bearerProber("DeepSeek", `${base.replace(/\/+$/, "")}/user/balance`, fetcher, parseDeepSeekBalance);
}
