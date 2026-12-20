import { SWITCH_TYPE } from "@pol/contract/svc/switch";
import { type Cid, callService, type Description, listServices, ROLE_TYPE, SvcError, type ValueMap } from "@pol/zu";
import { type Context, type Fiber, Service } from "cordis";
import { agentWatch } from "./agent-watch.ts";
import type {} from "./city.ts";
import { LinkError, ServiceError } from "./link-error.ts";
import { reconcile } from "./reconcile.ts";
import type { RegistrationState } from "./registration.ts";
import type { SvcBridge } from "./services.ts";
import { VERSION } from "./version.ts";

const AI_CHAT_DEADLINE_MS = 310_000;
const DEFAULT_RETRY_MS: readonly number[] = [2_000, 5_000, 15_000];

declare module "cordis" {
  interface Context {
    host: HostLink;
  }
}

export interface HostLinkConfig {
  origin: string;
  city?: string;
  label?: string;
  fetch?: typeof fetch;
  retryMs?: readonly number[];
}

export class HostLink extends Service {
  static readonly about = { title: "Host Bridge", summary: "Connect services provided by the city host to this device", version: VERSION };

  static inject = ["services"];

  private readonly config: HostLinkConfig;
  private readonly home: Context;
  private account = new AbortController();
  private readonly offered = new Map<string, { spec: Cid; fiber: Fiber }>();
  private readonly s: {
    inFlight: Promise<void> | undefined;
    queued: Promise<void> | undefined;
    retryQueued: Promise<void> | undefined;
    stopped: boolean;
    retries: number;
    seq: number;
    authEpoch: number;
    rejectedKey: string | undefined;
    lastRegistrationState: RegistrationState | undefined;
    timer: ReturnType<typeof setTimeout> | undefined;
  };

  constructor(ctx: Context, config: HostLinkConfig) {
    super(ctx, "host");
    this.home = ctx;
    this.config = config;
    this.s = {
      inFlight: undefined,
      queued: undefined,
      retryQueued: undefined,
      stopped: false,
      retries: 0,
      seq: 0,
      authEpoch: 0,
      rejectedKey: undefined,
      lastRegistrationState: ctx.get("registration")?.status().state,
      timer: undefined,
    };
    let currentDid = ctx.get("keys")?.did?.();
    ctx.on("keys/loaded", (did) => {
      this.account.abort(currentDid === did ? "stale" : "auth");
      currentDid = did;
      this.account = new AbortController();
      this.s.authEpoch += 1;
      this.s.rejectedKey = undefined;
      this.again();
    });
    ctx.on("keys/unloaded", () => {
      currentDid = undefined;
      this.account.abort();
      this.account = new AbortController();
      this.s.authEpoch += 1;
      this.s.rejectedKey = undefined;
    });
    ctx.on("city/changed", () => this.again());
    ctx.on("registration/status", () => {
      const next = ctx.get("registration")?.status().state;
      const was = this.s.lastRegistrationState;
      this.s.lastRegistrationState = next;
      if (next === "registered" && was !== "registered") {
        this.s.authEpoch += 1;
        this.s.rejectedKey = undefined;
        this.again();
      }
    });
    ctx.on("link/state", (state, _was, origin) => {
      if (origin !== undefined && origin !== ctx.get("link")?.origin) return;
      if (state === "up") this.again();
    });
    ctx.on("store/batch", (headers) => {
      const city = this.config.city;
      const shouldRefresh = headers.some((h) =>
        h.type === SWITCH_TYPE
          ? h.by === h.to && (city === undefined || h.by === city)
          : h.type === ROLE_TYPE && (city === undefined || h.to === city),
      );
      if (shouldRefresh) this.again();
    });
    ctx.effect(() => {
      this.again();
      return () => {
        this.s.stopped = true;
        this.account.abort();
        this.clearRetry();
      };
    }, "host.refresh");
  }

  private again(): void {
    this.clearRetry();
    this.s.retries = 0;
    void this.refreshWithRetry();
  }

  private clearRetry(): void {
    if (this.s.timer !== undefined) {
      clearTimeout(this.s.timer);
      this.s.timer = undefined;
    }
  }

  private async refreshWithRetry(): Promise<void> {
    if (this.s.queued && this.s.retryQueued === this.s.queued) return;
    const seq = ++this.s.seq;
    const work = this.refresh();
    this.s.retryQueued = work;
    try {
      await work;
      if (this.s.seq === seq) {
        this.s.retries = 0;
        this.clearRetry();
      }
    } catch (err: unknown) {
      this.home.logger("host").debug(err);
      if (this.s.stopped || this.s.seq !== seq) return;
      const schedule = this.config.retryMs ?? DEFAULT_RETRY_MS;
      const delay = schedule[this.s.retries];
      if (delay === undefined) return;
      this.s.retries += 1;
      this.clearRetry();
      this.s.timer = setTimeout(() => {
        this.s.timer = undefined;
        if (!this.s.stopped) void this.refreshWithRetry();
      }, delay);
    } finally {
      if (this.s.retryQueued === work) this.s.retryQueued = undefined;
    }
  }

  refresh(): Promise<void> {
    if (this.s.queued) return this.s.queued;
    const wait = this.s.inFlight ?? Promise.resolve();
    const next = wait.then(() => this.runRead());
    this.s.queued = next;
    return next;
  }

  private runRead(): Promise<void> {
    this.s.queued = undefined;
    const work = this.read();
    let settled: Promise<void>;
    const tracked = work.finally(() => {
      if (this.s.inFlight === settled) this.s.inFlight = undefined;
    });
    settled = tracked.catch(() => undefined);
    this.s.inFlight = settled;
    return tracked;
  }

  get names(): string[] {
    return [...this.offered.keys()];
  }

  private currentKeyId(): string | undefined {
    const keys = this.home.get("keys");
    const did = keys?.did?.();
    if (did === undefined) return undefined;
    return `${did} ${keys?.pub?.() ?? ""}`;
  }

  private async read(): Promise<void> {
    if (this.s.stopped) return;
    const { origin, city } = this.config;
    const authEpoch = this.s.authEpoch;
    const keyId = this.currentKeyId();
    const authorization = keyId !== undefined && keyId === this.s.rejectedKey ? undefined : await this.statement();
    let listed: Awaited<ReturnType<typeof listServices>>;
    try {
      listed = await listServices(origin, {
        ...(city ? { to: city } : {}),
        ...(authorization ? { authorization } : {}),
        ...this.via(),
      });
    } catch (err) {
      if (authorization && (err instanceof SvcError || err instanceof LinkError) && err.status === 401) {
        if (this.s.authEpoch === authEpoch) this.s.rejectedKey = keyId ?? authorization;
        if (this.s.stopped) return;
        listed = await listServices(origin, {
          ...(city ? { to: city } : {}),
          ...this.via(),
        });
      } else {
        throw err;
      }
    }
    if (this.s.stopped) return;
    const known = new Map([...this.offered].map(([name, o]) => [name, o.spec]));
    const plan = reconcile(known, listed.svcs);
    for (const name of plan.drop) {
      const o = this.offered.get(name);
      this.offered.delete(name);
      await o?.fiber.dispose();
    }
    for (const name of plan.add) {
      const spec = listed.svcs[name];
      if (!spec) continue;
      this.offered.set(name, { spec, fiber: this.offer(name, spec, listed.blocks[spec.toString()] as Description | undefined) });
    }
  }

  private via(minimumMs?: number): { fetch?: typeof fetch } {
    if (this.config.fetch) return { fetch: this.config.fetch };
    const link = this.home.get("link");
    const f = minimumMs === undefined ? link?.fetch : link?.fetchWithDeadline(minimumMs);
    return f ? { fetch: f } : {};
  }

  private async statement(): Promise<string | undefined> {
    return this.home.get("keys")?.authorize(this.config.origin);
  }

  private async call(name: string, call: string, input: ValueMap, description?: Description): Promise<ValueMap> {
    const { origin, city } = this.config;
    const link = this.home.get("link");
    if (link?.state === "down") throw new ServiceError(name, call, "offline", 0, `${name}/${call}: the host cannot be reached now`);
    try {
      const callDesc = description?.calls[call];
      const anonymous = callDesc !== undefined && callDesc.anon === true;
      const authorization = anonymous ? undefined : await this.statement();
      const out = await callService(origin, name, call, input, {
        ...(city ? { to: city } : {}),
        ...(authorization ? { authorization } : {}),
        ...this.via(name === "ai" && call === "chat" ? AI_CHAT_DEADLINE_MS : undefined),
      });
      if (name === "switch" && call === "set") this.again();
      return out;
    } catch (err) {
      const failure = failureOf(name, call, err);
      if (failure.word === "none") void this.refresh().catch(() => undefined);
      throw failure;
    }
  }

  private offer(name: string, spec: Cid, description: Description | undefined): Fiber {
    const { origin, label } = this.config;
    const offered = new AbortController();
    const bridge: SvcBridge = {
      name,
      spec,
      description,
      call: (call, input) => this.call(name, call, input, description),
      ...(name === "agent" && {
        watch: agentWatch(() => ({
          origin,
          ...(this.config.city && { city: this.config.city }),
          fetch: this.via().fetch ?? fetch,
          statement: () => this.statement(),
          lifetime: AbortSignal.any([this.account.signal, offered.signal]),
        })),
      }),
    };
    return this.home.use({
      name: `city.${name}`,
      inject: ["services"],
      apply: (ctx: Context) => {
        ctx.effect(() => () => offered.abort("stale"), "host.source");
        ctx.services.offer(name, { id: "city", kind: "city", label: label ?? new URL(origin).host, bridge });
      },
    });
  }
}

function failureOf(service: string, call: string, err: unknown): ServiceError {
  const what = `${service}/${call}`;
  if (err instanceof SvcError) {
    const word = err.status === 401 ? "auth" : err.err;
    return new ServiceError(service, call, word, err.status, `${what} answered ${err.status}${err.message ? `: ${err.message}` : ""}`);
  }
  if (err instanceof LinkError) return new ServiceError(service, call, err.word, err.status, `${what}: ${err.detail}`);
  return new ServiceError(service, call, "offline", 0, `${what}: ${err instanceof Error ? err.message : String(err)}`);
}
