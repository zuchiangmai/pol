/** UPSERT 的 WHERE：新来的（excluded）胜过现有的（correction）。putCorrection 和跨库合并（merge.ts）共用这一条。
    pol (R12): at and value equal (5 IS 5.0), the larger typeof wins, so 5 and 5.0 don't stay apart on two devices. */
export const CORRECTION_WINS = `(excluded.at > correction.at
  OR (excluded.at = correction.at AND excluded.value IS NOT NULL AND (correction.value IS NULL OR excluded.value > correction.value))
  OR (excluded.at = correction.at AND excluded.value IS correction.value AND typeof(excluded.value) > typeof(correction.value)))`;
