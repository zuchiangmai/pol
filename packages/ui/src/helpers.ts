import { cameFrom, SHIPPED_APPS } from "@pol/contract/routes";
import { clockOpts, domain, fmt } from "@pol/locale/words";

export { defineStore } from "@deepseek-ai/dsh-client-store";
export { sayError, sentence, withSaid } from "@pol/locale/said";
export { fmt } from "@pol/locale/words";
export { VERSION as PAGE_VERSION } from "./version.ts";

const tOs = domain("os");
const tShell = domain("pol-shell");

/** What the back button says it does. */
export const backTitle = (state: unknown): string => (cameFrom(state) === undefined ? tOs("Back to Home") : tOs("Back"));

/** What a person calls one of pol's shipped apps (SHIPPED_APPS) in their language: the name in the app's own manifest. */
export const v02AppTitle = (name: string): string => {
  const title = SHIPPED_APPS.get(name);
  return title === undefined ? name : domain(name)(title, { $ctx: "manifest.name" });
};

/** A time formatted relative to `now` in the user's language (for example, "Today 21:24", "Yesterday 21:24", or "Nov 16, 21:24"). */
export function clockOf(at: number, now: number): string {
  const clock = fmt.time(at);
  const day = (ms: number): number => {
    const d = new Date(ms);
    return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  };
  const days = Math.round((day(now) - day(at)) / 86_400_000);
  if (days === 0) return tShell("Today {time}", { time: clock });
  if (days === 1) return tShell("Yesterday {time}", { time: clock });
  return fmt.dateTime(at, { month: "short", day: "numeric", ...clockOpts() });
}
