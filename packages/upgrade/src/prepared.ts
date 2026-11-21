// The gardens V0.2's operator prepared for people (sibian-os server/prepared_gardens.py; zumind 0169): no records,
// but one JSON file a person in a private folder of the server (SIBIAN_PREPARED_GARDENS), outside KEEP:
//
//   <owner: the person's 64-hex identity id>.json
//   { owner, title, html, site, history?, publication?: { baseline, revision } }
//
// The file's name and its `owner` are the person's V0.2 identity: the same id their own records are signed under,
// which the city links to the did:zu they continue as once they upgrade (v02/link). `site` is a garden's page tree,
// its pages a map from id to { title, blocks }; `html` is the page V0.2 drew from it.
//
// V0.2 showed a prepared garden at the person's address when it was published and the person had published no
// complete version of their own beyond `baseline` (prepared_gardens.py `active`, sites.py: a root site/tree whose
// files had all arrived): their own always came first. `shownPrepared` decides the same.
//
// Each one shown becomes the person's garden (convert-site.ts carrySites, `ctx.prepared`), in place of their own root
// plot: in the city's reading until they upgrade, and signed by them when they do, their device asking the host for
// it (GET /.well-known/pol-upgrade/prepared/<id>). Every manifest that reads, shown or not, is also kept as it was in
// the host's data (upgrade/prepared/), so an operator's page the person's own came after is not lost. Reading the
// folder is the host's (prepared-folder.ts): this file is also the device's.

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
