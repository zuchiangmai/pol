import { field, fields } from "@pol/boot/config";
import { type NextStep, stepOf } from "@pol/contract/link";
import { decode } from "@pol/zu";
import { type Context, Service } from "cordis";
import { VERSION } from "./version.ts";

export type { NextStep } from "@pol/contract/link";

declare module "cordis" {
  interface Context {
    link: LinkService;
  }
  interface Events {
    "link/fetch"(request: Request): Promise<Response> | undefined;
    "link/state"(state: LinkState, was: LinkState, origin: string): void;
  }
}

export type LinkState = "up" | "retrying" | "down";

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
  private readonly home: Context;
  private readonly s: {
    state: LinkState;
    failedSince: number | undefined;
    probing: boolean;
    woken: boolean;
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
      woken: false,
      stopped: false,
      naps: new Set(),
      ahead: undefined,
      patience: undefined,
    };
    ctx.effect(() => {
      const offline = (): void => this.fail(true);
      const resume = (): void => {
        if (this.s.stopped) return;
        this.s.woken = true;
        this.wake();
        if (this.s.state !== "up") this.probe();
      };
      const onVisible = (): void => {
        if ((globalThis as { document?: { visibilityState?: string } }).document?.visibilityState === "hidden") return;
        resume();
      };
      const target = globalThis as { addEventListener?: typeof addEventListener; removeEventListener?: typeof removeEventListener };
      const doc = (
        globalThis as { document?: { addEventListener?: typeof addEventListener; removeEventListener?: typeof removeEventListener } }
      ).document;
      target.addEventListener?.("offline", offline);
      target.addEventListener?.("online", resume);
      target.addEventListener?.("pageshow", resume);
      doc?.addEventListener?.("visibilitychange", onVisible);
      if (this.s.state !== "up") this.probe();
      return () => {
        this.s.stopped = true;
        clearTimeout(this.s.patience);
        this.wake();
        target.removeEventListener?.("offline", offline);
        target.removeEventListener?.("online", resume);
        target.removeEventListener?.("pageshow", resume);
        doc?.removeEventListener?.("visibilitychange", onVisible);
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
      const stopped = new Promise<never>((_, reject) => {
        inner.signal.addEventListener("abort", () => reject(inner.signal.reason ?? new Error("aborted")), { once: true });
      });
      stopped.catch(() => undefined);
      const res = await Promise.race([this.home.bail("link/fetch", request) ?? fetch(request), stopped]);
      if (res.status < 500) this.reached();
      else this.fail(false);
      const date = Date.parse(res.headers.get("date") ?? "");
      if (!Number.isNaN(date)) this.s.ahead = date - Date.now();
      return res;
    } catch (err) {
      if (outer?.aborted) throw err;
      this.fail(false);
      throw new LinkError(late ? "timeout" : "offline", 0, err instanceof Error ? err.message : String(err));
    } finally {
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

  private probe(): void {
    if (this.s.probing || this.s.stopped) return;
    this.s.probing = true;
    void (async () => {
      let wait = this.config.retryBaseMs;
      while (!this.s.stopped && this.s.state !== "up") {
        if (this.s.woken) {
          this.s.woken = false;
          wait = this.config.retryBaseMs;
        } else {
          await this.sleep(spread(wait));
          wait = this.s.woken ? this.config.retryBaseMs : Math.min(wait * 2, this.config.retryMaxMs);
          this.s.woken = false;
        }
        if (this.s.stopped) break;
        await this.carry(new URL(this.config.probe, this.origin), { cache: "no-store" }, this.config.deadlineMs).catch(() => undefined);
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

  private wake(): void {
    for (const nap of [...this.s.naps]) nap.wake();
  }
}

function spread(ms: number): number {
  return ms * (0.2 + 0.8 * Math.random());
}

function browserOffline(): boolean {
  return (globalThis as { navigator?: { onLine?: boolean } }).navigator?.onLine === false;
}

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
