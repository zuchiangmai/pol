import { back, cameFrom } from "@pol/contract/routes";

export { arriving, back, cameFrom, type Entry, leaving } from "@pol/contract/routes";
export { backTitle } from "@pol/ui/helpers";

const barePath = (address: string): string => {
  const path = address.split(/[?#]/)[0] || "/";
  return path.length > 1 && path.endsWith("/") ? path.slice(0, -1) : path;
};

export function isChildOrSamePath(candidate: string, current: string): boolean {
  const cand = barePath(candidate);
  const here = barePath(current);
  if (here === "/") return cand === "/";
  return cand === here || cand.startsWith(`${here}/`);
}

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
