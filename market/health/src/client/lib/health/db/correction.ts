export const CORRECTION_WINS = `(excluded.at > correction.at
  OR (excluded.at = correction.at AND excluded.value IS NOT NULL AND (correction.value IS NULL OR excluded.value > correction.value))
  OR (excluded.at = correction.at AND excluded.value IS correction.value AND typeof(excluded.value) > typeof(correction.value)))`;
