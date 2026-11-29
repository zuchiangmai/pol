const PICK_MAX = 30;
export const SHORT_ID = 8;
const DOOR = 60e3;

export function shortlist(
  whos: readonly string[],
  {
    want = "",
    on = () => false,
    nameOf,
    handleOf,
  }: {
    want?: string;
    on?: (who: string) => boolean;
    nameOf: (who: string) => string;
    handleOf?: (who: string) => string | undefined;
  },
) {
  const raw = want.trim().toLowerCase();
  const q = raw.startsWith("@") ? raw.slice(1) : raw;
  const hits = whos.filter((who) => {
    if (!q) return true;
    const h = handleOf?.(who)?.toLowerCase() ?? "";
    return nameOf(who).toLowerCase().includes(q) || (h !== "" && h.includes(q)) || who.toLowerCase().includes(q);
  });
  const byName = (a: string, b: string) => nameOf(a).localeCompare(nameOf(b));
  const all = [...hits.filter(on).sort(byName), ...hits.filter((who) => !on(who)).sort(byName)];
  return { list: all.slice(0, PICK_MAX), more: Math.max(0, all.length - PICK_MAX) };
}

export function twins(whos: readonly string[], nameOf: (who: string) => string): Set<string> {
  const seen = new Map<string, number>();
  for (const who of whos) seen.set(nameOf(who), (seen.get(nameOf(who)) || 0) + 1);
  return new Set(whos.filter((who) => (seen.get(nameOf(who)) || 0) > 1));
}

type Step = { readonly k: string; readonly at: number; readonly by: string };
export function sourceOf(log: readonly Step[]): "self" | "host" | "door" | "" {
  let i = log.length - 1;
  while (i >= 0 && !["join", "rejoin", "add"].includes(log[i]?.k ?? "")) i--;
  const x = log[i];
  if (i < 0 || !x) return "";
  if (x.k !== "add") return "self";
  return log.slice(i + 1).some((y) => y.k === "check" && y.by === x.by && y.at - x.at < DOOR) ? "door" : "host";
}
