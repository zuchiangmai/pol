import {
  type ActionOutcome,
  type AppServices,
  classifyServiceFailure,
  createReliableOutbox,
  type ExecutionPhase,
  formatOutboxScope,
  hashCommandInput,
  type OutboxEntry,
  type OutboxReceiptLookupResult,
  type ReliableOutbox,
  ServiceClientError,
  type SharedServiceClient,
} from "@pol/app-kit";
import { isValueMap, type ValueMap } from "@pol/zu";
import type { DemosCtx } from "./bus.ts";
import { callAgentView, type RemoteAgentViewPayload } from "./remote.ts";
import { LOCAL_RECEIPTS_STORE_TYPE } from "./storage.ts";
import { parseEventJson } from "./turns.ts";

export type DemosOutboxMeta = ValueMap;

export function reviewWrite(): ActionOutcome<never> {
  return {
    ok: false,
    error: {
      code: "outcome_unknown",
      retryable: false,
      messageKey: "Check the destination before trying again.",
    },
  };
}

export function writeConflict(): ActionOutcome<never> {
  return {
    ok: false,
    error: { code: "conflict", retryable: false, messageKey: "The content has changed. Review the updated request." },
  };
}

interface WriteContext {
  readonly key: string;
  readonly at: number;
  readonly recovering: boolean;
}

interface DeviceOutboxWrite<T> {
  readonly data: AppServices["data"];
  readonly outbox?: ReliableOutbox<DemosOutboxMeta> | undefined;
  readonly cityDid: string;
  readonly me: string;
  readonly now: number;
  readonly identity: Record<string, unknown>;
  readonly content: Record<string, unknown>;
  readonly run: (context: WriteContext) => Promise<ActionOutcome<T>>;
  readonly replay: (keys: readonly string[]) => ActionOutcome<T>;
  readonly keys: (value: T) => readonly string[];
}

const fallbackOutboxes = new WeakMap<AppServices["data"], { setNow: (next: number) => void; box: ReliableOutbox<DemosOutboxMeta> }>();

function resolveDeviceOutbox(
  data: AppServices["data"],
  now: number,
  provided?: ReliableOutbox<DemosOutboxMeta>,
): ReliableOutbox<DemosOutboxMeta> {
  if (provided) return provided;
  const cached = fallbackOutboxes.get(data);
  if (cached) {
    cached.setNow(now);
    return cached.box;
  }
  let currentNow = now;
  const box = createReliableOutbox<DemosOutboxMeta>(
    {
      data,
      clock: { now: () => currentNow },
    },
    { storeType: LOCAL_RECEIPTS_STORE_TYPE },
  );
  const holder = {
    setNow: (next: number) => {
      currentNow = next;
    },
    box,
  };
  fallbackOutboxes.set(data, holder);
  return box;
}

export async function submitDeviceWrite<T>(input: DeviceOutboxWrite<T>): Promise<ActionOutcome<T>> {
  const outbox = resolveDeviceOutbox(input.data, input.now, input.outbox);
  const scope = formatOutboxScope(input.cityDid || "local", input.me || "anonymous", "write");
  const key = `operation.${hashCommandInput(input.identity)}`;
  await outbox.loadScope(scope);
  const prior = outbox.getEntry(scope, key);
  let directOutcome: ActionOutcome<T> | undefined;
  try {
    const submitted = await outbox.submit<ValueMap>({
      scope,
      requestId: key,
      operation: "device.write",
      idempotent: false,
      payload: input.content,
      meta: { kind: "device-write" },
      ...(prior?.delivery === "unknown"
        ? {
            async lookupReceipt(entry: OutboxEntry<DemosOutboxMeta>): Promise<OutboxReceiptLookupResult<ValueMap>> {
              const result = await input.run({ key, at: entry.createdAt, recovering: true });
              directOutcome = result;
              if (result.ok) {
                const receipt: ValueMap = { keys: [...input.keys(result.data)] };
                return { found: true, receipt, value: receipt };
              }
              return { found: false };
            },
          }
        : {}),
      async send(_reqId, entry) {
        const recovering = prior?.delivery === "unknown";
        const result = await input.run({ key, at: entry.createdAt, recovering });
        directOutcome = result;
        if (result.ok) {
          return { keys: [...input.keys(result.data)] };
        }
        if (!recovering && result.error.code !== "outcome_unknown") {
          throw new ServiceClientError({
            kind: "invalid",
            word: "bad",
            status: 400,
            service: "device",
            call: "write",
            message: result.error.messageKey,
            dispatched: true,
          });
        }
        throw new ServiceClientError({
          kind: "transport_uncertain",
          word: "timeout",
          status: 504,
          service: "device",
          call: "write",
          message: result.error.messageKey,
          dispatched: true,
        });
      },
    });
    if (directOutcome) return directOutcome;
    const rawKeys = submitted.receipt?.keys;
    const savedKeys = Array.isArray(rawKeys) ? rawKeys.filter((v): v is string => typeof v === "string" && !!v) : [];
    return savedKeys.length ? input.replay(savedKeys) : reviewWrite();
  } catch (err) {
    if (err instanceof ServiceClientError && err.kind === "conflict") {
      return writeConflict();
    }
    if (directOutcome && !directOutcome.ok) {
      if (prior?.delivery !== "unknown" && directOutcome.error.code !== "outcome_unknown") {
        await outbox.dismiss(scope, key);
      }
      return directOutcome;
    }
    return reviewWrite();
  }
}

export function executionForJobState(state: string | undefined): ExecutionPhase {
  if (state === "queued" || state === "running" || state === "waiting_approval") return "running";
  if (state === "done" || state === "stopped") return "completed";
  if (state === "failed") return "failed";
  return "idle";
}

export function assertServicePreflight<K extends "svc.agent" | "svc.workflow">(
  ctx: Pick<DemosCtx, K>,
  client: SharedServiceClient<K>,
  callName: string,
): void {
  const status = client.status();
  const shortService = client.service;
  if (!ctx[client.serviceKey] || status.readiness === "offline") {
    throw new ServiceClientError({
      kind: "preflight_offline",
      word: "offline",
      status: 0,
      service: shortService,
      call: callName,
      message:
        !ctx[client.serviceKey] && shortService === "agent" ? "Cloud Agent service is not connected." : status.message || "You’re offline.",
      dispatched: false,
    });
  }
  if (status.readiness === "auth_expired") {
    throw new ServiceClientError({
      kind: "auth_expired",
      word: "auth",
      status: 401,
      service: shortService,
      call: callName,
      message: status.message,
      dispatched: false,
    });
  }
  if (status.readiness === "forbidden") {
    throw new ServiceClientError({
      kind: "forbidden",
      word: "deny",
      status: 403,
      service: shortService,
      call: callName,
      message: status.message,
      dispatched: false,
    });
  }
  if (status.readiness === "not_found") {
    throw new ServiceClientError({
      kind: "not_found_service",
      word: "none",
      status: 404,
      service: shortService,
      call: callName,
      message: status.message,
      dispatched: false,
    });
  }
}

export async function probeAgentReceipt(
  agent: NonNullable<DemosCtx["svc.agent"]>,
  requestId: string,
  options?: { readonly throwOnUnsupported?: boolean },
): Promise<
  | {
      readonly supported: true;
      readonly found: boolean;
      readonly job?: string;
      readonly state?: string;
      readonly seq?: number;
      readonly entryId?: number;
      readonly restoredSeq?: number;
      readonly item?: ValueMap;
    }
  | { readonly supported: false }
> {
  try {
    const res = await agent.call("receipt", { requestId });
    if (typeof res.found !== "boolean") {
      if (options?.throwOnUnsupported) {
        throw new ServiceClientError({
          kind: "not_found_service",
          word: "none",
          status: 404,
          service: "agent",
          call: "receipt",
          message: "Agent receipt lookup is unsupported.",
          dispatched: true,
        });
      }
      return { supported: false };
    }
    if (!res.found) return { supported: true, found: false };
    return {
      supported: true,
      found: true,
      ...(typeof res.job === "string" && res.job ? { job: res.job } : {}),
      ...(typeof res.state === "string" && res.state ? { state: res.state } : {}),
      ...(typeof res.seq === "number" || typeof res.seq === "bigint" ? { seq: Number(res.seq) } : {}),
      ...(typeof res.entryId === "number" || typeof res.entryId === "bigint" ? { entryId: Number(res.entryId) } : {}),
      ...(typeof res.restoredSeq === "number" || typeof res.restoredSeq === "bigint" ? { restoredSeq: Number(res.restoredSeq) } : {}),
      ...(isValueMap(res.item) ? { item: res.item } : {}),
    };
  } catch (err) {
    const classified = classifyServiceFailure(err, { dispatched: true });
    if (
      !options?.throwOnUnsupported &&
      (classified.kind === "not_found_object" || classified.kind === "not_found_service" || classified.kind === "invalid")
    ) {
      return { supported: false };
    }
    throw err;
  }
}

export async function lookupAgentJobMutationReceipt(params: {
  readonly agent: NonNullable<DemosCtx["svc.agent"]>;
  readonly entry: OutboxEntry<DemosOutboxMeta>;
  readonly onView?: ((jobId: string, view: RemoteAgentViewPayload, replaceEntries: boolean) => Promise<void>) | undefined;
}): Promise<OutboxReceiptLookupResult<ValueMap>> {
  const { agent, entry, onView } = params;
  const probe = await probeAgentReceipt(agent, entry.requestId);
  if (probe.supported) {
    if (!probe.found) return { found: false };
    const job = probe.job ?? (typeof entry.meta.job === "string" ? entry.meta.job : undefined);
    const state = probe.state ?? "done";
    if (job && onView) {
      const fetched = await callAgentView(agent, { job, limit: 50 }).catch(() => undefined);
      if (fetched && fetched.view.job === job) {
        await onView(job, fetched.view, true);
      }
    }
    const receiptValue: ValueMap = {
      ...(job ? { job } : {}),
      state,
      ...(probe.entryId !== undefined ? { entryId: probe.entryId } : {}),
      ...(probe.restoredSeq !== undefined ? { restoredSeq: probe.restoredSeq } : {}),
    };
    return {
      found: true,
      receipt: receiptValue,
      value: receiptValue,
      execution: executionForJobState(state),
    };
  }

  const jobId = typeof entry.meta.job === "string" && entry.meta.job ? entry.meta.job : undefined;
  if (!jobId) return { found: false };
  const afterSeq = typeof entry.meta.afterSeq === "number" ? Math.max(0, Math.trunc(entry.meta.afterSeq)) : 0;

  if (entry.operation === "agent.stop") {
    const { view } = await callAgentView(agent, { job: jobId, limit: 50 });
    if (view.meta.state === "stopped" || view.entries.some((ev) => ev.requestId === entry.requestId)) {
      if (onView) await onView(jobId, view, true);
      const val: ValueMap = { job: view.job, state: view.meta.state };
      return { found: true, receipt: val, value: val, execution: "completed" };
    }
    return { found: false };
  }

  const { view } = await callAgentView(agent, { job: jobId, ...(afterSeq > 0 ? { fromEntryId: afterSeq } : {}), limit: 100 });
  const expectedText = typeof entry.meta.text === "string" ? entry.meta.text : undefined;
  const expectedCallId = typeof entry.meta.callId === "string" ? entry.meta.callId : undefined;
  const expectedAllow = typeof entry.meta.allow === "boolean" ? entry.meta.allow : undefined;
  const expectedSeq = typeof entry.meta.seq === "number" ? entry.meta.seq : undefined;

  const queuedMatch = view.queued?.some((q) => q.requestId === entry.requestId) === true;
  const matched =
    queuedMatch ||
    view.entries.some((ev) => {
      if (ev.requestId === entry.requestId) return true;
      const seq = Number(ev.entryId);
      if (seq <= afterSeq) return false;
      if (entry.operation === "agent.say") {
        if (ev.kind !== "user") return false;
        const parsed = ev.data ? parseEventJson(ev.data) : undefined;
        const text = ev.text ?? (typeof parsed?.text === "string" ? parsed.text : undefined);
        if (expectedText !== undefined && text === expectedText) return true;
        if (expectedText?.startsWith("/resume ")) {
          const resumeSeq = Number(expectedText.slice(8).trim());
          if (Number.isFinite(resumeSeq) && parsed?.resumeSeq === resumeSeq) return true;
        }
        return false;
      }
      if (entry.operation === "agent.approve") {
        if (ev.kind !== "approval") return false;
        const parsed = ev.data ? parseEventJson(ev.data) : undefined;
        if (parsed?.phase === "req") return false;
        const cid = ev.callId ?? (typeof parsed?.callId === "string" ? parsed.callId : undefined);
        return cid === expectedCallId && (expectedAllow === undefined || parsed?.allow === expectedAllow);
      }
      if (entry.operation === "agent.restore") {
        if (ev.kind !== "checkpoint") return false;
        const parsed = ev.data ? parseEventJson(ev.data) : undefined;
        return expectedSeq !== undefined && parsed?.restoredSeq === expectedSeq;
      }
      return false;
    });

  if (!matched) return { found: false };
  if (onView) await onView(jobId, view, afterSeq === 0);
  const val: ValueMap = {
    job: view.job,
    state: view.meta.state,
    ...(expectedSeq !== undefined ? { restoredSeq: expectedSeq } : {}),
  };
  return {
    found: true,
    receipt: val,
    value: val,
    execution: executionForJobState(view.meta.state),
  };
}
