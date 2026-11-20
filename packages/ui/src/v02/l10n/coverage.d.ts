// What strict code needs of coverage.js (pol: 设置's 语言, through ../../languages.ts).

/** How many of a domain's source sentences a language has: by a person, by machine, stale (the source changed since). */
export interface DomainCoverage {
  readonly domain: string;
  readonly total: number;
  readonly human: number;
  readonly machine: number;
  readonly stale: number;
}

/** How far a language that came with this build is translated, in all and by domain; `source` says who translated its pack. */
export interface Coverage {
  readonly locale: string;
  readonly total: number;
  readonly human: number;
  readonly machine: number;
  readonly stale: number;
  readonly missing: number;
  readonly source: string;
  readonly domains: readonly DomainCoverage[];
}

/** Counts each built-in language's coverage; it loads every source sentence and every pack, so it is asked for only when shown. */
export function coverage(extra?: readonly unknown[]): Promise<Coverage[]>;
/** One number: the share translated, a stale sentence counting half. */
export function pct(c: { readonly total: number; readonly human: number; readonly machine: number; readonly stale: number }): number;
