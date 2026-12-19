const DEFAULT_MODEL_MAX_TOKENS = 4_096;

export const REASONING_MODEL_MAX_TOKENS = 32_768;

export function resolveCompletionMaxTokens(
  modelMaxTokens?: number,
  configuredMaxTokens?: number,
  optionsMaxTokens?: number,
  reasoning?: boolean,
  contextWindow?: number,
  operatorDefault?: number,
): number {
  let cap =
    typeof configuredMaxTokens === "number" && configuredMaxTokens >= 1
      ? configuredMaxTokens
      : operatorDefault !== undefined && operatorDefault >= 1
        ? operatorDefault
        : reasoning
          ? REASONING_MODEL_MAX_TOKENS
          : DEFAULT_MODEL_MAX_TOKENS;
  if (typeof optionsMaxTokens === "number" && optionsMaxTokens >= 1) cap = Math.min(optionsMaxTokens, cap);
  if (typeof modelMaxTokens === "number" && modelMaxTokens >= 1) cap = Math.min(modelMaxTokens, cap);
  return contextWindow === undefined ? cap : Math.min(cap, Math.max(1, Math.floor(contextWindow / 4)));
}
