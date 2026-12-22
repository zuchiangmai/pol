import {
  classifyServiceFailure,
  type ExecutionPhase,
  type OutboxEntry,
  type OutboxReceiptLookupResult,
  ServiceClientError,
  type SharedServiceClient,
} from "@pol/app-kit";
import { isValueMap, type ValueMap } from "@pol/zu";
import type { DemosCtx } from "./bus.ts";
import type { RemoteAgentGetPayload } from "./remote.ts";
import { parseEventJson } from "./turns.ts";

export type DemosOutboxMeta = ValueMap;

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

function eventHasRequestId(ev: RemoteAgentGetPayload["events"][number], requestId: string): boolean {
  return typeof ev.requestId === "string" && ev.requestId === requestId;
}

export async function lookupAgentJobMutationReceipt(params: {
  readonly agent: NonNullable<DemosCtx["svc.agent"]>;
  readonly entry: OutboxEntry<DemosOutboxMeta>;
  readonly onSnapshot?: ((jobId: string, remote: RemoteAgentGetPayload, appendEvents: boolean) => Promise<void>) | undefined;
}): Promise<OutboxReceiptLookupResult<ValueMap>> {
  const { agent, entry, onSnapshot } = params;
  const probe = await probeAgentReceipt(agent, entry.requestId);
  if (probe.supported) {
    if (!probe.found) return { found: false };
    const job = probe.job ?? (typeof entry.meta.job === "string" ? entry.meta.job : undefined);
    const state = probe.state ?? "done";
    if (job && onSnapshot) {
      const remote = await agent.call("get", { job, after: 0 }).catch(() => undefined);
      if (remote && remote.job === job) {
        await onSnapshot(job, remote, false);
      }
    }
    const receiptValue: ValueMap = {
      ...(job ? { job } : {}),
      state,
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
    const remote = await agent.call("get", { job: jobId, after: 0 });
    if (remote.state === "stopped" || remote.events.some((ev) => eventHasRequestId(ev, entry.requestId))) {
      if (onSnapshot) await onSnapshot(jobId, remote, false);
      const val: ValueMap = { job: remote.job, state: remote.state };
      return { found: true, receipt: val, value: val, execution: "completed" };
    }
    return { found: false };
  }

  const remote = await agent.call("get", { job: jobId, after: afterSeq });
  const expectedText = typeof entry.meta.text === "string" ? entry.meta.text : undefined;
  const expectedCallId = typeof entry.meta.callId === "string" ? entry.meta.callId : undefined;
  const expectedAllow = typeof entry.meta.allow === "boolean" ? entry.meta.allow : undefined;
  const expectedSeq = typeof entry.meta.seq === "number" ? entry.meta.seq : undefined;

  const matched = remote.events.some((ev) => {
    if (eventHasRequestId(ev, entry.requestId)) return true;
    const seq = Number(ev.seq);
    if (seq <= afterSeq) return false;
    if (entry.operation === "agent.say") {
      if (ev.kind !== "user" && ev.kind !== "steer") return false;
      const parsed = parseEventJson(ev.data);
      if (expectedText !== undefined && parsed?.text === expectedText) return true;
      if (expectedText?.startsWith("/resume ")) {
        const resumeSeq = Number(expectedText.slice(8).trim());
        if (Number.isFinite(resumeSeq) && parsed?.resumeSeq === resumeSeq) return true;
      }
      return false;
    }
    if (entry.operation === "agent.approve") {
      if (ev.kind !== "approval_res") return false;
      const parsed = parseEventJson(ev.data);
      return parsed?.callId === expectedCallId && (expectedAllow === undefined || parsed?.allow === expectedAllow);
    }
    if (entry.operation === "agent.restore") {
      if (ev.kind !== "checkpoint") return false;
      const parsed = parseEventJson(ev.data);
      return expectedSeq !== undefined && parsed?.restoredSeq === expectedSeq;
    }
    return false;
  });

  if (!matched) return { found: false };
  if (onSnapshot) await onSnapshot(jobId, remote, afterSeq > 0);
  const val: ValueMap = {
    job: remote.job,
    state: remote.state,
    ...(expectedSeq !== undefined ? { restoredSeq: expectedSeq } : {}),
  };
  return {
    found: true,
    receipt: val,
    value: val,
    execution: executionForJobState(remote.state),
  };
}
