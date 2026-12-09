function levenshteinDistance(a: string, b: string): number {
  if (a === b) return 0;
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;
  const prev = new Array<number>(b.length + 1);
  const curr = new Array<number>(b.length + 1);
  for (let j = 0; j <= b.length; j++) {
    prev[j] = j;
  }
  for (let i = 1; i <= a.length; i++) {
    curr[0] = i;
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= b.length; j++) {
      const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
      const del = (prev[j] ?? 0) + 1;
      const ins = (curr[j - 1] ?? 0) + 1;
      const sub = (prev[j - 1] ?? 0) + cost;
      curr[j] = Math.min(del, ins, sub);
    }
    for (let j = 0; j <= b.length; j++) {
      prev[j] = curr[j] ?? 0;
    }
  }
  return prev[b.length] ?? a.length;
}

/** Suggests the closest matching candidate within `maxDistance` edits. */
export function suggestClosest(input: string, candidates: readonly string[], maxDistance = 2): string | undefined {
  const needle = input.trim().toLowerCase();
  if (needle === "") return undefined;
  const effectiveMax = needle.length <= 2 ? Math.min(maxDistance, 1) : maxDistance;

  let bestCandidate: string | undefined;
  let bestDistance = Number.POSITIVE_INFINITY;
  let bestSameFirst = false;
  let tied = false;

  for (const candidate of candidates) {
    const lower = candidate.toLowerCase();
    if (lower === needle) return candidate;
    const dist = levenshteinDistance(needle, lower);
    const sameFirst = lower[0] === needle[0];
    if (dist < bestDistance || (dist === bestDistance && sameFirst && !bestSameFirst)) {
      bestDistance = dist;
      bestCandidate = candidate;
      bestSameFirst = sameFirst;
      tied = false;
    } else if (dist === bestDistance && sameFirst === bestSameFirst && candidate !== bestCandidate) {
      tied = true;
    }
  }

  if (!tied && bestCandidate !== undefined && bestDistance <= 1 && bestDistance <= effectiveMax) {
    return bestCandidate;
  }

  if (needle.length >= 3) {
    const prefixMatches = candidates.filter((candidate) => candidate.toLowerCase().startsWith(needle));
    if (prefixMatches.length === 1) {
      return prefixMatches[0];
    }
  }

  if (!tied && bestCandidate !== undefined && bestDistance <= effectiveMax) {
    return bestCandidate;
  }

  return undefined;
}
