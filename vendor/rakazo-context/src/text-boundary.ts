// Modified from upstream elie222/rakazo@fd7a6689425773a401f03ec01935c7a895fab407
// (packages/core/src/primitives/slice-well-formed.ts & packages/core/src/messages/markdown-plain.ts):
// standalone extraction of UTF-16 surrogate-pair-safe boundary and truncation helpers.

/** `value.slice(0, end)` that backs off one unit when the cut would split a surrogate pair. */
export function sliceWellFormed(value: string, end: number): string {
  const before = value.charCodeAt(end - 1);
  const after = value.charCodeAt(end);
  const splits = before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff;
  return value.slice(0, splits ? end - 1 : end);
}

/** Keep UTF-16 offsets while avoiding cuts inside a surrogate pair. */
export function textBoundary(text: string, offset: number): number {
  const before = text.charCodeAt(offset - 1);
  const after = text.charCodeAt(offset);
  return before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff
    ? offset - 1
    : offset;
}

/** Return a shorter nonempty prefix length, or zero when none exists. */
export function shortenedTextLength(text: string): number {
  const half = textBoundary(text, Math.floor(text.length / 2));
  // When the first character is a surrogate pair, retain it if there is more text.
  return half || (text.length > 2 ? 2 : 0);
}

/** Shorten plain text without splitting a surrogate pair. */
export function truncatePlainText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  return text.slice(0, textBoundary(text, maxChars));
}
