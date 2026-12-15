import { useEffect, useMemo, useState } from "react";
import type { ArcFlipSet, ArcTape, ArcTapeSeg } from "../../model.ts";
import { extractSlideTerms } from "../../query.ts";
import type { Deck } from "./deck.ts";
import { draftFlips, segMatchText } from "./flip.ts";

const PAGES_PER_BATCH = 3;
const MAX_BATCHES = 8;
const MAX_SEGMENTS = 2048;
const MATCH_WINDOW_SEGMENTS = 3;
const MAX_ALIGN_TERMS = 24;
const CJK_PARTICLES = /[的了在是和与及或对把被从到为着过]/g;

function slideAlignTerms(rawText: string): string[] {
  const base = extractSlideTerms(rawText);
  if (!/[\u4e00-\u9fff]/.test(rawText)) return base;
  const seen = new Set(base);
  const out = [...base];
  for (const run of rawText.match(/[\u4e00-\u9fff]{2,}/g) ?? []) {
    for (const part of run.split(CJK_PARTICLES)) {
      for (let i = 0; i + 1 < part.length && out.length < MAX_ALIGN_TERMS; i++) {
        const gram = part.slice(i, i + 2);
        if (seen.has(gram)) continue;
        seen.add(gram);
        out.push(gram);
      }
    }
  }
  return out;
}

function matchCount(text: string, terms: readonly string[]): number {
  const words = new Set(text.match(/[a-z0-9-]+/g));
  return terms.filter((term) => (/^[a-z]/.test(term) ? words.has(term) : text.includes(term))).length;
}

function supports(text: string, terms: readonly string[]): boolean {
  return matchCount(text, terms) >= 2;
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

async function estimate(
  read: (index: number) => Promise<string>,
  segs: readonly ArcTapeSeg[],
  tape: Pick<ArcTape, "langs">,
  base: ArcFlipSet,
  signal: AbortSignal,
) {
  const lines = segs.slice(0, MAX_SEGMENTS).map((s) => ({ ...s, text: segMatchText(s, tape).slice(0, 512).toLowerCase() }));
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
      const terms = slideAlignTerms(text);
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

  const anchors: { index: number; t: number }[] = [];
  let previous = -1;
  for (const turn of draft.flips) {
    const page = pages[turn.page - 1];
    if (!page) continue;
    const start = lines.findIndex((s) => s.t === turn.t);
    if (start < 0) continue;
    const window = lines.slice(start, start + MATCH_WINDOW_SEGMENTS);
    if (!supports(window.map((s) => s.text).join(" "), page.terms)) continue;
    const hit = window.find((s) => supports(s.text, page.terms)) ?? window.find((s) => matchCount(s.text, page.terms) > 0);
    if (!hit || hit.t <= previous || hit.t >= base.end) continue;
    const lastAnchor = anchors.at(-1);
    if (lastAnchor && page.index <= lastAnchor.index) continue;
    previous = hit.t;
    anchors.push({ index: page.index, t: hit.t });
  }
  if (anchors.length < 2) return base;

  const flips = [...base.flips];
  const points = anchors[0]?.index === 0 ? anchors : [{ index: 0, t: 0 }, ...anchors];
  for (let p = 0; p < points.length; p++) {
    const cur = points[p];
    if (!cur) continue;
    flips[cur.index] = { page: cur.index + 1, t: cur.t };
    const next = points[p + 1];
    if (!next) continue;
    const gap = next.index - cur.index;
    for (let k = cur.index + 1; k < next.index; k++) {
      flips[k] = { page: k + 1, t: Math.round(cur.t + ((next.t - cur.t) * (k - cur.index)) / gap) };
    }
  }
  const tail = points.at(-1);
  if (tail && tail.index < count - 1) {
    let endIdx = count;
    for (let k = tail.index + 1; k < count; k++) {
      if ((base.flips[k]?.t ?? base.end) > tail.t) {
        endIdx = k;
        break;
      }
    }
    const targetEnd = endIdx < count ? (base.flips[endIdx]?.t ?? base.end) : base.end;
    const gap = endIdx - tail.index;
    for (let k = tail.index + 1; k < endIdx; k++) {
      flips[k] = { page: k + 1, t: Math.round(tail.t + ((targetEnd - tail.t) * (k - tail.index)) / gap) };
    }
  }
  return { ...base, flips };
}

export function useReaderFlips(deck: Deck | null, tape: ArcTape | undefined, base: ArcFlipSet | undefined, active: boolean) {
  const read = useMemo(() => (deck ? pageReader(deck) : undefined), [deck]);
  const segs = tape?.parts.length ? tape.segs : undefined;
  const job = useMemo(
    () =>
      read && tape && segs && segs.length >= 2 && base && base.flips.length >= 2 ? { id: Symbol(), read, segs, tape, base } : undefined,
    [read, tape, segs, base],
  );
  const [result, setResult] = useState<{ id: symbol; turns: ArcFlipSet }>();
  useEffect(() => {
    if (!active || !job || job.id === result?.id) return;
    const stop = new AbortController();
    void estimate(job.read, job.segs, job.tape, job.base, stop.signal).then((turns) => {
      if (!stop.signal.aborted) setResult({ id: job.id, turns });
    });
    return () => stop.abort();
  }, [job, active, result?.id]);
  return result && result.id === job?.id ? result.turns : base;
}
