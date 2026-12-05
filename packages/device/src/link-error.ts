import type { ServiceFailure } from "@pol/contract/app";
import { type NextStep, stepOf } from "@pol/contract/link";

export type { NextStep } from "@pol/contract/link";
export { stepOf };

/**
 * The word for an answer that carries none of its own. `always` is for an
 * endpoint every host has (zu-recs, zu-diff, zu-live): there, "not found" is a
 * host that is still starting or a proxy in front of it, not a missing thing.
 */
export function wordOfStatus(status: number, always = false): string {
  if (status === 0) return "offline";
  if (status >= 500 || status === 408 || status === 425 || status === 429) return "busy";
  if (status === 404) return always ? "busy" : "none";
  if (status === 401) return "auth";
  if (status === 403) return "deny";
  if (status === 413) return "big";
  return "bad";
}

const SENTENCES: Readonly<Record<string, string>> = {
  offline: "You’re offline.",
  timeout: "The city’s server didn’t respond in time.",
  busy: "The city’s server is busy. It will try again automatically.",
  stale: "The city’s records just changed. Try again.",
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
  return SENTENCES[word] ?? (SENTENCES.deny as string);
}

/** What a person reads when a city service says `full`: the allowance of the asker or of the city is used up (specs/svc.md), not their storage. */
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

  constructor(word: string, status: number, detail: string, message = sentenceOf(word)) {
    super(message);
    this.word = word;
    this.step = stepOf(word);
    this.status = status;
    this.detail = detail;
  }
}

/**
 * A call that did not succeed. `word` (also `err`, as specs/svc.md names it)
 * says why: the service's own word, or one of the link's (`offline`,
 * `timeout`, `auth` when the host wants to know who asks). `step` says what
 * happens next; `message` is for the person, `detail` for whoever repairs it.
 */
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
