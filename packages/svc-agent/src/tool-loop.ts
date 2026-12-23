import { createHash } from "node:crypto";

export const MAX_CONSECUTIVE_IDENTICAL_FAILURES = 6;
export const MAX_CONSECUTIVE_SIMILAR_OUTCOMES = 25;

export interface ToolLoopBatchCall {
  readonly name: string;
  readonly arguments?: unknown;
}

export interface ToolLoopOutcomeInput {
  readonly name: string;
  readonly args: unknown;
  readonly output: unknown;
  readonly isError: boolean;
}

export interface ToolLoopActiveBatch {
  readonly mode: "single" | "distinct_parallel" | "identical_parallel";
  readonly settledCount: number;
  readonly expectedCount: number;
}

export interface ToolLoopGuardState {
  readonly lastToolName?: string;
  readonly lastExactKey?: string;
  readonly lastSimilarKey?: string;
  readonly lastOutputHash?: string;
  readonly lastIsError?: boolean;
  readonly identicalFailures: number;
  readonly similarOutcomes: number;
  readonly stuck: boolean;
  readonly reason?: "identical_failures" | "similar_outcomes";
  readonly batch?: ToolLoopActiveBatch;
}

export function createToolLoopGuardState(): ToolLoopGuardState {
  return {
    identicalFailures: 0,
    similarOutcomes: 0,
    stuck: false,
  };
}

export function canonicalizeToolValue(value: unknown, normalizeDigits = false): unknown {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") return normalizeDigits ? value.replace(/\d+/g, "#") : value;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "boolean") return value;
  if (Array.isArray(value)) return value.map((item) => canonicalizeToolValue(item, normalizeDigits));
  if (typeof value === "object") {
    const rec = value as Record<string, unknown>;
    const sorted = Object.create(null) as Record<string, unknown>;
    for (const key of Object.keys(rec).sort()) {
      const entry = rec[key];
      if (entry !== undefined) {
        sorted[key] = canonicalizeToolValue(entry, normalizeDigits);
      }
    }
    return sorted;
  }
  return String(value);
}

export function hashCanonicalToolCall(name: string, args: unknown, normalizeDigits = false): string {
  const normalizedArgs = canonicalizeToolValue(args === undefined ? {} : args, normalizeDigits);
  return createHash("sha256")
    .update(`${name}:${JSON.stringify(normalizedArgs)}`)
    .digest("hex");
}

export function hashToolOutcome(output: unknown, isError: boolean): string {
  const serialized = typeof output === "string" ? output : JSON.stringify(canonicalizeToolValue(output, false));
  return createHash("sha256")
    .update(`${isError ? "err:" : "ok:"}${serialized}`)
    .digest("hex");
}

function stripBatchFields(state: ToolLoopGuardState): Omit<ToolLoopGuardState, "batch"> {
  const { batch: _batch, ...rest } = state;
  return rest;
}

export function beginToolLoopBatch(state: ToolLoopGuardState, calls: readonly ToolLoopBatchCall[]): ToolLoopGuardState {
  const base = stripBatchFields(state);
  const firstCall = calls[0];
  if (!firstCall) return base;
  if (calls.length === 1) {
    return {
      ...base,
      batch: {
        mode: "single",
        settledCount: 0,
        expectedCount: 1,
      },
    };
  }
  const firstExact = hashCanonicalToolCall(firstCall.name, firstCall.arguments, false);
  const allIdentical = calls.every((call) => hashCanonicalToolCall(call.name, call.arguments, false) === firstExact);
  if (!allIdentical) {
    return {
      ...createToolLoopGuardState(),
      batch: {
        mode: "distinct_parallel",
        settledCount: 0,
        expectedCount: calls.length,
      },
    };
  }
  return {
    ...base,
    batch: {
      mode: "identical_parallel",
      settledCount: 0,
      expectedCount: calls.length,
    },
  };
}

export function recordToolLoopOutcome(state: ToolLoopGuardState, input: ToolLoopOutcomeInput): ToolLoopGuardState {
  const activeBatch = state.batch && state.batch.settledCount < state.batch.expectedCount ? state.batch : undefined;
  const settledCount = activeBatch ? activeBatch.settledCount + 1 : 0;
  const nextBatch: { readonly batch?: ToolLoopActiveBatch } =
    activeBatch && settledCount < activeBatch.expectedCount
      ? {
          batch: {
            mode: activeBatch.mode,
            settledCount,
            expectedCount: activeBatch.expectedCount,
          },
        }
      : {};

  if (activeBatch?.mode === "distinct_parallel") {
    return {
      ...createToolLoopGuardState(),
      ...nextBatch,
    };
  }

  const exactKey = hashCanonicalToolCall(input.name, input.args, false);
  const similarKey = hashCanonicalToolCall(input.name, input.args, true);
  const outputHash = hashToolOutcome(input.output, input.isError);

  if (activeBatch?.mode === "identical_parallel" && activeBatch.settledCount > 0) {
    if (outputHash !== state.lastOutputHash || input.isError !== state.lastIsError) {
      return {
        lastToolName: input.name,
        lastExactKey: exactKey,
        lastSimilarKey: similarKey,
        lastOutputHash: outputHash,
        lastIsError: input.isError,
        identicalFailures: input.isError ? 1 : 0,
        similarOutcomes: 1,
        stuck: false,
        ...nextBatch,
      };
    }
    return {
      ...stripBatchFields(state),
      ...nextBatch,
    };
  }

  const identicalFailures = input.isError
    ? state.lastExactKey === exactKey && state.lastIsError === true && state.lastOutputHash === outputHash
      ? state.identicalFailures + 1
      : 1
    : 0;
  const similarOutcomes = state.lastSimilarKey === similarKey && state.lastOutputHash === outputHash ? state.similarOutcomes + 1 : 1;
  const hitFailureCap = identicalFailures >= MAX_CONSECUTIVE_IDENTICAL_FAILURES;
  const hitSimilarCap = similarOutcomes >= MAX_CONSECUTIVE_SIMILAR_OUTCOMES;
  const stuck = hitFailureCap || hitSimilarCap;
  const reason = hitFailureCap ? "identical_failures" : hitSimilarCap ? "similar_outcomes" : undefined;

  return {
    lastToolName: input.name,
    lastExactKey: exactKey,
    lastSimilarKey: similarKey,
    lastOutputHash: outputHash,
    lastIsError: input.isError,
    identicalFailures,
    similarOutcomes,
    stuck,
    ...(reason ? { reason } : {}),
    ...nextBatch,
  };
}
