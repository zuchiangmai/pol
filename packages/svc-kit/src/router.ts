import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  type AssistantMessage,
  type AssistantMessageEvent,
  type AssistantMessageEventStream,
  contentText,
  type ImageContent,
  type Message,
  type Model,
  normalizeContext,
  parseToolCallArguments,
  type TextContent,
  type ThinkingContent,
  type Tool,
} from "@earendil-works/pi-ai";
import { stream as streamAnthropicMessages } from "@earendil-works/pi-ai/api/anthropic-messages";
import { stream as streamOpenAiCompletions } from "@earendil-works/pi-ai/api/openai-completions";
import { decodeThinkingSignature } from "@earendil-works/pi-ai/api/openai-completions-reasoning";
import { SseDecoder } from "@earendil-works/pi-ai/utils/sse";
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

/** Pi uses this origin on replay. A symbol survives object spreads without entering JSON or token estimates. */
export const assistantOrigin = Symbol("assistantOrigin");
const piMessage = Symbol("piMessage");

export function routedMessage(original: Message, view: RoutedChatMessage): RoutedChatMessage {
  return Object.defineProperty(view, piMessage, { value: original });
}

/** Chat message payload shared across routed LLM providers. */
export interface RoutedChatMessage {
  readonly role: string;
  readonly content: string;
  readonly images?: readonly string[];
  readonly thinking?: readonly ThinkingContent[];
  readonly tool_calls?: unknown;
  readonly tool_call_id?: string;
  readonly [assistantOrigin]?: Pick<AssistantMessage, "provider" | "api" | "model">;
  readonly [piMessage]?: Message;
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
  readonly onThinkingDelta?: (delta: string, signature?: string) => void;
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
      const isolate = candidates.length > 1 && hasStreamHooks(req) && !req.liveDraft;
      try {
        const pending: AssistantMessageEvent[] = [];
        let committed = false;
        const commit = () => {
          for (const event of pending) {
            req.signal?.throwIfAborted();
            req.onPiAiEvent?.(event);
          }
          pending.length = 0;
          committed = true;
        };
        const onPiAiEvent = (event: AssistantMessageEvent) => {
          if (!committed && req.liveDraft && event.type === "text_delta" && event.delta.trim()) commit();
          if (committed) req.onPiAiEvent?.(event);
          else {
            if (event.type === "start") pending.length = 0;
            pending.push(structuredClone(event));
          }
        };
        const ignore = () => {};
        const answer = await this.invokeTarget(
          target,
          {
            ...request,
            ...(lastErr && request.billing ? { billing: billingAttempt(request.billing, "fallback") } : {}),
            ...(isolate ? { onDelta: ignore, onThinkingDelta: ignore, onToolCallDelta: ignore } : {}),
            ...(req.onPiAiEvent && (candidates.length > 1 || req.turnRoutes) ? { onPiAiEvent } : {}),
          },
          key,
        );
        req.signal?.throwIfAborted();
        if (req.turnRoutes && !answer.text.trim() && !answer.calls?.length && !answer.cut) {
          lastErr = new SvcFailure("busy", "The model returned no answer.", { kind: "empty_answer" });
          continue;
        }
        state?.worked();
        if (answer.cut) req.turnRoutes?.delete(slot);
        else req.turnRoutes?.set(slot, target);
        commit();
        if (isolate) {
          for (const block of answer.thinking ?? []) {
            if (block.thinking && !req.signal?.aborted) req.onThinkingDelta?.(block.thinking);
          }
          if (answer.text && !req.signal?.aborted) req.onDelta?.(answer.text);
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

const PI_STREAM_WALL_TIMEOUT_MS = 3_600_000;

function hasStreamHooks(req: RoutedChatRequest): boolean {
  return (
    typeof req.onDelta === "function" ||
    typeof req.onThinkingDelta === "function" ||
    typeof req.onToolCallDelta === "function" ||
    typeof req.onPiAiEvent === "function"
  );
}

async function sendChatAttempt(options: Parameters<typeof chatAttempt>[0]): Promise<RoutedChatAnswer> {
  const { signal, onDelta, onAttempt, liveDraft, onPiAiEvent } = options.req;
  signal?.throwIfAborted();
  let started = false;
  let visible = false;
  let leading = "";
  const trackVisible = Boolean(onDelta || onPiAiEvent);
  const req =
    trackVisible && (liveDraft || onAttempt)
      ? {
          ...options.req,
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
      : options.req;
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

interface ChatDriver {
  readonly baseUrl: string;
  readonly model: string;
  readonly key: string;
  readonly req: RoutedChatRequest;
  readonly timeoutMs: number;
  readonly idleTimeoutMs?: number;
  readonly fetcher?: typeof fetch;
}

interface Target extends ChatDriver {
  readonly api: "anthropic-messages" | "openai-completions";
  readonly provider: string;
  readonly label: string;
  readonly openRouterZdr?: boolean;
}

export function routedAssistantContent(text: string, thinking?: readonly ThinkingContent[], calls?: unknown): AssistantMessage["content"] {
  const content: AssistantMessage["content"] = [...(thinking ?? [])];
  if (text) content.push({ type: "text", text });
  for (const item of asArray(calls) ?? []) {
    const raw = asObject(item);
    const fn = asObject(raw?.function);
    if (typeof fn?.name !== "string" || !fn.name) continue;
    content.push({
      type: "toolCall",
      id: typeof raw?.id === "string" && raw.id ? raw.id : `call_${content.length}`,
      name: fn.name,
      ...parseToolCallArguments(typeof fn.arguments === "string" ? fn.arguments : JSON.stringify(fn.arguments)),
      ...(typeof raw?.thoughtSignature === "string" && { thoughtSignature: raw.thoughtSignature }),
    });
  }
  return content;
}

function transcript({ req, api, provider, model }: Target) {
  const tools: Tool[] = [];
  for (const item of req.tools ?? []) {
    const fn = asObject(asObject(item)?.function);
    if (typeof fn?.name === "string")
      tools.push({
        name: fn.name,
        description: typeof fn.description === "string" ? fn.description : "",
        parameters: asObject(fn.parameters) ?? { type: "object", properties: {} },
      });
  }
  const messages: Message[] = [];
  const names = new Map<string, string>();
  for (const m of req.messages) {
    const native = m[piMessage];
    if (native) {
      messages.push(native);
      if (native.role === "assistant") for (const block of native.content) if (block.type === "toolCall") names.set(block.id, block.name);
    } else if (m.role === "system") {
      if (m.content.trim()) messages.push({ role: "system", content: m.content, timestamp: 0 });
    } else if (m.role === "assistant") {
      const content = routedAssistantContent(m.content, m.thinking, m.tool_calls);
      for (const block of content) if (block.type === "toolCall") names.set(block.id, block.name);
      messages.push({
        role: "assistant",
        content,
        provider: m[assistantOrigin]?.provider ?? provider,
        api: m[assistantOrigin]?.api ?? api,
        model: m[assistantOrigin]?.model ?? model,
        timestamp: 0,
        stopReason: "stop",
        usage: {
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 0,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
      });
    } else {
      const content: (TextContent | ImageContent)[] = [];
      if (m.content) content.push({ type: "text", text: m.content });
      for (const url of m.images ?? []) {
        content.push({ type: "image", mimeType: url.slice(5, url.indexOf(";")), data: url.slice(url.indexOf(",") + 1) });
      }
      if (m.role === "tool" && m.tool_call_id) {
        messages.push({
          role: "toolResult",
          toolCallId: m.tool_call_id,
          toolName: names.get(m.tool_call_id) ?? "",
          content,
          isError: false,
          timestamp: 0,
        });
      } else {
        messages.push({ role: "user", content: m.images?.length ? content : m.content, timestamp: 0 });
      }
    }
  }
  if (api === "anthropic-messages" && req.json)
    messages.push({ role: "system", content: "Respond strictly with a single valid JSON object and no surrounding prose.", timestamp: 0 });
  return normalizeContext({ messages, tools });
}

function payloadFor(target: Target, raw: unknown, compatibility: boolean) {
  const { req, provider, model, api } = target;
  const meta = modelMetadata(target);
  const params = asObject(raw);
  const messages = (asArray(params?.messages) ?? []).map((m) => asObject(m) ?? {});
  const body: Record<string, unknown> = {
    model,
    messages,
    ...(params?.tools ? { tools: params.tools } : {}),
    ...(hasStreamHooks(req) && { stream: true }),
  };
  if (api === "anthropic-messages") {
    if (params?.system) body.system = params.system;
    if (!messages.length) messages.push({ role: "user", content: "" });
    for (const message of messages) {
      if (!Array.isArray(message.content)) continue;
      for (const block of message.content) {
        if (block.type === "tool_result" && block.is_error === false) delete block.is_error;
      }
      const [single] = message.content;
      if (message.role === "assistant" && message.content.length === 1 && single?.type === "text") message.content = single.text;
    }
    const lastUser = messages.findLast((m) => m.role === "user");
    if (lastUser && typeof lastUser.content === "string" && lastUser.content.trim()) {
      lastUser.content = [{ type: "text", text: lastUser.content, cache_control: { type: "ephemeral" } }];
    }
    const maxTokens = resolveCompletionMaxTokens(
      meta.maxTokens,
      req.maxTokens,
      undefined,
      req.think === true && meta.reasoning !== false,
      meta.contextWindow,
    );
    const adaptive = /^claude-(sonnet|haiku|opus)-5-5$/.test(model);
    const budget = !adaptive && req.think && !compatibility && maxTokens >= 4096 ? Math.min(8192, Math.floor(maxTokens / 2)) : 0;
    body.max_tokens = req.turnRoutes ? maxTokens : maxTokens + budget;
    if (budget) body.thinking = { type: "enabled", budget_tokens: budget };
    if (adaptive && !req.think) {
      body.output_config = { effort: "low" };
      if (model === "claude-sonnet-5-5") body.thinking = { type: "between_tools" };
      if (model === "claude-haiku-5-5") body.thinking = { type: "disabled" };
    }
    return body;
  }
  const deepSeek = provider === "deepseek";
  const openRouter = provider === "openrouter";
  const detail = useHighDetail(target);
  const cache = openRouter && /^(?:anthropic|google)\//i.test(model);
  const system = messages.filter((m) => m.role === "system" && typeof m.content === "string" && m.content.trim()).slice(-2);
  const last = messages.findLast(
    (m) => m.role === "user" && (Array.isArray(m.content) || (typeof m.content === "string" && m.content.trim())),
  );
  for (const message of messages) {
    const mark = cache && (last === message || system.includes(message));
    if (mark && typeof message.content === "string") message.content = [{ type: "text", text: message.content }];
    if (Array.isArray(message.content))
      for (const block of message.content) {
        if (mark && block.type === "text") block.cache_control = { type: "ephemeral" };
        if (detail && block.type === "image_url") block.image_url.detail = "high";
      }
  }
  const config =
    req.maxTokens === undefined && req.think
      ? {
          ...req,
          maxTokens: resolveCompletionMaxTokens(meta.maxTokens, undefined, undefined, meta.reasoning !== false, meta.contextWindow),
        }
      : req;
  Object.assign(body, chatParameters(target, config));
  if (req.user) {
    body[deepSeek ? "user_id" : "user"] = req.user;
    if (openRouter) body.session_id = req.user.slice(0, 256);
  }
  if (req.json) body.response_format = { type: "json_object" };
  if (body.tools) body.tool_choice = "auto";
  if (body.stream && provider === "openai") body.stream_options = { include_usage: true };
  if (target.openRouterZdr) body.provider = { zdr: true, data_collection: "deny" };
  if (deepSeek && !req.think) body.thinking = { type: "disabled" };
  if (compatibility) {
    delete body.thinking;
    if (req.think) delete body.reasoning_effort;
    else body.reasoning_effort = meta.thinkingLevelMap?.off ?? "low";
  }
  return body;
}

const STREAM_TRAILER_BYTES = 64 * 1024;

function streamTrace() {
  let transportError: unknown;
  const tail = Buffer.alloc(STREAM_TRAILER_BYTES);
  let cursor = 0;
  let full = false;
  return {
    observe(res: Response) {
      if (!res.body) return res;
      let prefix = Buffer.alloc(0);
      const tap = new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, out) {
          const bytes = chunk.subarray(-tail.length);
          const n = Math.min(bytes.length, tail.length - cursor);
          tail.set(bytes.subarray(0, n), cursor);
          tail.set(bytes.subarray(n));
          full ||= cursor + bytes.length >= tail.length;
          cursor = (cursor + bytes.length) % tail.length;

          const data = prefix.length ? Buffer.concat([prefix, chunk]) : Buffer.from(chunk.buffer, chunk.byteOffset, chunk.length);
          const line = data.lastIndexOf(10) + 1;
          const last = data.length - line < 16 ? data.toString("latin1", line) : "";
          const end = last && ("data:".startsWith(last) || /^data:[ \t]*\r?$/.test(last)) ? line : data.length;
          prefix = Buffer.from(data.subarray(end));
          let start = 0;
          for (let i = data.indexOf("data:"); i >= 0 && i < end; i = data.indexOf("data:", i + 5)) {
            if (i > 0 && data[i - 1] !== 10) continue;
            const next = data.indexOf(10, i);
            if (next < 0 || next - i > 16 || !/^data:\s*$/.test(data.toString("latin1", i, next))) continue;
            if (i > start) out.enqueue(data.subarray(start, i));
            start = next + 1;
          }
          if (start < end) out.enqueue(data.subarray(start, end));
        },
        flush(out) {
          if (prefix.length) out.enqueue(prefix);
        },
      });
      void res.body.pipeTo(tap.writable).catch((error) => {
        transportError = error;
      });
      return new Response(tap.readable, { status: res.status, headers: res.headers });
    },
    check(target: Target, report: StreamUsage, msg: AssistantMessage) {
      const failed = msg.stopReason === "error" || msg.stopReason === "aborted";
      const needsDone = target.api === "openai-completions" && !msg.rawStopReason && (target.req.turnRoutes || target.req.liveDraft);
      if (!failed && !needsDone) return;
      if (transportError instanceof ProviderError) throw transportError;
      if (transportError) throw new ProviderError(target.label, 0, transportError instanceof Error ? transportError.message : "");
      const decoder = new SseDecoder();
      const frames = [...(full ? decoder.push(tail.subarray(cursor)) : []), ...decoder.push(tail.subarray(0, cursor)), ...decoder.end()];
      for (const ev of frames) {
        if (ev.data.trim() === "[DONE]" && !failed) return;
        if (ev.event !== "error" && !ev.data.includes('"error"')) continue;
        let parsed: Record<string, unknown> | undefined;
        try {
          parsed = asObject(JSON.parse(ev.data));
        } catch {
          continue;
        }
        const error = asObject(parsed?.error);
        if (!error && ev.event !== "error" && parsed?.type !== "error") continue;
        Object.assign(report.usage, asObject(parsed?.usage));
        const code = typeof error?.code === "number" && error.code >= 400 && error.code < 600 ? Math.round(error.code) : 502;
        throw new ProviderError(target.label, code, typeof error?.message === "string" ? error.message.slice(0, 200) : "stream error");
      }
      throw new ProviderError(target.label, 502, (msg.errorMessage ?? "the stream ended early").slice(0, 200));
    },
  };
}

async function consumePiStream(
  target: Target,
  req: RoutedChatRequest,
  stream: AssistantMessageEventStream,
  report: StreamUsage,
  trace: ReturnType<typeof streamTrace>,
) {
  const tools = new Map<number, { index: number; id?: string; name?: string; args: string }>();
  let thinking = false;
  for await (const event of stream) {
    if (event.type === "error" || event.type === "done") break;
    if (req.signal?.aborted) continue;
    let ev = event;
    if (ev.type === "thinking_start" || ev.type === "thinking_end") {
      const block = ev.partial.content[ev.contentIndex];
      if (block?.type === "thinking" && block.redacted) {
        block.thinking = "";
        if (ev.type === "thinking_end") ev = { ...ev, content: "" };
      } else if (ev.type === "thinking_end" && block?.type === "thinking" && !block.thinking && block.thinkingSignature) {
        const replay = decodeThinkingSignature(block.thinkingSignature);
        if (replay?.kind === "details") {
          block.thinking = replay.details.flatMap((d) => (d.type === "reasoning.text" ? [d.text] : [])).join("");
          ev = { ...ev, content: block.thinking };
          if (!thinking && block.thinking) {
            thinking = true;
            req.onThinkingDelta?.(block.thinking);
            req.onPiAiEvent?.({ type: "thinking_delta", contentIndex: ev.contentIndex, delta: block.thinking, partial: ev.partial });
          }
        }
      }
    }
    if (ev.type === "thinking_delta" && ev.delta) {
      thinking = true;
      req.onThinkingDelta?.(ev.delta);
    }
    if (ev.type === "text_delta" && ev.delta) req.onDelta?.(ev.delta);
    if (ev.type === "toolcall_start" || ev.type === "toolcall_delta") {
      const block = ev.partial.content[ev.contentIndex];
      const state = tools.get(ev.contentIndex) ?? { index: tools.size, args: "" };
      tools.set(ev.contentIndex, state);
      const id = block?.type === "toolCall" && !state.id ? block.id : undefined;
      const name = block?.type === "toolCall" && !state.name ? block.name : undefined;
      const argumentsDelta = ev.type === "toolcall_delta" ? ev.delta : undefined;
      if (id) state.id = id;
      if (name) state.name = name;
      if (argumentsDelta) state.args += argumentsDelta;
      if (id || name || argumentsDelta)
        req.onToolCallDelta?.({ index: state.index, ...(id && { id }), ...(name && { name }), ...(argumentsDelta && { argumentsDelta }) });
    }
    if (!req.signal?.aborted) req.onPiAiEvent?.(ev);
  }
  const msg = await stream.result();
  trace.check(target, report, msg);
  const model = msg.responseModel?.trim() || target.model;
  const text = contentText(msg.content, "");
  const thoughts = msg.content.filter((b) => b.type === "thinking").filter((b) => b.thinking || b.thinkingSignature || b.redacted);
  const calls = msg.content.flatMap((block, index) => {
    if (block.type !== "toolCall" || !block.name) return [];
    const state = tools.get(index);
    const args = target.api === "openai-completions" || block.argumentsError ? state?.args : undefined;
    const ordinal = (state?.index ?? 0) + (target.api === "anthropic-messages" ? 1 : 0);
    return [
      {
        id: block.id || `call_${ordinal}`,
        type: "function",
        function: { name: block.name, arguments: args || JSON.stringify(block.arguments) },
      },
    ];
  });
  if (msg.stopReason !== "error" && msg.stopReason !== "aborted" && msg.stopReason !== "pending" && !req.signal?.aborted)
    req.onPiAiEvent?.({ type: "done", reason: msg.stopReason, message: msg });
  return {
    text,
    ...(thoughts.length ? { thinking: thoughts } : {}),
    ...(calls.length ? { calls } : {}),
    provider: target.label,
    model,
    ...meterChat({ provider: target.provider, model }, req, text, calls.length ? calls : undefined, report.usage, report.created),
    cut: msg.stopReason === "length",
  };
}

async function attemptPi(target: Target, compatibility = false): Promise<RoutedChatAnswer> {
  const { req, label, provider, model, api, baseUrl } = target;
  req.signal?.throwIfAborted();
  const meta = modelMetadata(target);
  const context = transcript(target);
  const spec: Omit<Model<Target["api"]>, "api" | "compat"> = {
    id: model,
    name: model,
    provider,
    baseUrl,
    reasoning: meta.reasoning !== false,
    input: ["text", "image"],
    cost: meta.cost ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: meta.contextWindow ?? 128_000,
    maxTokens: meta.maxTokens ?? 32_768,
  };
  let attempt: Promise<RoutedChatAnswer> | undefined;
  let body: Record<string, unknown>;
  let report: StreamUsage;
  let sawFrame = false;
  const trace = streamTrace();
  const stop = new AbortController();
  const signal = req.signal ? AbortSignal.any([req.signal, stop.signal]) : stop.signal;
  const idleTimeoutMs = req.idleTimeoutMs ?? target.idleTimeoutMs;
  const opts = {
    apiKey: target.key || "unused",
    maxRetries: 0,
    signal: stop.signal,
    timeoutMs: PI_STREAM_WALL_TIMEOUT_MS,
    onPayload(payload: unknown) {
      body = payloadFor(target, payload, compatibility);
      return { ...body, stream: true };
    },
    onProviderStreamEvent(raw: unknown) {
      const frame = asObject(raw);
      if (!frame) return;
      const source = asObject(frame.message) ?? frame;
      if (typeof source.id === "string") report.id = source.id;
      if (typeof source.created === "number") report.created = source.created;
      const usage = asObject(source.usage) ?? asObject(asObject(asArray(source.choices)?.[0])?.usage);
      if (usage) Object.assign(report.usage, usage);
      if (usage || Array.isArray(source.choices) || typeof frame.type === "string") sawFrame = true;
    },
    fetch: (url: string | URL | Request) =>
      new Promise<Response>((accept, reject) => {
        if (attempt) return reject(new ProviderError(label, 502, "duplicate upstream request"));
        const headers =
          api === "anthropic-messages"
            ? { "content-type": "application/json", "x-api-key": target.key, "anthropic-version": "2023-06-01" }
            : { "content-type": "application/json", ...(target.key ? { authorization: `Bearer ${target.key}` } : {}) };
        attempt = sendChatAttempt({
          provider,
          label,
          model,
          req,
          body,
          compatibility,
          send: (request) =>
            fetchWithSplitTimeouts(
              url,
              { method: "POST", headers, body: JSON.stringify(request) },
              {
                providerLabel: label,
                headerTimeoutMs: target.timeoutMs,
                ...(target.fetcher ? { fetcher: target.fetcher } : {}),
                signal,
                ...(idleTimeoutMs !== undefined ? { idleTimeoutMs } : {}),
              },
            ),
          async parse(res, data, usage, observed) {
            report = usage;
            const input = data ? adaptJsonProxyResponseToSse(res, data, api) : trace.observe(res);
            if (!input) throw new ProviderError(label, 502, "the answer has no message");
            accept(input);
            const answer = await consumePiStream(target, observed, stream, usage, trace);
            if (!sawFrame) throw new ProviderError(label, 502, "the stream had no frames");
            return answer;
          },
        });
        void attempt.catch((error) => {
          stop.abort();
          reject(error);
        });
      }),
  };
  const stream: AssistantMessageEventStream =
    api === "anthropic-messages"
      ? streamAnthropicMessages(
          { ...spec, api, compat: { supportsMessageThreads: false, supportsEagerToolInputStreaming: false } },
          context,
          { ...opts, claudeCodeToolNames: false },
        )
      : streamOpenAiCompletions(
          {
            ...spec,
            api,
            compat: {
              supportsDeveloperRole: false,
              supportsMidConvoSystemMessages: true,
              supportsFinishReason: false,
              requiresReasoningContentOnAssistantMessages: provider === "deepseek" && !!req.think,
            },
          },
          context,
          opts,
        );
  const result = await stream.result();
  if (!attempt) {
    req.signal?.throwIfAborted();
    throw new ProviderError(label, 502, (result.errorMessage ?? "the model request failed").slice(0, 200));
  }
  return attempt;
}

async function routedProvider(target: Target) {
  const { req, model, provider } = target;
  if (req.billing) target = { ...target, req: { ...req, billing: billingAttempt(req.billing) } };
  try {
    return await attemptPi(target);
  } catch (err) {
    if (!(err instanceof ProviderError) || err.status !== 400 || contextRejected(err)) throw err;
    const retry =
      provider === "deepseek"
        ? /thinking|reasoning_effort/i.test(err.said)
        : target.api === "anthropic-messages" &&
          req.think &&
          !/^claude-(sonnet|haiku|opus)-5-5$/.test(model) &&
          (req.maxTokens ?? Infinity) >= 4096 &&
          /thinking|budget_tokens/i.test(err.said);
    if (!retry) throw err;
    return attemptPi(target, true);
  }
}

export function callOpenAiCompatible(
  opts: ChatDriver & { readonly providerId?: string; readonly providerLabel: string; readonly openRouterZdr?: boolean },
): Promise<RoutedChatAnswer> {
  const baseUrl = opts.baseUrl.replace(/\/+$/, "");
  const provider =
    opts.providerId ??
    PROVIDER_CATALOG.find((meta) => meta.defaultBase === baseUrl)?.id ??
    (opts.providerLabel === "DeepSeek" ? "deepseek" : "custom");
  return routedProvider({ ...opts, baseUrl, api: "openai-completions", provider, label: opts.providerLabel });
}

export function callAnthropic(opts: ChatDriver): Promise<RoutedChatAnswer> {
  return routedProvider({
    ...opts,
    baseUrl: opts.baseUrl.replace(/\/+$/, ""),
    api: "anthropic-messages",
    provider: "anthropic",
    label: "Anthropic",
  });
}

export interface OpenAiChatCompleterOptions {
  readonly billing?: AiBilling;
  readonly onDelta?: (delta: string) => void;
  readonly onThinkingDelta?: (delta: string, signature?: string) => void;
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
