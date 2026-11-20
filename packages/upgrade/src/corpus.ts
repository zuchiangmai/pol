// What V0.2 kept, as one set: every verified record once, with the tags it
// was kept under; and which of them V0.2 did not give to everyone.
//
// V0.2 kept each tag in KEEP/<tag>.jsonl, one record per line (server/state.py
// `save`). The same record can be kept under several tags, and a version 3
// record can carry different witness receipts in each copy: the copy kept is
// the one whose text sorts first, so the same files always give the same choice.
//
// V0.3 has no records that are not public (zumind 0029), so what V0.2 did not
// give to everyone stays out of the archive. `withheld` follows V0.2's
// server/arcprivate.py and server/hold.py, and leans to withholding where the
// rules there depend on things this package does not work out.

import type { ItemVerdict } from "./records.ts";
import { isId, read, type Signed, type Verdict } from "./v02.ts";

/** One line of a V0.2 tag file. */
export interface Line {
  readonly tag: string;
  readonly raw: string;
}

/** A verified record, with every tag it was kept under, sorted. */
export interface Kept extends Signed {
  readonly tags: readonly string[];
}

export interface Refused {
  readonly tag: string;
  readonly verdict: Exclude<Verdict, "ok">;
  /** The first characters of the line, to find it again. */
  readonly start: string;
}

export interface Corpus {
  /** By id. */
  readonly records: ReadonlyMap<string, Kept>;
  readonly refused: readonly Refused[];
}

/** Reads every line: verifies, drops what does not hold, keeps each record once. */
export function collect(lines: Iterable<Line>): Corpus {
  const c = collector();
  for (const line of lines) c.add(line);
  return c.done();
}

/**
 * The same as collect, giving the event loop a turn every `sliceMs` or so: a host that imports a whole city at
 * start goes on answering meanwhile (verifying every line of a city takes seconds).
 */
export async function collectSliced(lines: Iterable<Line>, sliceMs = 50): Promise<Corpus> {
  const c = collector();
  let since = performance.now();
  for (const line of lines) {
    c.add(line);
    if (performance.now() - since >= sliceMs) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      since = performance.now();
    }
  }
  return c.done();
}

function collector(): { add(line: Line): void; done(): Corpus } {
  const found = new Map<string, { best: Signed; tags: Set<string> }>();
  const refused: Refused[] = [];
  // V0.2 kept a record on each tag it was posted to: the same line, verified once.
  const verdicts = new Map<string, ReturnType<typeof read>>();
  const add = ({ tag, raw }: Line): void => {
    const text = raw.endsWith("\n") ? raw.slice(0, -1) : raw;
    if (text.trim() === "") return;
    let got = verdicts.get(text);
    if (got === undefined) {
      got = read(text);
      verdicts.set(text, got);
    }
    if (typeof got === "string") {
      refused.push({ tag, verdict: got, start: text.slice(0, 80) });
      return;
    }
    const held = found.get(got.id);
    if (!held) found.set(got.id, { best: got, tags: new Set([tag]) });
    else {
      held.tags.add(tag);
      if (got.raw < held.best.raw) held.best = got;
    }
  };
  return { add, done: () => sorted(found, refused) };
}

function sorted(found: Map<string, { best: Signed; tags: Set<string> }>, refused: Refused[]): Corpus {
  const records = new Map<string, Kept>();
  for (const id of [...found.keys()].sort()) {
    const { best, tags } = found.get(id) as { best: Signed; tags: Set<string> };
    records.set(id, { ...best, tags: [...tags].sort() });
  }
  return { records, refused };
}

/** Records of one type, in V0.2's replay order for equal causes: by time, then id. */
export function ofType(corpus: Corpus, type: string): Kept[] {
  return [...corpus.records.values()].filter((r) => r.rec.e.type === type).sort(byTime);
}

export const byTime = (a: Kept, b: Kept): number => a.rec.e.at - b.rec.e.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** The body as an object, or an empty one. */
export function bodyOf(r: Kept): Record<string, unknown> {
  const b = r.rec.e.body;
  return b !== null && typeof b === "object" && !Array.isArray(b) ? (b as Record<string, unknown>) : {};
}

export const linkOf = (r: Kept, i: number): string | undefined => {
  const x = r.rec.e.links[i];
  return isId(x) ? x : undefined;
};

// ----------------------------------------------------------- withholding

/**
 * Why V0.2 did not give a record to everyone, or might not have:
 * "undecided" is an archive item someone other than its author marked to
 * drop, when V0.2's own verdict on it was not exported (README.md "名册快照").
 */
export type Withheld = "self" | "held" | "private" | "dropped" | "undecided";

/** Kinds kept for their author alone, sealed or only on the author's own tag. */
const SELF_TYPES: ReadonlySet<string> = new Set([
  "id/sealed",
  "id/index",
  "link/know",
  "link/forget",
  "name/pet",
  "site/draft",
  "os/install",
  "os/uninstall",
  "os/suspend",
  "os/revive",
  "os/grant",
  "os/revoke",
]);
/**
 * Kept on the author's own tag, but public all the same: V0.2 answered anyone
 * who asked which name a person holds (/hub/_name, the /@name address).
 */
const SHOWN_FROM_SELF: ReadonlySet<string> = new Set(["id/handle"]);
/** Kinds V0.2 never held back, whatever their body says (server/hold.py CORE). */
const CORE = ["ev/", "polis/", "id/", "os/"];

/**
 * The records the archive leaves out, and why. `items` is V0.2's own verdict
 * on each archive item (src/lib/arc.js, exported with the roster): whether it
 * was dropped or is private. Without it, only the author's own marks are
 * judged here (V0.2 always lets an author mark their item); a drop by anyone
 * else depends on offices V0.2 judged at the time, and is "undecided": left
 * out, leaning to withholding. `dropped` is the ids V0.2 kept of what it
 * deleted (KEEP/dropped.jsonl): such a record is left out, and so is what
 * follows an archive item that is.
 */
export function withheld(
  corpus: Corpus,
  items?: ReadonlyMap<string, ItemVerdict>,
  dropped: ReadonlySet<string> = new Set(),
): Map<string, Withheld> {
  const out = new Map<string, Withheld>();
  const blocks = new Map<string, Kept>();
  for (const r of corpus.records.values()) {
    const { type } = r.rec.e;
    if (type === "arc/block") blocks.set(r.id, r);
    if (SELF_TYPES.has(type) || type.startsWith("health/") || (!SHOWN_FROM_SELF.has(type) && r.tags.every((t) => t.startsWith("me:"))))
      out.set(r.id, "self");
    else if (!CORE.some((c) => type.startsWith(c)) && bodyOf(r).hold !== undefined) out.set(r.id, "held");
  }

  // An archive item is not public while its author's latest mine/open mark says mine, or its body says private
  // and no mark followed; once dropped, by its author or a coordinator, it is gone.
  const hidden = new Map<string, Withheld>();
  const marks = ofType(corpus, "arc/mark");
  // What V0.2 deleted and still kept a record of (KEEP/dropped.jsonl): gone, however it came back.
  for (const id of dropped) if (corpus.records.has(id)) hidden.set(id, "dropped");
  for (const [id, block] of blocks) {
    if (hidden.has(id)) continue;
    const verdict = items?.get(id);
    if (verdict) {
      if (verdict.state === "drop") hidden.set(id, "dropped");
      else if (verdict.private) hidden.set(id, "private");
      continue;
    }
    const about = marks.filter((m) => linkOf(m, 0) === id);
    if (about.some((m) => bodyOf(m).to === "drop" && m.author === block.author)) {
      hidden.set(id, "dropped");
      continue;
    }
    if (about.some((m) => bodyOf(m).to === "drop")) {
      hidden.set(id, "undecided");
      continue;
    }
    const own = about.filter((m) => m.author === block.author && (bodyOf(m).to === "mine" || bodyOf(m).to === "open"));
    const last = own.at(-1);
    if (last ? bodyOf(last).to === "mine" : bodyOf(block).private === true) hidden.set(id, "private");
  }
  for (const [id, why] of hidden) out.set(id, why);
  for (const r of corpus.records.values()) {
    const { type } = r.rec.e;
    const item = type === "arc/edit" || type === "arc/comment" ? linkOf(r, 0) : type === "arc/connect" ? linkOf(r, 1) : undefined;
    const why = item && hidden.get(item);
    if (why && !out.has(r.id)) out.set(r.id, why);
  }
  return out;
}
