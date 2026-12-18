// Modified from upstream elie222/rakazo@fd7a6689425773a401f03ec01935c7a895fab407
// (packages/adapters/src/runtime/context/reported-context-window.ts):
// exposed provider-agnostic parseReportedContextWindow alongside upstream reportedContextWindow
// and reducedContextWindow; wired local ./runtime-limits.ts and ./types.ts.

import { reducedContextWindow } from "./runtime-limits.ts";
import { OPENAI_COMPATIBLE_PROVIDER_ID } from "./types.ts";

const REPORTED_WINDOW = [
  // vLLM and OpenRouter
  /maximum context length is (\d+) tokens/i,
  // SGLang, Together and LiteLLM: "the model's context length (N tokens)" or "of N tokens"
  /model'?s (?:maximum )?context length (?:of )?\(?(\d+)/i,
  // llama.cpp
  /"n_ctx"\s*:\s*(\d+)/,
  // LM Studio
  /loaded with context length of only (\d+) tokens/i,
];

/**
 * Extract the raw context-window token limit reported by an OpenAI-compatible overflow error
 * (vLLM, OpenRouter, SGLang, Together, LiteLLM, llama.cpp, LM Studio), or undefined when absent
 * or over the 16,384-character bound.
 */
export function parseReportedContextWindow(errorMessage: string | undefined): number | undefined {
  if (!errorMessage || errorMessage.length > 16_384) return;
  for (const pattern of REPORTED_WINDOW) {
    const limit = Number(errorMessage.match(pattern)?.[1]);
    if (Number.isSafeInteger(limit) && limit >= 1) return limit;
  }
  return;
}

/**
 * The reduced context window an OpenAI-compatible server reports when it rejects an oversized
 * request. Such connections fall back to a large default window when the server reports none up
 * front.
 */
export function reportedContextWindow(
  provider: string,
  errorMessage: string | undefined,
  currentWindow: number,
): number | undefined {
  if (provider !== OPENAI_COMPATIBLE_PROVIDER_ID) return;
  const limit = parseReportedContextWindow(errorMessage);
  return limit === undefined ? undefined : reducedContextWindow(limit, currentWindow);
}

export { reducedContextWindow };
