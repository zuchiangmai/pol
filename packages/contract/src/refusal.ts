/** The values put into a sentence's {placeholders}. */
export type WordValues = Readonly<Record<string, string | number>>;

/** A sentence for the person: its source words and the values for its placeholders. */
export interface Words {
  readonly s: string;
  readonly values?: WordValues;
}

/** What the person reads for something the app does not do yet (pol's own sentence, domain pol-said). */
export const NOT_YET = "This action isn’t supported yet.";

/** `s` with its placeholders filled from `values`; a placeholder with no value stays as written. */
export const fillWords = (s: string, values: WordValues = {}): string =>
  s.replace(/\{(\w+)\}/g, (m, k: string) => (Object.hasOwn(values, k) ? String(values[k]) : m));

/** An error whose message is `s` with its placeholders filled; `words` keeps `s` and `values` for the view. */
export function refusal(s: string, values: WordValues = {}): Error & { readonly words: Words } {
  return Object.assign(new Error(fillWords(s, values)), { words: { s, values } });
}

/** What the person reads when an app was handed something in a shape it does not take (pol-said). */
export const MALFORMED = "The content isn’t in the right format.";

/** An error for something not done yet: `detail` (the message) says what, the person reads NOT_YET. */
export function notYet(detail: string): Error & { readonly words: Words } {
  return Object.assign(new Error(detail), { words: { s: NOT_YET } });
}

/** An error for a value of the wrong shape: `detail` (the message) says which, the person reads MALFORMED. */
export function malformed(detail: string): Error & { readonly words: Words } {
  return Object.assign(new Error(detail), { words: { s: MALFORMED } });
}
