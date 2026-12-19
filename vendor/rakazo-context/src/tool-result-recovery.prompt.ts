export const TOOL_RESULT_UNAVAILABLE = "That tool result is unavailable in this attempt.";
export const TOOL_RESULT_BAD_OFFSET =
  "Invalid offset. Use nextOffset from the previous page or omit offset to start again.";

const RECOVERY_NOTICE_LEAD = '[Rakazo shortened this result. Read it with read_tool_result, id "';
const RECOVERY_NOTICE_END = '".]';

export function toolResultRecoveryNotice(id: string): string {
  return RECOVERY_NOTICE_LEAD + id + RECOVERY_NOTICE_END;
}
