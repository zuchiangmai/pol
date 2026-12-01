import type { ActionError, ActionErrorCode, ActionOutcome } from "@pol/contract/outcome";

const CONTROL = /[\p{Cc}\u2028\u2029]/gu;

const ERR_PICK_DECISION = "请选择通过或驳回";
const ERR_NO_REASON_OK = "通过时不填写理由";
const ERR_NEED_REASON = "请填写驳回理由";
const ERR_REASON_LONG = "理由太长了";

/** An action's refusal: not retried, said with `messageKey`, naming `field` only when an input is at fault. */
export const refused = (code: ActionErrorCode, messageKey: string, field?: string): Readonly<{ ok: false; error: ActionError }> => ({
  ok: false,
  error: { code, retryable: false, messageKey, ...(field === undefined ? {} : { field }) },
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
