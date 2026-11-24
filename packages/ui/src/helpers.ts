// What an app's interface plugin takes from the React layer, besides the
// widget library (@pol/ui-kit: Chevron, Sheet, Unsent, zoneSuffix and the
// rest) and its own components (packages/ui/README.md):
//
//   fmt          dates, times, numbers and lists in the person's language
//   withSaid     a model's actions, saying what they throw in the person's words
//   PAGE_VERSION the version of the page (this package's), for what is measured on it
//   defineStore  dsh's store declaration: the state a registration's `store` keeps for its components
//                (what several of them share, or what is to be kept, such as words typed halfway)
//   backTitle    what a page's back button says it does, by history state
//   v02AppTitle  what a person calls one of V0.2's apps in their language
//   clockOf      a timestamp as a person says it relative to `now`

import { cameFrom, V02_APPS } from "@pol/contract/routes";
import { clockOpts, fmt } from "./locale/i18n.js";
import { domain } from "./words.ts";

export { defineStore } from "@deepseek-ai/dsh-client-store";
export { fmt } from "./locale/i18n.js";
export { withSaid } from "./said/index.ts";
export { VERSION as PAGE_VERSION } from "./version.ts";

const tOs = domain("os");
const tShell = domain("pol-shell");

/** What the back button says it does. */
export const backTitle = (state: unknown): string => (cameFrom(state) === undefined ? tOs("返回桌面") : tOs("返回"));

/** What a person calls one of V0.2's apps (V02_APPS) in their language: the name in the app's own manifest, as V0.2 translated it. */
export const v02AppTitle = (name: string): string => {
  const title = V02_APPS.get(name);
  return title === undefined ? name : domain(name)(title, { $ctx: "manifest.name" });
};

/** A time as a person says it on the day `now`, in the person's language: 今天 21:24, 昨天 21:24, 11月16日 21:24. */
export function clockOf(at: number, now: number): string {
  const clock = fmt.time(at);
  const day = (ms: number): number => {
    const d = new Date(ms);
    return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  };
  const days = Math.round((day(now) - day(at)) / 86_400_000);
  if (days === 0) return tShell("今天 {time}", { time: clock });
  if (days === 1) return tShell("昨天 {time}", { time: clock });
  return fmt.dateTime(at, { month: "short", day: "numeric", ...clockOpts() });
}
