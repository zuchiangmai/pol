// The device's one way out to its city's host (ARCHITECTURE.md "内核":
// device-link), `ctx.link`. Every request the kernel sends goes through here,
// so one place sets a time limit, says what a failure means for what happens
// next, tries again, and knows whether the host answers now.
//
// A failure is named twice. The word says why (the words of specs/record.md
// "Delivering" and specs/svc.md "A Call", and three of this link's own:
// `offline`, `timeout`, `broken`). The step says what happens next; there are
// five, and software and people only ever need the step:
//
//   wait   nobody has to act; the kernel tries again
//   again  the world moved; read again and do it once more
//   you    the person can settle it
//   no     trying again will not help
//   bug    the software is wrong
//
// The state is the link's own: `up`, `retrying` (a failure, not yet long
// enough to say anything), `down`. While it is down, requests fail at once
// and one probe keeps asking, so that a host coming back is not met by every
// plugin at the same moment (the circuit breaker of Nygard's "Release It!").
// Waits between tries double and are spread at random (AWS Architecture
// Blog, "Exponential Backoff And Jitter").

import { field, fields } from "@pol/boot/config";
import type { NextStep } from "@pol/contract/link";
import { decode } from "@pol/zu";
import { type Context, Service } from "cordis";
import { VERSION } from "./version.ts";

// What the contract keeps for an app and the kernel both, given here too.
export type { NextStep } from "@pol/contract/link";

declare module "cordis" {
  interface Context {
    link: LinkService;
  }
  interface Events {
    /**
     * A capability event (ARCHITECTURE.md "事件"): a plugin that reaches the
     * host another way answers with the response; undefined leaves the request
     * to `fetch`.
     */
    "link/fetch"(request: Request): Promise<Response> | undefined;
    /**
     * A run event: the link's state changed. `origin` says whose: a page that keeps several cities (zumind 0157) has
     * a link for each, and a listener reads only its own.
     */
    "link/state"(state: LinkState, was: LinkState, origin: string): void;
  }
}

export type LinkState = "up" | "retrying" | "down";

const STEPS: Readonly<Record<string, NextStep>> = {
  busy: "wait",
  offline: "wait",
  timeout: "wait",
  stale: "again",
  full: "you",
  big: "you",
  auth: "you",
  // The queue is held (sync.ts `sync/held`): the person registers again, or the device is doing so now.
  unregistered: "you",
  registering: "wait",
  bad: "no",
  deny: "no",
  none: "no",
  broken: "bug",
};

/** What happens next after a failure with this word. "Software treats a word it does not know as deny." */
export function stepOf(word: string): NextStep {
  return STEPS[word] ?? "no";
}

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

export interface LinkConfig {
  /** The origin of the city's host, such as https://zuchiangmai.com. */
  readonly origin: string;
  /** How long one request may take, in milliseconds, tries included. */
  readonly deadlineMs: number;
  /** How long requests may fail before the link says it is down. */
  readonly downAfterMs: number;
  /** The first wait before trying again; each later wait is twice as long. */
  readonly retryBaseMs: number;
  /** The longest wait before trying again. */
  readonly retryMaxMs: number;
  /** What the probe asks for while the link is not up: a path every host answers. */
  readonly probe: string;
}

export interface RequestOptions {
  /** How long this request may take, tries included; the link's own limit when left out. */
  readonly deadlineMs?: number;
  /** Try again while the failure is of the waiting kind. Default: for GET and HEAD. */
  readonly retry?: boolean;
  /** The endpoint is one every host has, so "not found" means "not yet". */
  readonly always?: boolean;
  readonly signal?: AbortSignal;
}

/** A wait that `wake` ends early. */
interface Nap {
  wake(): void;
}

export class LinkService extends Service {
  static readonly about = { title: "连接", summary: "到本城主机的唯一出口：限时、重试、知道现在通不通", version: VERSION };

  static readonly Config = fields<LinkConfig>({
    origin: field.string("http://127.0.0.1:4100"),
    deadlineMs: field.integer(1, 600_000, 8_000),
    downAfterMs: field.integer(0, 600_000, 10_000),
    retryBaseMs: field.integer(1, 600_000, 500),
    retryMaxMs: field.integer(1, 3_600_000, 30_000),
    probe: field.string("/.well-known/zu-svc"),
  });

  readonly origin: string;
  private readonly config: LinkConfig;
  /** The context this service was made in: its events and its timers belong to it, not to a caller. */
  private readonly home: Context;
  // One object for what changes, so that a call made for another plugin (on an
  // object derived from this one) reads and writes the same state.
  private readonly s: {
    state: LinkState;
    failedSince: number | undefined;
    probing: boolean;
    stopped: boolean;
    naps: Set<Nap>;
    /** The host's clock minus this device's, from the Date of the host's latest answer; undefined before one. */
    ahead: number | undefined;
    /** Runs out when requests have failed for `downAfterMs`: then the link is down, whether or not anyone asked meanwhile. */
    patience: ReturnType<typeof setTimeout> | undefined;
  };

  constructor(ctx: Context, config: LinkConfig) {
    super(ctx, "link");
    this.home = ctx;
    this.config = config;
    this.origin = config.origin.replace(/\/$/, "");
    this.s = {
      state: browserOffline() ? "down" : "up",
      failedSince: undefined,
      probing: false,
      stopped: false,
      naps: new Set(),
      ahead: undefined,
      patience: undefined,
    };
    ctx.effect(() => {
      const offline = (): void => this.fail(true);
      const online = (): void => this.wake();
      const target = globalThis as { addEventListener?: typeof addEventListener; removeEventListener?: typeof removeEventListener };
      target.addEventListener?.("offline", offline);
      target.addEventListener?.("online", online);
      if (this.s.state !== "up") this.probe();
      return () => {
        this.s.stopped = true;
        clearTimeout(this.s.patience);
        this.wake();
        target.removeEventListener?.("offline", offline);
        target.removeEventListener?.("online", online);
      };
    }, "link");
  }

  /** Whether the host answers now. */
  get state(): LinkState {
    return this.s.state;
  }

  /**
   * `fetch`, through this link: the same time limit, and the link learns from
   * the outcome. It does not try again and does not read the answer, for
   * callers that do that themselves (a service call, a comparison, a stream).
   * A request that gets no answer rejects with a LinkError.
   */
  readonly fetch: typeof fetch = (input, init) => this.carry(input, init, this.config.deadlineMs);

  /**
   * Sends a request to the host and gives the answer when it is a success.
   * Anything else is a LinkError; a failure of the waiting kind is tried again
   * until the time limit when the request may be repeated.
   */
  async request(path: string, init: RequestInit = {}, options: RequestOptions = {}): Promise<Response> {
    const method = (init.method ?? "GET").toUpperCase();
    const retry = options.retry ?? (method === "GET" || method === "HEAD");
    const until = Date.now() + (options.deadlineMs ?? this.config.deadlineMs);
    const signal = options.signal;
    let wait = this.config.retryBaseMs;
    for (;;) {
      if (this.s.state === "down") throw new LinkError("offline", 0, `${method} ${path}: the host cannot be reached now`);
      let failure: LinkError;
      try {
        const res = await this.carry(new URL(path, this.origin), signal ? { ...init, signal } : init, until - Date.now());
        if (res.ok) return res;
        failure = await failureOf(res, `${method} ${path}`, options.always ?? false);
      } catch (err) {
        if (!(err instanceof LinkError)) throw err;
        failure = err;
      }
      const left = until - Date.now();
      if (failure.step !== "wait" || !retry || left <= 0 || signal?.aborted) throw failure;
      await this.sleep(Math.min(left, spread(wait)));
      wait = Math.min(wait * 2, this.config.retryMaxMs);
    }
  }

  /**
   * The host's clock now, "as read from the Date header of the host's latest
   * answer" (specs/city.md "The Chain"); undefined before any answer carried one.
   */
  hostNow(): number | undefined {
    return this.s.ahead === undefined ? undefined : Date.now() + this.s.ahead;
  }

  /** Kernel only: something that should have stayed open ended (a stream). The link checks whether the host is there. */
  lost(): void {
    this.fail(false);
  }

  private async carry(input: RequestInfo | URL, init: RequestInit | undefined, limitMs: number): Promise<Response> {
    const outer = init?.signal ?? undefined;
    const inner = new AbortController();
    const stop = (): void => inner.abort(outer?.reason);
    if (outer?.aborted) stop();
    else outer?.addEventListener("abort", stop, { once: true });
    let late = false;
    const timer = setTimeout(
      () => {
        late = true;
        inner.abort();
      },
      Math.max(0, limitMs),
    );
    try {
      const request = new Request(input, { ...init, signal: inner.signal });
      // The limit holds even for a carrier that does not watch the request's signal.
      const stopped = new Promise<never>((_, reject) => {
        inner.signal.addEventListener("abort", () => reject(inner.signal.reason ?? new Error("aborted")), { once: true });
      });
      stopped.catch(() => undefined);
      const res = await Promise.race([this.home.bail("link/fetch", request) ?? fetch(request), stopped]);
      // An answer below 500 is someone answering in earnest. 5xx is a host or a proxy in trouble.
      if (res.status < 500) this.reached();
      else this.fail(false);
      const date = Date.parse(res.headers.get("date") ?? "");
      if (!Number.isNaN(date)) this.s.ahead = date - Date.now();
      return res;
    } catch (err) {
      // The caller stopped it: that says nothing about the link.
      if (outer?.aborted) throw err;
      this.fail(false);
      throw new LinkError(late ? "timeout" : "offline", 0, err instanceof Error ? err.message : String(err));
    } finally {
      // The limit is for the answer to start; a body that streams afterwards (zu-live) is the caller's to stop.
      clearTimeout(timer);
    }
  }

  private reached(): void {
    this.s.failedSince = undefined;
    clearTimeout(this.s.patience);
    this.s.patience = undefined;
    this.set("up");
  }

  private fail(certain: boolean): void {
    if (this.s.stopped) return;
    const now = Date.now();
    this.s.failedSince ??= now;
    const long = certain || now - this.s.failedSince >= this.config.downAfterMs;
    this.set(long || this.s.state === "down" ? "down" : "retrying");
    // The link says it is down once the time is up, not at the next failure after it: the probe asks
    // further and further apart, and the person should not read "on its way" for longer than `downAfterMs`.
    if (this.s.state === "retrying" && this.s.patience === undefined) {
      this.s.patience = setTimeout(
        () => {
          this.s.patience = undefined;
          if (!this.s.stopped && this.s.failedSince !== undefined) this.set("down");
        },
        Math.max(0, this.s.failedSince + this.config.downAfterMs - now),
      );
    }
    this.probe();
  }

  private set(next: LinkState): void {
    const was = this.s.state;
    if (was === next) return;
    this.s.state = next;
    this.home.emit("link/state", next, was, this.origin);
  }

  /** While the link is not up, one loop asks the host a small question, further and further apart. */
  private probe(): void {
    if (this.s.probing || this.s.stopped) return;
    this.s.probing = true;
    void (async () => {
      let wait = this.config.retryBaseMs;
      while (!this.s.stopped && this.s.state !== "up") {
        await this.sleep(spread(wait));
        wait = Math.min(wait * 2, this.config.retryMaxMs);
        if (this.s.stopped) break;
        // The browser says there is no network at all: its "online" event ends the next wait.
        if (browserOffline()) continue;
        await this.carry(new URL(this.config.probe, this.origin), undefined, this.config.deadlineMs).catch(() => undefined);
      }
      this.s.probing = false;
    })();
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const nap: Nap = {
        wake: () => {
          clearTimeout(timer);
          this.s.naps.delete(nap);
          resolve();
        },
      };
      const timer = setTimeout(nap.wake, ms);
      this.s.naps.add(nap);
    });
  }

  /** Ends every wait now: the network is back, or the service is stopping. */
  private wake(): void {
    for (const nap of [...this.s.naps]) nap.wake();
  }
}

/** Between a fifth of the wait and all of it, so that devices that failed together do not come back together. */
function spread(ms: number): number {
  return ms * (0.2 + 0.8 * Math.random());
}

function browserOffline(): boolean {
  return (globalThis as { navigator?: { onLine?: boolean } }).navigator?.onLine === false;
}

/**
 * What an answer that is not a success means. A host says why in the body, as
 * a DRISL map with `err` (specs/svc.md "A Call"); an answer without one, from a
 * host's plain-text problem or from a proxy in front of it, is read by its status.
 */
async function failureOf(res: Response, what: string, always: boolean): Promise<LinkError> {
  const bytes = new Uint8Array(await res.arrayBuffer().catch(() => new ArrayBuffer(0)));
  let word: string | undefined;
  let said = "";
  try {
    const value = decode(bytes);
    if (typeof value === "object" && value !== null && !Array.isArray(value) && !(value instanceof Uint8Array)) {
      const map = value as Record<string, unknown>;
      if (typeof map.err === "string") word = map.err;
      if (typeof map.text === "string") said = map.text;
    }
  } catch {
    said = new TextDecoder().decode(bytes.subarray(0, 300)).trim();
  }
  return new LinkError(word ?? wordOfStatus(res.status, always), res.status, `${what} answered ${res.status}${said ? `: ${said}` : ""}`);
}
