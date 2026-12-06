import type { ActionError, ActionErrorCode, ActionOutcome } from "@pol/contract/outcome";

const CONTROL = /[\p{Cc}\u2028\u2029]/gu;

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
