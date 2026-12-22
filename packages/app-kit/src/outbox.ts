import { cell, type ServiceReadinessState, type Source } from "@pol/contract";
import type { AppData } from "@pol/contract/app";
import type { IdempotencyEntry, IdempotencyRecord, IdempotencyStore } from "@pol/contract/outcome";
import { encode, isValueMap, toHex, utf8, type ValueMap } from "@pol/zu";
import { deserializeActionOutcome, hashCommandInput, serializeActionOutcome } from "./commands.ts";
import {
  classifyServiceFailure,
  isServiceScopeChangedError,
  type ServiceClientCityLike,
  ServiceClientError,
  ServiceScopeChangedError,
} from "./service-client.ts";
import { type ClockLike, clockNow } from "./time.ts";

/** Default `ctx.data` collection name for durable `ReliableOutbox` records. */
export const DEFAULT_OUTBOX_STORE_TYPE = "app/outbox";

/** Default `ctx.data` collection name for durable `defineCommands` idempotency records. */
export const DEFAULT_IDEMPOTENCY_STORE_TYPE = "app/idempotency";

/** Default maximum number of outbox entries retained per `(city, me, subScope)` partition. */
export const DEFAULT_OUTBOX_MAX_ENTRIES_PER_SCOPE = 64;

/** Maximum serialized byte size permitted for a single persisted outbox or idempotency record (`32 KiB`). */
export const MAX_OUTBOX_ENTRY_BYTES = 32_768;

/** Default retention window (`15 minutes`) before terminal outbox entries are eligible for TTL eviction. */
export const DEFAULT_OUTBOX_TTL_MS = 900_000;

/** Orthogonal transport-delivery lifecycle axis of an outbox submission. */
export type DeliveryPhase = "unsent" | "sending" | "unknown" | "accepted" | "rejected";

/** Orthogonal host-side execution lifecycle axis of an accepted submission. */
export type ExecutionPhase = "idle" | "running" | "completed" | "failed";

/** Immutable snapshot of one tracked outbox operation within a strict identity scope. */
export interface OutboxEntry<TMeta extends ValueMap = ValueMap> {
  /** 32-char hex or caller-supplied client idempotency key. */
  readonly requestId: string;
  /** Strict scope key (`${cityDid}:${meDid}:${subScope}`). */
  readonly scope: string;
  /** Logical operation name (e.g. `"agent.start"`, `"agent.say"`). */
  readonly operation: string;
  /** Optional UI/action slot used to coalesce concurrent double-submits of identical payloads. */
  readonly dedupeSlot?: string | undefined;
  /** Whether the target host call safely deduplicates repeated submissions bearing `requestId`. */
  readonly idempotent: boolean;
  /** Canonical SHA-256 hex digest of the submitted command/call arguments. */
  readonly payloadHash: string;
  /** Compact recovery metadata (`<= 32 KiB`, never full snapshots or raw file bytes). */
  readonly meta: TMeta;
  /** Current monotonic transport-delivery phase. */
  readonly delivery: DeliveryPhase;
  /** Current host execution phase after admission. */
  readonly execution: ExecutionPhase;
  /** Compact host receipt map persisted upon admission or receipt reconciliation. */
  readonly receipt?: ValueMap | undefined;
  /** Machine-readable failure classification code when `delivery` is `unsent`, `unknown`, or `rejected`. */
  readonly errorCode?: string | undefined;
  /** Concise human-facing failure sentence when `delivery` or `execution` failed. */
  readonly errorMessage?: string | undefined;
  /** True when `ctx.data.write` failed (e.g. storage quota) and the entry is held in memory only. */
  readonly unsaved?: boolean | undefined;
  /** Epoch milliseconds when the entry was first created. */
  readonly createdAt: number;
  /** Epoch milliseconds when the entry last changed state. */
  readonly updatedAt: number;
}

/** Formats a canonical 3-part outbox scope `${cityDid}:${meDid}:${subScope}`. */
export function formatOutboxScope(cityDid: string, meDid: string, subScope = "default"): string {
  return `${cityDid}:${meDid}:${subScope}`;
}

/** Generates a 32-character lowercase hexadecimal request identifier from 16 random bytes. */
export function newRequestId(random: { bytes(count: number): Uint8Array }): string {
  return toHex(random.bytes(16));
}

/** Concise Apple HIG English status copy covering delivery, execution, and service readiness states. */
export function deliveryStatusCopy(
  entry: Pick<OutboxEntry, "delivery" | "execution" | "errorMessage"> & { readonly errorCode?: string | undefined },
  readiness?: ServiceReadinessState,
): string {
  if (readiness === "auth_expired" || entry.errorCode === "auth_expired") {
    return "Sign in again";
  }
  if (readiness === "forbidden" || entry.errorCode === "forbidden") {
    return "No permission";
  }
  if (readiness === "unavailable" || (entry.delivery === "rejected" && entry.errorCode === "unavailable")) {
    return "Service temporarily unavailable";
  }
  if (entry.delivery === "unsent") {
    return "Message not sent";
  }
  if (entry.delivery === "unknown") {
    return "Checking delivery…";
  }
  if (readiness === "offline" || readiness === "discovering" || readiness === "authenticating") {
    return "Reconnecting…";
  }
  if (entry.delivery === "accepted") {
    if (entry.execution === "running") {
      return "Delivered · Working…";
    }
    if (entry.execution === "failed") {
      return entry.errorMessage && entry.errorMessage.trim() !== "" ? entry.errorMessage : "Message not sent";
    }
    return "";
  }
  if (entry.delivery === "sending") {
    return "Sending…";
  }
  if (entry.errorMessage && entry.errorMessage.trim() !== "") {
    return entry.errorMessage;
  }
  return "Message not sent";
}

/** Minimal device capabilities consumed by `createReliableOutbox`. */
export interface OutboxContext {
  /** Optional encrypted device key-value store (`AppData`); falls back to in-memory mode when omitted. */
  readonly data?: AppData | undefined;
  /** Injected clock for deterministic timestamps and TTL eviction. */
  readonly clock?: ClockLike | undefined;
  /** Cryptographic random source used when `submit` auto-generates a `requestId`. */
  readonly random?: { bytes(count: number): Uint8Array } | undefined;
  /** Optional city capability used to detect mid-flight identity or city switches. */
  readonly city?: ServiceClientCityLike | undefined;
}

/** Configuration options for `createReliableOutbox`. */
export interface ReliableOutboxOptions<TMeta extends ValueMap = ValueMap> {
  /** `ctx.data` store type key (defaults to `"app/outbox"`). */
  readonly storeType?: string | undefined;
  /** Maximum entries kept per scope before oldest terminal entries are evicted (defaults to `64`). */
  readonly maxEntriesPerScope?: number | undefined;
  /** Maximum serialized byte length per entry (defaults to `32_768`). */
  readonly maxEntryBytes?: number | undefined;
  /** Retention duration in ms for terminal entries before TTL cleanup (defaults to `15 * 60_000`). */
  readonly ttlMs?: number | undefined;
  /** Optional runtime guard narrowing persisted `ValueMap` metadata back to `TMeta`. */
  readonly isMeta?: ((value: ValueMap) => value is TMeta) | undefined;
  /** Optional active-scope reader used to detect scope switches while `send` is in flight. */
  readonly activeScopeOf?: (() => string) | undefined;
}

/** Result returned by a host receipt lookup during timeout recovery or reload reconciliation. */
export type OutboxReceiptLookupResult<TResult = ValueMap> =
  | {
      /** Host authoritatively found an existing receipt or echoed side effect for `entry.requestId`. */
      readonly found: true;
      /** Optional compact DRISL receipt map to persist on the accepted entry. */
      readonly receipt?: ValueMap | undefined;
      /** Optional typed result value to return to the caller. */
      readonly value?: TResult | undefined;
      /** Updated host execution phase (defaults to `"idle"` or current execution phase). */
      readonly execution?: ExecutionPhase | undefined;
    }
  | {
      /** Host authoritatively confirmed no operation with `entry.requestId` was admitted. */
      readonly found: false;
    };

/** Parameters for `ReliableOutbox.submit`. */
export interface OutboxSubmitInput<TResult = ValueMap, TMeta extends ValueMap = ValueMap> {
  /** Non-empty scope partition (`${cityDid}:${meDid}:${subScope}`). */
  readonly scope: string;
  /** Optional caller-chosen idempotency key; generated via `newRequestId(ctx.random)` when omitted. */
  readonly requestId?: string | undefined;
  /** Optional UI/command slot coalescing concurrent identical submissions. */
  readonly dedupeSlot?: string | undefined;
  /** Logical operation identifier. */
  readonly operation: string;
  /** Whether the wire call supports idempotent replay with the same `requestId`. */
  readonly idempotent: boolean;
  /** Canonical request arguments hashed to detect key-reuse conflicts and duplicate clicks. */
  readonly payload: Readonly<Record<string, unknown>>;
  /** Compact recovery summary (`<= 32 KiB`) stored alongside the receipt. */
  readonly meta: TMeta;
  /** Optional preflight assertion run before persisting `"sending"` or touching the wire. */
  readonly preflight?: (() => void | Promise<void>) | undefined;
  /** Wire sender invoked with the durable `requestId`. */
  readonly send: (requestId: string, entry: OutboxEntry<TMeta>) => Promise<TResult>;
  /** Optional immediate receipt probe run when `send` fails with an uncertain transport drop/timeout. */
  readonly lookupReceipt?: ((entry: OutboxEntry<TMeta>) => Promise<OutboxReceiptLookupResult<TResult>>) | undefined;
  /** Execution phase assigned immediately when `send` resolves (defaults to `"idle"`). */
  readonly initialExecution?: ExecutionPhase | undefined;
}

/** Resolved outcome of a successful or receipt-recovered `ReliableOutbox.submit` call. */
export interface OutboxSubmitOutcome<TResult = ValueMap, TMeta extends ValueMap = ValueMap> {
  /** Durable request identifier used for the submission. */
  readonly requestId: string;
  /** Settled `OutboxEntry` snapshot (`delivery === "accepted"`). */
  readonly entry: OutboxEntry<TMeta>;
  /** Compact receipt map when the result or lookup provided a `ValueMap`. */
  readonly receipt: ValueMap | undefined;
  /** Typed return value from `send` or `lookupReceipt` (or cached replay). */
  readonly value: TResult | undefined;
  /** True when acceptance was recovered via `lookupReceipt`, live echo, or prior accepted replay. */
  readonly recovered: boolean;
}

/** Handlers supplied to `ReliableOutbox.reconcile` and `ReliableOutbox.retry`. */
export interface OutboxReconcileHandlers<TResult = ValueMap, TMeta extends ValueMap = ValueMap> {
  /** Authoritative receipt lookup queried before any resend is attempted. */
  readonly lookupReceipt: (entry: OutboxEntry<TMeta>) => Promise<OutboxReceiptLookupResult<TResult>>;
  /** Optional idempotent wire sender invoked with the exact original `entry.requestId` only after `found === false`. */
  readonly resend?: ((requestId: string, entry: OutboxEntry<TMeta>) => Promise<TResult>) | undefined;
  /** Execution phase assigned when `resend` resolves (defaults to `entry.execution`). */
  readonly initialExecution?: ExecutionPhase | undefined;
}

/** Per-entry outcome reported by `ReliableOutbox.reconcile` and `ReliableOutbox.retry`. */
export interface OutboxReconcileOutcome<TResult = ValueMap, TMeta extends ValueMap = ValueMap> {
  /** Request identifier of the reconciled entry. */
  readonly requestId: string;
  /** Resulting delivery phase (`"missing"` when no entry existed for `requestId`). */
  readonly status: DeliveryPhase | "missing";
  /** Latest frozen `OutboxEntry` when found. */
  readonly entry: OutboxEntry<TMeta> | undefined;
  /** Compact receipt map when accepted. */
  readonly receipt: ValueMap | undefined;
  /** Typed value returned by `lookupReceipt` or `resend`. */
  readonly value: TResult | undefined;
  /** True when `lookupReceipt` confirmed the host had already accepted the request (`0` resends). */
  readonly recovered: boolean;
  /** True when `resend` was invoked over the wire. */
  readonly resent: boolean;
  /** Captured error when `lookupReceipt` or `resend` failed. */
  readonly error?: unknown;
}

/** Compartment-safe reliable delivery outbox with persist-before-send, receipt reconciliation, and scope isolation. */
export interface ReliableOutbox<TMeta extends ValueMap = ValueMap> {
  /** Reactive source emitting frozen snapshots of all in-memory entries across loaded scopes. */
  readonly source: Source<readonly OutboxEntry<TMeta>[]>;
  /** Hydrates `scope` from `ctx.data`, normalizing any crashed `"sending"` entries monotonically to `"unknown"`. */
  loadScope(scope: string): Promise<readonly OutboxEntry<TMeta>[]>;
  /** Returns frozen entries currently tracked for `scope`, ordered by `createdAt` ascending. */
  entries(scope: string): readonly OutboxEntry<TMeta>[];
  /** Looks up a single frozen entry in `scope` by `requestId`. */
  getEntry(scope: string, requestId: string): OutboxEntry<TMeta> | undefined;
  /** True when at least one active entry fell back to memory due to a `ctx.data` write failure. */
  hasUnsaved(scope?: string): boolean;
  /** Executes a deduplicated, preflight-checked, persist-before-send submission. */
  submit<TResult = ValueMap>(input: OutboxSubmitInput<TResult, TMeta>): Promise<OutboxSubmitOutcome<TResult, TMeta>>;
  /** Reconciles every `"unknown"` entry in `scope` via `lookupReceipt` first and optional idempotent `resend`. */
  reconcile<TResult = ValueMap>(
    scope: string,
    handlers: OutboxReconcileHandlers<TResult, TMeta>,
  ): Promise<readonly OutboxReconcileOutcome<TResult, TMeta>[]>;
  /** Retries or reconciles a single `"unknown"` or `"unsent"` entry in `scope` using its original `requestId`. */
  retry<TResult = ValueMap>(
    scope: string,
    requestId: string,
    handlers: OutboxReconcileHandlers<TResult, TMeta>,
  ): Promise<OutboxReconcileOutcome<TResult, TMeta>>;
  /** Immediately promotes a `"sending"` or `"unknown"` entry to `"accepted"` upon observing a stream/snapshot echo. */
  observeEcho(scope: string, requestId: string, execution?: ExecutionPhase, receipt?: ValueMap): Promise<OutboxEntry<TMeta> | undefined>;
  /** Updates the `execution` phase of an entry in `scope`. */
  updateExecution(
    scope: string,
    requestId: string,
    execution: ExecutionPhase,
    errorMessage?: string,
  ): Promise<OutboxEntry<TMeta> | undefined>;
  /** Explicitly removes an entry from memory and `ctx.data` for `scope`. */
  dismiss(scope: string, requestId: string): Promise<boolean>;
  /** Runs TTL and capacity cleanup for `scope` (or all loaded scopes), preserving non-terminal entries. */
  prune(scope?: string): Promise<void>;
}

const DELIVERY_PHASES: ReadonlySet<string> = new Set<DeliveryPhase>(["unsent", "sending", "unknown", "accepted", "rejected"]);
const EXECUTION_PHASES: ReadonlySet<string> = new Set<ExecutionPhase>(["idle", "running", "completed", "failed"]);

function isDeliveryPhase(value: unknown): value is DeliveryPhase {
  return typeof value === "string" && DELIVERY_PHASES.has(value);
}

function isExecutionPhase(value: unknown): value is ExecutionPhase {
  return typeof value === "string" && EXECUTION_PHASES.has(value);
}

function deliveryRank(phase: DeliveryPhase): number {
  switch (phase) {
    case "unsent":
      return 0;
    case "sending":
      return 1;
    case "unknown":
      return 2;
    case "accepted":
    case "rejected":
      return 3;
  }
}

function isTerminalEntry(entry: Pick<OutboxEntry, "delivery" | "execution">): boolean {
  if (entry.delivery === "rejected") return true;
  if (entry.delivery === "accepted") {
    return entry.execution === "idle" || entry.execution === "completed" || entry.execution === "failed";
  }
  return false;
}

function assertValidScope(scope: string): void {
  if (typeof scope !== "string" || scope.trim() === "") {
    throw new Error("Outbox scope must be a non-empty string partitioned by city and identity.");
  }
}

function storageKeyOf(scope: string, requestId: string): string {
  return `${encodeURIComponent(scope)}:${requestId}`;
}

function freezeEntry<TMeta extends ValueMap>(entry: OutboxEntry<TMeta>): OutboxEntry<TMeta> {
  return Object.freeze({
    requestId: entry.requestId,
    scope: entry.scope,
    operation: entry.operation,
    ...(entry.dedupeSlot !== undefined ? { dedupeSlot: entry.dedupeSlot } : {}),
    idempotent: entry.idempotent,
    payloadHash: entry.payloadHash,
    meta: Object.freeze({ ...entry.meta }),
    delivery: entry.delivery,
    execution: entry.execution,
    ...(entry.receipt !== undefined ? { receipt: Object.freeze({ ...entry.receipt }) } : {}),
    ...(entry.errorCode !== undefined ? { errorCode: entry.errorCode } : {}),
    ...(entry.errorMessage !== undefined ? { errorMessage: entry.errorMessage } : {}),
    ...(entry.unsaved === true ? { unsaved: true } : {}),
    createdAt: entry.createdAt,
    updatedAt: entry.updatedAt,
  });
}

function serializeEntryRecord<TMeta extends ValueMap>(entry: OutboxEntry<TMeta>, includeReceipt = true): ValueMap {
  const record: ValueMap = {
    requestId: entry.requestId,
    scope: entry.scope,
    operation: entry.operation,
    idempotent: entry.idempotent,
    payloadHash: entry.payloadHash,
    meta: entry.meta,
    delivery: entry.delivery,
    execution: entry.execution,
    createdAt: Math.trunc(entry.createdAt),
    updatedAt: Math.trunc(entry.updatedAt),
  };
  if (entry.dedupeSlot !== undefined) record.dedupeSlot = entry.dedupeSlot;
  if (includeReceipt && entry.receipt !== undefined && isValueMap(entry.receipt)) record.receipt = entry.receipt;
  if (entry.errorCode !== undefined) record.errorCode = entry.errorCode;
  if (entry.errorMessage !== undefined) record.errorMessage = entry.errorMessage;
  return record;
}

function encodedByteLength(record: ValueMap): number {
  try {
    return encode(record).byteLength;
  } catch {
    return utf8(JSON.stringify(record)).byteLength;
  }
}

function defaultIsMeta<TMeta extends ValueMap>(value: ValueMap): value is TMeta {
  return isValueMap(value);
}

function parsePersistedEntry<TMeta extends ValueMap>(
  raw: ValueMap,
  checkMeta: (value: ValueMap) => value is TMeta,
  now: number,
): { readonly entry: OutboxEntry<TMeta>; readonly normalizedFromSending: boolean } | undefined {
  const { requestId, scope, operation, idempotent, payloadHash, meta, delivery, execution, createdAt, updatedAt } = raw;
  if (
    typeof requestId !== "string" ||
    requestId === "" ||
    typeof scope !== "string" ||
    scope === "" ||
    typeof operation !== "string" ||
    operation === "" ||
    typeof idempotent !== "boolean" ||
    typeof payloadHash !== "string" ||
    payloadHash === "" ||
    !isValueMap(meta) ||
    !checkMeta(meta) ||
    !isDeliveryPhase(delivery) ||
    !isExecutionPhase(execution) ||
    (typeof createdAt !== "number" && typeof createdAt !== "bigint") ||
    (typeof updatedAt !== "number" && typeof updatedAt !== "bigint")
  ) {
    return undefined;
  }
  const normalizedFromSending = delivery === "sending";
  const resolvedDelivery: DeliveryPhase = normalizedFromSending ? "unknown" : delivery;
  const dedupeSlot = typeof raw.dedupeSlot === "string" && raw.dedupeSlot !== "" ? raw.dedupeSlot : undefined;
  const receipt = isValueMap(raw.receipt) ? raw.receipt : undefined;
  const errorCode = typeof raw.errorCode === "string" && raw.errorCode !== "" ? raw.errorCode : undefined;
  const errorMessage = typeof raw.errorMessage === "string" && raw.errorMessage !== "" ? raw.errorMessage : undefined;

  return {
    normalizedFromSending,
    entry: freezeEntry({
      requestId,
      scope,
      operation,
      ...(dedupeSlot !== undefined ? { dedupeSlot } : {}),
      idempotent,
      payloadHash,
      meta,
      delivery: resolvedDelivery,
      execution,
      ...(receipt !== undefined ? { receipt } : {}),
      ...(errorCode !== undefined ? { errorCode } : {}),
      ...(errorMessage !== undefined ? { errorMessage } : {}),
      createdAt: Number(createdAt),
      updatedAt: normalizedFromSending ? Math.max(Number(updatedAt), now) : Number(updatedAt),
    }),
  };
}

function conflictError(requestId: string): ServiceClientError {
  return new ServiceClientError({
    kind: "conflict",
    word: "conflict",
    status: 409,
    service: "outbox",
    call: requestId,
    message: "Idempotency key already used with different input.",
    dispatched: false,
  });
}

function entryTooLargeError(maxBytes: number): ServiceClientError {
  return new ServiceClientError({
    kind: "invalid",
    word: "big",
    status: 413,
    service: "outbox",
    message: `Outbox entry metadata exceeds ${maxBytes} bytes.`,
    dispatched: false,
  });
}

interface InFlightSubmission {
  readonly payloadHash: string;
  readonly promise: Promise<OutboxSubmitOutcome<unknown, ValueMap>>;
}

function narrowSubmitOutcome<TResult, TMeta extends ValueMap>(
  raw: OutboxSubmitOutcome<unknown, ValueMap>,
  checkMeta: (value: ValueMap) => value is TMeta,
): OutboxSubmitOutcome<TResult, TMeta> {
  const metaValue = raw.entry.meta;
  if (!checkMeta(metaValue)) {
    throw new Error("Outbox entry metadata failed validation.");
  }
  const typedEntry: OutboxEntry<TMeta> = freezeEntry({
    ...raw.entry,
    meta: metaValue,
  });
  return Object.freeze({
    requestId: raw.requestId,
    entry: typedEntry,
    receipt: raw.receipt,
    value: undefined,
    recovered: raw.recovered,
  });
}

/** Creates a compartment-safe `ReliableOutbox` instance backed by `ctx.data` with graceful in-memory fallback. */
export function createReliableOutbox<TMeta extends ValueMap = ValueMap>(
  ctx: OutboxContext,
  options?: ReliableOutboxOptions<TMeta>,
): ReliableOutbox<TMeta> {
  const storeType = options?.storeType ?? DEFAULT_OUTBOX_STORE_TYPE;
  const maxEntriesPerScope = Math.max(1, options?.maxEntriesPerScope ?? DEFAULT_OUTBOX_MAX_ENTRIES_PER_SCOPE);
  const maxEntryBytes = Math.max(256, options?.maxEntryBytes ?? MAX_OUTBOX_ENTRY_BYTES);
  const ttlMs = Math.max(1_000, options?.ttlMs ?? DEFAULT_OUTBOX_TTL_MS);
  const checkMeta: (value: ValueMap) => value is TMeta = options?.isMeta ?? defaultIsMeta;

  const byScope = new Map<string, Map<string, OutboxEntry<TMeta>>>();
  const hydratedScopes = new Map<string, Promise<void>>();
  const inFlightByRequest = new Map<string, InFlightSubmission>();
  const inFlightBySlot = new Map<string, Promise<OutboxSubmitOutcome<unknown, ValueMap>>>();
  const reconcileLocks = new Map<string, Promise<unknown>>();
  let fallbackCounter = 0;

  const snapshotCell = cell<readonly OutboxEntry<TMeta>[]>(Object.freeze([]));

  const readNow = (): number => clockNow(ctx.clock);

  const readCityIdentityPrefix = (): string | undefined => {
    if (!ctx.city) return undefined;
    const snap = ctx.city.source ? ctx.city.source.getSnapshot() : ctx.city.now();
    return `${snap.did}:${snap.me ?? ""}`;
  };

  const didScopeSwitch = (
    targetScope: string,
    startIdentityPrefix: string | undefined,
    startActiveScope: string | undefined,
  ): string | undefined => {
    if (options?.activeScopeOf) {
      const currentActive = options.activeScopeOf();
      if (startActiveScope !== undefined && currentActive !== startActiveScope) {
        return currentActive;
      }
      if (currentActive !== targetScope && startActiveScope === targetScope) {
        return currentActive;
      }
    }
    if (startIdentityPrefix !== undefined) {
      const nowPrefix = readCityIdentityPrefix();
      if (nowPrefix !== undefined && nowPrefix !== startIdentityPrefix) {
        return nowPrefix;
      }
    }
    return undefined;
  };

  const nextGeneratedId = (): string => {
    if (ctx.random) {
      return newRequestId(ctx.random);
    }
    fallbackCounter += 1;
    const seed = `${readNow()}-${fallbackCounter}`;
    return hashCommandInput({ seed }).slice(0, 32);
  };

  const scopeMapOf = (scope: string): Map<string, OutboxEntry<TMeta>> => {
    let map = byScope.get(scope);
    if (!map) {
      map = new Map<string, OutboxEntry<TMeta>>();
      byScope.set(scope, map);
    }
    return map;
  };

  const sortedScopeEntries = (scope: string): readonly OutboxEntry<TMeta>[] => {
    const map = byScope.get(scope);
    if (!map || map.size === 0) return Object.freeze([]);
    const list = [...map.values()].sort(
      (a, b) => a.createdAt - b.createdAt || (a.requestId < b.requestId ? -1 : a.requestId > b.requestId ? 1 : 0),
    );
    return Object.freeze(list);
  };

  const publishAll = (): void => {
    const all: OutboxEntry<TMeta>[] = [];
    for (const map of byScope.values()) {
      for (const entry of map.values()) {
        all.push(entry);
      }
    }
    all.sort((a, b) => a.createdAt - b.createdAt || (a.requestId < b.requestId ? -1 : a.requestId > b.requestId ? 1 : 0));
    snapshotCell.set(Object.freeze(all));
  };

  const safeRemovePersisted = async (scope: string, requestId: string): Promise<void> => {
    if (!ctx.data) return;
    try {
      await ctx.data.remove(storeType, storageKeyOf(scope, requestId));
    } catch {
      return;
    }
  };

  const persistEntry = async (entry: OutboxEntry<TMeta>, writeToDisk: boolean): Promise<OutboxEntry<TMeta>> => {
    const map = scopeMapOf(entry.scope);
    if (!writeToDisk || !ctx.data) {
      const frozen = freezeEntry(entry);
      map.set(entry.requestId, frozen);
      publishAll();
      return frozen;
    }

    let record = serializeEntryRecord(entry, true);
    if (encodedByteLength(record) > maxEntryBytes && entry.receipt !== undefined) {
      record = serializeEntryRecord(entry, false);
    }
    if (encodedByteLength(record) > maxEntryBytes) {
      throw entryTooLargeError(maxEntryBytes);
    }

    try {
      await ctx.data.write(storeType, storageKeyOf(entry.scope, entry.requestId), record);
      const saved = freezeEntry({
        ...entry,
        unsaved: undefined,
      });
      map.set(entry.requestId, saved);
      publishAll();
      return saved;
    } catch {
      const unsavedEntry = freezeEntry({
        ...entry,
        unsaved: true,
      });
      map.set(entry.requestId, unsavedEntry);
      publishAll();
      return unsavedEntry;
    }
  };

  const pruneScope = async (scope: string, now: number): Promise<void> => {
    const map = byScope.get(scope);
    if (!map || map.size === 0) return;

    const toRemove: string[] = [];
    for (const [id, entry] of map) {
      if (isTerminalEntry(entry) && now - entry.updatedAt >= ttlMs) {
        toRemove.push(id);
      }
    }

    if (map.size - toRemove.length > maxEntriesPerScope) {
      const removedSet = new Set<string>(toRemove);
      const terminalCandidates = [...map.values()]
        .filter((e) => !removedSet.has(e.requestId) && isTerminalEntry(e))
        .sort((a, b) => a.updatedAt - b.updatedAt || a.createdAt - b.createdAt);
      const excess = map.size - toRemove.length - maxEntriesPerScope;
      for (let i = 0; i < excess && i < terminalCandidates.length; i++) {
        const candidate = terminalCandidates[i];
        if (candidate) toRemove.push(candidate.requestId);
      }
    }

    if (toRemove.length === 0) return;
    for (const id of toRemove) {
      map.delete(id);
    }
    publishAll();
    await Promise.all(toRemove.map((id) => safeRemovePersisted(scope, id)));
  };

  const ensureScopeHydrated = (scope: string): Promise<void> => {
    assertValidScope(scope);
    const existing = hydratedScopes.get(scope);
    if (existing) return existing;

    const job = (async (): Promise<void> => {
      const now = readNow();
      if (ctx.data) {
        let rows: { key: string; value: ValueMap }[] = [];
        try {
          rows = await ctx.data.read(storeType);
        } catch {
          rows = [];
        }
        const map = scopeMapOf(scope);
        const normalizedToPersist: OutboxEntry<TMeta>[] = [];
        for (const row of rows) {
          if (!isValueMap(row.value) || row.value.scope !== scope) continue;
          const parsed = parsePersistedEntry(row.value, checkMeta, now);
          if (!parsed) continue;
          const currentMem = map.get(parsed.entry.requestId);
          if (currentMem) {
            if (deliveryRank(currentMem.delivery) >= deliveryRank(parsed.entry.delivery)) {
              continue;
            }
          }
          map.set(parsed.entry.requestId, parsed.entry);
          if (parsed.normalizedFromSending) {
            normalizedToPersist.push(parsed.entry);
          }
        }
        for (const normalized of normalizedToPersist) {
          await persistEntry(normalized, true);
        }
      }
      await pruneScope(scope, readNow());
      publishAll();
    })();

    hydratedScopes.set(scope, job);
    return job;
  };

  const runWithKeyLock = async <T>(lockKey: string, task: () => Promise<T>): Promise<T> => {
    while (reconcileLocks.has(lockKey)) {
      await reconcileLocks.get(lockKey);
    }
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    reconcileLocks.set(lockKey, gate);
    try {
      return await task();
    } finally {
      if (reconcileLocks.get(lockKey) === gate) {
        reconcileLocks.delete(lockKey);
      }
      release();
    }
  };

  const reconcileSingle = async <TResult>(
    scope: string,
    requestId: string,
    handlers: OutboxReconcileHandlers<TResult, TMeta>,
  ): Promise<OutboxReconcileOutcome<TResult, TMeta>> => {
    assertValidScope(scope);
    await ensureScopeHydrated(scope);
    const lockKey = `${scope}\0${requestId}`;

    return runWithKeyLock(lockKey, async (): Promise<OutboxReconcileOutcome<TResult, TMeta>> => {
      const map = scopeMapOf(scope);
      const existing = map.get(requestId);
      if (!existing) {
        return Object.freeze({
          requestId,
          status: "missing",
          entry: undefined,
          receipt: undefined,
          value: undefined,
          recovered: false,
          resent: false,
        });
      }

      if (existing.delivery === "accepted" || existing.delivery === "rejected") {
        return Object.freeze({
          requestId,
          status: existing.delivery,
          entry: existing,
          receipt: existing.receipt,
          value: undefined,
          recovered: existing.delivery === "accepted",
          resent: false,
        });
      }

      if (existing.delivery === "unsent") {
        if (!handlers.resend) {
          return Object.freeze({
            requestId,
            status: "unsent",
            entry: existing,
            receipt: undefined,
            value: undefined,
            recovered: false,
            resent: false,
          });
        }
        const sendingEntry = await persistEntry(
          {
            ...existing,
            delivery: "sending",
            errorCode: undefined,
            errorMessage: undefined,
            updatedAt: readNow(),
          },
          true,
        );
        try {
          const result = await handlers.resend(sendingEntry.requestId, sendingEntry);
          const receipt = isValueMap(result) ? result : sendingEntry.receipt;
          const accepted = await persistEntry(
            {
              ...sendingEntry,
              delivery: "accepted",
              execution: handlers.initialExecution ?? sendingEntry.execution,
              ...(receipt !== undefined ? { receipt } : {}),
              errorCode: undefined,
              errorMessage: undefined,
              updatedAt: readNow(),
            },
            true,
          );
          return Object.freeze({
            requestId,
            status: "accepted",
            entry: accepted,
            receipt: accepted.receipt,
            value: result,
            recovered: false,
            resent: true,
          });
        } catch (err) {
          const classified = classifyServiceFailure(err, { dispatched: true });
          const nextDelivery: DeliveryPhase = classified.definiteRejection ? "rejected" : "unknown";
          const failed = await persistEntry(
            {
              ...sendingEntry,
              delivery: nextDelivery,
              errorCode: classified.kind,
              errorMessage: classified.message,
              updatedAt: readNow(),
            },
            true,
          );
          return Object.freeze({
            requestId,
            status: failed.delivery,
            entry: failed,
            receipt: failed.receipt,
            value: undefined,
            recovered: false,
            resent: true,
            error: err,
          });
        }
      }

      let lookup: OutboxReceiptLookupResult<TResult>;
      try {
        lookup = await handlers.lookupReceipt(existing);
      } catch (err) {
        const latest = map.get(requestId) ?? existing;
        return Object.freeze({
          requestId,
          status: latest.delivery,
          entry: latest,
          receipt: latest.receipt,
          value: undefined,
          recovered: false,
          resent: false,
          error: err,
        });
      }

      if (lookup.found) {
        const receipt = lookup.receipt ?? (isValueMap(lookup.value) ? lookup.value : existing.receipt);
        const accepted = await persistEntry(
          {
            ...existing,
            delivery: "accepted",
            execution: lookup.execution ?? existing.execution,
            ...(receipt !== undefined ? { receipt } : {}),
            errorCode: undefined,
            errorMessage: undefined,
            updatedAt: readNow(),
          },
          true,
        );
        return Object.freeze({
          requestId,
          status: "accepted",
          entry: accepted,
          receipt: accepted.receipt,
          value: lookup.value,
          recovered: true,
          resent: false,
        });
      }

      if (!existing.idempotent || !handlers.resend) {
        return Object.freeze({
          requestId,
          status: "unknown",
          entry: existing,
          receipt: existing.receipt,
          value: undefined,
          recovered: false,
          resent: false,
        });
      }

      try {
        const result = await handlers.resend(existing.requestId, existing);
        const receipt = isValueMap(result) ? result : existing.receipt;
        const accepted = await persistEntry(
          {
            ...existing,
            delivery: "accepted",
            execution: handlers.initialExecution ?? existing.execution,
            ...(receipt !== undefined ? { receipt } : {}),
            errorCode: undefined,
            errorMessage: undefined,
            updatedAt: readNow(),
          },
          true,
        );
        return Object.freeze({
          requestId,
          status: "accepted",
          entry: accepted,
          receipt: accepted.receipt,
          value: result,
          recovered: false,
          resent: true,
        });
      } catch (err) {
        const classified = classifyServiceFailure(err, { dispatched: true });
        const keptUnknown = await persistEntry(
          {
            ...existing,
            delivery: "unknown",
            errorCode: classified.kind,
            errorMessage: classified.message,
            updatedAt: readNow(),
          },
          true,
        );
        return Object.freeze({
          requestId,
          status: "unknown",
          entry: keptUnknown,
          receipt: keptUnknown.receipt,
          value: undefined,
          recovered: false,
          resent: true,
          error: err,
        });
      }
    });
  };

  return Object.freeze({
    source: snapshotCell,

    async loadScope(scope: string): Promise<readonly OutboxEntry<TMeta>[]> {
      await ensureScopeHydrated(scope);
      await pruneScope(scope, readNow());
      return sortedScopeEntries(scope);
    },

    entries(scope: string): readonly OutboxEntry<TMeta>[] {
      assertValidScope(scope);
      return sortedScopeEntries(scope);
    },

    getEntry(scope: string, requestId: string): OutboxEntry<TMeta> | undefined {
      assertValidScope(scope);
      return byScope.get(scope)?.get(requestId);
    },

    hasUnsaved(scope?: string): boolean {
      if (scope !== undefined) {
        const map = byScope.get(scope);
        if (!map) return false;
        for (const entry of map.values()) {
          if (entry.unsaved === true) return true;
        }
        return false;
      }
      for (const map of byScope.values()) {
        for (const entry of map.values()) {
          if (entry.unsaved === true) return true;
        }
      }
      return false;
    },

    submit<TResult = ValueMap>(input: OutboxSubmitInput<TResult, TMeta>): Promise<OutboxSubmitOutcome<TResult, TMeta>> {
      assertValidScope(input.scope);
      const payloadHash = hashCommandInput(input.payload);
      const requestId = input.requestId && input.requestId.trim() !== "" ? input.requestId.trim() : nextGeneratedId();
      const requestKey = `${input.scope}\0${requestId}`;
      const slotKey =
        input.dedupeSlot && input.dedupeSlot.trim() !== "" ? `${input.scope}\0${input.dedupeSlot.trim()}\0${payloadHash}` : undefined;

      const existingFlight = inFlightByRequest.get(requestKey);
      if (existingFlight) {
        if (existingFlight.payloadHash !== payloadHash) {
          return Promise.reject(conflictError(requestId));
        }
        return existingFlight.promise.then((res) => ({
          ...narrowSubmitOutcome<TResult, TMeta>(res, checkMeta),
          value: res.value as TResult | undefined,
        }));
      }

      if (slotKey !== undefined) {
        const slotFlight = inFlightBySlot.get(slotKey);
        if (slotFlight) {
          return slotFlight.then((res) => ({
            ...narrowSubmitOutcome<TResult, TMeta>(res, checkMeta),
            value: res.value as TResult | undefined,
          }));
        }
      }

      const memExisting = byScope.get(input.scope)?.get(requestId);
      if (memExisting && memExisting.payloadHash !== payloadHash) {
        return Promise.reject(conflictError(requestId));
      }

      const startIdentityPrefix = readCityIdentityPrefix();
      const startActiveScope = options?.activeScopeOf ? options.activeScopeOf() : undefined;

      const executionPromise = (async (): Promise<OutboxSubmitOutcome<TResult, TMeta>> => {
        await ensureScopeHydrated(input.scope);
        const now = readNow();
        await pruneScope(input.scope, now);

        const map = scopeMapOf(input.scope);
        const prior = map.get(requestId);
        if (prior) {
          if (prior.payloadHash !== payloadHash) {
            throw conflictError(requestId);
          }
          if (prior.delivery === "accepted") {
            return Object.freeze({
              requestId,
              entry: prior,
              receipt: prior.receipt,
              value: undefined,
              recovered: true,
            });
          }
        }

        const createdAt = prior?.createdAt ?? now;
        const draftEntry: OutboxEntry<TMeta> = freezeEntry({
          requestId,
          scope: input.scope,
          operation: input.operation,
          ...(input.dedupeSlot !== undefined && input.dedupeSlot.trim() !== "" ? { dedupeSlot: input.dedupeSlot.trim() } : {}),
          idempotent: input.idempotent,
          payloadHash,
          meta: input.meta,
          delivery: prior?.delivery === "unknown" ? "unknown" : "sending",
          execution: prior?.execution ?? "idle",
          ...(prior?.receipt !== undefined ? { receipt: prior.receipt } : {}),
          createdAt,
          updatedAt: now,
        });

        const probeRecord = serializeEntryRecord(draftEntry, true);
        if (encodedByteLength(probeRecord) > maxEntryBytes) {
          throw entryTooLargeError(maxEntryBytes);
        }

        if (input.preflight) {
          try {
            await input.preflight();
          } catch (preflightErr) {
            const classified = classifyServiceFailure(preflightErr, { dispatched: false });
            if (prior?.delivery !== "unknown" && prior?.delivery !== "accepted") {
              await persistEntry(
                {
                  ...draftEntry,
                  delivery: "unsent",
                  errorCode: classified.kind,
                  errorMessage: classified.message,
                  updatedAt: readNow(),
                },
                false,
              );
            }
            throw preflightErr;
          }
        }

        const switchedBeforeSend = didScopeSwitch(input.scope, startIdentityPrefix, startActiveScope);
        if (switchedBeforeSend !== undefined) {
          throw new ServiceScopeChangedError(input.scope, switchedBeforeSend, false);
        }

        const persistedSending = await persistEntry(draftEntry, true);

        try {
          const result = await input.send(requestId, persistedSending);
          const switchedAfterSend = didScopeSwitch(input.scope, startIdentityPrefix, startActiveScope);
          if (switchedAfterSend !== undefined) {
            const currentEntry = map.get(requestId);
            if (currentEntry?.delivery !== "accepted") {
              await persistEntry(
                {
                  ...persistedSending,
                  delivery: "unknown",
                  updatedAt: readNow(),
                },
                true,
              );
            }
            throw new ServiceScopeChangedError(input.scope, switchedAfterSend, true);
          }

          const currentAfterAwait = map.get(requestId);
          const receipt = isValueMap(result) ? result : (currentAfterAwait?.receipt ?? persistedSending.receipt);
          const resolvedExecution =
            currentAfterAwait?.delivery === "accepted" && currentAfterAwait.execution !== "idle"
              ? currentAfterAwait.execution
              : (input.initialExecution ?? "idle");

          const acceptedEntry = await persistEntry(
            {
              ...persistedSending,
              delivery: "accepted",
              execution: resolvedExecution,
              ...(receipt !== undefined ? { receipt } : {}),
              errorCode: undefined,
              errorMessage: undefined,
              updatedAt: readNow(),
            },
            true,
          );

          return Object.freeze({
            requestId,
            entry: acceptedEntry,
            receipt: acceptedEntry.receipt,
            value: result,
            recovered: false,
          });
        } catch (sendErr) {
          const latestInMap = map.get(requestId);
          if (latestInMap?.delivery === "accepted") {
            return Object.freeze({
              requestId,
              entry: latestInMap,
              receipt: latestInMap.receipt,
              value: undefined,
              recovered: true,
            });
          }

          const switchedOnErr = didScopeSwitch(input.scope, startIdentityPrefix, startActiveScope);
          if (isServiceScopeChangedError(sendErr) || switchedOnErr !== undefined) {
            await persistEntry(
              {
                ...persistedSending,
                delivery: "unknown",
                errorCode: "cancelled",
                errorMessage: "Active identity or city changed before the request completed.",
                updatedAt: readNow(),
              },
              true,
            );
            if (isServiceScopeChangedError(sendErr)) {
              throw sendErr;
            }
            throw new ServiceScopeChangedError(input.scope, switchedOnErr ?? "", true);
          }

          const classified = classifyServiceFailure(sendErr, { dispatched: true });
          const wasPreviouslyUnknown = prior?.delivery === "unknown";

          if (classified.definiteRejection && !wasPreviouslyUnknown) {
            await persistEntry(
              {
                ...persistedSending,
                delivery: "rejected",
                errorCode: classified.kind,
                errorMessage: classified.message,
                updatedAt: readNow(),
              },
              true,
            );
            throw sendErr;
          }

          const unknownEntry = await persistEntry(
            {
              ...persistedSending,
              delivery: "unknown",
              errorCode: classified.kind,
              errorMessage: classified.message,
              updatedAt: readNow(),
            },
            true,
          );

          if (input.lookupReceipt) {
            try {
              const probe = await input.lookupReceipt(unknownEntry);
              const switchedDuringLookup = didScopeSwitch(input.scope, startIdentityPrefix, startActiveScope);
              if (switchedDuringLookup !== undefined) {
                throw new ServiceScopeChangedError(input.scope, switchedDuringLookup, true);
              }
              if (probe.found) {
                const receipt = probe.receipt ?? (isValueMap(probe.value) ? probe.value : unknownEntry.receipt);
                const recoveredEntry = await persistEntry(
                  {
                    ...unknownEntry,
                    delivery: "accepted",
                    execution: probe.execution ?? input.initialExecution ?? "idle",
                    ...(receipt !== undefined ? { receipt } : {}),
                    errorCode: undefined,
                    errorMessage: undefined,
                    updatedAt: readNow(),
                  },
                  true,
                );
                return Object.freeze({
                  requestId,
                  entry: recoveredEntry,
                  receipt: recoveredEntry.receipt,
                  value: probe.value,
                  recovered: true,
                });
              }
            } catch (lookupErr) {
              if (isServiceScopeChangedError(lookupErr)) {
                throw lookupErr;
              }
            }
          }

          throw sendErr;
        }
      })();

      const sharedPromise: Promise<OutboxSubmitOutcome<unknown, ValueMap>> = executionPromise.then((res) => ({
        requestId: res.requestId,
        entry: res.entry,
        receipt: res.receipt,
        value: res.value,
        recovered: res.recovered,
      }));

      inFlightByRequest.set(requestKey, {
        payloadHash,
        promise: sharedPromise,
      });
      if (slotKey !== undefined) {
        inFlightBySlot.set(slotKey, sharedPromise);
      }

      const cleanup = (): void => {
        const cur = inFlightByRequest.get(requestKey);
        if (cur?.promise === sharedPromise) {
          inFlightByRequest.delete(requestKey);
        }
        if (slotKey !== undefined && inFlightBySlot.get(slotKey) === sharedPromise) {
          inFlightBySlot.delete(slotKey);
        }
      };
      void sharedPromise.then(cleanup, cleanup);

      return executionPromise;
    },

    async reconcile<TResult = ValueMap>(
      scope: string,
      handlers: OutboxReconcileHandlers<TResult, TMeta>,
    ): Promise<readonly OutboxReconcileOutcome<TResult, TMeta>[]> {
      assertValidScope(scope);
      await ensureScopeHydrated(scope);
      await pruneScope(scope, readNow());
      const unknownEntries = sortedScopeEntries(scope).filter((entry) => entry.delivery === "unknown");
      const outcomes: OutboxReconcileOutcome<TResult, TMeta>[] = [];
      for (const entry of unknownEntries) {
        const outcome = await reconcileSingle(scope, entry.requestId, handlers);
        outcomes.push(outcome);
      }
      return Object.freeze(outcomes);
    },

    retry<TResult = ValueMap>(
      scope: string,
      requestId: string,
      handlers: OutboxReconcileHandlers<TResult, TMeta>,
    ): Promise<OutboxReconcileOutcome<TResult, TMeta>> {
      return reconcileSingle(scope, requestId, handlers);
    },

    async observeEcho(
      scope: string,
      requestId: string,
      execution?: ExecutionPhase,
      receipt?: ValueMap,
    ): Promise<OutboxEntry<TMeta> | undefined> {
      assertValidScope(scope);
      await ensureScopeHydrated(scope);
      const map = scopeMapOf(scope);
      const existing = map.get(requestId);
      if (!existing) return undefined;
      if (existing.delivery !== "sending" && existing.delivery !== "unknown" && existing.delivery !== "accepted") {
        return existing;
      }
      return persistEntry(
        {
          ...existing,
          delivery: "accepted",
          execution: execution ?? existing.execution,
          ...(receipt !== undefined ? { receipt } : existing.receipt !== undefined ? { receipt: existing.receipt } : {}),
          errorCode: undefined,
          errorMessage: undefined,
          updatedAt: readNow(),
        },
        true,
      );
    },

    async updateExecution(
      scope: string,
      requestId: string,
      execution: ExecutionPhase,
      errorMessage?: string,
    ): Promise<OutboxEntry<TMeta> | undefined> {
      assertValidScope(scope);
      await ensureScopeHydrated(scope);
      const map = scopeMapOf(scope);
      const existing = map.get(requestId);
      if (!existing) return undefined;
      return persistEntry(
        {
          ...existing,
          execution,
          ...(errorMessage !== undefined ? { errorMessage } : {}),
          updatedAt: readNow(),
        },
        existing.delivery !== "unsent",
      );
    },

    async dismiss(scope: string, requestId: string): Promise<boolean> {
      assertValidScope(scope);
      await ensureScopeHydrated(scope);
      const map = byScope.get(scope);
      const existed = map?.delete(requestId) ?? false;
      if (existed) {
        publishAll();
      }
      await safeRemovePersisted(scope, requestId);
      return existed;
    },

    async prune(scope?: string): Promise<void> {
      const now = readNow();
      if (scope !== undefined) {
        assertValidScope(scope);
        await ensureScopeHydrated(scope);
        await pruneScope(scope, now);
        return;
      }
      for (const loadedScope of [...byScope.keys()]) {
        await pruneScope(loadedScope, now);
      }
    },
  });
}

/** Minimal device capabilities consumed by `createOutboxIdempotencyStore`. */
export interface OutboxIdempotencyContext {
  /** Optional encrypted device key-value store (`AppData`). */
  readonly data?: AppData | undefined;
  /** Optional injected clock for TTL eviction. */
  readonly clock?: ClockLike | undefined;
  /** Optional city view used to partition idempotency keys by `${cityDid}:${meDid}`. */
  readonly city?: ServiceClientCityLike | undefined;
}

/** Options for `createOutboxIdempotencyStore`. */
export interface OutboxIdempotencyStoreOptions {
  /** `ctx.data` store type key (defaults to `"app/idempotency"`). */
  readonly storeType?: string | undefined;
  /** Custom scope resolver; defaults to `${city.did}:${city.me ?? ""}`. */
  readonly scopeOf?: (() => string) | undefined;
  /** Maximum cached outcomes per scope (defaults to `128`). */
  readonly maxEntriesPerScope?: number | undefined;
  /** Maximum serialized byte size per record (defaults to `32_768`). */
  readonly maxEntryBytes?: number | undefined;
  /** Entry retention TTL in milliseconds (defaults to `15 * 60_000`). */
  readonly ttlMs?: number | undefined;
}

/** Scope-isolated `IdempotencyStore` backed by `ctx.data` with graceful memory fallback. */
export interface OutboxIdempotencyStore extends IdempotencyStore {
  /** True when at least one write fell back to memory because `ctx.data.write` failed. */
  hasUnsaved(): boolean;
}

interface StoredIdemRow {
  readonly scope: string;
  readonly app: string;
  readonly command: string;
  readonly key: string;
  readonly entry: IdempotencyEntry;
  readonly storageKey: string;
}

/** Creates a DID/city-isolated, durable `IdempotencyStore` compatible with `defineCommands({ idempotencyStore })`. */
export function createOutboxIdempotencyStore(
  ctx: OutboxIdempotencyContext,
  options?: OutboxIdempotencyStoreOptions,
): OutboxIdempotencyStore {
  const storeType = options?.storeType ?? DEFAULT_IDEMPOTENCY_STORE_TYPE;
  const maxEntriesPerScope = Math.max(1, options?.maxEntriesPerScope ?? 128);
  const maxEntryBytes = Math.max(256, options?.maxEntryBytes ?? MAX_OUTBOX_ENTRY_BYTES);
  const ttlMs = Math.max(1_000, options?.ttlMs ?? DEFAULT_OUTBOX_TTL_MS);

  const memory = new Map<string, Map<string, StoredIdemRow>>();
  const hydrated = new Map<string, Promise<void>>();
  let unsaved = false;

  const readNow = (): number => clockNow(ctx.clock);

  const resolveScope = (): string => {
    if (options?.scopeOf) return options.scopeOf();
    if (!ctx.city) return "local:anonymous";
    const snap = ctx.city.source ? ctx.city.source.getSnapshot() : ctx.city.now();
    return `${snap.did}:${snap.me ?? ""}`;
  };

  const compositeKey = (app: string, command: string, key: string): string => `${app}\0${command}\0${key}`;

  const diskKeyOf = (scope: string, app: string, command: string, key: string): string =>
    `${encodeURIComponent(scope)}:${encodeURIComponent(app)}:${encodeURIComponent(command)}:${encodeURIComponent(key)}`;

  const scopeMapOf = (scope: string): Map<string, StoredIdemRow> => {
    let map = memory.get(scope);
    if (!map) {
      map = new Map<string, StoredIdemRow>();
      memory.set(scope, map);
    }
    return map;
  };

  const pruneScope = async (scope: string, now: number): Promise<void> => {
    const map = memory.get(scope);
    if (!map || map.size === 0) return;
    const evicted: StoredIdemRow[] = [];
    for (const [k, row] of map) {
      if (now - row.entry.createdAt >= ttlMs) {
        map.delete(k);
        evicted.push(row);
      }
    }
    if (map.size > maxEntriesPerScope) {
      const ordered = [...map.entries()].sort((a, b) => a[1].entry.createdAt - b[1].entry.createdAt);
      const excess = map.size - maxEntriesPerScope;
      for (let i = 0; i < excess && i < ordered.length; i++) {
        const pair = ordered[i];
        if (pair) {
          map.delete(pair[0]);
          evicted.push(pair[1]);
        }
      }
    }
    if (ctx.data && evicted.length > 0) {
      await Promise.all(
        evicted.map(async (row) => {
          try {
            await ctx.data?.remove(storeType, row.storageKey);
          } catch {
            return;
          }
        }),
      );
    }
  };

  const ensureHydrated = (scope: string): Promise<void> => {
    const existing = hydrated.get(scope);
    if (existing) return existing;
    const task = (async (): Promise<void> => {
      if (ctx.data) {
        let rows: { key: string; value: ValueMap }[] = [];
        try {
          rows = await ctx.data.read(storeType);
        } catch {
          rows = [];
        }
        const map = scopeMapOf(scope);
        for (const row of rows) {
          const val = row.value;
          if (!isValueMap(val) || val.scope !== scope) continue;
          if (
            typeof val.app !== "string" ||
            typeof val.command !== "string" ||
            typeof val.key !== "string" ||
            typeof val.requestHash !== "string" ||
            typeof val.outcomeJson !== "string" ||
            (typeof val.createdAt !== "number" && typeof val.createdAt !== "bigint")
          ) {
            continue;
          }
          const ck = compositeKey(val.app, val.command, val.key);
          if (map.has(ck)) continue;
          try {
            const outcome = deserializeActionOutcome(val.outcomeJson);
            map.set(ck, {
              scope,
              app: val.app,
              command: val.command,
              key: val.key,
              storageKey: row.key,
              entry: Object.freeze({
                requestHash: val.requestHash,
                outcome,
                createdAt: Number(val.createdAt),
              }),
            });
          } catch {}
        }
      }
      await pruneScope(scope, readNow());
    })();
    hydrated.set(scope, task);
    return task;
  };

  return Object.freeze({
    hasUnsaved(): boolean {
      return unsaved;
    },

    async get(app: string, command: string, key: string): Promise<IdempotencyEntry | undefined> {
      const scope = resolveScope();
      await ensureHydrated(scope);
      const now = readNow();
      await pruneScope(scope, now);
      return memory.get(scope)?.get(compositeKey(app, command, key))?.entry;
    },

    async set(record: IdempotencyRecord): Promise<void> {
      const scope = resolveScope();
      await ensureHydrated(scope);
      const map = scopeMapOf(scope);
      const ck = compositeKey(record.app, record.command, record.key);
      if (map.has(ck)) return;

      const storageKey = diskKeyOf(scope, record.app, record.command, record.key);
      const entry: IdempotencyEntry = Object.freeze({
        requestHash: record.requestHash,
        outcome: record.outcome,
        createdAt: record.createdAt,
      });

      map.set(ck, {
        scope,
        app: record.app,
        command: record.command,
        key: record.key,
        storageKey,
        entry,
      });

      if (ctx.data) {
        try {
          const outcomeJson = serializeActionOutcome(record.outcome);
          const payload: ValueMap = {
            scope,
            app: record.app,
            command: record.command,
            key: record.key,
            requestHash: record.requestHash,
            outcomeJson,
            createdAt: Math.trunc(record.createdAt),
          };
          if (encodedByteLength(payload) <= maxEntryBytes) {
            await ctx.data.write(storeType, storageKey, payload);
          } else {
            unsaved = true;
          }
        } catch {
          unsaved = true;
        }
      }

      await pruneScope(scope, readNow());
    },
  });
}
