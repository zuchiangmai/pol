import {
  cell,
  type IdentityAuthState,
  type ResolveServiceReadinessOptions,
  resolveServiceReadiness,
  type ServiceDirectoryMode,
  type ServiceDirectorySnapshot,
  type ServiceDiscoveryPhase,
  type ServiceReadinessState,
  type Source,
  serviceReadinessCopy,
} from "@pol/contract";
import type { AppServices, CallInput, CallOutput, CityServices } from "@pol/contract/app";
import type { CallName } from "@pol/zu";

export {
  type IdentityAuthState,
  type ResolveServiceReadinessOptions,
  resolveServiceReadiness,
  type ServiceDirectoryMode,
  type ServiceDirectorySnapshot,
  type ServiceDiscoveryPhase,
  type ServiceReadinessState,
  serviceReadinessCopy,
};

/** Fine-grained failure category for host service calls and preflight checks. */
export type ServiceFailureKind =
  | "preflight_offline"
  | "transport_uncertain"
  | "auth_expired"
  | "forbidden"
  | "not_found_service"
  | "not_found_object"
  | "conflict"
  | "rate_limited"
  | "invalid"
  | "unavailable"
  | "cancelled";

/** Options controlling whether a failure happened before or after bytes were dispatched over the wire. */
export interface ClassifyServiceFailureOptions {
  /** True when the failure occurred after invoking the remote transport; false for local preflight checks. */
  readonly dispatched?: boolean | undefined;
}

/** Normalized classification of a thrown service or transport error. */
export interface ClassifiedServiceFailure {
  /** Deterministic failure category driving retry, outbox, and UI copy decisions. */
  readonly kind: ServiceFailureKind;
  /** Protocol or transport error word when present (`auth`, `deny`, `offline`, `timeout`, `conflict`, etc.). */
  readonly word: string | undefined;
  /** HTTP status code when reported (`0` when no response arrived). */
  readonly status: number | undefined;
  /** Whether automated backoff or user retry can succeed without changing request arguments or permissions. */
  readonly retryable: boolean;
  /** True when the server or preflight definitely did not admit the request (`0` side effects occurred). */
  readonly definiteRejection: boolean;
  /** True when bytes may have reached the host before the response was lost. */
  readonly uncertainDelivery: boolean;
  /** Server-suggested backoff delay in milliseconds when parsed from `Retry-After`. */
  readonly retryAfterMs: number | undefined;
  /** Concise human-facing description of the failure. */
  readonly message: string;
}

/** Alias of `ClassifiedServiceFailure` for callers referencing `ClassifiedServiceError`. */
export type ClassifiedServiceError = ClassifiedServiceFailure;

/** Structured preflight or client lifecycle error thrown by `SharedServiceClient`. */
export class ServiceClientError extends Error {
  /** Error class tag. */
  override readonly name: string = "ServiceClientError";
  /** Classified failure kind. */
  readonly kind: ServiceFailureKind;
  /** Zu protocol or device word describing the failure. */
  readonly word: string;
  /** Alias of `word` matching `ServiceFailure`. */
  readonly err: string;
  /** HTTP status equivalent (`0` when offline/cancelled). */
  readonly status: number;
  /** Short service name without the `svc.` prefix. */
  readonly service: string;
  /** Target service call name, or `""` when thrown outside a specific call. */
  readonly call: string;
  /** Whether the failure occurred after dispatching a wire call. */
  readonly dispatched: boolean;
  /** Optional retry delay hint in milliseconds. */
  readonly retryAfterMs?: number | undefined;

  /** Constructs a structured `ServiceClientError`. */
  constructor(params: {
    readonly kind: ServiceFailureKind;
    readonly word: string;
    readonly status: number;
    readonly service: string;
    readonly call?: string | undefined;
    readonly message: string;
    readonly dispatched: boolean;
    readonly retryAfterMs?: number | undefined;
  }) {
    super(params.message);
    this.kind = params.kind;
    this.word = params.word;
    this.err = params.word;
    this.status = params.status;
    this.service = params.service;
    this.call = params.call ?? "";
    this.dispatched = params.dispatched;
    if (params.retryAfterMs !== undefined) {
      this.retryAfterMs = params.retryAfterMs;
    }
  }
}

/** Error thrown when active `(city, me, subScope)` identity scope changes or unloads while an operation is in flight. */
export class ServiceScopeChangedError extends Error {
  /** Error class tag. */
  override readonly name: string = "ServiceScopeChangedError";
  /** Cancellation classification kind. */
  readonly kind: "cancelled" = "cancelled";
  /** Cancellation word. */
  readonly word: string = "cancelled";
  /** Scope captured when the operation began. */
  readonly previousScope: string;
  /** Current active scope observed when cancellation triggered. */
  readonly currentScope: string;
  /** Whether wire dispatch had already started before the scope switch. */
  readonly dispatched: boolean;

  /** Constructs a `ServiceScopeChangedError` for `previousScope -> currentScope`. */
  constructor(previousScope: string, currentScope: string, dispatched = true) {
    super("Active identity or city changed before the request completed.");
    this.previousScope = previousScope;
    this.currentScope = currentScope;
    this.dispatched = dispatched;
  }
}

/** Type guard checking whether `error` is a `ServiceScopeChangedError`. */
export function isServiceScopeChangedError(error: unknown): error is ServiceScopeChangedError {
  if (error instanceof ServiceScopeChangedError) return true;
  return (
    isObjectRecord(error) &&
    error.name === "ServiceScopeChangedError" &&
    error.kind === "cancelled" &&
    typeof error.previousScope === "string" &&
    typeof error.currentScope === "string"
  );
}

const VALID_FAILURE_KINDS: ReadonlySet<string> = new Set<ServiceFailureKind>([
  "preflight_offline",
  "transport_uncertain",
  "auth_expired",
  "forbidden",
  "not_found_service",
  "not_found_object",
  "conflict",
  "rate_limited",
  "invalid",
  "unavailable",
  "cancelled",
]);

const TRANSIENT_WORDS: ReadonlySet<string> = new Set(["offline", "timeout", "busy", "broken", "registering"]);

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isServiceFailureKind(value: unknown): value is ServiceFailureKind {
  return typeof value === "string" && VALID_FAILURE_KINDS.has(value);
}

function extractWord(error: unknown): string | undefined {
  if (!isObjectRecord(error)) return undefined;
  if (typeof error.word === "string" && error.word !== "") return error.word;
  if (typeof error.err === "string" && error.err !== "") return error.err;
  return undefined;
}

function extractStatus(error: unknown): number | undefined {
  if (!isObjectRecord(error)) return undefined;
  const status = error.status;
  return typeof status === "number" && Number.isInteger(status) && status >= 0 ? status : undefined;
}

function extractRetryAfterMs(error: unknown): number | undefined {
  if (!isObjectRecord(error)) return undefined;
  const raw = error.retryAfterMs;
  return typeof raw === "number" && Number.isFinite(raw) && raw >= 0 ? raw : undefined;
}

function extractDispatched(error: unknown): boolean | undefined {
  if (!isObjectRecord(error)) return undefined;
  return typeof error.dispatched === "boolean" ? error.dispatched : undefined;
}

function extractExplicitKind(error: unknown): ServiceFailureKind | undefined {
  if (!isObjectRecord(error)) return undefined;
  return isServiceFailureKind(error.kind) ? error.kind : undefined;
}

function extractMessage(error: unknown, fallback: string): string {
  if (isObjectRecord(error) && typeof error.message === "string" && error.message.trim() !== "") {
    return error.message;
  }
  return fallback;
}

/** Classifies any thrown service, preflight, or transport error into a deterministic `ClassifiedServiceFailure`. */
export function classifyServiceFailure(error: unknown, options?: ClassifyServiceFailureOptions): ClassifiedServiceFailure {
  const word = extractWord(error);
  const status = extractStatus(error);
  const retryAfterMs = extractRetryAfterMs(error);
  const explicitKind = extractExplicitKind(error);
  const dispatched = options?.dispatched ?? extractDispatched(error);

  if (
    isServiceScopeChangedError(error) ||
    explicitKind === "cancelled" ||
    word === "cancelled" ||
    (isObjectRecord(error) && error.name === "AbortError")
  ) {
    return Object.freeze({
      kind: "cancelled",
      word: word ?? "cancelled",
      status,
      retryable: false,
      definiteRejection: dispatched !== true,
      uncertainDelivery: dispatched === true,
      retryAfterMs,
      message: extractMessage(error, "Request cancelled."),
    });
  }

  if (explicitKind === "not_found_service") {
    return Object.freeze({
      kind: "not_found_service",
      word: word ?? "none",
      status: status ?? 404,
      retryable: false,
      definiteRejection: true,
      uncertainDelivery: false,
      retryAfterMs,
      message: extractMessage(error, serviceReadinessCopy("not_found")),
    });
  }

  if (word === "auth" || word === "unregistered" || status === 401) {
    return Object.freeze({
      kind: "auth_expired",
      word,
      status,
      retryable: false,
      definiteRejection: true,
      uncertainDelivery: false,
      retryAfterMs,
      message: extractMessage(error, "Sign in again to continue."),
    });
  }

  if (word === "deny" || word === "closed" || status === 403) {
    return Object.freeze({
      kind: "forbidden",
      word,
      status,
      retryable: false,
      definiteRejection: true,
      uncertainDelivery: false,
      retryAfterMs,
      message: extractMessage(error, "You don’t have access to this service."),
    });
  }

  if (word === "conflict" || status === 409) {
    return Object.freeze({
      kind: "conflict",
      word: word ?? "conflict",
      status,
      retryable: false,
      definiteRejection: true,
      uncertainDelivery: false,
      retryAfterMs,
      message: extractMessage(error, "Idempotency key already used with different input."),
    });
  }

  if (word === "stale") {
    return Object.freeze({
      kind: "conflict",
      word,
      status,
      retryable: true,
      definiteRejection: true,
      uncertainDelivery: false,
      retryAfterMs,
      message: extractMessage(error, "The city’s records just changed. Try again."),
    });
  }

  if (word === "full" || status === 429) {
    return Object.freeze({
      kind: "rate_limited",
      word,
      status,
      retryable: true,
      definiteRejection: true,
      uncertainDelivery: false,
      retryAfterMs,
      message: extractMessage(error, "This service has reached its usage limit. Try again later."),
    });
  }

  if (word === "bad" || word === "big" || status === 400 || status === 413) {
    return Object.freeze({
      kind: "invalid",
      word,
      status,
      retryable: false,
      definiteRejection: true,
      uncertainDelivery: false,
      retryAfterMs,
      message: extractMessage(error, "This entry isn’t valid, so the city won’t accept it."),
    });
  }

  if (word === "none" || status === 404) {
    return Object.freeze({
      kind: "not_found_object",
      word,
      status,
      retryable: false,
      definiteRejection: true,
      uncertainDelivery: false,
      retryAfterMs,
      message: extractMessage(error, "The requested item was not found."),
    });
  }

  if (status !== undefined && status >= 400 && status < 500 && status !== 408 && status !== 425) {
    return Object.freeze({
      kind: "invalid",
      word,
      status,
      retryable: false,
      definiteRejection: true,
      uncertainDelivery: false,
      retryAfterMs,
      message: extractMessage(error, "This entry isn’t valid, so the city won’t accept it."),
    });
  }

  if (dispatched === false && (word === "offline" || explicitKind === "preflight_offline" || status === 0)) {
    return Object.freeze({
      kind: "preflight_offline",
      word: word ?? "offline",
      status: status ?? 0,
      retryable: true,
      definiteRejection: true,
      uncertainDelivery: false,
      retryAfterMs,
      message: extractMessage(error, "You’re offline."),
    });
  }

  if (
    dispatched === true &&
    (word === undefined ||
      word === "offline" ||
      word === "timeout" ||
      word === "busy" ||
      word === "broken" ||
      word === "registering" ||
      status === 0 ||
      status === 408 ||
      status === 425 ||
      (status !== undefined && status >= 500))
  ) {
    return Object.freeze({
      kind: "transport_uncertain",
      word,
      status,
      retryable: true,
      definiteRejection: false,
      uncertainDelivery: true,
      retryAfterMs,
      message: extractMessage(error, "The city’s server didn’t respond in time."),
    });
  }

  if (word !== undefined && !TRANSIENT_WORDS.has(word)) {
    return Object.freeze({
      kind: "forbidden",
      word,
      status,
      retryable: false,
      definiteRejection: true,
      uncertainDelivery: false,
      retryAfterMs,
      message: extractMessage(error, "The city doesn’t accept this entry."),
    });
  }

  return Object.freeze({
    kind: "unavailable",
    word,
    status,
    retryable: true,
    definiteRejection: dispatched === false,
    uncertainDelivery: false,
    retryAfterMs,
    message: extractMessage(error, "Service is temporarily unavailable."),
  });
}

/** Minimal city view slice read by `SharedServiceClient` for scope fencing and auth checks. */
export interface ServiceClientCitySlice {
  /** Active city DID. */
  readonly did: string;
  /** Active resident/person DID, or `undefined` while signed out. */
  readonly me: string | undefined;
}

/** Minimal `city` capability accepted by `createServiceClient`. */
export interface ServiceClientCityLike {
  /** Synchronously reads the current local city view. */
  now(): ServiceClientCitySlice;
  /** Optional reactive source notifying on city or identity changes. */
  readonly source?: Source<ServiceClientCitySlice> | undefined;
}

/** Minimal `clock` capability accepted by `createServiceClient`. */
export interface ServiceClientClockLike {
  /** Current epoch milliseconds. */
  now(): number;
  /** Optional async timer delay used for `waitForReady` timeouts. */
  pause?(ms?: number): Promise<void>;
}

/** Structural context accepted by `createServiceClient`, satisfied by both `AppContext` and lightweight test mocks. */
export type ServiceClientContext<K extends keyof CityServices = keyof CityServices> = Partial<Record<K, AppServices[K] | undefined>> & {
  readonly city?: ServiceClientCityLike | undefined;
  readonly clock?: ServiceClientClockLike | undefined;
  readonly "domain.services"?: Source<ServiceDirectorySnapshot> | undefined;
  readonly effect?: ((fn: () => () => void, label?: string) => () => void) | undefined;
  readonly on?: ((name: "services/changed", listener: (name: string) => void) => () => void) | undefined;
};

/** Configuration options for `createServiceClient`. */
export interface ServiceClientOptions {
  /** Whether calling the service requires an authenticated active identity. */
  readonly requiresAuth?: boolean | undefined;
  /** Dynamic local role/capability guard evaluated on readiness computation and before each call. */
  readonly hasPermission?: (() => boolean) | undefined;
  /** Custom scope key resolver (`${cityDid}:${meDid}:${subScope}`); defaults to `${cityDid}:${meDid}`. */
  readonly scopeOf?: (() => string) | undefined;
}

/** Immutable reactive snapshot of a service's readiness and active identity scope. */
export interface ServiceAccessStatus {
  /** Short service name without `svc.` prefix (e.g. `"agent"`). */
  readonly service: string;
  /** Deterministic 8-state readiness classification. */
  readonly readiness: ServiceReadinessState;
  /** True strictly when `readiness === "ready"`. */
  readonly ready: boolean;
  /** True when `readiness` is transient/recoverable (`discovering`, `authenticating`, `offline`, `unavailable`). */
  readonly recovering: boolean;
  /** Concise Apple HIG English copy for the current readiness state (`""` when ready). */
  readonly message: string;
  /** Active scope string used to fence in-flight calls against identity/city switches. */
  readonly scope: string;
  /** Latest directory snapshot from `domain.services` when injected. */
  readonly directory: ServiceDirectorySnapshot | undefined;
}

/** Options controlling `SharedServiceClient.waitForReady`. */
export interface WaitForServiceReadyOptions {
  /** Maximum time in milliseconds to wait while the service is in a recovering state. */
  readonly timeoutMs?: number | undefined;
  /** Optional abort signal cancelling the wait immediately. */
  readonly signal?: AbortSignal | undefined;
}

/** Per-call options passed to `SharedServiceClient.call`. */
export interface ServiceCallOptions {
  /** Optional abort signal checked before dispatch and upon response arrival. */
  readonly signal?: AbortSignal | undefined;
  /** Optional discovery grace window in milliseconds to wait when `readiness` is `discovering` or `authenticating`. */
  readonly waitReadyMs?: number | undefined;
}

/** Reactive, scope-fenced wrapper around an optional city host service (`svc.<name>`). */
export interface SharedServiceClient<K extends keyof CityServices> {
  /** Short service name without `svc.` prefix. */
  readonly service: string;
  /** Injected service key (`svc.<name>`). */
  readonly serviceKey: K;
  /** Reactive source emitting frozen `ServiceAccessStatus` snapshots. */
  readonly source: Source<ServiceAccessStatus>;
  /** Synchronously recomputes and returns the current frozen `ServiceAccessStatus`. */
  status(): ServiceAccessStatus;
  /** Returns the underlying `ctx[serviceKey]` bridge only when `status().ready` is `true`. */
  bridge(): AppServices[K] | undefined;
  /** Resolves once `status().ready` becomes `true`, or rejects on terminal readiness, scope change, abort, or timeout. */
  waitForReady(opts?: WaitForServiceReadyOptions): Promise<ServiceAccessStatus>;
  /** Dispatches a typed service call with preflight gating and post-await scope fencing. */
  call<C extends CallName<CityServices[K]>>(callName: C, input: CallInput<K, C>, opts?: ServiceCallOptions): Promise<CallOutput<K, C>>;
  /** Recomputes readiness without issuing blind forced governance refreshes when unmounted. */
  refresh(): Promise<ServiceAccessStatus>;
  /** Detaches all listeners and marks in-flight calls cancelled. */
  dispose(): void;
}

function readInjectedBridge<K extends keyof CityServices>(
  record: Partial<Record<K, AppServices[K] | undefined>>,
  key: K,
): AppServices[K] | undefined {
  return record[key];
}

interface TypedBridgeCaller<K extends keyof CityServices, C extends CallName<CityServices[K]>> {
  call(call: C, input: CallInput<K, C>): Promise<CallOutput<K, C>>;
}

function isTypedBridgeCaller<K extends keyof CityServices, C extends CallName<CityServices[K]>>(
  value: unknown,
): value is TypedBridgeCaller<K, C> {
  return isObjectRecord(value) && typeof value.call === "function";
}

function isRecoveringReadiness(state: ServiceReadinessState): boolean {
  return state === "discovering" || state === "authenticating" || state === "offline" || state === "unavailable";
}

function isTerminalUnready(state: ServiceReadinessState): boolean {
  return state === "auth_expired" || state === "forbidden" || state === "not_found";
}

function preflightErrorFor(readiness: ServiceReadinessState, service: string, callName = ""): ServiceClientError {
  switch (readiness) {
    case "offline":
      return new ServiceClientError({
        kind: "preflight_offline",
        word: "offline",
        status: 0,
        service,
        call: callName,
        message: serviceReadinessCopy("offline"),
        dispatched: false,
      });
    case "auth_expired":
      return new ServiceClientError({
        kind: "auth_expired",
        word: "auth",
        status: 401,
        service,
        call: callName,
        message: serviceReadinessCopy("auth_expired"),
        dispatched: false,
      });
    case "forbidden":
      return new ServiceClientError({
        kind: "forbidden",
        word: "deny",
        status: 403,
        service,
        call: callName,
        message: serviceReadinessCopy("forbidden"),
        dispatched: false,
      });
    case "not_found":
      return new ServiceClientError({
        kind: "not_found_service",
        word: "none",
        status: 404,
        service,
        call: callName,
        message: serviceReadinessCopy("not_found"),
        dispatched: false,
      });
    case "discovering":
    case "authenticating":
    case "unavailable":
    case "ready":
      return new ServiceClientError({
        kind: "unavailable",
        word: "busy",
        status: 503,
        service,
        call: callName,
        message: serviceReadinessCopy(readiness === "ready" ? "unavailable" : readiness),
        dispatched: false,
      });
  }
}

function abortErrorFor(service: string, callName: string, dispatched: boolean): ServiceClientError {
  return new ServiceClientError({
    kind: "cancelled",
    word: "cancelled",
    status: 0,
    service,
    call: callName,
    message: "Request cancelled.",
    dispatched,
  });
}

const MAX_CLOCK_PAUSE_STEP_MS = 1_000;

export interface CancellableSleep {
  readonly promise: Promise<boolean>;
  cancel(): void;
}

export function startCancellableSleep(clock: ServiceClientClockLike | undefined, ms: number): CancellableSleep {
  const duration = Number.isFinite(ms) ? Math.max(0, ms) : 0;
  if (duration === 0 && typeof clock?.pause !== "function") {
    return {
      promise: Promise.resolve(true),
      cancel: () => {},
    };
  }

  let cancelled = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let settleFallback: ((completed: boolean) => void) | undefined;

  const cancel = (): void => {
    if (cancelled) return;
    cancelled = true;
    if (timer !== undefined) {
      globalThis.clearTimeout(timer);
      timer = undefined;
    }
    const done = settleFallback;
    settleFallback = undefined;
    done?.(false);
  };

  if (typeof clock?.pause === "function") {
    const pauseFn = clock.pause.bind(clock);
    const startNow = clock.now();
    const deadline = startNow + duration;
    let syntheticNow = startNow;
    const promise = (async (): Promise<boolean> => {
      if (duration === 0) {
        await pauseFn(0);
        return !cancelled;
      }
      while (!cancelled) {
        const effectiveNow = Math.max(clock.now(), syntheticNow);
        const remaining = deadline - effectiveNow;
        if (remaining <= 0) break;
        const step = Math.min(remaining, MAX_CLOCK_PAUSE_STEP_MS);
        const before = clock.now();
        await pauseFn(step);
        if (cancelled) return false;
        const after = clock.now();
        if (after <= before) {
          syntheticNow = Math.max(syntheticNow, before) + step;
        } else {
          syntheticNow = Math.max(syntheticNow, after);
        }
      }
      return !cancelled;
    })();
    return { promise, cancel };
  }

  if (typeof globalThis.setTimeout === "function") {
    const promise = new Promise<boolean>((resolve) => {
      settleFallback = resolve;
      const handle = globalThis.setTimeout(() => {
        timer = undefined;
        settleFallback = undefined;
        resolve(!cancelled);
      }, duration);
      (handle as { unref?: () => void }).unref?.();
      timer = handle;
    });
    return { promise, cancel };
  }

  return {
    promise: Promise.resolve(true),
    cancel,
  };
}

function sameStatus(a: ServiceAccessStatus, b: ServiceAccessStatus): boolean {
  return (
    a.service === b.service &&
    a.readiness === b.readiness &&
    a.ready === b.ready &&
    a.recovering === b.recovering &&
    a.message === b.message &&
    a.scope === b.scope &&
    Object.is(a.directory, b.directory)
  );
}

/** Creates a compartment-safe, scope-fenced `SharedServiceClient` for `serviceKey`. */
export function createServiceClient<K extends keyof CityServices>(
  ctx: ServiceClientContext<K>,
  serviceKey: K,
  options?: ServiceClientOptions,
): SharedServiceClient<K> {
  const shortService = serviceKey.startsWith("svc.") ? serviceKey.slice(4) : serviceKey;
  let disposed = false;
  let scopeEpoch = 0;

  const readCitySlice = (): ServiceClientCitySlice | undefined => {
    if (!ctx.city) return undefined;
    if (ctx.city.source) return ctx.city.source.getSnapshot();
    return ctx.city.now();
  };

  const resolveScope = (directory: ServiceDirectorySnapshot | undefined): string => {
    if (options?.scopeOf) return options.scopeOf();
    const city = readCitySlice();
    const cityDid = city?.did ?? directory?.city ?? "";
    const meDid = city?.me ?? directory?.did ?? "";
    return `${cityDid}:${meDid}`;
  };

  const computeSnapshot = (): ServiceAccessStatus => {
    const domainSource = ctx["domain.services"];
    const directory = domainSource?.getSnapshot();
    const scope = resolveScope(directory);
    const hasPerm = options?.hasPermission ? options.hasPermission() : true;
    let readiness: ServiceReadinessState;

    if (domainSource !== undefined) {
      readiness = resolveServiceReadiness(directory, shortService, {
        ...(directory === undefined ? { available: ctx[serviceKey] !== undefined } : {}),
        ...(options?.requiresAuth !== undefined ? { requiresAuth: options.requiresAuth } : {}),
        hasPermission: hasPerm,
      });
    } else if (ctx[serviceKey] !== undefined) {
      readiness = hasPerm ? "ready" : "forbidden";
    } else if (options?.requiresAuth && !readCitySlice()?.me) {
      readiness = "auth_expired";
    } else if (!hasPerm) {
      readiness = "forbidden";
    } else {
      readiness = "unavailable";
    }

    return Object.freeze({
      service: shortService,
      readiness,
      ready: readiness === "ready",
      recovering: isRecoveringReadiness(readiness),
      message: serviceReadinessCopy(readiness),
      scope,
      directory,
    });
  };

  let current = computeSnapshot();
  let lastScope = current.scope;
  let lastOwnerEpoch = current.directory?.ownerEpoch;
  const statusCell = cell<ServiceAccessStatus>(current);

  const syncStatus = (): ServiceAccessStatus => {
    const next = computeSnapshot();
    const nextOwnerEpoch = next.directory?.ownerEpoch;
    if (next.scope !== lastScope || (lastOwnerEpoch !== undefined && nextOwnerEpoch !== undefined && nextOwnerEpoch !== lastOwnerEpoch)) {
      scopeEpoch += 1;
    }
    lastScope = next.scope;
    if (nextOwnerEpoch !== undefined) {
      lastOwnerEpoch = nextOwnerEpoch;
    }
    if (!sameStatus(current, next)) {
      current = next;
      statusCell.set(current);
    }
    return current;
  };

  const stops: (() => void)[] = [];
  const disposeWaiters = new Set<() => void>();
  const attachSubscriptions = (): (() => void) => {
    const domainStop = ctx["domain.services"]?.subscribe(() => {
      syncStatus();
    });
    if (domainStop) stops.push(domainStop);

    const changedStop = ctx.on?.("services/changed", () => {
      syncStatus();
    });
    if (changedStop) stops.push(changedStop);

    const cityStop = ctx.city?.source?.subscribe(() => {
      syncStatus();
    });
    if (cityStop) stops.push(cityStop);

    return () => {
      disposed = true;
      scopeEpoch += 1;
      for (const wake of [...disposeWaiters]) {
        wake();
      }
      while (stops.length > 0) {
        const stop = stops.pop();
        stop?.();
      }
    };
  };

  const cleanup = ctx.effect ? ctx.effect(attachSubscriptions, `service-client:${serviceKey}`) : attachSubscriptions();

  const waitForReady = (opts?: WaitForServiceReadyOptions): Promise<ServiceAccessStatus> => {
    const initial = syncStatus();
    const startScope = initial.scope;
    const startEpoch = scopeEpoch;

    if (disposed) {
      return Promise.reject(new ServiceScopeChangedError(startScope, initial.scope, false));
    }
    if (opts?.signal?.aborted) {
      return Promise.reject(abortErrorFor(shortService, "", false));
    }
    if (initial.ready) {
      return Promise.resolve(initial);
    }
    if (isTerminalUnready(initial.readiness)) {
      return Promise.reject(preflightErrorFor(initial.readiness, shortService));
    }
    if (opts?.timeoutMs !== undefined && opts.timeoutMs <= 0) {
      return Promise.reject(
        new ServiceClientError({
          kind: "unavailable",
          word: "timeout",
          status: 0,
          service: shortService,
          message: serviceReadinessCopy(initial.readiness),
          dispatched: false,
        }),
      );
    }

    return new Promise<ServiceAccessStatus>((resolve, reject) => {
      let settled = false;
      let unsubscribe: (() => void) | undefined;
      let timeoutSleep: CancellableSleep | undefined;

      const onAbort = (): void => {
        finish(undefined, abortErrorFor(shortService, "", false));
      };

      const onDispose = (): void => {
        finish(undefined, new ServiceScopeChangedError(startScope, current.scope, false));
      };

      const finish = (value: ServiceAccessStatus | undefined, error?: unknown): void => {
        if (settled) return;
        settled = true;
        timeoutSleep?.cancel();
        timeoutSleep = undefined;
        disposeWaiters.delete(onDispose);
        unsubscribe?.();
        unsubscribe = undefined;
        opts?.signal?.removeEventListener("abort", onAbort);
        if (error !== undefined || value === undefined) {
          reject(error);
        } else {
          resolve(value);
        }
      };

      disposeWaiters.add(onDispose);
      opts?.signal?.addEventListener("abort", onAbort, { once: true });

      unsubscribe = statusCell.subscribe(() => {
        const next = syncStatus();
        if (scopeEpoch !== startEpoch) {
          finish(undefined, new ServiceScopeChangedError(startScope, next.scope, false));
          return;
        }
        if (next.ready) {
          finish(next);
          return;
        }
        if (isTerminalUnready(next.readiness)) {
          finish(undefined, preflightErrorFor(next.readiness, shortService));
        }
      });

      if (opts?.timeoutMs !== undefined) {
        const timeoutMs = opts.timeoutMs;
        timeoutSleep = startCancellableSleep(ctx.clock, timeoutMs);
        void timeoutSleep.promise.then((completed) => {
          if (!completed || settled) return;
          const latest = syncStatus();
          if (latest.ready && !disposed && scopeEpoch === startEpoch && latest.scope === startScope) {
            finish(latest);
            return;
          }
          finish(
            undefined,
            new ServiceClientError({
              kind: latest.readiness === "offline" ? "preflight_offline" : "unavailable",
              word: latest.readiness === "offline" ? "offline" : "timeout",
              status: 0,
              service: shortService,
              message: serviceReadinessCopy(latest.readiness),
              dispatched: false,
            }),
          );
        });
      }
    });
  };

  return Object.freeze({
    service: shortService,
    serviceKey,
    source: statusCell,
    status(): ServiceAccessStatus {
      return syncStatus();
    },
    bridge(): AppServices[K] | undefined {
      return syncStatus().ready ? readInjectedBridge(ctx, serviceKey) : undefined;
    },
    waitForReady,
    async call<C extends CallName<CityServices[K]>>(
      callName: C,
      input: CallInput<K, C>,
      opts?: ServiceCallOptions,
    ): Promise<CallOutput<K, C>> {
      let snap = syncStatus();
      const startScope = snap.scope;
      const startEpoch = scopeEpoch;

      if (disposed) {
        throw new ServiceScopeChangedError(startScope, snap.scope, false);
      }
      if (opts?.signal?.aborted) {
        throw abortErrorFor(shortService, callName, false);
      }
      if (options?.hasPermission && !options.hasPermission()) {
        throw preflightErrorFor("forbidden", shortService, callName);
      }

      if (
        !snap.ready &&
        (snap.readiness === "discovering" || snap.readiness === "authenticating") &&
        opts?.waitReadyMs !== undefined &&
        opts.waitReadyMs > 0
      ) {
        snap = await waitForReady({
          timeoutMs: opts.waitReadyMs,
          ...(opts.signal ? { signal: opts.signal } : {}),
        });
        if (disposed || scopeEpoch !== startEpoch || snap.scope !== startScope) {
          throw new ServiceScopeChangedError(startScope, snap.scope, false);
        }
      }

      if (opts?.signal?.aborted) {
        throw abortErrorFor(shortService, callName, false);
      }
      if (options?.hasPermission && !options.hasPermission()) {
        throw preflightErrorFor("forbidden", shortService, callName);
      }

      const rawBridge = ctx[serviceKey];
      if (!snap.ready || snap.readiness === "offline" || !isTypedBridgeCaller<K, C>(rawBridge)) {
        throw preflightErrorFor(snap.readiness, shortService, callName);
      }

      let output: CallOutput<K, C>;
      try {
        output = await rawBridge.call(callName, input);
      } catch (error) {
        const afterErr = syncStatus();
        if (disposed || scopeEpoch !== startEpoch || afterErr.scope !== startScope) {
          throw new ServiceScopeChangedError(startScope, afterErr.scope, true);
        }
        if (opts?.signal?.aborted) {
          throw abortErrorFor(shortService, callName, true);
        }
        throw error;
      }

      const after = syncStatus();
      if (disposed || scopeEpoch !== startEpoch || after.scope !== startScope) {
        throw new ServiceScopeChangedError(startScope, after.scope, true);
      }
      if (opts?.signal?.aborted) {
        throw abortErrorFor(shortService, callName, true);
      }
      return output;
    },
    refresh(): Promise<ServiceAccessStatus> {
      return Promise.resolve(syncStatus());
    },
    dispose(): void {
      cleanup();
    },
  });
}
