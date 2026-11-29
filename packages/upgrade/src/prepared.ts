import { bodyOf, type Corpus, ofType } from "./corpus.ts";

const HEX64 = /^[0-9a-f]{64}$/;

/** One prepared garden, as V0.2 would show it. */
export interface Prepared {
  readonly owner: string;
  readonly title: string;
  readonly site: Record<string, unknown>;
  /** The published revision's id, and the person's own versions it was published over. */
  readonly revision: string;
  readonly baseline: readonly string[];
  /** When the file was last written, in ms. */
  readonly at: number;
}

export const isMap = (x: unknown): x is Record<string, unknown> => x !== null && typeof x === "object" && !Array.isArray(x);

/** A prepared garden from its parts (a manifest, or the host's answer to a device); undefined when it is not one. */
export function preparedOf(owner: string, m: unknown, at: number): Prepared | undefined {
  if (!isMap(m) || !HEX64.test(owner) || m.owner !== owner || !isMap(m.site)) return undefined;
  if (typeof m.title !== "string" || m.title.trim() === "") return undefined;
  const pub = isMap(m.publication) ? m.publication : m;
  if (typeof pub.revision !== "string" || !HEX64.test(pub.revision) || !Array.isArray(pub.baseline)) return undefined;
  const baseline = pub.baseline.filter((x): x is string => typeof x === "string" && HEX64.test(x));
  return { owner, title: m.title.trim(), site: m.site, revision: pub.revision, baseline, at: Math.round(at) };
}

/**
 * The prepared gardens V0.2 showed, by owner, and the owners whose own garden came after theirs: shown are those whose
 * person published no root version of their own beyond the baseline whose files had all arrived (`complete`; without
 * it every version counts as complete).
 */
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
