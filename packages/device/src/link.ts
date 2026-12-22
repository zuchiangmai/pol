import { field, fields, type LiveFields, liveConfig, type UnwrappedLive, type Volatile } from "@pol/boot/config";
import { decode } from "@pol/zu";
import { type Context, Service } from "cordis";
import {
  LinkError,
  type NextStep,
  parseRetryAfterMs,
  SERVICE_FULL,
  sentenceOf,
  serviceSentenceOf,
  stepOf,
  wordOfStatus,
} from "./link-error.ts";
import { VERSION } from "./version.ts";

export { LinkError, type NextStep, SERVICE_FULL, sentenceOf, serviceSentenceOf, stepOf, wordOfStatus };

declare module "cordis" {
  interface Context {
    link: LinkService;
  }
  interface Events {
    "link/fetch"(request: Request): Promise<Response> | undefined;
    "link/state"(state: LinkState, was: LinkState, origin: string): void;
    "link/woken"(): void;
  }
}

export type LinkState = "up" | "retrying" | "down";

export interface LinkConfig {
  readonly origin: string;
  readonly deadlineMs: Volatile<number>;
  readonly downAfterMs: Volatile<number>;
  readonly retryBaseMs: Volatile<number>;
  readonly retryMaxMs: Volatile<number>;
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

const { integer: i, string: s, volatile: v } = field;
const WAKE_TICK_MS = 5_000;
const WAKE_GAP_MS = 15_000;

export class LinkService extends Service {
  static readonly about = {
    title: "Connection",
    summary: "Single gateway to the city host with timeouts, retries, and reachability",
    version: VERSION,
  };

  static readonly Config = fields<LinkConfig>({
    origin: s("http://127.0.0.1:4100"),
    deadlineMs: v(i(1, 600_000, 8_000)),
    downAfterMs: v(i(0, 600_000, 10_000)),
    retryBaseMs: v(i(1, 600_000, 500)),
    retryMaxMs: v(i(1, 3_600_000, 30_000)),
    probe: s("/.well-known/zu-svc"),
  });

  readonly origin: string;
  private readonly config: UnwrappedLive<LinkConfig>;
  private readonly home: Context;
  private readonly s: {
    lifetime: AbortController;
    state: LinkState;
    failedSince: number | undefined;
    probing: AbortController | undefined;
    woken: boolean;
    naps: Set<Nap>;
    ahead: number | undefined;
    patience: ReturnType<typeof setTimeout> | undefined;
  };

  constructor(ctx: Context, config: LiveFields<LinkConfig>) {
    super(ctx, "link");
    this.home = ctx;
    this.config = liveConfig(config);
    this.origin = config.origin.replace(/\/$/, "");
    this.s = {
      lifetime: new AbortController(),
      state: browserOffline() ? "down" : "up",
      failedSince: undefined,
      probing: undefined,
      woken: false,
      naps: new Set(),
      ahead: undefined,
      patience: undefined,
    };
    ctx.effect(() => {
      let lastTick = Date.now();
      const offline = (): void => this.fail(true);
      const resume = (fromSleepGap = false): void => {
        if (this.s.lifetime.signal.aborted) return;
        lastTick = Date.now();
        this.s.woken = true;
        this.wake();
        this.home.emit("link/woken");
        if (this.s.state !== "up") {
          this.probe();
        } else if (fromSleepGap) {
          void this.carry(new URL(this.config.probe, this.origin), { cache: "no-store" }, this.config.deadlineMs).catch(() => undefined);
        }
      };
      const onResume = (): void => resume(false);
      const onVisible = (): void => {
        if ((globalThis as { document?: { visibilityState?: string } }).document?.visibilityState === "hidden") return;
        resume(false);
      };
      const wakeTimer = setInterval(() => {
        const now = Date.now();
        const jumped = now - lastTick > WAKE_GAP_MS;
        lastTick = now;
        if (jumped) resume(true);
      }, WAKE_TICK_MS);
      (wakeTimer as { unref?: () => void }).unref?.();
      const target = globalThis as { addEventListener?: typeof addEventListener; removeEventListener?: typeof removeEventListener };
      const doc = (
        globalThis as { document?: { addEventListener?: typeof addEventListener; removeEventListener?: typeof removeEventListener } }
      ).document;
      target.addEventListener?.("offline", offline);
      target.addEventListener?.("online", onResume);
      target.addEventListener?.("pageshow", onResume);
      doc?.addEventListener?.("visibilitychange", onVisible);
      if (this.s.state !== "up") this.probe();
      return () => {
        clearInterval(wakeTimer);
        this.s.lifetime.abort();
        this.cancelProbe();
        clearTimeout(this.s.patience);
        this.wake();
        target.removeEventListener?.("offline", offline);
        target.removeEventListener?.("online", onResume);
        target.removeEventListener?.("pageshow", onResume);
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

  fetchWithDeadline(minimumMs: number): typeof fetch {
    return (input, init) => this.carry(input, init, Math.max(this.config.deadlineMs, minimumMs));
  }

  /**
   * Sends a request to the host and gives the answer when it is a success.
   * Anything else is a LinkError; a failure of the waiting kind is tried again
   * until the time limit when the request may be repeated.
   */
  async request(path: string, init: RequestInit = {}, options: RequestOptions = {}): Promise<Response> {
    const method = (init.method ?? "GET").toUpperCase();
    const retry = options.retry ?? (method === "GET" || method === "HEAD");
    const until = Date.now() + (options.deadlineMs ?? this.config.deadlineMs);
    const signal = options.signal ?? init.signal ?? undefined;
    let wait = this.config.retryBaseMs;
    for (;;) {
      this.s.lifetime.signal.throwIfAborted();
      signal?.throwIfAborted();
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
      this.s.lifetime.signal.throwIfAborted();
      signal?.throwIfAborted();
      if (failure.step !== "wait" || !retry || left <= 0) throw failure;
      await this.sleep(Math.min(left, spread(wait)), signal);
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
    const outer = init?.signal === undefined && input instanceof Request ? input.signal : init?.signal;
    const inner = new AbortController();
    const signals = [this.s.lifetime.signal, inner.signal];
    if (outer) signals.push(outer);
    const signal = AbortSignal.any(signals);
    let late = false;
    const timer = setTimeout(
      () => {
        late = true;
        inner.abort();
      },
      Math.max(0, limitMs),
    );
    try {
      signal.throwIfAborted();
      const request = new Request(input, { ...init, signal });
      const stopped = new Promise<never>((_, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      });
      stopped.catch(() => undefined);
      const res = await Promise.race([this.home.bail("link/fetch", request) ?? fetch(request, { signal }), stopped]);
      signal.throwIfAborted();
      const pathname = new URL(request.url).pathname;
      const unexpectedHtml =
        res.status < 500 &&
        pathname.startsWith("/.well-known/") &&
        !pathname.endsWith("/zu-login") &&
        (res.headers.get("content-type") ?? "").toLowerCase().includes("text/html");
      if (unexpectedHtml) {
        this.fail(false);
        throw new LinkError("timeout", res.status, `${request.method} ${pathname} answered with unexpected HTML`);
      }
      if (res.status < 500) this.reached();
      else this.fail(false);
      const date = Date.parse(res.headers.get("date") ?? "");
      if (!Number.isNaN(date)) this.s.ahead = date - Date.now();
      return res;
    } catch (err) {
      if (outer?.aborted || this.s.lifetime.signal.aborted) throw err;
      this.fail(false);
      throw new LinkError(late ? "timeout" : "offline", 0, err instanceof Error ? err.message : String(err));
    } finally {
      clearTimeout(timer);
    }
  }

  private reached(): void {
    this.cancelProbe();
    this.s.failedSince = undefined;
    clearTimeout(this.s.patience);
    this.s.patience = undefined;
    this.set("up");
  }

  private fail(certain: boolean): void {
    if (this.s.lifetime.signal.aborted) return;
    const now = Date.now();
    this.s.failedSince ??= now;
    const long = certain || now - this.s.failedSince >= this.config.downAfterMs;
    this.set(long || this.s.state === "down" ? "down" : "retrying");
    if (this.s.state === "retrying" && this.s.patience === undefined) {
      this.s.patience = setTimeout(
        () => {
          this.s.patience = undefined;
          if (!this.s.lifetime.signal.aborted && this.s.failedSince !== undefined) this.set("down");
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

  private cancelProbe(): void {
    const probe = this.s.probing;
    this.s.probing = undefined;
    probe?.abort();
  }

  private probe(): void {
    if (this.s.probing || this.s.lifetime.signal.aborted) return;
    this.s.probing = new AbortController();
    const { signal } = this.s.probing;
    void (async () => {
      let wait = this.config.retryBaseMs;
      while (!signal.aborted) {
        if (this.s.woken) {
          this.s.woken = false;
          wait = this.config.retryBaseMs;
        } else {
          await this.sleep(spread(wait), signal);
          if (signal.aborted) break;
          wait = this.s.woken ? this.config.retryBaseMs : Math.min(wait * 2, this.config.retryMaxMs);
          this.s.woken = false;
        }
        await this.carry(new URL(this.config.probe, this.origin), { cache: "no-store", signal }, this.config.deadlineMs).catch(
          () => undefined,
        );
      }
    })();
  }

  private sleep(ms: number, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      const nap: Nap = {
        wake: () => {
          clearTimeout(timer);
          signal?.removeEventListener("abort", nap.wake);
          this.s.naps.delete(nap);
          resolve();
        },
      };
      const timer = setTimeout(nap.wake, ms);
      signal?.addEventListener("abort", nap.wake);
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
  const retryAfterMs = res.status === 429 || res.status === 503 ? parseRetryAfterMs(res.headers.get("retry-after")) : undefined;
  return new LinkError(
    word ?? wordOfStatus(res.status, always),
    res.status,
    `${what} answered ${res.status}${said ? `: ${said}` : ""}`,
    undefined,
    retryAfterMs,
  );
}
