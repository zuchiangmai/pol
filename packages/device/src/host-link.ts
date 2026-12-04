import { SWITCH_TYPE } from "@pol/contract/svc/switch";
import { type Cid, callService, type Description, listServices, ROLE_TYPE, SvcError, type ValueMap } from "@pol/zu";
import { type Context, type Fiber, Service } from "cordis";
import type {} from "./city.ts";
import { LinkError, ServiceError } from "./link-error.ts";
import { reconcile } from "./reconcile.ts";
import type {} from "./registration.ts";
import type { SvcBridge } from "./services.ts";
import { VERSION } from "./version.ts";

const DEFAULT_RETRY_MS: readonly number[] = [2_000, 5_000, 15_000];

declare module "cordis" {
  interface Context {
    host: HostLink;
  }
}

export interface HostLinkConfig {
  /** The host's origin, such as https://zuchiangmai.com. */
  origin: string;
  /** The city's DID, for a host that runs several cities. */
  city?: string;
  /** The city's display label, such as "Chiang Mai City"; defaults to the host name. */
  label?: string;
  /** For tests and for hosts reached another way; defaults to the global fetch. */
  fetch?: typeof fetch;
  /** Backoff delays in ms when background refresh fails; empty disables retry. */
  retryMs?: readonly number[];
}

export class HostLink extends Service {
  static readonly about = { title: "Host Bridge", summary: "Connect services provided by the city host to this device", version: VERSION };

  static inject = ["services"];

  private readonly config: HostLinkConfig;
  private readonly home: Context;
  private readonly offered = new Map<string, { spec: Cid; fiber: Fiber }>();
  private readonly s: { reading: Promise<void>; stopped: boolean; retries: number; timer: ReturnType<typeof setTimeout> | undefined };

  constructor(ctx: Context, config: HostLinkConfig) {
    super(ctx, "host");
    this.home = ctx;
    this.config = config;
    this.s = { reading: Promise.resolve(), stopped: false, retries: 0, timer: undefined };
    const again = (): void => {
      this.clearRetry();
      this.s.retries = 0;
      void this.refreshWithRetry();
    };
    ctx.on("keys/loaded", again);
    ctx.on("city/changed", again);
    ctx.on("registration/status", () => {
      if (ctx.get("registration")?.status().state === "registered") again();
    });
    ctx.on("link/state", (state, _was, origin) => {
      if (origin !== undefined && origin !== ctx.get("link")?.origin) return;
      if (state === "up") again();
    });
    ctx.on("store/batch", (headers) => {
      const city = this.config.city;
      const shouldRefresh = headers.some((h) =>
        h.type === SWITCH_TYPE
          ? h.by === h.to && (city === undefined || h.by === city)
          : h.type === ROLE_TYPE && (city === undefined || h.to === city),
      );
      if (shouldRefresh) again();
    });
    ctx.effect(() => {
      again();
      return () => {
        this.s.stopped = true;
        this.clearRetry();
      };
    }, "host.refresh");
  }

  private clearRetry(): void {
    if (this.s.timer !== undefined) {
      clearTimeout(this.s.timer);
      this.s.timer = undefined;
    }
  }

  private async refreshWithRetry(): Promise<void> {
    try {
      await this.refresh();
      this.s.retries = 0;
      this.clearRetry();
    } catch (err: unknown) {
      this.home.logger("host").debug(err);
      if (this.s.stopped) return;
      const schedule = this.config.retryMs ?? DEFAULT_RETRY_MS;
      const delay = schedule[this.s.retries];
      if (delay === undefined) return;
      this.s.retries += 1;
      this.clearRetry();
      this.s.timer = setTimeout(() => {
        this.s.timer = undefined;
        if (!this.s.stopped) void this.refreshWithRetry();
      }, delay);
    }
  }

  /**
   * Reads zu-svc again and brings the city's offers in the service table in
   * line with it. One reading at a time: a second waits for the first.
   */
  refresh(): Promise<void> {
    const next = this.s.reading.then(
      () => this.read(),
      () => this.read(),
    );
    this.s.reading = next.catch(() => undefined);
    return next;
  }

  /** The services the city offers now, by name. */
  get names(): string[] {
    return [...this.offered.keys()];
  }

  private async read(): Promise<void> {
    if (this.s.stopped) return;
    const { origin, city } = this.config;
    const authorization = await this.statement();
    const listed = await listServices(origin, {
      ...(city ? { to: city } : {}),
      ...(authorization ? { authorization } : {}),
      ...this.via(),
    });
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

  private via(): { fetch?: typeof fetch } {
    const f = this.config.fetch ?? this.home.get("link")?.fetch;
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
        ...this.via(),
      });
      if (name === "switch" && call === "set") void this.refreshWithRetry();
      return out;
    } catch (err) {
      const failure = failureOf(name, call, err);
      if (failure.word === "none") void this.refresh().catch(() => undefined);
      throw failure;
    }
  }

  private offer(name: string, spec: Cid, description: Description | undefined): Fiber {
    const { origin, label } = this.config;
    const bridge: SvcBridge = { name, spec, description, call: (call, input) => this.call(name, call, input, description) };
    return this.home.plugin({
      name: `city.${name}`,
      inject: ["services"],
      apply: (ctx: Context) => {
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
