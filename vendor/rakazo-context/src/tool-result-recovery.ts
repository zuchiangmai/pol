// Modified from upstream elie222/rakazo@fd7a6689425773a401f03ec01935c7a895fab407
// (packages/adapters/src/runtime/context/tool-result-recovery.ts):
// declared ToolResultRecovery.secrets explicitly for erasableSyntaxOnly;
// wired local ./text-boundary.ts, ./redact-text.ts, and .ts NodeNext imports.

import { randomBytes } from "node:crypto";
import { redactKeptToolText } from "./redact-text.ts";
import { sliceWellFormed, textBoundary } from "./text-boundary.ts";
import {
  expireToolResultNotice,
  RECOVERABLE_TEXT_OMITTED,
  TOOL_RESULT_BAD_OFFSET,
  TOOL_RESULT_UNAVAILABLE,
  toolResultRecoveryNotice,
} from "./tool-result-recovery.prompt.ts";
import { READ_TOOL_RESULT, readToolResult } from "./tool-result-recovery.tool-definition.ts";

const RESULT_MAX_BYTES = 1_000_000;
const ATTEMPT_MAX_BYTES = 4_000_000;
const PAGE_MAX_BYTES = 4_096;

function encodePage(text: string, offset: number, size: number, hasMore = false): string {
  const encode = (length: number) => {
    const part = sliceWellFormed(text, length);
    return JSON.stringify({
      untrusted: true,
      text: part,
      offset,
      ...(hasMore || part.length < text.length ? { nextOffset: offset + part.length } : {}),
    });
  };
  let low = 0;
  let high = Math.min(size, text.length);
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (Buffer.byteLength(encode(middle), "utf8") <= size) low = middle;
    else high = middle - 1;
  }
  return encode(low);
}

/** Keep the cursor aligned with the text the model actually receives under context pressure. */
export function shortenToolResultPage(source: string, size: number): string | undefined {
  try {
    const page = JSON.parse(source) as {
      untrusted?: unknown;
      text?: unknown;
      offset?: unknown;
      nextOffset?: unknown;
    } | null;
    if (
      page?.untrusted === true &&
      typeof page.text === "string" &&
      typeof page.offset === "number" &&
      Number.isSafeInteger(page.offset)
    )
      return encodePage(page.text, page.offset, size, page.nextOffset !== undefined);
  } catch {
    return undefined;
  }
  return undefined;
}

/** One store per runtime invocation, shared by neither other agents nor resumed attempts. */
export class ToolResultRecovery {
  private readonly results = new Map<string, string>();
  private readonly ids = new Map<string, string>();
  private readonly candidates = new Set<string>();
  private readonly secrets: readonly string[];
  private bytes = 0;

  constructor(secrets: readonly string[] = []) {
    this.secrets = secrets;
  }

  offer(callId: string, text: string): void {
    if (callId && text.length > 128 && text.length <= RESULT_MAX_BYTES) this.candidates.add(callId);
  }

  private retain(callId: string, text: string): void {
    const bytes = Buffer.byteLength(text, "utf8");
    if (bytes > RESULT_MAX_BYTES || this.bytes + bytes > ATTEMPT_MAX_BYTES) return;
    const safe = redactKeptToolText(
      text,
      this.secrets.flatMap((secret) => [secret, JSON.stringify(secret).slice(1, -1)]),
    );
    const safeBytes = Buffer.byteLength(safe, "utf8");
    if (safeBytes > RESULT_MAX_BYTES || this.bytes + safeBytes > ATTEMPT_MAX_BYTES) return;
    const id = randomBytes(9).toString("base64url");
    this.results.set(id, safe);
    this.ids.set(callId, id);
    this.bytes += Math.max(bytes, safeBytes);
  }

  notice = (callId: string, shortenedFrom?: string): string | undefined => {
    if (shortenedFrom !== undefined && this.candidates.delete(callId))
      this.retain(callId, shortenedFrom);
    const id = this.ids.get(callId);
    return id === undefined ? undefined : toolResultRecoveryNotice(id);
  };

  read({ id, offset = 0 }: Record<string, unknown>): string {
    const text = typeof id === "string" ? this.results.get(id) : undefined;
    if (text === undefined) return JSON.stringify({ error: TOOL_RESULT_UNAVAILABLE });
    if (
      typeof offset !== "number" ||
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      offset >= text.length ||
      textBoundary(text, offset) !== offset
    )
      return JSON.stringify({ error: TOOL_RESULT_BAD_OFFSET });
    return encodePage(text.slice(offset), offset, PAGE_MAX_BYTES);
  }
}

export {
  expireToolResultNotice,
  READ_TOOL_RESULT,
  RECOVERABLE_TEXT_OMITTED,
  readToolResult,
  sliceWellFormed,
  textBoundary,
  TOOL_RESULT_BAD_OFFSET,
  TOOL_RESULT_UNAVAILABLE,
  toolResultRecoveryNotice,
};
