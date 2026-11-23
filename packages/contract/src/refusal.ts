// What an app throws for a person to read. An app's logic runs in its
// compartment without the language packs, so it says a sentence in the source
// words of its own domain (Simplified Chinese; the domain is the app's name),
// and the view's side says it in the person's language (packages/ui
// src/said). A sentence with no values needs nothing more: `throw new
// Error("仅评委可评分")`. A sentence with values keeps them, so that it is looked
// up as it is written:
//
//   throw refusal("常用地点最多 {n} 个", { n: PLACES_MAX });
//
// Something the app does not do yet is said to the person as NOT_YET, and to
// whoever reads the code as the message (a value of the wrong shape likewise,
// as MALFORMED):
//
//   throw notYet("alliances between cities are not carried yet");

/** The values put into a sentence's {placeholders}. */
export type WordValues = Readonly<Record<string, string | number>>;

/** A sentence for the person: its source words and the values for its placeholders. */
export interface Words {
  readonly s: string;
  readonly values?: WordValues;
}

/** What the person reads for something the app does not do yet (pol's own sentence, domain pol-said). */
export const NOT_YET = "暂不支持此操作";

const fill = (s: string, values: WordValues): string =>
  s.replace(/\{(\w+)\}/g, (m, k: string) => (Object.hasOwn(values, k) ? String(values[k]) : m));

/** An error whose message is `s` with its placeholders filled; `words` keeps `s` and `values` for the view. */
export function refusal(s: string, values: WordValues = {}): Error & { readonly words: Words } {
  return Object.assign(new Error(fill(s, values)), { words: { s, values } });
}

/** What the person reads when an app was handed something in a shape it does not take (pol-said). */
export const MALFORMED = "内容格式不正确";

/** An error for something not done yet: `detail` (the message) says what, the person reads NOT_YET. */
export function notYet(detail: string): Error & { readonly words: Words } {
  return Object.assign(new Error(detail), { words: { s: NOT_YET } });
}

/** An error for a value of the wrong shape: `detail` (the message) says which, the person reads MALFORMED. */
export function malformed(detail: string): Error & { readonly words: Words } {
  return Object.assign(new Error(detail), { words: { s: MALFORMED } });
}
