import { back, cameFrom } from "@pol/contract/routes";

export { arriving, back, cameFrom, type Entry, leaving } from "@pol/contract/routes";
export { backTitle } from "@pol/ui/helpers";

const barePath = (address: string): string => {
  const path = address.split(/[?#]/)[0] || "/";
  return path.length > 1 && path.endsWith("/") ? path.slice(0, -1) : path;
};

/** True when `candidate` is `current` itself or a deeper sub-path under `current` ("/a/b" under "/a"). */
export function isChildOrSamePath(candidate: string, current: string): boolean {
  const cand = barePath(candidate);
  const here = barePath(current);
  if (here === "/") return cand === "/";
  return cand === here || cand.startsWith(`${here}/`);
}

/**
 * Steps up from `here` toward `fallback`: pops browser history when opened from a non-descendant shell page, or
 * replaces the current entry with `fallback` on cold deep-links and child-pushed entries.
 */
export function stepUp(
  here: string,
  fallback: string,
  replaceTo: (path: string) => void,
  h: Pick<History, "state" | "back"> = history,
): void {
  const from = cameFrom(h.state);
  if (from !== undefined && !isChildOrSamePath(from, here)) h.back();
  else replaceTo(fallback);
}
