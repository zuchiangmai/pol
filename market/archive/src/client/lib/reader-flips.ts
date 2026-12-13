import { useEffect, useMemo, useState } from "react";
import type { ArcFlipSet, ArcTape, ArcTapeSeg } from "../../model.ts";
import { extractSlideTerms } from "../../query.ts";
import type { Deck } from "./deck.ts";
import { draftFlips } from "./flip.ts";

const PAGES_PER_BATCH = 3;
const MAX_BATCHES = 8;
const MAX_SEGMENTS = 2048;
const MATCH_WINDOW_SEGMENTS = 3;

function supports(text: string, terms: readonly string[]): boolean {
  const words = new Set(text.match(/[a-z0-9-]+/g));
  return terms.filter((term) => (/^[a-z]/.test(term) ? words.has(term) : text.includes(term))).length >= 2;
}

function pageReader(deck: Deck) {
  const cache = new Map<number, Promise<string>>();
  return (index: number) => {
    let text = cache.get(index);
    if (!text) {
      text = deck.text(index, false).then(
        (s) => s.slice(0, 600),
        () => "",
      );
      cache.set(index, text);
    }
    return text;
  };
}

async function estimate(read: (index: number) => Promise<string>, segs: readonly ArcTapeSeg[], base: ArcFlipSet, signal: AbortSignal) {
  const lines = segs.slice(0, MAX_SEGMENTS).map((s) => ({ ...s, text: s.text.slice(0, 256).toLowerCase() }));
  const last = lines.at(-1);
  if (!last) return base;
  const count = base.flips.length;
  const covered = Math.min(count, Math.max(2, Math.ceil(((last.t + last.d) * count) / base.end)));
  const stride = PAGES_PER_BATCH * Math.ceil(count / (PAGES_PER_BATCH * MAX_BATCHES));
  const samples: { index: number; text: string; terms: string[] }[] = [];
  const frequency = new Map<string, number>();
  for (let start = 0; start < covered; start += stride) {
    for (let i = start; i < Math.min(start + PAGES_PER_BATCH, covered); i++) {
      const text = await read(i);
      if (signal.aborted) return base;
      const terms = extractSlideTerms(text);
      if (!terms.length) continue;
      for (const term of terms) frequency.set(term, (frequency.get(term) ?? 0) + 1);
      samples.push({ index: i, text, terms });
    }
  }
  const pages = samples
    .map((p) => ({ ...p, terms: p.terms.filter((term) => frequency.get(term) === 1) }))
    .filter((p) => p.terms.length >= 2);
  if (pages.length < 2) return base;
  const draft = draftFlips(
    pages.map((p) => p.text),
    lines,
  );
  if (!draft) return base;

  const flips = [...base.flips];
  let confirmed = 0;
  let previous = -1;
  for (const turn of draft.flips) {
    const page = pages[turn.page - 1];
    if (!page) continue;
    const start = lines.findIndex((s) => s.t === turn.t);
    const hit = lines.slice(start, start + MATCH_WINDOW_SEGMENTS).find((s) => supports(s.text, page.terms));
    if (!hit || hit.t <= previous) continue;
    previous = hit.t;
    confirmed++;
    const before = flips[page.index - 1];
    const after = flips[page.index + 1]?.t ?? base.end;
    if (before && before.t < hit.t && hit.t < after) flips[page.index] = { page: page.index + 1, t: hit.t };
  }
  return confirmed >= 2 ? { ...base, flips } : base;
}

export function useReaderFlips(deck: Deck | null, tape: ArcTape | undefined, base: ArcFlipSet | undefined, active: boolean) {
  const read = useMemo(() => (deck ? pageReader(deck) : undefined), [deck]);
  const segs = tape?.parts.length ? tape.segs : undefined;
  const job = useMemo(
    () => (read && segs && segs.length >= 2 && base && base.flips.length >= 2 ? { id: Symbol(), read, segs, base } : undefined),
    [read, segs, base],
  );
  const [result, setResult] = useState<{ id: symbol; turns: ArcFlipSet }>();
  useEffect(() => {
    if (!active || !job || job.id === result?.id) return;
    const stop = new AbortController();
    void estimate(job.read, job.segs, job.base, stop.signal).then((turns) => {
      if (!stop.signal.aborted) setResult({ id: job.id, turns });
    });
    return () => stop.abort();
  }, [job, active, result?.id]);
  return result && result.id === job?.id ? result.turns : base;
}
