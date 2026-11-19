// How long ago a listing was signed, in the person's words.

import { domain, fmt } from "@pol/ui/words";

const tW = domain("pol-workshop");

/**
 * How long ago, in words: within a minute (or ahead of this device's clock) 刚刚, otherwise as V0.2 said it
 * (fmt.ago: 5 分钟前, 昨天, 3 个月前, in the person's language). An app that came with pol has no time of its
 * own (at 0): no words.
 */
export function ago(at: number, now: number = Date.now()): string {
  if (at <= 0) return "";
  if (now - at < 60_000) return tW("刚刚");
  return fmt.ago(at, now);
}
