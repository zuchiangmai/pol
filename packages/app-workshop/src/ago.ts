// How long ago a listing was signed, in the workshop's words.

/** How long ago, in words. An app that came with pol has no time of its own (at 0): no words. */
export function ago(at: number, now: number = Date.now()): string {
  if (at <= 0) return "";
  const s = Math.max(0, Math.round((now - at) / 1000));
  if (s < 60) return "刚刚";
  if (s < 3600) return `${Math.round(s / 60)} 分钟前`;
  if (s < 86400) return `${Math.round(s / 3600)} 小时前`;
  if (s < 7 * 86400) return `${Math.round(s / 86400)} 天前`;
  if (s < 30 * 86400) return `${Math.round(s / (7 * 86400))} 周前`;
  return `${Math.round(s / (30 * 86400))} 个月前`;
}
