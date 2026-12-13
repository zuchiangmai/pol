import {
  type AiCapabilityPolicy,
  type AiCapabilityProfileId,
  type AiSlot,
  type CityRoutes,
  type ModelTarget,
  PROVIDER_BY_ID,
  resolveAiCapabilityProfile,
} from "@pol/svc-kit/catalog";
import type { EmbassyConfigState, EmbassyProvider, EmbassyRoutesUpdate } from "../model.ts";
import type { T } from "./types.ts";

export type ModelSlot = AiSlot | "art" | "stt";
export type ModelSelection = ModelSlot | "fallbacks";
export const GROUPS = [
  ["main", "fallbacks"],
  ["writing", "assistant", "curation", "operations"],
  ["fast", "vision", "art", "stt"],
] as const;
const resolvedKeys = {
  main: "aiMain",
  fast: "aiFast",
  vision: "aiVision",
  writing: "aiWriting",
  assistant: "aiAssistant",
  curation: "aiCuration",
  operations: "aiOperations",
  art: "art",
  stt: "stt",
} as const;
const clearKeys = {
  fast: "clearAiFast",
  vision: "clearAiVision",
  writing: "clearAiWriting",
  assistant: "clearAiAssistant",
  curation: "clearAiCuration",
  operations: "clearAiOperations",
} as const;

export function slotName(t: T, slot: ModelSelection): string {
  switch (slot) {
    case "writing":
      return t("Writing", { $ctx: "Embassy model task" });
    case "assistant":
      return t("Assistant", { $ctx: "Embassy model task" });
    case "curation":
      return t("Curation", { $ctx: "Embassy model task" });
    case "operations":
      return t("Operations", { $ctx: "Embassy model task" });
    case "main":
      return t("Default Model");
    case "fallbacks":
      return t("Fallback Models");
    case "fast":
      return t("Translation & Batch Tasks");
    case "vision":
      return t("Image Recognition");
    case "art":
      return t("Image Generation");
    case "stt":
      return t("Speech to text");
  }
}

export function targetOf(routes: CityRoutes, slot: ModelSlot): ModelTarget | undefined {
  return slot === "art" || slot === "stt" ? routes[slot] : routes.ai[slot];
}

export function chainFor(config: EmbassyConfigState, slot: ModelSlot): readonly ModelTarget[] {
  return config.resolved[resolvedKeys[slot]];
}

export function providerUses(config: EmbassyConfigState, id: string): ModelSelection[] {
  return GROUPS.flat().filter((slot) =>
    slot === "fallbacks"
      ? config.routes.ai.fallbacks.some((item) => item.provider === id)
      : targetOf(config.routes, slot)?.provider === id || chainFor(config, slot)[0]?.provider === id,
  );
}

export function providerLabel(providers: readonly EmbassyProvider[], id: string): string {
  return providers.find((p) => p.id === id)?.label ?? PROVIDER_BY_ID.get(id)?.label ?? id;
}

export function modelLabel({ provider, model }: ModelTarget): string {
  const models = PROVIDER_BY_ID.get(provider)?.models;
  if (!models || !Object.values(models).some((choices) => choices.includes(model))) return model;
  const name = model.slice(model.lastIndexOf("/") + 1);
  const short = provider === "deepseek" && name.startsWith("deepseek-") ? name.slice("deepseek-".length) : name;
  return short
    .replace(/^(claude-\w+-)(\d+)-(\d+)/, "$1$2.$3")
    .split("-")
    .map((part) => {
      if (part === "deepseek") return "DeepSeek";
      if (["gpt", "glm", "stt", "oss"].includes(part) || /^\d+b$/.test(part)) return part.toUpperCase();
      return part.replace(/^[a-z](?=[a-z])/, (letter) => letter.toUpperCase());
    })
    .join(" ")
    .replace(/^GPT Image /, "GPT-Image-")
    .replace(/^GPT OSS /, "GPT-OSS ")
    .replace(/^(GPT|GLM) (?=\d)/, "$1-");
}

export function formatTarget(providers: readonly EmbassyProvider[], target: ModelTarget): string {
  return `${providerLabel(providers, target.provider)} · ${modelLabel(target)}`;
}

export function providerReady(p: EmbassyProvider): boolean {
  return p.status !== "missing" && p.status !== "invalid" && p.status !== "empty";
}

export function modelSuggestionsFor(providerId: string, slot: ModelSlot, routes: CityRoutes): readonly string[] {
  if (providerId.startsWith("custom:")) {
    const shortId = providerId.slice(7);
    return routes.customProviders.find((c) => c.id === shortId)?.models ?? [];
  }
  const meta = PROVIDER_BY_ID.get(providerId);
  if (!meta?.models) return [];
  if (slot === "art") return meta.models.art ?? [];
  if (slot === "stt") return meta.models.stt ?? [];
  if (slot === "vision") return meta.models.vision ?? [];
  if (slot === "writing") return meta.models.writing ?? meta.models.main ?? [];
  if (slot === "fast") return meta.models.fast ?? meta.models.main ?? [];
  return meta.models.main ?? [];
}

export function supportsSlot(provider: EmbassyProvider, slot: ModelSlot): boolean {
  if (slot === "art" || slot === "stt") return provider.powers.includes(slot);
  if (slot === "vision" && !provider.custom && !PROVIDER_BY_ID.get(provider.id)?.models?.vision?.length) return false;
  return provider.powers.includes("ai") || provider.custom;
}

export function sameModel(a: ModelTarget | undefined, b: ModelTarget | undefined): boolean {
  return a?.provider === b?.provider && a?.model === b?.model;
}

export function sameTargets(a: readonly ModelTarget[], b: readonly ModelTarget[]): boolean {
  return a.length === b.length && a.every((item, index) => sameModel(item, b[index]) && item.zdr === b[index]?.zdr);
}

export function modelPatch(slot: ModelSlot, original: ModelTarget | undefined, next: ModelTarget | undefined): EmbassyRoutesUpdate {
  if (sameModel(original, next)) return {};
  if (next) return { [resolvedKeys[slot]]: next };
  if (slot === "main" || slot === "art" || slot === "stt") return {};
  return { [clearKeys[slot]]: true };
}

export function policyFor(routes: CityRoutes, id: AiCapabilityProfileId): Required<AiCapabilityPolicy> {
  const { who, think, capabilities, plugins } = resolveAiCapabilityProfile(routes, id, () => true);
  return { who, think, capabilities, plugins };
}

const sameSet = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((item) => b.includes(item));

export function policyChanges(before: Required<AiCapabilityPolicy>, after: Required<AiCapabilityPolicy>): AiCapabilityPolicy {
  return {
    ...(before.who !== after.who ? { who: after.who } : {}),
    ...(before.think !== after.think ? { think: after.think } : {}),
    ...(!sameSet(before.capabilities, after.capabilities) ? { capabilities: after.capabilities } : {}),
    ...(!sameSet(before.plugins, after.plugins) ? { plugins: after.plugins } : {}),
  };
}
