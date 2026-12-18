// Modified from upstream elie222/rakazo@fd7a6689425773a401f03ec01935c7a895fab407
// (packages/adapters/src/integrations/connector-safety.ts,
//  packages/adapters/src/runtime/pi/pi-runtime-errors.ts,
//  packages/core/src/messages/events.ts):
// standalone extraction of redactKeptToolText, sanitizeSensitiveText, and redactSecrets
// with zero external workspace dependencies.

export const REDACTED_MARKER = "[redacted]";

const MIN_SECRET_LINE_LENGTH = 16;
const STRING_FIELD = /("([\w.-]+)"\s*:\s*)"(?:[^"\\]|\\.)*"/g;
const CREDENTIAL_NAME = /api[._-]?key|token|password|passwd|secret|authorization|credential/i;
const PAGINATION_TOKEN = /^(?:next[._-]?)?page[._-]?token$/i;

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

export function redactSecrets(value: string, secrets: readonly string[]): string {
  const needles = protectedValues(secrets);
  if (needles.length === 0 || !value) return value;
  const spans: Array<[number, number]> = [];
  for (const needle of needles) {
    let from = 0;
    while (from <= value.length - needle.length) {
      const index = value.indexOf(needle, from);
      if (index === -1) break;
      spans.push([index, index + needle.length]);
      from = index + 1;
    }
  }
  if (spans.length === 0) return value;
  spans.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged: Array<[number, number]> = [];
  for (const span of spans) {
    const last = merged.at(-1);
    if (last && span[0] < last[1]) last[1] = Math.max(last[1], span[1]);
    else merged.push([span[0], span[1]]);
  }
  let output = "";
  let offset = 0;
  for (const [start, end] of merged) {
    output += `${value.slice(offset, start)}${REDACTED_MARKER}`;
    offset = end;
  }
  return output + value.slice(offset);
}

function redactJwtText(message: string): string {
  if (!message.includes("eyJ")) return message;
  return message.replace(/[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)*/g, (candidate) => {
    if (!candidate.includes("eyJ") || !candidate.includes(".")) return candidate;
    const segments = candidate.split(".");
    const kept: string[] = [];
    for (let index = 0; index < segments.length; index++) {
      const segment = segments[index]!;
      const start = index + 2 < segments.length ? segment.indexOf("eyJ") : -1;
      if (start < 0 || start + 3 === segment.length) kept.push(segment);
      else {
        kept.push(`${segment.slice(0, start)}[redacted]`);
        index += 2;
      }
    }
    return kept.join(".");
  });
}

export function sanitizeSensitiveText(message: string): string {
  return redactJwtText(
    message
      .replace(/sk-or-v1-[a-zA-Z0-9]+/g, "[redacted]")
      .replace(/(?<![A-Za-z0-9])sk-[a-zA-Z0-9_-]+/g, "[redacted]")
      .replace(/Bearer\s+[^\s"',;&]+/gi, "Bearer [redacted]"),
  )
    .replace(/COMPOSIO_API_KEY[=:]?\s*\S+/gi, "COMPOSIO_API_KEY=[redacted]")
    .replace(
      /((?:api[_-]?key|access[_-]?token|password|secret)\s*[=:]\s*)[^\s"',;&]+/gi,
      "$1[redacted]",
    )
    .replace(/((?:auth|authorization)\s*[=:]\s*)(?!Bearer\b)[^\s"',;&]+/gi, "$1[redacted]");
}

export function redactKeptToolText(text: string, secrets: readonly string[]): string {
  return sanitizeSensitiveText(redactSecrets(text, secrets)).replace(
    STRING_FIELD,
    (field, prefix: string, name: string) =>
      CREDENTIAL_NAME.test(name) && !PAGINATION_TOKEN.test(name) ? `${prefix}"[redacted]"` : field,
  );
}
