// Modified from upstream elie222/rakazo@fd7a6689425773a401f03ec01935c7a895fab407
// (packages/adapters/src/runtime/pi/pi-runtime-limits.ts &
//  packages/adapters/src/models/endpoints/request-window.ts):
// standalone extraction of pure context-window and output-reserve helpers.

import type { Api, Model } from "@earendil-works/pi-ai";
import { DEFAULT_MODEL_MAX_TOKENS, LOCAL_PROVIDER_ID } from "./types.ts";

/**
 * A reasoning model spends this same budget on its thinking, so the modest default
 * can be consumed before the reply starts. Wide enough for thinking plus an answer,
 * still far below a model card's 128k ceiling.
 */
export const REASONING_MODEL_MAX_TOKENS = 32_768;

/** The model's window capped by a smaller budget for this run. */
export function effectiveContextWindow(modelWindow: number, runBudget?: number): number {
  return runBudget ? Math.min(modelWindow, runBudget) : modelWindow;
}

/** Leave at least three quarters of the window for input; token limits are positive integers. */
export function effectiveOutputReserve(contextWindow: number, maxTokens: number): number {
  return Math.min(maxTokens, Math.max(1, Math.floor(contextWindow / 4)));
}

/**
 * The output cap the operator chose for a model that has no per-connection field: the local
 * model server's own limit, when RAKAZO_LOCAL_MAX_TOKENS is set. Unset, and for other providers,
 * the defaults apply.
 */
export function operatorMaxTokens(
  model: Pick<Model<Api>, "provider" | "maxTokens">,
): number | undefined {
  return model.provider === LOCAL_PROVIDER_ID && process.env.RAKAZO_LOCAL_MAX_TOKENS?.trim()
    ? model.maxTokens
    : undefined;
}

/**
 * Completions default to a modest output cap so OpenRouter-style providers do not
 * hold credit for a model card's 128k ceiling. A configured maxTokens overrides this
 * default, still bounded to a quarter of the context window when it is supplied.
 * Reasoning models get the wider default because their thinking is billed against
 * the same ceiling: at 4k a hard question can leave no room for the reply at all.
 * An operator-set limit (operatorMaxTokens) replaces both defaults.
 */
export function resolveCompletionMaxTokens(
  modelMaxTokens?: number,
  configuredMaxTokens?: number,
  optionsMaxTokens?: number,
  reasoning?: boolean,
  contextWindow?: number,
  operatorDefault?: number,
): number {
  const userCap =
    typeof configuredMaxTokens === "number" && configuredMaxTokens >= 1
      ? configuredMaxTokens
      : operatorDefault !== undefined && operatorDefault >= 1
        ? operatorDefault
        : reasoning
          ? REASONING_MODEL_MAX_TOKENS
          : DEFAULT_MODEL_MAX_TOKENS;
  const optionCap =
    typeof optionsMaxTokens === "number" && optionsMaxTokens >= 1
      ? Math.min(optionsMaxTokens, userCap)
      : userCap;
  const maxTokens =
    typeof modelMaxTokens === "number" && modelMaxTokens >= 1
      ? Math.min(modelMaxTokens, optionCap)
      : optionCap;
  return contextWindow === undefined ? maxTokens : effectiveOutputReserve(contextWindow, maxTokens);
}

/** Leave room for provider tokenizer differences; output retains its usual quarter-window cap. */
export function reducedContextWindow(limit: number, currentWindow: number): number | undefined {
  const window = Math.floor(limit * 0.85);
  return window > 0 && window < currentWindow ? window : undefined;
}
