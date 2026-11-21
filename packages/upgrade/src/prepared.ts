// The gardens V0.2's operator prepared for people (sibian-os server/prepared_gardens.py; zumind 0169): no records,
// but one JSON file a person in a private folder of the server (SIBIAN_PREPARED_GARDENS), outside KEEP:
//
//   <owner: the person's 64-hex identity id>.json
//   { owner, title, html, site, history?, publication?: { baseline, revision } }
//
// `site` is a garden's page tree, its pages a map from id to { title, blocks }; `html` is the page V0.2 drew from it.
// V0.2 showed a prepared garden at the person's address when it was published and the person had published no
// version of their own beyond `baseline` (prepared_gardens.py `active`): their own always came first.
//
// Each one shown so becomes the person's garden in the city's reading, as their own site/tree would (convert-site.ts
// gardenOf): one site/page a page and the site/index, their v02 naming the person, the publication's revision as the
// id it stands for. The drawn `html`, the card and the profile in the tree, and the earlier versions are not carried:
// V0.3's garden draws the page tree, and the person's card comes from their own records.

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { ValueMap } from "@pol/zu";
import type { Conversion } from "./convert.ts";
import { gardenOf } from "./convert-site.ts";
import type { Corpus } from "./corpus.ts";
import { bodyOf, ofType } from "./corpus.ts";

const HEX64 = /^[0-9a-f]{64}$/;
/** V0.2 read no manifest larger than this (prepared_gardens.py MAX_BYTES). */
const MAX_BYTES = 900 * 1024;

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

const isMap = (x: unknown): x is Record<string, unknown> => x !== null && typeof x === "object" && !Array.isArray(x);

/** The published prepared gardens in a folder; what V0.2 would not have read is left out, and counted. */
export function readPrepared(dir: string): { gardens: Prepared[]; refused: number } {
  const gardens: Prepared[] = [];
  let refused = 0;
  if (dir === "") return { gardens, refused };
  for (const file of readdirSync(dir).sort()) {
    if (!file.endsWith(".json")) continue;
    const path = join(dir, file);
    try {
      const info = statSync(path);
      if (!info.isFile() || info.size > MAX_BYTES) throw new Error("not a manifest");
      const m = JSON.parse(readFileSync(path, "utf8")) as unknown;
      const owner = file.slice(0, -".json".length);
      if (!isMap(m) || !HEX64.test(owner) || m.owner !== owner) throw new Error("not this owner's");
      if (typeof m.title !== "string" || m.title.trim() === "" || typeof m.html !== "string" || !isMap(m.site))
        throw new Error("incomplete");
      const pub = m.publication;
      // An operator's page not published was never shown.
      if (!isMap(pub) || typeof pub.revision !== "string" || !HEX64.test(pub.revision) || !Array.isArray(pub.baseline)) continue;
      const baseline = pub.baseline.filter((x): x is string => typeof x === "string" && HEX64.test(x));
      gardens.push({ owner, title: m.title.trim(), site: m.site, revision: pub.revision, baseline, at: Math.round(info.mtimeMs) });
    } catch {
      refused++;
    }
  }
  return { gardens, refused };
}

/**
 * The records of the prepared gardens V0.2 showed: those whose person published no root version of their own beyond
 * the baseline. `nameOf` gives the name on a person's profile, for a home page with no title.
 */
export function carryPrepared(gardens: readonly Prepared[], corpus: Corpus, city: string, nameOf: (owner: string) => string): Conversion[] {
  const own = new Map<string, string[]>();
  for (const r of ofType(corpus, "site/tree")) {
    const b = bodyOf(r);
    if (r.author === null || (typeof b.plot === "string" && b.plot !== "")) continue;
    own.set(r.author, [...(own.get(r.author) ?? []), r.id]);
  }
  const out: Conversion[] = [];
  for (const g of gardens) {
    if ((own.get(g.owner) ?? []).some((id) => !g.baseline.includes(id))) continue;
    const garden = gardenOf(g.site, (g.site as { files?: unknown }).files, nameOf(g.owner));
    if (!garden) continue;
    const v02 = (cut: ReadonlySet<string>): ValueMap => ({ id: g.revision, at: g.at, ...(cut.size > 0 ? { cut: [...cut].sort() } : {}) });
    for (const page of garden.pages) {
      out.push({
        author: g.owner,
        type: "site/page",
        key: page.key,
        to: city,
        body: { ...page.body, v02: v02(new Set()) },
        from: [g.revision],
      });
    }
    out.push({
      author: g.owner,
      type: "site/index",
      key: "site",
      to: city,
      body: { ...garden.index, v02: v02(new Set([...garden.cut, "html"])) },
      from: [g.revision],
    });
  }
  return out;
}
