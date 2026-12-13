import type { ModelTarget } from "./catalog.ts";
import { modelMetadata } from "./model-metadata.ts";
import type { RoutedChatRequest } from "./router.ts";
import { asObject } from "./svc-kit.ts";

/** Input includes cache reads and writes. Estimated describes token counts. Only provider costs are reported charges. */
export interface ModelUsage {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
  readonly reasoningTokens?: number;
  readonly estimated: boolean;
  readonly costMicros?: number;
  readonly costSource?: "provider" | "catalog";
}

export function projectedInput(target: ModelTarget, req: RoutedChatRequest, size: number, unitsPerToken: number, reserve = false) {
  let text = size;
  let vision = 0;
  const allowance = imageTokenAllowance(target, reserve);
  if (!allowance) return Math.ceil(size / unitsPerToken);
  for (const message of req.messages) {
    for (const image of message.images ?? []) {
      if (!image.startsWith("data:image/")) continue;
      const marker = ";base64,";
      const i = image.indexOf(marker);
      if (i < 0) continue;
      text -= image.length - i - marker.length;
      vision += allowance;
    }
  }
  return Math.max(0, Math.ceil(text / unitsPerToken)) + vision;
}

export function useHighDetail({ provider, model }: ModelTarget): boolean {
  const id = provider === "openrouter" ? model : `${provider}/${model}`;
  return /^openai\/gpt-6(?:\.3-astra|-luna)(?:-\d{4}-\d{2}-\d{2})?$/.test(id);
}

function imageTokenAllowance({ provider, model }: ModelTarget, reserve: boolean): number | undefined {
  // Estimate the high-detail patch budget at 1.2 tokens per patch. Provider usage takes precedence.
  // https://developers.openai.com/api/docs/guides/images-vision
  if (useHighDetail({ provider, model })) return 2_500 * 1.2;
  // https://huggingface.co/zai-org/GLM-4.6V-Flash/blob/main/preprocessor_config.json
  if (provider === "zhipu" && model === "glm-4.6v-flash") return 9_633_792 / (14 * 2) ** 2;
  const name = provider === "openrouter" ? model : `${provider}/${model}`;
  if (/^(?:google|gemini)\/gemini-4-(neon|hydrogen)$/.test(name)) return reserve ? 2_240 : 1_120;
  if (provider === "deepseek" && modelMetadata({ provider, model }).input?.includes("image")) return 1_024;
  if (/^anthropic\/claude-(haiku|sonnet|opus)-5[.-]5$/.test(name)) return 4_784;
  return undefined;
}

function count(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

function costOf(
  target: ModelTarget,
  raw: Record<string, unknown>,
  usage: ModelUsage,
  at: Date,
): Pick<ModelUsage, "costMicros" | "costSource"> {
  const reported = target.provider === "openrouter" ? raw.cost : raw.cost_usd;
  if (typeof reported === "number" && Number.isFinite(reported) && reported >= 0 && reported <= Number.MAX_SAFE_INTEGER / 1e6) {
    return { costMicros: Math.round(reported * 1e6), costSource: "provider" };
  }
  return catalogCost(target, usage, at);
}

export function catalogCost(target: ModelTarget, usage: ModelUsage, at: Date): Pick<ModelUsage, "costMicros" | "costSource"> {
  const rates = modelMetadata(target, at, usage.inputTokens).cost;
  if (!rates) return {};
  const uncached = usage.inputTokens - usage.cacheReadTokens - usage.cacheWriteTokens;
  const cost =
    uncached * rates.input +
    usage.outputTokens * rates.output +
    usage.cacheReadTokens * rates.cacheRead +
    usage.cacheWriteTokens * rates.cacheWrite;
  return { costMicros: Math.round(cost), costSource: "catalog" };
}

export function meterChat(
  target: ModelTarget,
  req: RoutedChatRequest,
  text: string,
  calls: readonly unknown[] | undefined,
  raw: Record<string, unknown> = {},
  created?: unknown,
): { tokens: number; usage: ModelUsage } {
  const details = asObject(raw.prompt_tokens_details) ?? asObject(raw.input_tokens_details);
  const read = count(raw.cache_read_input_tokens) ?? count(raw.prompt_cache_hit_tokens) ?? count(details?.cached_tokens) ?? 0;
  const write = count(raw.cache_creation_input_tokens) ?? count(details?.cache_write_tokens) ?? 0;
  const miss = count(raw.prompt_cache_miss_tokens);
  const total = count(raw.total_tokens);
  const nativeInput = count(raw.input_tokens);
  const input =
    nativeInput !== undefined
      ? nativeInput +
        (target.provider === "anthropic" || raw.cache_read_input_tokens !== undefined || raw.cache_creation_input_tokens !== undefined
          ? read + write
          : 0)
      : (count(raw.prompt_tokens) ?? (miss !== undefined ? miss + read : undefined));
  const output = count(raw.completion_tokens) ?? count(raw.output_tokens);
  const estimated = (input === undefined || output === undefined) && (total === undefined || (input === undefined && output === undefined));
  const outputEstimate = () => Math.ceil((text.length + (calls?.length ? JSON.stringify(calls).length : 0)) / 4);
  const outputTokens =
    output ??
    (total === undefined ? outputEstimate() : input === undefined ? Math.min(total, outputEstimate()) : Math.max(0, total - input));
  const inputTokens =
    input ??
    (total === undefined
      ? Math.max(1, projectedInput(target, req, JSON.stringify([req.messages, req.tools]).length, 4))
      : Math.max(0, total - outputTokens));
  const cacheReadTokens = Math.min(inputTokens, read);
  const cacheWriteTokens = Math.min(inputTokens - cacheReadTokens, write);
  const outputDetails = asObject(raw.output_tokens_details) ?? asObject(raw.completion_tokens_details);
  const reasoning = count(outputDetails?.reasoning_tokens) ?? count(outputDetails?.thinking_tokens);
  const usage = {
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    ...(reasoning !== undefined ? { reasoningTokens: Math.min(outputTokens, reasoning) } : {}),
    estimated,
  };
  const at = typeof created === "number" && created > 0 ? new Date(created * 1000) : new Date();
  return { tokens: inputTokens + outputTokens, usage: { ...usage, ...costOf(target, raw, usage, at) } };
}
