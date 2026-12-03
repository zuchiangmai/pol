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
  offline: "没有联网。",
  timeout: "本城的主机没有及时回答。",
  busy: "本城的主机现在忙，稍后会自动再试。",
  stale: "城的记录刚刚变了，请再试一次。",
  full: "你在本城的空间用完了。",
  big: "内容太大，本城不收。",
  auth: "要先登录。",
  unregistered: "身份未注册。这一步要先重新注册。",
  registering: "正在 PLC 注册，请稍后再试。",
  bad: "这一条不合格，本城不收。",
  deny: "本城不接受这一条。",
  closed: "这座城已关闭，只能查看。",
  none: "本城没有这一项。",
  broken: "这里出了问题。",
};

/** The sentence a person reads for a word. What a developer reads is the error's `detail`. */
export function sentenceOf(word: string): string {
  return SENTENCES[word] ?? (SENTENCES.deny as string);
}

/** A request to the host that did not succeed. `message` is for the person; `detail` is for whoever repairs it. */
export class LinkError extends Error {
  override name = "LinkError";
  readonly word: string;
  readonly step: NextStep;
  /** The HTTP status of the answer; 0 when none came. */
  readonly status: number;
  readonly detail: string;

  constructor(word: string, status: number, detail: string) {
    super(sentenceOf(word));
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
    super(word, status, detail);
    this.service = service;
    this.call = call;
    this.err = word;
  }
}
