import { SWITCH_TYPE } from "@pol/contract/svc/switch";
import { type Cid, callService, type Description, listServices, ROLE_TYPE, SvcError, type ValueMap } from "@pol/zu";
import { type Context, type Fiber, Service } from "cordis";
import { agentWatch } from "./agent-watch.ts";
import type {} from "./city.ts";
import { type AuthAttempt, IdentitySession } from "./identity-session.ts";
import { LinkError, ServiceError } from "./link-error.ts";
import { reconcile } from "./reconcile.ts";
import type { RegistrationState } from "./registration.ts";
import type { SvcBridge } from "./services.ts";
import { VERSION } from "./version.ts";

const AI_CHAT_DEADLINE_MS = 310_000;
const DEFAULT_RETRY_MS: readonly number[] = [2_000, 5_000, 15_000];
const SVC_MISSING_HEADER = "x-zu-svc-missing";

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
  private readonly session: IdentitySession;
  private readonly offered = new Map<string, { spec: Cid; fiber: Fiber; description: Description | undefined }>();
  private readonly s: {
    lifetime: AbortController;
    inFlight: Promise<void> | undefined;
    queued: Promise<void> | undefined;
    retryQueued: Promise<void> | undefined;
    stopped: boolean;
    retries: number;
    seq: number;
    readSeq: number;
    appliedSeq: number;
    offeredOwnerEpoch: number;
    allowAuthProbe: boolean;
    lastRegistrationState: RegistrationState | undefined;
    timer: ReturnType<typeof setTimeout> | undefined;
  };

  constructor(ctx: Context, config: HostLinkConfig) {
    super(ctx, "host");
    this.home = ctx;
    this.config = config;
    const existingSession = ctx.get("identitySession");
    if (existingSession) {
      existingSession.configure({ city: config.city, retryMs: config.retryMs });
      this.session = existingSession;
    } else {
      this.session = new IdentitySession(ctx, { city: config.city, retryMs: config.retryMs });
    }
    this.s = {
      lifetime: new AbortController(),
      inFlight: undefined,
      queued: undefined,
      retryQueued: undefined,
      stopped: false,
      retries: 0,
      seq: 0,
      readSeq: 0,
      appliedSeq: 0,
      offeredOwnerEpoch: this.session.ownerEpoch,
      allowAuthProbe: true,
      lastRegistrationState: ctx.get("registration")?.status().state,
      timer: undefined,
    };

    ctx.on("keys/loaded", () => {
      this.again(true);
    });
    ctx.on("keys/unloaded", () => {
      this.again(false);
    });
    ctx.on("city/changed", () => {
      this.again(false);
    });
    ctx.on("registration/status", () => {
      const next = ctx.get("registration")?.status().state;
      const was = this.s.lastRegistrationState;
      this.s.lastRegistrationState = next;
      if (next === "registered" && was !== "registered") {
        this.again(true);
      }
    });
    ctx.on("identity/probe", () => {
      this.again(true);
    });
    ctx.on("link/state", (state, _was, origin) => {
      if (origin !== undefined && origin !== ctx.get("link")?.origin) return;
      if (state === "up") this.again(true);
    });
    ctx.on("link/woken", () => {
      this.again(true);
    });
    ctx.on("store/batch", (headers) => {
      const city = this.config.city;
      const shouldRefresh = headers.some((h) =>
        h.type === SWITCH_TYPE
          ? h.by === h.to && (city === undefined || h.by === city)
          : h.type === ROLE_TYPE && (city === undefined || h.to === city),
      );
      if (shouldRefresh) this.again(false);
    });
    ctx.effect(() => {
      this.again(true);
      return () => {
        this.s.stopped = true;
        this.s.lifetime.abort("stale");
        this.clearRetry();
      };
    }, "host.refresh");
  }

  private again(allowAuthProbe: boolean): void {
    if (allowAuthProbe) this.s.allowAuthProbe = true;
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
    const work = this.enqueueRefresh(false);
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
      if (this.home.get("link")?.state === "down") {
        this.clearRetry();
        return;
      }
      const schedule = this.config.retryMs ?? DEFAULT_RETRY_MS;
      const delay = schedule[this.s.retries];
      if (delay === undefined) return;
      this.s.retries += 1;
      this.clearRetry();
      const timer = setTimeout(() => {
        this.s.timer = undefined;
        if (!this.s.stopped) void this.refreshWithRetry();
      }, delay);
      (timer as { unref?: () => void }).unref?.();
      this.s.timer = timer;
    } finally {
      if (this.s.retryQueued === work) this.s.retryQueued = undefined;
    }
  }

  refresh(): Promise<void> {
    return this.enqueueRefresh(true);
  }

  private enqueueRefresh(allowAuthProbe: boolean): Promise<void> {
    if (allowAuthProbe) this.s.allowAuthProbe = true;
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

  private async read(depth = 0): Promise<void> {
    if (this.s.stopped) return;
    const { origin, city } = this.config;
    const allowRecoveryProbe = this.s.allowAuthProbe && this.session.state !== "revoked" && this.session.state !== "unregistered";
    this.s.allowAuthProbe = false;

    const ownerEpoch = this.session.ownerEpoch;
    const ownerSignal = this.session.ownerSignal();
    const signal = AbortSignal.any([this.s.lifetime.signal, ownerSignal]);
    const seq = ++this.s.readSeq;
    const attempt = await this.session.authorize(origin, { allowRecoveryProbe });
    if (this.s.stopped || signal.aborted || this.session.ownerEpoch !== ownerEpoch) return;

    let listed: Awaited<ReturnType<typeof listServices>>;
    let directoryMode: "authenticated" | "anonymous" = attempt.header ? "authenticated" : "anonymous";
    let errorWord: string | undefined;

    try {
      listed = await listServices(origin, {
        ...(city ? { to: city } : {}),
        ...(attempt.header ? { authorization: attempt.header } : {}),
        fetch: this.fetchFor(signal),
      });
      if (this.s.stopped || signal.aborted || this.session.ownerEpoch !== ownerEpoch || seq < this.s.appliedSeq) return;
      if (attempt.header) {
        this.session.reportAuthorized(attempt);
      }
    } catch (err) {
      if (this.s.stopped || signal.aborted || this.session.ownerEpoch !== ownerEpoch) return;
      if (attempt.header && (err instanceof SvcError || err instanceof LinkError) && err.status === 401) {
        const action = this.session.reportUnauthorized(attempt);
        if (action === "stale" || this.s.stopped || this.session.ownerEpoch !== ownerEpoch) return;
        if (action === "retry_now" && depth < 1) {
          this.s.allowAuthProbe = true;
          return this.read(depth + 1);
        }
        directoryMode = "anonymous";
        errorWord = "auth";
        try {
          listed = await listServices(origin, {
            ...(city ? { to: city } : {}),
            fetch: this.fetchFor(signal),
          });
        } catch (anonErr) {
          if (this.s.stopped || signal.aborted || this.session.ownerEpoch !== ownerEpoch) return;
          await this.publishDirectoryFailure(ownerEpoch, seq, anonErr);
          throw anonErr;
        }
      } else {
        await this.publishDirectoryFailure(ownerEpoch, seq, err);
        throw err;
      }
    }

    if (this.s.stopped || signal.aborted || this.session.ownerEpoch !== ownerEpoch || seq < this.s.appliedSeq) return;
    this.s.appliedSeq = seq;
    await this.applyListed(listed, ownerEpoch);
    if (this.s.stopped || this.session.ownerEpoch !== ownerEpoch) return;
    const snap = this.session.snapshot();
    this.home.services.updateDirectory({
      phase: "ready",
      directoryMode,
      authState: snap.state,
      did: snap.did,
      city: city ?? snap.city,
      ownerEpoch: snap.ownerEpoch,
      credentialGeneration: snap.credentialGeneration,
      services: Object.keys(listed.svcs).sort(),
      retryAt: snap.retryAt,
      errorWord,
    });
  }

  private async applyListed(listed: Awaited<ReturnType<typeof listServices>>, ownerEpoch: number): Promise<void> {
    const known = new Map([...this.offered].map(([name, o]) => [name, o.spec]));
    const plan = reconcile(known, listed.svcs);
    for (const name of plan.drop) {
      const o = this.offered.get(name);
      this.offered.delete(name);
      await o?.fiber.dispose();
    }
    if (this.s.stopped || this.session.ownerEpoch !== ownerEpoch) return;
    for (const name of plan.add) {
      const spec = listed.svcs[name];
      if (!spec) continue;
      const description = listed.blocks[spec.toString()] as Description | undefined;
      this.offered.set(name, { spec, description, fiber: this.offer(name, spec, description) });
    }
    this.s.offeredOwnerEpoch = ownerEpoch;
  }

  private async publishDirectoryFailure(ownerEpoch: number, seq: number, err: unknown): Promise<void> {
    if (this.s.stopped || this.session.ownerEpoch !== ownerEpoch || seq < this.s.appliedSeq) return;
    const authInvalid = this.session.state === "auth_failed" || this.session.state === "revoked" || this.session.state === "unregistered";
    if (this.s.offeredOwnerEpoch !== ownerEpoch || authInvalid) {
      for (const [name, entry] of [...this.offered.entries()]) {
        if (!isAnonymousService(entry.description)) {
          this.offered.delete(name);
          await entry.fiber.dispose();
        }
      }
      this.s.offeredOwnerEpoch = ownerEpoch;
    }
    if (this.s.stopped || this.session.ownerEpoch !== ownerEpoch) return;
    const errorWord = err instanceof LinkError ? err.word : err instanceof SvcError ? (err.status === 401 ? "auth" : err.err) : "offline";
    const link = this.home.get("link");
    const phase = link ? (link.state === "down" ? "offline" : "unavailable") : errorWord === "offline" ? "offline" : "unavailable";
    const snap = this.session.snapshot();
    this.home.services.updateDirectory({
      phase,
      ...(authInvalid ? { directoryMode: "anonymous" as const } : {}),
      authState: snap.state,
      did: snap.did,
      city: this.config.city ?? snap.city,
      ownerEpoch: snap.ownerEpoch,
      credentialGeneration: snap.credentialGeneration,
      retryAt: snap.retryAt,
      errorWord,
    });
  }

  private baseFetch(minimumMs?: number): typeof fetch {
    if (this.config.fetch) {
      const custom = this.config.fetch;
      return (input, init) => custom(input, init);
    }
    const link = this.home.get("link");
    const linked = minimumMs === undefined ? link?.fetch : link?.fetchWithDeadline(minimumMs);
    if (linked) return linked;
    return (input, init) => fetch(input, init);
  }

  private fetchFor(
    signal: AbortSignal,
    options?: { readonly minimumMs?: number | undefined; readonly onResponse?: ((res: Response) => void) | undefined },
  ): typeof fetch {
    const base = this.baseFetch(options?.minimumMs);
    return async (input, init) => {
      const mergedSignal = init?.signal ? AbortSignal.any([init.signal, signal]) : signal;
      const res = await base(input, { ...init, signal: mergedSignal });
      options?.onResponse?.(res);
      return res;
    };
  }

  private async call(name: string, call: string, input: ValueMap, description?: Description): Promise<ValueMap> {
    const { origin, city } = this.config;
    const link = this.home.get("link");
    if (link?.state === "down") throw new ServiceError(name, call, "offline", 0, `${name}/${call}: the host cannot be reached now`);
    const callDesc = description?.calls[call];
    const anonymous = callDesc !== undefined && callDesc.anon === true;
    return this.executeCall(name, call, input, origin, city, anonymous, true);
  }

  private async executeCall(
    name: string,
    call: string,
    input: ValueMap,
    origin: string,
    city: string | undefined,
    anonymous: boolean,
    allowClockRetry: boolean,
  ): Promise<ValueMap> {
    const ownerEpoch = this.session.ownerEpoch;
    const ownerSignal = this.session.ownerSignal();
    const signal = AbortSignal.any([this.s.lifetime.signal, ownerSignal]);
    const attempt = anonymous ? undefined : await this.session.authorize(origin);
    if (ownerSignal.aborted || this.session.ownerEpoch !== ownerEpoch) {
      throw new ServiceError(name, call, "auth", 401, `${name}/${call}: active identity changed`);
    }

    let endpointMissing = false;
    try {
      const out = await callService(origin, name, call, input, {
        ...(city ? { to: city } : {}),
        ...(attempt?.header ? { authorization: attempt.header } : {}),
        fetch: this.fetchFor(signal, {
          minimumMs: name === "ai" && call === "chat" ? AI_CHAT_DEADLINE_MS : undefined,
          onResponse: (res) => {
            if (res.status !== 404) return;
            const contentType = (res.headers.get("content-type") ?? "").toLowerCase();
            if (res.headers.get(SVC_MISSING_HEADER) === "1" || !contentType.includes("application/cbor")) {
              endpointMissing = true;
            }
          },
        }),
      });
      if (ownerSignal.aborted || this.session.ownerEpoch !== ownerEpoch) {
        throw new ServiceError(name, call, "auth", 401, `${name}/${call}: active identity changed`);
      }
      if (attempt?.header) this.session.reportAuthorized(attempt);
      if (name === "switch" && call === "set") this.again(false);
      return out;
    } catch (err) {
      if (ownerSignal.aborted || this.session.ownerEpoch !== ownerEpoch) {
        throw new ServiceError(name, call, "auth", 401, `${name}/${call}: active identity changed`);
      }
      const failure = failureOf(name, call, err);
      if (attempt?.header && failure.status === 401) {
        const action = this.session.reportUnauthorized(attempt);
        if (action === "retry_now" && allowClockRetry) {
          return this.executeCall(name, call, input, origin, city, anonymous, false);
        }
        if (action === "scheduled" || action === "terminal") {
          void this.enqueueRefresh(false).catch(() => undefined);
        }
      } else if (failure.status === 404 && failure.word === "none" && endpointMissing) {
        void this.enqueueRefresh(false).catch(() => undefined);
      }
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
      ...((name === "demos" || name === "agent") && {
        watch: agentWatch(
          () => {
            let lastAttempt: AuthAttempt | undefined;
            const base = this.baseFetch();
            return {
              origin,
              ...(this.config.city && { city: this.config.city }),
              fetch: async (input, init) => {
                const res = await base(input, init);
                if (res.status === 401 && lastAttempt?.header) {
                  const action = this.session.reportUnauthorized(lastAttempt);
                  if (action === "scheduled" || action === "terminal") {
                    void this.enqueueRefresh(false).catch(() => undefined);
                  }
                } else if (res.ok && lastAttempt?.header) {
                  this.session.reportAuthorized(lastAttempt);
                }
                return res;
              },
              statement: async () => {
                lastAttempt = await this.session.authorize(origin);
                return lastAttempt.header;
              },
              lifetime: AbortSignal.any([this.s.lifetime.signal, this.session.watchSignal(), offered.signal]),
            };
          },
          description,
          name,
        ),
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

function isAnonymousService(description: Description | undefined): boolean {
  if (!description) return false;
  const calls = Object.values(description.calls);
  return calls.length > 0 && calls.every((c) => c.anon === true);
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
