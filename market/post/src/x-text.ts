const URL_RE = /https?:\/\/[^\s<>()]+/gi;
const HASHTAG_RE = /(?:^|\s)(#[\p{L}\p{N}_]{1,60})/gu;

interface XPostMetrics {
  readonly weighted: number;
  readonly remaining: number;
  readonly cjkUsed: number;
  readonly over: boolean;
  readonly urls: readonly string[];
}

function codePointXWeight(cp: number): number {
  if (cp <= 0x10ff) return 1;
  if (cp >= 0x2000 && cp <= 0x200d) return 1;
  if (cp >= 0x2010 && cp <= 0x201f) return 1;
  if (cp >= 0x2032 && cp <= 0x2037) return 1;
  return 2;
}

/** Computes exact X weighted length (280 max; URLs always count as 23). */
export function measureXPost(text: string): XPostMetrics {
  const urls: string[] = [];
  let weighted = 0;
  let lastIndex = 0;
  URL_RE.lastIndex = 0;

  for (const match of text.matchAll(URL_RE)) {
    const start = match.index ?? 0;
    const rawUrl = match[0] ?? "";
    const before = text.slice(lastIndex, start);
    for (const ch of before) {
      weighted += codePointXWeight(ch.codePointAt(0) ?? 0);
    }
    urls.push(rawUrl);
    weighted += 23;
    lastIndex = start + rawUrl.length;
  }

  for (const ch of text.slice(lastIndex)) {
    weighted += codePointXWeight(ch.codePointAt(0) ?? 0);
  }

  return {
    weighted,
    remaining: 280 - weighted,
    cjkUsed: Math.ceil(weighted / 2),
    over: weighted > 280,
    urls,
  };
}

/** Splits a single over-limit block into clean sentence/clause chunks within `maxWeight` (default 268 to leave room for `1/N`). */
export function splitIntoXThread(raw: string, maxWeight = 268): string[] {
  const trimmed = raw.trim();
  if (!trimmed) return [""];
  if (measureXPost(trimmed).weighted <= maxWeight) return [trimmed];

  const paragraphs = trimmed
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);

  const chunks: string[] = [];

  const pushBounded = (block: string): void => {
    let rest = block.trim();
    while (rest.length > 0) {
      if (measureXPost(rest).weighted <= maxWeight) {
        chunks.push(rest);
        break;
      }
      let bestEnd = 0;
      let lastPunctEnd = 0;
      let lastSpaceEnd = 0;
      let idx = 0;
      for (const ch of rest) {
        const nextIdx = idx + ch.length;
        const w = measureXPost(rest.slice(0, nextIdx)).weighted;
        if (w > maxWeight) break;
        bestEnd = nextIdx;
        if ("。！？；.!?\n".includes(ch)) lastPunctEnd = nextIdx;
        else if ("，、, ".includes(ch)) lastSpaceEnd = nextIdx;
        idx = nextIdx;
      }
      const cut =
        lastPunctEnd >= Math.floor(bestEnd * 0.45)
          ? lastPunctEnd
          : lastSpaceEnd >= Math.floor(bestEnd * 0.6)
            ? lastSpaceEnd
            : Math.max(1, bestEnd);
      const head = rest.slice(0, cut).trim();
      if (head) chunks.push(head);
      rest = rest.slice(cut).trim();
    }
  };

  let acc = "";
  for (const para of paragraphs) {
    if (!acc) {
      if (measureXPost(para).weighted <= maxWeight) {
        acc = para;
      } else {
        pushBounded(para);
      }
      continue;
    }
    const combined = `${acc}\n\n${para}`;
    if (measureXPost(combined).weighted <= maxWeight) {
      acc = combined;
    } else {
      chunks.push(acc);
      acc = "";
      if (measureXPost(para).weighted <= maxWeight) {
        acc = para;
      } else {
        pushBounded(para);
      }
    }
  }
  if (acc) chunks.push(acc);

  return chunks.length > 0 ? chunks.slice(0, 25) : [trimmed];
}

/** Formats segments for X publishing with optional `1/N` numbering and trailing Garden link. */
export function formatXPosts(opts: {
  readonly texts: readonly string[];
  readonly numbered: boolean;
  readonly trailingLink?: string;
}): string[] {
  const total = opts.texts.length;
  return opts.texts.map((raw, idx) => {
    let out = raw.trim();
    if (opts.numbered && total > 1) {
      out = out ? `${out} (${idx + 1}/${total})` : `(${idx + 1}/${total})`;
    }
    if (opts.trailingLink && idx === total - 1 && !out.includes(opts.trailingLink)) {
      out = `${out}\n\n${opts.trailingLink}`;
    }
    return out;
  });
}

/** Builds segment-aligned X post strings so composer meters, timeline previews, and outbound calls share identical text. */
export function buildXSegmentTexts(
  segments: readonly { readonly text: string; readonly media: readonly unknown[] }[],
  numbered: boolean,
): string[] {
  const activeIndices: number[] = [];
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    if (seg && (seg.text.trim().length > 0 || seg.media.length > 0)) activeIndices.push(i);
  }
  const formatted = formatXPosts({
    texts: activeIndices.map((idx) => segments[idx]?.text ?? ""),
    numbered,
  });
  const byIdx = new Map<number, string>();
  activeIndices.forEach((segIdx, orderIdx) => {
    byIdx.set(segIdx, formatted[orderIdx] ?? "");
  });
  return segments.map((_, idx) => byIdx.get(idx) ?? "");
}

/** Builds merged Instagram caption and counts `#hashtags` (Instagram max: 2,200 chars, 30 hashtags). */
export function analyzeInsCaption(
  caption: string,
  segments: readonly string[],
): {
  readonly effective: string;
  readonly length: number;
  readonly hashtagCount: number;
  readonly overChars: boolean;
  readonly overHashtags: boolean;
} {
  const effective =
    caption.trim() ||
    segments
      .map((s) => s.trim())
      .filter(Boolean)
      .join("\n\n");
  let hashtagCount = 0;
  HASHTAG_RE.lastIndex = 0;
  for (const _ of effective.matchAll(HASHTAG_RE)) {
    hashtagCount += 1;
  }
  return {
    effective,
    length: effective.length,
    hashtagCount,
    overChars: effective.length > 2200,
    overHashtags: hashtagCount > 30,
  };
}

const THREADS_POST_LIMIT = 500;

/** Measures one Threads post against its 500-character limit. */
export function measureThreadsPost(text: string): { readonly count: number; readonly over: boolean } {
  const count = [...text].length;
  return { count, over: count > THREADS_POST_LIMIT };
}

/** Measures Bluesky 300-grapheme post limit and extracts first external link card URL. */
export function measureBlueskyPost(text: string): {
  readonly count: number;
  readonly over: boolean;
  readonly firstUrl?: string;
  readonly firstHost?: string;
} {
  const count = [...text].length;
  URL_RE.lastIndex = 0;
  const match = URL_RE.exec(text);
  const firstUrl = match?.[0];
  let firstHost: string | undefined;
  if (firstUrl) {
    try {
      firstHost = new URL(firstUrl).hostname.replace(/^www\./, "");
    } catch {
      firstHost = undefined;
    }
  }
  return {
    count,
    over: count > 300,
    ...(firstUrl ? { firstUrl } : {}),
    ...(firstHost ? { firstHost } : {}),
  };
}

/** Measures Farcaster Cast UTF-8 byte length (320B feed fold threshold, 1024B hard protocol cap). */
export function measureFarcasterCast(text: string): {
  readonly bytes: number;
  readonly folded: boolean;
  readonly over: boolean;
} {
  const bytes = new TextEncoder().encode(text).byteLength;
  return {
    bytes,
    folded: bytes > 320 && bytes <= 1024,
    over: bytes > 1024,
  };
}

/** Measures merged Facebook Page post length (480-char feed fold threshold, 60,000-char cap) and extracts first link URL. */
export function measureFacebookPost(segments: readonly string[]): {
  readonly effective: string;
  readonly length: number;
  readonly folded: boolean;
  readonly over: boolean;
  readonly firstUrl?: string;
  readonly firstHost?: string;
} {
  const effective = segments
    .map((s) => s.trim())
    .filter(Boolean)
    .join("\n\n");
  const length = [...effective].length;
  URL_RE.lastIndex = 0;
  const match = URL_RE.exec(effective);
  const firstUrl = match?.[0];
  let firstHost: string | undefined;
  if (firstUrl) {
    try {
      firstHost = new URL(firstUrl).hostname.replace(/^www\./, "");
    } catch {
      firstHost = undefined;
    }
  }
  return {
    effective,
    length,
    folded: length > 480 && length <= 60_000,
    over: length > 60_000,
    ...(firstUrl ? { firstUrl } : {}),
    ...(firstHost ? { firstHost } : {}),
  };
}
