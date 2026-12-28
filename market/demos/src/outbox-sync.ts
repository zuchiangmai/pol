import {
  type ActionOutcome,
  type AppServices,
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
import { normalizeDemosMessageBlocks } from "@pol/contract/svc/demos";
import type { ValueMap } from "@pol/zu";
import type { DemosCtx } from "./bus.ts";
import { callThreadGet, mapThreadState, type RemoteThreadSnapshot } from "./remote.ts";
import { LOCAL_RECEIPTS_STORE_TYPE } from "./storage.ts";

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
  const mapped = state ? mapThreadState(state) : undefined;
  if (mapped === "queued" || mapped === "running" || mapped === "waiting_approval") return "running";
  if (mapped === "done" || mapped === "stopped") return "completed";
  if (mapped === "failed") return "failed";
  return "idle";
}

export function assertServicePreflight<K extends "svc.demos" | "svc.workflow">(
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
        !ctx[client.serviceKey] && (shortService === "demos" || shortService === "agent")
          ? "Cloud Agent service is not connected."
          : status.message || "You’re offline.",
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

export async function lookupThreadSendReceipt(params: {
  readonly agent: NonNullable<DemosCtx["svc.demos"]>;
  readonly entry: OutboxEntry<DemosOutboxMeta>;
  readonly owner: string;
  readonly onSnapshot?: ((jobId: string, snapshot: RemoteThreadSnapshot, replaceEntries: boolean) => Promise<void>) | undefined;
}): Promise<OutboxReceiptLookupResult<ValueMap>> {
  const { agent, entry, owner, onSnapshot } = params;
  const bot = typeof entry.meta.bot === "string" && entry.meta.bot ? entry.meta.bot : undefined;
  const listed = await agent.call("threads-list", { owner, ...(bot ? { bot } : {}), limit: 20 });
  if (!listed?.threads?.length) return { found: false };
  let fetchError: unknown;
  for (const thread of listed.threads.slice(0, 5)) {
    let fetched: Awaited<ReturnType<typeof callThreadGet>> | undefined;
    try {
      fetched = await callThreadGet(agent, { threadId: thread.threadId, limit: 25 });
    } catch (err) {
      if (fetchError === undefined) fetchError = err;
      continue;
    }
    const snap = fetched.snapshot;
    const matched = snap.queued.some((q) => q.requestId === entry.requestId) || snap.messages.some((m) => m.requestId === entry.requestId);
    if (!matched) continue;
    if (onSnapshot) await onSnapshot(snap.thread.threadId, snap, true);
    const mappedState = mapThreadState(snap.thread.state);
    const val: ValueMap = {
      job: snap.thread.threadId,
      threadId: snap.thread.threadId,
      owner: snap.thread.ownerDid,
      bot: snap.thread.botId,
      state: mappedState,
    };
    return {
      found: true,
      receipt: val,
      value: val,
      execution: executionForJobState(mappedState),
    };
  }
  if (fetchError !== undefined) throw fetchError;
  return { found: false };
}

export async function lookupAgentJobMutationReceipt(params: {
  readonly agent: NonNullable<DemosCtx["svc.demos"]>;
  readonly entry: OutboxEntry<DemosOutboxMeta>;
  readonly onSnapshot?: ((jobId: string, snapshot: RemoteThreadSnapshot, replaceEntries: boolean) => Promise<void>) | undefined;
}): Promise<OutboxReceiptLookupResult<ValueMap>> {
  const { agent, entry, onSnapshot } = params;
  const jobId = typeof entry.meta.job === "string" && entry.meta.job ? entry.meta.job : undefined;
  if (!jobId) return { found: false };
  const afterSeq = typeof entry.meta.afterSeq === "number" ? Math.max(0, Math.trunc(entry.meta.afterSeq)) : 0;

  if (entry.operation === "demos.stop") {
    const { snapshot } = await callThreadGet(agent, { threadId: jobId, limit: 50 });
    const mappedState = mapThreadState(snapshot.thread.state);
    if (mappedState === "stopped" || snapshot.messages.some((m) => m.requestId === entry.requestId)) {
      if (onSnapshot) await onSnapshot(jobId, snapshot, true);
      const val: ValueMap = { job: snapshot.thread.threadId, threadId: snapshot.thread.threadId, state: mappedState };
      return { found: true, receipt: val, value: val, execution: "completed" };
    }
    return { found: false };
  }

  const isApprovalDecision = entry.operation === "demos.answer" || entry.operation === "demos.device-submit";
  const { snapshot } = await callThreadGet(agent, {
    threadId: jobId,
    ...(!isApprovalDecision && afterSeq > 0 ? { afterSeq } : {}),
    limit: 100,
  });
  const mappedState = mapThreadState(snapshot.thread.state);
  const expectedText = typeof entry.meta.text === "string" ? entry.meta.text : undefined;
  const expectedCallId = typeof entry.meta.callId === "string" ? entry.meta.callId : undefined;
  const expectedAllow = typeof entry.meta.allow === "boolean" ? entry.meta.allow : undefined;

  const queuedMatch = snapshot.queued.some((q) => q.requestId === entry.requestId);
  const matched =
    queuedMatch ||
    snapshot.messages.some((m) => {
      if (m.requestId === entry.requestId) return true;
      const blocks = normalizeDemosMessageBlocks(m.blocksJson);
      if (isApprovalDecision) {
        return blocks.some((b) => {
          if (b.kind === "question" && b.questionId === expectedCallId) {
            return b.status !== "pending";
          }
          if (b.kind === "device_work" && b.workId === expectedCallId) {
            if (b.status === "pending") return false;
            if (expectedAllow === true) return b.status === "submitted";
            if (expectedAllow === false) return b.status === "declined";
            return true;
          }
          return false;
        });
      }
      const seq = Number(m.seq);
      if (seq <= afterSeq) return false;
      if (entry.operation === "demos.send") {
        if (m.role !== "user") return false;
        const text = blocks
          .filter((b): b is Extract<typeof b, { readonly kind: "text" }> => b.kind === "text")
          .map((b) => b.text)
          .join("\n");
        return expectedText !== undefined && text === expectedText;
      }
      return false;
    });

  if (!matched) return { found: false };
  if (onSnapshot) await onSnapshot(jobId, snapshot, isApprovalDecision || afterSeq === 0);
  const val: ValueMap = {
    job: snapshot.thread.threadId,
    threadId: snapshot.thread.threadId,
    state: mappedState,
  };
  return {
    found: true,
    receipt: val,
    value: val,
    execution: executionForJobState(mappedState),
  };
}
