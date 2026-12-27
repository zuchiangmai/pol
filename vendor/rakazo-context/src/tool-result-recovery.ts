import { randomBytes } from "node:crypto";
import { redactKeptToolText } from "./redact-text.ts";
import { sliceWellFormed, textBoundary } from "./text-boundary.ts";
import {
  TOOL_RESULT_BAD_OFFSET,
  TOOL_RESULT_UNAVAILABLE,
  toolResultRecoveryNotice,
} from "./tool-result-recovery.prompt.ts";

const RESULT_MAX_BYTES = 1_000_000;
const ATTEMPT_MAX_BYTES = 4_000_000;
const PAGE_MAX_BYTES = 4_096;

function encodePage(text: string, offset: number, size: number): string {
  const encode = (length: number) => {
    const part = sliceWellFormed(text, length);
    return JSON.stringify({
      untrusted: true,
      text: part,
      offset,
      ...(part.length < text.length ? { nextOffset: offset + part.length } : {}),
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

export interface ToolResultRecoveryOptions {
  readonly maxAttemptBytes?: number;
  readonly maxResultBytes?: number;
  readonly evictOldest?: boolean;
  readonly idFor?: (callId: string, safeText: string) => string;
  readonly formatNotice?: (id: string) => string;
}

export class ToolResultRecovery {
  private readonly results = new Map<string, string>();
  private readonly entryBytes = new Map<string, number>();
  private readonly ids = new Map<string, string>();
  private readonly idToCallId = new Map<string, string>();
  private readonly candidates = new Set<string>();
  private readonly secrets: readonly string[];
  private readonly maxAttemptBytes: number;
  private readonly maxResultBytes: number;
  private readonly evictOldest: boolean;
  private readonly idFor: (callId: string, safeText: string) => string;
  private readonly formatNotice: (id: string) => string;
  private bytes = 0;

  constructor(secrets: readonly string[] = [], options: ToolResultRecoveryOptions = {}) {
    this.secrets = secrets;
    this.maxAttemptBytes = options.maxAttemptBytes ?? ATTEMPT_MAX_BYTES;
    this.maxResultBytes = options.maxResultBytes ?? RESULT_MAX_BYTES;
    this.evictOldest = options.evictOldest === true;
    this.idFor = options.idFor ?? (() => randomBytes(9).toString("base64url"));
    this.formatNotice = options.formatNotice ?? toolResultRecoveryNotice;
  }

  get bytesUsed(): number {
    return this.bytes;
  }

  offer(callId: string, text: string): void {
    if (callId && text.length > 128 && Buffer.byteLength(text, "utf8") <= this.maxResultBytes) this.candidates.add(callId);
  }

  idOf(callId: string): string | undefined {
    const id = this.ids.get(callId);
    return id !== undefined && this.results.has(id) ? id : undefined;
  }

  private retain(callId: string, text: string, extraSecrets: readonly string[] = []): void {
    const existingId = this.ids.get(callId);
    if (existingId !== undefined && this.results.has(existingId)) return;
    const rawBytes = Buffer.byteLength(text, "utf8");
    if (rawBytes > this.maxResultBytes) return;
    const allSecrets = extraSecrets.length > 0 ? [...this.secrets, ...extraSecrets] : this.secrets;
    const safe = redactKeptToolText(
      text,
      allSecrets.flatMap((secret) => [secret, JSON.stringify(secret).slice(1, -1)]),
    );
    const safeBytes = Buffer.byteLength(safe, "utf8");
    if (safeBytes > this.maxResultBytes || safeBytes > this.maxAttemptBytes) return;
    const charge = this.evictOldest ? safeBytes : Math.max(rawBytes, safeBytes);
    if (charge > this.maxAttemptBytes) return;
    const id = this.idFor(callId, safe);
    if (this.results.has(id)) {
      this.ids.set(callId, id);
      return;
    }
    if (this.evictOldest) {
      while (this.bytes + charge > this.maxAttemptBytes && this.results.size > 0) {
        const oldestId = this.results.keys().next().value;
        if (oldestId === undefined) break;
        const removedBytes = this.entryBytes.get(oldestId) ?? 0;
        this.results.delete(oldestId);
        this.entryBytes.delete(oldestId);
        const oldCallId = this.idToCallId.get(oldestId);
        if (oldCallId !== undefined) {
          this.idToCallId.delete(oldestId);
          if (this.ids.get(oldCallId) === oldestId) this.ids.delete(oldCallId);
        }
        this.bytes = Math.max(0, this.bytes - removedBytes);
      }
    }
    if (this.bytes + charge > this.maxAttemptBytes) return;
    this.results.set(id, safe);
    this.entryBytes.set(id, charge);
    this.ids.set(callId, id);
    this.idToCallId.set(id, callId);
    this.bytes += charge;
  }

  notice = (callId: string, shortenedFrom?: string, extraSecrets?: readonly string[]): string | undefined => {
    if (shortenedFrom !== undefined && this.candidates.delete(callId))
      this.retain(callId, shortenedFrom, extraSecrets);
    const id = this.idOf(callId);
    return id === undefined ? undefined : this.formatNotice(id);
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
