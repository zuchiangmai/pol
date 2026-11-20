// Going back, as V0.2 did it (sibian-os src/system/route.js): each history
// entry the shell pushes says which address it was opened from. The bar's
// back button goes one step back in history when there is such a place, even
// another app; on a page opened straight from a link there is none, and it
// goes to the desktop.

import { domain } from "@pol/ui/words";

const tOs = domain("os");

/** What the shell keeps in a history entry: where it was opened from, and where it was scrolled to when left. */
export interface Entry {
  readonly from?: string;
  readonly y?: number;
}

const entryOf = (state: unknown): Entry => (state !== null && typeof state === "object" ? (state as Entry) : {});

/** The address this entry was opened from; undefined for a page opened from outside the shell. */
export function cameFrom(state: unknown): string | undefined {
  const from = entryOf(state).from;
  return typeof from === "string" && from.startsWith("/") ? from : undefined;
}

/** The entry being left, with where it was scrolled to; where it came from stays. */
export function leaving(state: unknown, y: number): Entry {
  return { ...entryOf(state), y };
}

/** A new entry, opened from `from`. */
export function arriving(from: string): Entry {
  return { from };
}

/** The bar's back button: one step back when the page was opened from another of the shell's pages, else the desktop. */
export function back(go: (path: string) => void, h: Pick<History, "state" | "back"> = history): void {
  if (cameFrom(h.state) !== undefined) h.back();
  else go("/");
}

/** What the back button says it does. */
export const backTitle = (state: unknown): string => (cameFrom(state) === undefined ? tOs("返回桌面") : tOs("返回"));
