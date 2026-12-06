import { bodyOf, type Corpus, ofType } from "./corpus.ts";

const HEX64 = /^[0-9a-f]{64}$/;

export interface Prepared {
  readonly owner: string;
  readonly title: string;
  readonly site: Record<string, unknown>;
  readonly revision: string;
  readonly baseline: readonly string[];
  readonly at: number;
}

export const isMap = (x: unknown): x is Record<string, unknown> => x !== null && typeof x === "object" && !Array.isArray(x);

export function preparedOf(owner: string, m: unknown, at: number): Prepared | undefined {
  if (!isMap(m) || !HEX64.test(owner) || m.owner !== owner || !isMap(m.site)) return undefined;
  if (typeof m.title !== "string" || m.title.trim() === "") return undefined;
  const pub = isMap(m.publication) ? m.publication : m;
  if (typeof pub.revision !== "string" || !HEX64.test(pub.revision) || !Array.isArray(pub.baseline)) return undefined;
  const baseline = pub.baseline.filter((x): x is string => typeof x === "string" && HEX64.test(x));
  return { owner, title: m.title.trim(), site: m.site, revision: pub.revision, baseline, at: Math.round(at) };
}

export function shownPrepared(
  gardens: readonly Prepared[],
  corpus: Corpus,
  complete: (owner: string, files: unknown) => boolean = () => true,
): { shown: Map<string, Prepared>; ownFirst: string[] } {
  const own = new Map<string, string[]>();
  for (const r of ofType(corpus, "site/tree")) {
    const b = bodyOf(r);
    if (r.author === null || (typeof b.plot === "string" && b.plot !== "") || !complete(r.author, b.files)) continue;
    own.set(r.author, [...(own.get(r.author) ?? []), r.id]);
  }
  const shown = new Map<string, Prepared>();
  const ownFirst: string[] = [];
  for (const g of gardens) {
    if ((own.get(g.owner) ?? []).some((id) => !g.baseline.includes(id))) ownFirst.push(g.owner);
    else shown.set(g.owner, g);
  }
  return { shown, ownFirst: ownFirst.sort() };
}
