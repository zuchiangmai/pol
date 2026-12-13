import type { ModelTarget } from "./catalog.ts";

interface ModelCost {
  readonly input: number;
  readonly output: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
}

/** Optional Pi model fields for a known provider/model pair. Costs are USD per million tokens. */
export interface ModelMetadata {
  readonly contextWindow?: number;
  readonly maxTokens?: number;
  readonly reasoning?: boolean;
  readonly thinkingLevelMap?: Readonly<{ off: "none" | "low"; high: "medium" | "high" }>;
  readonly input?: ("text" | "image")[];
  readonly cost?: ModelCost;
}

function prices(input: number, output: number, cacheRead: number, cacheWrite = 0): ModelCost {
  return { input, output, cacheRead, cacheWrite };
}

function model(contextWindow: number, maxTokens: number, cost: ModelCost, reasoning = true, vision = true): ModelMetadata {
  return { contextWindow, maxTokens, reasoning, input: vision ? ["text", "image"] : ["text"], cost };
}

function deepSeek(modelId: string, at: Date): ModelMetadata {
  const hour = at.getUTCHours();
  const weekday = at.getUTCDay() >= 1 && at.getUTCDay() <= 5;
  const peak = weekday && ((hour >= 1 && hour < 4) || (hour >= 6 && hour < 10));
  switch (modelId) {
    case "deepseek-flash":
    case "deepseek-v4-flash":
    case "deepseek-v4-flash-vision-exp":
      return model(1_000_000, 393_216, peak ? prices(0.3, 1.2, 0.006) : prices(0.15, 0.6, 0.003));
    case "deepseek-v4-pro":
      return model(1_000_000, 393_216, peak ? prices(1.32, 3.96, 0.044) : prices(0.66, 1.98, 0.022), true, false);
    default:
      return {};
  }
}

/**
 * Pi 1.6.0 catalog snapshot with provider limits. Unknown targets return no overrides.
 * https://developers.openai.com/api/docs/models/gpt-5.4
 * https://api-docs.deepseek.com/quick_start/pricing/ (holiday discounts may lower estimates)
 * https://api-docs.deepseek.com/api/create-chat-completion/
 */
export function modelMetadata(target: Pick<ModelTarget, "provider" | "model">, at = new Date(), inputTokens = 0): ModelMetadata {
  if (target.provider === "deepseek") return deepSeek(target.model, at);
  const id = target.provider === "openai" ? target.model.replace(/-\d{4}-\d{2}-\d{2}$/, "") : target.model;
  switch (`${target.provider}/${id}`) {
    case "openai/gpt-5.4":
    case "openrouter/openai/gpt-5.4":
      return model(1_050_000, 128_000, inputTokens > 272_000 ? prices(5, 22.5, 0.5) : prices(2.5, 15, 0.25));
    case "openai/gpt-5.4-mini":
      return model(400_000, 128_000, prices(0.75, 4.5, 0.075));
    case "openai/gpt-4.1":
      return model(1_047_576, 32_768, prices(2, 8, 0.5), false);
    case "openrouter/openai/gpt-4.1-mini":
    case "openai/gpt-4.1-mini":
      return model(1_047_576, 32_768, prices(0.4, 1.6, 0.1), false);
    case "openai/o4-mini":
      return model(200_000, 100_000, prices(1.1, 4.4, 0.275));
    case "anthropic/claude-haiku-4-5-20251001":
    case "openrouter/anthropic/claude-haiku-4.5":
      return model(200_000, 64_000, prices(1, 5, 0.1, 1.25));
    case "anthropic/claude-opus-4-6":
    case "openrouter/anthropic/claude-opus-4.6":
      return model(1_000_000, 128_000, prices(5, 25, 0.5, 6.25));
    case "anthropic/claude-sonnet-4-6":
    case "openrouter/anthropic/claude-sonnet-4.6":
      return model(1_000_000, 128_000, prices(3, 15, 0.3, 3.75));
    case "openrouter/google/gemini-4-neon":
      return { ...model(1_048_576, 943_718, prices(3, 15, 0.15, 0.083333)), thinkingLevelMap: { off: "low", high: "medium" } };
    case "gemini/gemini-2.5-pro":
    case "openrouter/google/gemini-2.5-pro": {
      const write = target.provider === "openrouter" ? 0.375 : 0;
      return model(1_048_576, 65_536, inputTokens > 200_000 ? prices(2.5, 15, 0.25, write) : prices(1.25, 10, 0.125, write));
    }
    case "gemini/gemini-2.5-flash":
      return model(1_048_576, 65_536, prices(0.3, 2.5, 0.03));
    case "openrouter/google/gemini-2.5-flash":
      return model(1_048_576, 65_535, prices(0.3, 2.5, 0.03, 0.083333));
    case "gemini/gemini-2.5-flash-lite":
      return model(1_048_576, 65_536, prices(0.1, 0.4, 0.01));
    case "openrouter/deepseek/deepseek-chat":
      return model(128_000, 16_000, prices(0.2574, 1.0287, 0), false, false);
    case "groq/llama-3.1-8b-instant":
      return model(131_072, 131_072, prices(0.05, 0.08, 0), false, false);
    case "groq/llama-3.3-70b-versatile":
      return model(131_072, 32_768, prices(0.59, 0.79, 0), false, false);
    default:
      return {};
  }
}
