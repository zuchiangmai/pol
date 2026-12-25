import { createSecretMatcher } from "./secret-matcher.ts";

const REDACTED_MARKER = "[redacted]";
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
  return maskRanges(value, createSecretMatcher(needles).ranges(value));
}

function maskRanges(value: string, ranges: readonly (readonly [number, number])[]): string {
  let output = "";
  let offset = 0;
  for (const [start, end] of ranges) {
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
      const segment = segments[index] ?? "";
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

/** Masks secrets in text that arrives in chunks, also a secret cut in two by a chunk's end. */
export interface StreamingRedactor {
  /** The masked text that is final now. The last characters are held back while a secret may still start in them. */
  push(chunk: string): string;
  /** What is still held back, masked: call it once the stream ended. */
  finish(): string;
}

export function createStreamingRedactor(secrets: readonly string[]): StreamingRedactor {
  const values = protectedValues(secrets);
  const matcher = createSecretMatcher(values);
  const maxLength = values.reduce((longest, value) => Math.max(longest, value.length), 0);
  let buffer = "";
  let covered = 0;

  const drain = (final: boolean) => {
    let output: string;
    if (values.length === 0) {
      output = buffer;
      buffer = "";
    } else {
      // A match a later chunk completes starts in the last maxLength - 1 units, so text before
      // that is final. A stretch reaching past it is shown now and its rest kept as `covered`: a
      // later match starting inside it extends the same placeholder, so nothing is held for long.
      const cut = final ? buffer.length : Math.max(0, buffer.length - maxLength + 1);
      let offset = covered;
      output = "";
      for (const [start, end] of matcher.ranges(buffer)) {
        if (start >= cut) break;
        if (start >= offset) output += `${buffer.slice(offset, start)}${REDACTED_MARKER}`;
        offset = Math.max(offset, end);
      }
      output += buffer.slice(Math.min(offset, cut), cut);
      covered = Math.max(0, offset - cut);
      buffer = buffer.slice(cut);
    }
    // No-secret path emits the whole buffer; hold a trailing high until the next chunk.
    if (!final && endsWithHighSurrogate(output)) {
      buffer = output.slice(-1) + buffer;
      output = output.slice(0, -1);
    }
    return output;
  };

  return {
    push(chunk) {
      buffer += chunk;
      return drain(false);
    },
    finish: () => drain(true),
  };
}

function endsWithHighSurrogate(value: string): boolean {
  const code = value.charCodeAt(value.length - 1);
  return code >= 0xd800 && code <= 0xdbff;
}
