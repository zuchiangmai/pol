import type { ServiceFailure } from "@pol/contract/app";
import { type NextStep, stepOf } from "@pol/contract/link";

export type { NextStep } from "@pol/contract/link";
export { stepOf };

export function wordOfStatus(status: number, always = false): string {
  if (status === 0) return "offline";
  if (status >= 500 || status === 408 || status === 425 || status === 429) return "busy";
  if (status === 404) return always ? "busy" : "none";
  if (status === 401) return "auth";
  if (status === 403) return "deny";
  if (status === 413) return "big";
  return "bad";
}

const RETRY_AFTER_SECONDS = /^(0|[1-9][0-9]*)$/;

export function parseRetryAfterMs(header: string | null | undefined): number | undefined {
  if (!header) return undefined;
  const trimmed = header.trim();
  if (!RETRY_AFTER_SECONDS.test(trimmed)) return undefined;
  const seconds = Number(trimmed);
  if (!Number.isSafeInteger(seconds) || seconds < 0) return undefined;
  return seconds * 1_000;
}

const SENTENCES: Readonly<Record<string, string>> = {
  offline: "You’re offline.",
  timeout: "The city’s server didn’t respond in time.",
  busy: "The city’s server is busy. It will try again automatically.",
  stale: "The city’s records just changed. Try again.",
  conflict: "Idempotency key already used with different input.",
  full: "You’ve used up your storage in this city.",
  big: "This is too large for the city to accept.",
  auth: "Sign in first.",
  unregistered: "This identity isn’t registered. Register it again first.",
  registering: "Registering with PLC. Try again in a moment.",
  bad: "This entry isn’t valid, so the city won’t accept it.",
  deny: "The city doesn’t accept this entry.",
  closed: "This city is closed and can only be viewed.",
  none: "The city doesn’t offer this.",
  broken: "Something went wrong here.",
};

/** The sentence a person reads for a word. What a developer reads is the error's `detail`. */
export function sentenceOf(word: string): string {
  return (Object.hasOwn(SENTENCES, word) ? SENTENCES[word] : undefined) ?? (SENTENCES.deny as string);
}

export const SERVICE_FULL = "This service has reached its usage limit. Try again later.";

/** The sentence a person reads for a word a city service answered with. */
export function serviceSentenceOf(word: string): string {
  return word === "full" ? SERVICE_FULL : sentenceOf(word);
}

/** A request to the host that did not succeed. `message` is for the person; `detail` is for whoever repairs it. */
export class LinkError extends Error {
  override name = "LinkError";
  readonly word: string;
  readonly step: NextStep;
  /** The HTTP status of the answer; 0 when none came. */
  readonly status: number;
  readonly detail: string;
  readonly retryAfterMs?: number | undefined;

  constructor(word: string, status: number, detail: string, message = sentenceOf(word), retryAfterMs?: number) {
    super(message);
    this.word = word;
    this.step = stepOf(word);
    this.status = status;
    this.detail = detail;
    if (retryAfterMs !== undefined) this.retryAfterMs = retryAfterMs;
  }
}

export class ServiceError extends LinkError implements ServiceFailure {
  override name = "ServiceError";
  readonly service: string;
  readonly call: string;
  readonly err: string;

  constructor(service: string, call: string, word: string, status: number, detail: string) {
    super(word, status, detail, serviceSentenceOf(word));
    this.service = service;
    this.call = call;
    this.err = word;
  }
}
