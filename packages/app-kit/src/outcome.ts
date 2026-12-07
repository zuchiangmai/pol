import type { ActionError, ActionErrorCode, ActionOutcome } from "@pol/contract/outcome";
import { fillWords } from "@pol/contract/refusal";

const CONTROL = /[\p{Cc}\u2028\u2029]/gu;

/** Error thrown by `unwrapOutcome` preserving the structured `ActionError` fields alongside the human message. */
export interface OutcomeError extends Error {
  readonly code: ActionErrorCode;
  readonly retryable: boolean;
  readonly field?: string;
  readonly nextStep?: string;
  readonly outcomeError: ActionError;
}

function isPromiseLike<T>(value: ActionOutcome<T> | PromiseLike<ActionOutcome<T>>): value is PromiseLike<ActionOutcome<T>> {
  return typeof value === "object" && value !== null && "then" in value && typeof value.then === "function";
}

function toOutcomeError(error: ActionError): OutcomeError {
  const message = error.messageValues ? fillWords(error.messageKey, error.messageValues) : error.messageKey;
  const err: OutcomeError = Object.assign(new Error(message), {
    code: error.code,
    retryable: error.retryable,
    ...(error.field !== undefined ? { field: error.field } : {}),
    ...(error.nextStep !== undefined ? { nextStep: error.nextStep } : {}),
    outcomeError: error,
  });
  for (const [k, v] of Object.entries(error)) {
    if (k !== "code" && k !== "retryable" && k !== "field" && k !== "nextStep" && k !== "messageKey" && k !== "messageValues") {
      Reflect.set(err, k, v);
    }
  }
  return err;
}

/** Unwraps an `ActionOutcome` (or promise of one), returning its `data` or throwing an `OutcomeError` with `code` and `message`. */
export function unwrapOutcome<T>(outcome: ActionOutcome<T>): T;
export function unwrapOutcome<T>(outcome: PromiseLike<ActionOutcome<T>>): Promise<T>;
export function unwrapOutcome<T>(outcome: ActionOutcome<T> | PromiseLike<ActionOutcome<T>>): T | Promise<T> {
  if (isPromiseLike(outcome)) {
    return Promise.resolve(outcome).then((resolved) => {
      if (resolved.ok) return resolved.data;
      throw toOutcomeError(resolved.error);
    });
  }
  if (outcome.ok) return outcome.data;
  throw toOutcomeError(outcome.error);
}

const ERR_PICK_DECISION = "Choose approve or decline.";
const ERR_NO_REASON_OK = "Approving takes no reason.";
const ERR_NEED_REASON = "Give a reason for declining.";
const ERR_REASON_LONG = "The reason is too long.";

/** An action's refusal: not retried, said with `messageKey`, naming `field` only when an input is at fault. */
export const refused = (
  code: ActionErrorCode,
  messageKey: string,
  field?: string,
  nextStep?: string,
): Readonly<{ ok: false; error: ActionError }> => ({
  ok: false,
  error: {
    code,
    retryable: false,
    messageKey,
    ...(field === undefined ? {} : { field }),
    ...(nextStep === undefined ? {} : { nextStep }),
  },
});

/** One line of text as a person typed it, without control characters or line separators, trimmed. */
export const cleanLine = (raw: string): string => raw.replace(CONTROL, "").trim();

/**
 * A reviewer's `decision` and `reason` as an action is handed them: approving takes no reason; declining needs one,
 * cleaned, of at most `max` characters.
 */
export function reviewDecisionOf(
  raw: Readonly<Record<string, unknown>>,
  max: number,
): ActionOutcome<{ readonly ok: boolean; readonly why?: string }> {
  if (raw.decision === "approve") {
    if (raw.reason !== undefined) return refused("invalid", ERR_NO_REASON_OK, "reason");
    return { ok: true, data: { ok: true } };
  }
  if (raw.decision !== "decline") return refused("invalid", ERR_PICK_DECISION, "decision");
  const why = typeof raw.reason === "string" ? cleanLine(raw.reason) : "";
  if (why === "") return refused("invalid", ERR_NEED_REASON, "reason");
  if (why.length > max) return refused("invalid", ERR_REASON_LONG, "reason");
  return { ok: true, data: { ok: false, why } };
}
