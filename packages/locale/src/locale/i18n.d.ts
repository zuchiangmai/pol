// What strict code needs of i18n.js (pol: the shell's words, packages/ui/src/words.ts).

/** Values for a message's placeholders; keys starting with `$` are for translators and tools, not drawn. */
export type Values = Readonly<Record<string, unknown>>;

/** The words of one domain: the source sentence in, the person's words out. */
export interface T {
  (src: string, values?: Values): string;
  readonly domain: string;
  id(src: string, ctx?: string): string;
}

export const SOURCE: string;
export const PSEUDO: string;
export const WORDS_EVENT: string;
export function hashId(src: string, ctx?: string): string;
/** Why a translation does not fit its source (placeholders, markup, length); null when it does. */
export function check(src: string, text: string, max?: number): string | null;
export function domain(d: string): T;
export function dictOf(d: string): Record<string, [string, string]>;
export function chain(): string[];
export function lang(): string;
export function locale(): string;
export function dirOf(tag: string): "ltr" | "rtl";
export function prefs(): string[];
export function setPrefs(list: readonly string[]): void;
/** Takes the languages, picks the words for them and redraws the page's language (no reload). */
export function applyPrefs(list: readonly string[]): Promise<void>;

type DateStyle = "short" | "medium" | "long" | "full";
/** Fills a message's placeholders in `loc` (the language in use when left out). */
export function format(msg: string, values?: Values, loc?: string): string;
/** The Intl options of a time of day, the same everywhere (fmt.clock): no zero before the hour in Chinese. */
export function clockOpts(loc?: string): Intl.DateTimeFormatOptions;
export const fmt: {
  date(d: number | Date, style?: DateStyle): string;
  time(d: number | Date, style?: DateStyle): string;
  /** A time of day, the same way everywhere: 下午2:00, 9:30, 2:00 PM, 08:00. */
  clock(d: number | Date, timeZone?: string): string;
  dateTime(d: number | Date, opts?: Intl.DateTimeFormatOptions): string;
  dateRange(a: number, b: number, style?: DateStyle): string;
  stamp(d: number | Date): string;
  number(n: number, opts?: Intl.NumberFormatOptions): string;
  list(items: readonly unknown[], type?: "conjunction" | "disjunction" | "unit"): string;
  bytes(n: number): string;
  ago(t: number, now?: number): string;
  language(tag: string, inLang?: string): string;
};
