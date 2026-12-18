import type { PolLoader } from "@pol/boot";
import { ConfigIssue, field, fields, type Volatile } from "@pol/boot/config";
import type {} from "@pol/host/cities";
import type {} from "@pol/host/records";
import type {} from "@pol/host/registry";
import {
  AI_ACCESS_STANDINGS,
  AI_CAPABILITY_PROFILE_IDS,
  AI_CAPABILITY_PROFILES,
  type AiAccessStanding,
  type AiCapabilityPolicy,
  type AiCapabilityProfileId,
  asArray,
  asObject,
  type CityRoutes,
  CityServiceHub,
  type CustomProviderDef,
  isWho,
  type ModelTarget,
  operatedCity,
  type Provider,
  probeMsField,
  provider,
  resolveArtChain,
  resolveSttChain,
  SvcFailure,
  type Who,
  ward,
} from "@pol/svc-kit";
import type { Context } from "cordis";
import { description } from "./contract.ts";

export { description };

export const name = "config";
export const inject = ["svc", "cities", "records"];

export interface Config {
  readonly probeMs: Volatile<number>;
  readonly always: boolean;
}

function boolField(fallback: boolean) {
  return (value: unknown): boolean => {
    if (value === undefined) return fallback;
    if (typeof value !== "boolean") throw new ConfigIssue("must be a boolean");
    return value;
  };
}

export const Config = fields<Config>({
  probeMs: field.volatile(probeMsField()),
  always: boolField(false),
});

export interface ConfigProviderOptions {
  readonly hub: CityServiceHub;
  readonly is: (asker: string | undefined, who: Who) => boolean;
  readonly ctx?: Context;
  readonly noted?: (provider: string, by: string, on: boolean) => void;
}

function toTargetValue(t: ModelTarget) {
  return {
    provider: t.provider,
    model: t.model,
    ...(t.zdr ? { zdr: true } : {}),
  };
}

function readTargetInput(raw: unknown): ModelTarget | undefined {
  const o = asObject(raw);
  if (!o || typeof o.provider !== "string" || typeof o.model !== "string") return undefined;
  const p = o.provider.trim();
  const m = o.model.trim();
  if (!p || !m) return undefined;
  return { provider: p, model: m, ...(o.zdr === true ? { zdr: true } : {}) };
}

function toProfilePolicyValue(policy: AiCapabilityPolicy) {
  return {
    ...(policy.who !== undefined ? { who: policy.who } : {}),
    ...(policy.think !== undefined ? { think: policy.think } : {}),
    ...(policy.capabilities !== undefined ? { capabilities: [...policy.capabilities] } : {}),
    ...(policy.plugins !== undefined ? { plugins: [...policy.plugins] } : {}),
  };
}

function mergeProfilePolicies(
  prev: Readonly<Partial<Record<AiCapabilityProfileId, AiCapabilityPolicy>>> | undefined,
  raw: unknown,
): Readonly<Partial<Record<AiCapabilityProfileId, AiCapabilityPolicy>>> | undefined {
  const inputObj = asObject(raw);
  if (!inputObj) return prev;
  const out: Partial<Record<AiCapabilityProfileId, AiCapabilityPolicy>> = { ...(prev ?? {}) };
  for (const id of AI_CAPABILITY_PROFILE_IDS) {
    if (!(id in inputObj)) continue;
    const rawEntry = asObject(inputObj[id]);
    if (!rawEntry) {
      delete out[id];
      continue;
    }
    const spec = AI_CAPABILITY_PROFILES[id];
    const prior = out[id] ?? {};
    const who =
      typeof rawEntry.who === "string" && (AI_ACCESS_STANDINGS as readonly string[]).includes(rawEntry.who)
        ? (rawEntry.who as AiAccessStanding)
        : prior.who;
    const think = typeof rawEntry.think === "boolean" ? rawEntry.think : prior.think;
    const rawCaps = asArray(rawEntry.capabilities);
    const capabilities = rawCaps
      ? spec.defaultUses.maxCapabilities.filter((c) => rawCaps.some((x) => typeof x === "string" && x.trim().toLowerCase() === c))
      : prior.capabilities;
    const rawPlugins = asArray(rawEntry.plugins);
    const filteredPlugins = rawPlugins
      ? spec.defaultUses.maxPlugins.filter((p) => rawPlugins.some((x) => typeof x === "string" && x.trim().toLowerCase() === p))
      : prior.plugins;
    const plugins =
      id === "assistant" &&
      filteredPlugins !== undefined &&
      filteredPlugins.length === spec.defaultUses.plugins.length &&
      spec.defaultUses.plugins.every((p) => filteredPlugins.includes(p))
        ? undefined
        : filteredPlugins;
    if (who !== undefined || think !== undefined || capabilities !== undefined || plugins !== undefined) {
      out[id] = {
        ...(who !== undefined ? { who } : {}),
        ...(think !== undefined ? { think } : {}),
        ...(capabilities !== undefined ? { capabilities } : {}),
        ...(plugins !== undefined ? { plugins } : {}),
      };
    } else {
      delete out[id];
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function buildStatePayload(hub: CityServiceHub) {
  const providers = hub.listProviders().map((p) => ({
    id: p.id,
    label: p.label,
    category: p.category,
    summary: p.summary,
    custom: p.custom,
    ...(p.baseUrl ? { baseUrl: p.baseUrl } : {}),
    status: p.status,
    from: p.from,
    at: Math.round(p.at),
    ...(p.balance ? { balance: p.balance } : {}),
    ...(p.currency ? { currency: p.currency } : {}),
    fields: p.fields.map((f) => ({
      name: f.name,
      label: f.label,
      envName: f.envName,
      set: f.set,
      from: f.from,
    })),
    powers: [...p.powers],
  }));
  const routes = hub.routes();
  const hasKey = (id: string) => hub.hasUsableKey(id);
  const profilesOut: Record<string, ReturnType<typeof toProfilePolicyValue>> = {};
  for (const id of AI_CAPABILITY_PROFILE_IDS) {
    const p = routes.profiles?.[id];
    if (p) profilesOut[id] = toProfilePolicyValue(p);
  }
  return {
    providers,
    routes: {
      ai: {
        main: toTargetValue(routes.ai.main),
        fallbacks: routes.ai.fallbacks.map(toTargetValue),
        ...(routes.ai.fast ? { fast: toTargetValue(routes.ai.fast) } : {}),
        ...(routes.ai.vision ? { vision: toTargetValue(routes.ai.vision) } : {}),
        ...(routes.ai.writing ? { writing: toTargetValue(routes.ai.writing) } : {}),
        ...(routes.ai.assistant ? { assistant: toTargetValue(routes.ai.assistant) } : {}),
        ...(routes.ai.curation ? { curation: toTargetValue(routes.ai.curation) } : {}),
        ...(routes.ai.operations ? { operations: toTargetValue(routes.ai.operations) } : {}),
      },
      art: toTargetValue(routes.art),
      stt: toTargetValue(routes.stt),
      customProviders: routes.customProviders.map((c) => ({
        id: c.id,
        label: c.label,
        baseUrl: c.baseUrl,
        models: [...c.models],
      })),
      ...(Object.keys(profilesOut).length > 0 ? { profiles: profilesOut } : {}),
    },
    resolved: {
      aiMain: hub.aiChain("main").map(toTargetValue),
      aiFast: hub.aiChain("fast").map(toTargetValue),
      aiVision: hub.aiChain("vision").map(toTargetValue),
      aiWriting: hub.aiChain("writing").map(toTargetValue),
      aiAssistant: hub.aiChain("assistant").map(toTargetValue),
      aiCuration: hub.aiChain("curation").map(toTargetValue),
      aiOperations: hub.aiChain("operations").map(toTargetValue),
      art: resolveArtChain(routes, hasKey).map(toTargetValue),
      stt: resolveSttChain(routes, hasKey).map(toTargetValue),
    },
  };
}

export function configProvider(opts: ConfigProviderOptions): Provider {
  const { hub, is, ctx, noted } = opts;
  const coord = ward(is, ["coordinator"], "only coordinators configure the city's services and keys");

  const ensureCoord = (asker: string | undefined): string => {
    if (!asker || !is(asker, "coordinator")) {
      throw new SvcFailure("deny", "only coordinators configure the city's services and keys");
    }
    return asker;
  };

  return provider(
    description,
    {
      async state(input, callCtx) {
        ensureCoord(callCtx.asker);
        if (input.check === true) {
          const target = typeof input.provider === "string" && input.provider.trim() !== "" ? input.provider.trim() : undefined;
          await hub.probe(target);
        }
        return buildStatePayload(hub);
      },

      async "set-key"(input, callCtx) {
        const by = ensureCoord(callCtx.asker);
        const providerId = input.provider.trim();
        const rawObj = asObject(input.values);
        if (!providerId || !rawObj) throw new SvcFailure("bad", "give provider and values");
        const values: Record<string, string> = {};
        for (const [k, v] of Object.entries(rawObj)) {
          if (typeof v === "string") values[k] = v;
        }
        const snap = await hub.setCredentials(providerId, values, ctx);
        noted?.(providerId, by, snap.from === "city");
        return buildStatePayload(hub);
      },

      async "set-routes"(input, callCtx) {
        ensureCoord(callCtx.asker);
        const prev = hub.routes();
        const main = input.aiMain !== undefined ? (readTargetInput(input.aiMain) ?? prev.ai.main) : prev.ai.main;
        const fallbacks =
          input.aiFallbacks !== undefined
            ? (asArray(input.aiFallbacks) ?? []).flatMap((x) => {
                const t = readTargetInput(x);
                return t ? [t] : [];
              })
            : prev.ai.fallbacks;
        const fast = input.clearAiFast === true ? undefined : (readTargetInput(input.aiFast) ?? prev.ai.fast);
        const vision = input.clearAiVision === true ? undefined : (readTargetInput(input.aiVision) ?? prev.ai.vision);
        const writing = input.clearAiWriting === true ? undefined : (readTargetInput(input.aiWriting) ?? prev.ai.writing);
        const assistant = input.clearAiAssistant === true ? undefined : (readTargetInput(input.aiAssistant) ?? prev.ai.assistant);
        const curation = input.clearAiCuration === true ? undefined : (readTargetInput(input.aiCuration) ?? prev.ai.curation);
        const operations = input.clearAiOperations === true ? undefined : (readTargetInput(input.aiOperations) ?? prev.ai.operations);
        const art = input.art !== undefined ? (readTargetInput(input.art) ?? prev.art) : prev.art;
        const stt = input.stt !== undefined ? (readTargetInput(input.stt) ?? prev.stt) : prev.stt;
        const profiles = input.profiles !== undefined ? mergeProfilePolicies(prev.profiles, input.profiles) : prev.profiles;

        const next: CityRoutes = {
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
          customProviders: prev.customProviders,
          ...(profiles ? { profiles } : {}),
        };
        hub.saveRoutes(next, ctx);
        return buildStatePayload(hub);
      },

      async "save-custom"(input, callCtx) {
        const by = ensureCoord(callCtx.asker);
        const id = input.id
          .trim()
          .replace(/[^a-z0-9_-]/gi, "")
          .toLowerCase()
          .slice(0, 32);
        const label = input.label.trim().slice(0, 64);
        const baseUrl = input.baseUrl.trim().replace(/\/+$/, "");
        const models = input.models
          .map((m) => m.trim())
          .filter((m) => m !== "")
          .slice(0, 24);
        if (!id || !label || !/^https?:\/\//i.test(baseUrl) || models.length === 0) {
          throw new SvcFailure("bad", "enter a valid id, label, http(s) base URL, and at least one model id");
        }
        const entry: CustomProviderDef = { id, label, baseUrl, models };
        const prev = hub.routes();
        const others = prev.customProviders.filter((c) => c.id !== id);
        hub.saveRoutes({ ...prev, customProviders: [...others, entry] }, ctx);
        if (typeof input.key === "string") {
          const snap = await hub.setCredentials(`custom:${id}`, { key: input.key }, ctx);
          noted?.(`custom:${id}`, by, snap.from === "city");
        }
        return buildStatePayload(hub);
      },

      async "remove-custom"(input, callCtx) {
        const by = ensureCoord(callCtx.asker);
        const id = input.id.trim().replace(/^custom:/, "");
        const pid = `custom:${id}`;
        const prev = hub.routes();
        await hub.setCredentials(pid, { key: "" }, ctx).catch(() => undefined);
        const customProviders = prev.customProviders.filter((c) => c.id !== id);
        const fallbackMain: ModelTarget = prev.ai.main.provider === pid ? { provider: "deepseek", model: "deepseek-flash" } : prev.ai.main;
        hub.saveRoutes(
          {
            ...prev,
            ai: {
              main: fallbackMain,
              fallbacks: prev.ai.fallbacks.filter((f) => f.provider !== pid),
              ...(prev.ai.fast && prev.ai.fast.provider !== pid ? { fast: prev.ai.fast } : {}),
              ...(prev.ai.vision && prev.ai.vision.provider !== pid ? { vision: prev.ai.vision } : {}),
              ...(prev.ai.writing && prev.ai.writing.provider !== pid ? { writing: prev.ai.writing } : {}),
              ...(prev.ai.assistant && prev.ai.assistant.provider !== pid ? { assistant: prev.ai.assistant } : {}),
              ...(prev.ai.curation && prev.ai.curation.provider !== pid ? { curation: prev.ai.curation } : {}),
              ...(prev.ai.operations && prev.ai.operations.provider !== pid ? { operations: prev.ai.operations } : {}),
            },
            customProviders,
          },
          ctx,
        );
        noted?.(pid, by, false);
        return buildStatePayload(hub);
      },
    },
    (asker) => is(asker, "coordinator"),
    {
      state: coord,
      "set-key": coord,
      "set-routes": coord,
      "save-custom": coord,
      "remove-custom": coord,
    },
  );
}

function hasSwitchOffer(loader: PolLoader): boolean {
  try {
    const entry = loader.resolve("switch");
    const cfg = entry.options.config as { offer?: unknown } | undefined;
    const offer = cfg?.offer;
    return typeof offer === "object" && offer !== null && !Array.isArray(offer) && Object.keys(offer).length > 0;
  } catch {
    return false;
  }
}

export function apply(ctx: Context, config: Config): void {
  const loader = ctx.get("loader") as PolLoader | undefined;
  if (loader && !config.always && !hasSwitchOffer(loader)) return;
  const city = operatedCity(ctx, name);
  const root = ctx.records.storage.root;
  const log = ctx.logger(name);
  const hub = new CityServiceHub({
    root,
    city,
    probeMs: config.probeMs,
    warn: (msg) => log.warn(msg),
  });
  hub.bindContext(ctx);
  ctx.effect(() => hub.startProbes(), "config probes");
  ctx.svc.provide(
    city,
    configProvider({
      hub,
      ctx,
      is: (asker, who) => isWho(ctx, city, asker, who),
      noted: (prov, by, on) => void ctx.cities.put("pol/keys", prov, { by, on }),
    }),
  );
}
