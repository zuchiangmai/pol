// Vendored from upstream elie222/rakazo@fd7a6689425773a401f03ec01935c7a895fab407 (packages/core/src/messages/secret-matcher.ts).

/**
 * Finds many values in a text in one pass (Aho-Corasick over UTF-16 code units, as `indexOf`
 * matches), so the cost grows with the text and the matches rather than with values * text.
 */
export type SecretMatcher = {
  empty: boolean;
  ranges(text: string): Array<[number, number]>;
  test(text: string): boolean;
};

const ROOT = 0;
const MAX_SECRET_MATCHER_STATES = 1_000_000;
const BUILD_COST = 8;

export function createSecretMatcher(values: readonly string[]): SecretMatcher {
  const scanning = scanningMatcher(values);
  if (scanning.empty) return scanning;
  const present = values.filter(Boolean);
  const budget = present.reduce((total, value) => total + value.length, 0) * BUILD_COST;
  let scanned = 0;
  let indexed: SecretMatcher | undefined;
  const pick = (text: string) => {
    if (indexed) return indexed;
    scanned += text.length * present.length;
    if (scanned <= budget) return scanning;
    indexed = createIndexedMatcher(present);
    return indexed;
  };
  return {
    empty: false,
    ranges: (text) => pick(text).ranges(text),
    test: (text) => pick(text).test(text),
  };
}

export function createIndexedMatcher(
  values: readonly string[],
  maxStates = MAX_SECRET_MATCHER_STATES,
): SecretMatcher {
  const children = new Map<number, number>();
  const key = (state: number, code: number) => state * 0x10000 + code;
  const depth = [0];
  const longest = [0];
  for (const value of values) {
    if (!value) continue;
    let state = ROOT;
    for (let index = 0; index < value.length; index += 1) {
      const edge = key(state, value.charCodeAt(index));
      let child = children.get(edge);
      if (child === undefined) {
        if (depth.length >= maxStates) return scanningMatcher(values);
        child = depth.length;
        depth.push(index + 1);
        longest.push(0);
        children.set(edge, child);
      }
      state = child;
    }
    longest[state] = value.length;
  }

  const fail = new Int32Array(depth.length);
  const byState = new Map<number, Array<[number, number]>>();
  for (const [edge, child] of children) {
    const parent = Math.floor(edge / 0x10000);
    const list = byState.get(parent) ?? [];
    list.push([edge - parent * 0x10000, child]);
    byState.set(parent, list);
  }
  const queue: number[] = [ROOT];
  for (let head = 0; head < queue.length; head += 1) {
    const state = queue[head]!;
    for (const [code, child] of byState.get(state) ?? []) {
      if (state !== ROOT) {
        let fallback = fail[state]!;
        while (fallback !== ROOT && !children.has(key(fallback, code))) fallback = fail[fallback]!;
        fail[child] = children.get(key(fallback, code)) ?? ROOT;
      }
      if (longest[child] === 0) longest[child] = longest[fail[child]!]!;
      queue.push(child);
    }
  }
  const empty = depth.length === 1;

  const scan = (text: string, found: (end: number, length: number) => boolean | undefined) => {
    let state = ROOT;
    for (let index = 0; index < text.length; index += 1) {
      const code = text.charCodeAt(index);
      let child = children.get(key(state, code));
      while (child === undefined && state !== ROOT) {
        state = fail[state]!;
        child = children.get(key(state, code));
      }
      state = child ?? ROOT;
      const length = longest[state]!;
      if (length > 0 && found(index + 1, length)) return;
    }
  };

  return {
    empty,
    ranges(text) {
      if (empty) return [];
      const ranges: Array<[number, number]> = [];
      scan(text, (end, length) => {
        const start = end - length;
        const last = ranges.at(-1);
        if (last && start < last[1]) last[0] = Math.min(last[0], start);
        else ranges.push([start, end]);
        while (ranges.length > 1 && ranges.at(-1)![0] < ranges.at(-2)![1]) {
          const [merged] = ranges.splice(-1, 1);
          const previous = ranges.at(-1)!;
          previous[0] = Math.min(previous[0], merged![0]);
          previous[1] = merged![1];
        }
        const current = ranges.at(-1)!;
        current[1] = end;
        return undefined;
      });
      return ranges;
    },
    test(text) {
      if (empty) return false;
      let found = false;
      scan(text, () => {
        found = true;
        return true;
      });
      return found;
    },
  };
}

const NATIVE_SCAN_MAX_LENGTH = 128;

function prefixTable(pattern: string): Int32Array {
  const fail = new Int32Array(pattern.length);
  let matched = 0;
  for (let index = 1; index < pattern.length; index += 1) {
    const code = pattern.charCodeAt(index);
    while (matched > 0 && pattern.charCodeAt(matched) !== code) matched = fail[matched - 1]!;
    if (pattern.charCodeAt(matched) === code) matched += 1;
    fail[index] = matched;
  }
  return fail;
}

function nextKmpMatch(
  text: string,
  value: string,
  fail: Int32Array,
  startIndex: number,
  initialMatched: number,
): number {
  const length = value.length;
  let matched = initialMatched;
  for (let index = startIndex; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    while (matched > 0 && value.charCodeAt(matched) !== code) matched = fail[matched - 1]!;
    if (value.charCodeAt(matched) === code) matched += 1;
    if (matched === length) return index + 1;
  }
  return -1;
}

function recordKmpMatches(
  text: string,
  value: string,
  fail: Int32Array,
  startIndex: number,
  initialMatched: number,
  starts: Int32Array | undefined,
  ends: Int32Array | undefined,
): [Int32Array | undefined, Int32Array | undefined] {
  const length = value.length;
  let nextStarts = starts;
  let nextEnds = ends;
  for (
    let end = nextKmpMatch(text, value, fail, startIndex, initialMatched);
    end !== -1;
    end = nextKmpMatch(text, value, fail, end, fail[length - 1]!)
  ) {
    nextStarts ??= new Int32Array(text.length + 1);
    nextEnds ??= new Int32Array(text.length + 1);
    const start = end - length;
    nextStarts[start] = nextStarts[start]! + 1;
    nextEnds[end] = nextEnds[end]! + 1;
  }
  return [nextStarts, nextEnds];
}

function scanningMatcher(values: readonly string[]): SecretMatcher {
  const present = values.filter(Boolean);
  return {
    empty: present.length === 0,
    ranges(text) {
      let starts: Int32Array | undefined;
      let ends: Int32Array | undefined;
      for (const value of present) {
        const length = value.length;
        if (length > text.length) continue;
        if (length <= NATIVE_SCAN_MAX_LENGTH) {
          const first = text.indexOf(value);
          if (first === -1) continue;
          starts ??= new Int32Array(text.length + 1);
          ends ??= new Int32Array(text.length + 1);
          starts[first] = starts[first]! + 1;
          ends[first + length] = ends[first + length]! + 1;
          const second = text.indexOf(value, first + 1);
          if (second === -1) continue;
          starts[second] = starts[second]! + 1;
          ends[second + length] = ends[second + length]! + 1;
          if (second + length >= text.length) continue;
          const fail = prefixTable(value);
          [starts, ends] = recordKmpMatches(
            text,
            value,
            fail,
            second + length,
            fail[length - 1]!,
            starts,
            ends,
          );
        } else {
          [starts, ends] = recordKmpMatches(text, value, prefixTable(value), 0, 0, starts, ends);
        }
      }
      if (!starts || !ends) return [];
      const ranges: Array<[number, number]> = [];
      let open = 0;
      let start = 0;
      for (let offset = 0; offset <= text.length; offset += 1) {
        const ending = ends[offset]!;
        const starting = starts[offset]!;
        if (ending === 0 && starting === 0) continue;
        open -= ending;
        if (ending > 0 && open === 0) ranges.push([start, offset]);
        if (starting > 0 && open === 0) start = offset;
        open += starting;
      }
      return ranges;
    },
    test(text) {
      for (const value of present) {
        const length = value.length;
        if (length > text.length) continue;
        if (length <= NATIVE_SCAN_MAX_LENGTH) {
          if (text.includes(value)) return true;
        } else if (nextKmpMatch(text, value, prefixTable(value), 0, 0) !== -1) {
          return true;
        }
      }
      return false;
    },
  };
}

export function coordinateValues(values: string[]): Set<number> {
  const literals = new Set(values);
  return new Set(
    values
      .filter((value) => /^-?\d{1,3}\.\d{3}$/.test(value) && literals.has(`${value}°`))
      .map(Number),
  );
}

function coordinateNumber(value: string): number {
  return Number(
    value.replace(/[,\u066b]/g, ".").replace(/\p{Nd}/gu, (digit) => {
      const point = digit.codePointAt(0)!;
      if (point <= 57) return digit;
      let start = point;
      while (/\p{Nd}/u.test(String.fromCodePoint(start - 1))) start--;
      return String((point - start) % 10);
    }),
  );
}

export function protectedMatcher(
  values: string[],
  numeric = coordinateValues(values),
): SecretMatcher {
  const literal = createSecretMatcher(values);
  if (!numeric.size) return literal;
  function ranges(text: string, checkEncoding = true): Array<[number, number]> {
    const spans = literal.ranges(text);
    const count = spans.length;
    for (const match of text.matchAll(
      /(?<![\w.-])(?:[NSEW])?([+-]?\p{Nd}+(?:[.\u066b]\p{Nd}+)?(?:e[+-]?\p{Nd}+)?)(?:[NSEW])?(?!\w)/giu,
    )) {
      if (numeric.has(coordinateNumber(match[1]!)))
        spans.push([match.index, match.index + match[0].length]);
    }
    for (const match of text.matchAll(
      /(?<![\w.-])(?:[NSEW])?([+-]?\p{Nd}+,\p{Nd}+(?:e[+-]?\p{Nd}+)?)(?:[NSEW])?(?!\w)/giu,
    )) {
      if (numeric.has(coordinateNumber(match[1]!)))
        spans.push([match.index, match.index + match[0].length]);
    }
    for (const match of text.matchAll(
      /(?<!\p{Nd})[+-]?(\p{Nd}{1,3})\s*°\s*(\p{Nd}{1,2}(?:[.,\u066b]\p{Nd}+)?)\s*['′’](?:\s*(\p{Nd}{1,2}(?:[.,\u066b]\p{Nd}+)?)\s*(?:"|″|”|''))?/gu,
    )) {
      const minutes = coordinateNumber(match[2]!);
      const seconds = coordinateNumber(match[3] ?? "0");
      if (minutes >= 60 || seconds >= 60) continue;
      const degrees = Number(
        (coordinateNumber(match[1]!) + minutes / 60 + seconds / 3600).toFixed(3),
      );
      if (numeric.has(degrees) || numeric.has(-degrees))
        spans.push([match.index, match.index + match[0].length]);
    }
    if (checkEncoding && text.includes("%")) {
      for (const part of text.matchAll(/[^\s?&#=]+/g)) {
        if (!part[0].includes("%")) continue;
        const decoded = new URLSearchParams(`q=${part[0]}`).get("q");
        if (decoded && ranges(decoded, false).length)
          spans.push([part.index, part.index + part[0].length]);
      }
    }
    if (spans.length === count) return spans;
    const merged: Array<[number, number]> = [];
    for (const span of spans.sort((a, b) => a[0] - b[0])) {
      const last = merged.at(-1);
      if (last && span[0] < last[1]) last[1] = Math.max(last[1], span[1]);
      else merged.push(span);
    }
    return merged;
  }
  return { empty: false, ranges, test: (text) => ranges(text).length > 0 };
}
