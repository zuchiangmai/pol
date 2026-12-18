// Modified from upstream elie222/rakazo@fd7a6689425773a401f03ec01935c7a895fab407 (packages/core/src/messages/events.ts):
// standalone extraction of REDACTED_MARKER, redactSecrets, and redactSecretsAfter using ./secret-matcher.ts.

import { protectedMatcher, type SecretMatcher } from "./secret-matcher.ts";

/** What redaction writes in place of a secret. */
export const REDACTED_MARKER = "[redacted]";

/** Shorter lines, or lines with spaces such as a key's BEGIN header, also appear in ordinary text. */
const MIN_SECRET_LINE_LENGTH = 16;

function protectedValues(secrets: Iterable<string>): string[] {
  const values = new Set<string>();
  for (const secret of secrets) {
    if (!secret) continue;
    values.add(secret);
    if (!/[\r\n]/.test(secret)) continue;
    for (const line of secret.split(/\r\n?|\n/)) {
      const trimmed = line.trim();
      if (trimmed.length >= MIN_SECRET_LINE_LENGTH && !/\s/.test(trimmed)) values.add(trimmed);
    }
  }
  return [...values];
}

const matchers = new WeakMap<object, { from: string[]; matcher: SecretMatcher }>();

function matcherFor(secrets: Iterable<string>): SecretMatcher {
  if (!Array.isArray(secrets)) return protectedMatcher(protectedValues(secrets));
  const cached = matchers.get(secrets);
  if (
    cached &&
    cached.from.length === secrets.length &&
    cached.from.every((value, index) => value === secrets[index])
  )
    return cached.matcher;
  const matcher = protectedMatcher(protectedValues(secrets));
  matchers.set(secrets, { from: [...secrets], matcher });
  return matcher;
}

export function redactedRanges(value: string, secrets: Iterable<string>): Array<[number, number]> {
  return matcherFor(secrets).ranges(value);
}

export function redactSecrets(value: string, secrets: readonly string[]): string {
  let output = "";
  let offset = 0;
  for (const [start, end] of redactedRanges(value, secrets)) {
    output += `${value.slice(offset, start)}${REDACTED_MARKER}`;
    offset = end;
  }
  return output + value.slice(offset);
}

/** Redacts `text` as the continuation of `before`, so a value split across the two is hidden too. */
export function redactSecretsAfter(before: string, text: string, secrets: readonly string[]): string {
  const value = before + text;
  let output = "";
  let offset = before.length;
  for (const [start, end] of redactedRanges(value, secrets)) {
    if (end <= offset) continue;
    output += `${value.slice(offset, Math.max(start, offset))}${REDACTED_MARKER}`;
    offset = end;
  }
  return output + value.slice(offset);
}
