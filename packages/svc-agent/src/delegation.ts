import { randomUUID } from "node:crypto";
import { asObject } from "@pol/svc-kit";
import { resultPrompt } from "rakazo-context/helper-prompt";
import { safeJobReason } from "./draft-evidence.ts";
import { assignment, delegationStopped, peerReport } from "./peer-work.ts";
import type { AgentEventRow, AgentJobRow, AgentStore } from "./store.ts";
import { taskProject } from "./turn-context.ts";

export type Delegation = { job: string; seq: number };
const prompt = "A delegated task has an update. Follow the owner's latest instructions in this conversation.";

export function delegationInput(event: AgentEventRow | undefined): Delegation | undefined {
  if (event?.kind !== "delegation") return;
  const data = asObject(JSON.parse(event.data));
  const ref = asObject(data?.delegation);
  if (typeof ref?.job === "string" && typeof ref.seq === "number") return { job: ref.job, seq: ref.seq };
}

export function currentDelegation(events: readonly AgentEventRow[]) {
  return delegationInput(
    events.findLast(
      (event) => event.kind === "routine" || (event.kind === "user" && !JSON.parse(event.data).resumeSeq) || !!delegationInput(event),
    ),
  );
}

function origin(events: readonly AgentEventRow[]) {
  const row = events.findLast((event) => event.kind === "routine");
  if (!row) return;
  const data = asObject(JSON.parse(row.data));
  if (data?.manual !== true || data.followUp !== true || typeof data.parentJob !== "string") return;
  const status = asObject(data.waitingFor)?.status;
  let seq = row.seq;
  if (typeof status === "string") {
    for (let i = events.indexOf(row) - 1; i >= 0; i--) {
      const previous = events[i]!;
      if (previous.kind !== "routine") continue;
      const earlier = JSON.parse(previous.data);
      if (earlier.parentJob !== data.parentJob || earlier.waitingFor?.status !== status) break;
      seq = previous.seq;
    }
  }
  return { parent: data.parentJob, article: !!data.article, seq, waiting: typeof status === "string" ? status : undefined };
}

function signal(child: AgentJobRow, events: readonly AgentEventRow[], link: NonNullable<ReturnType<typeof origin>>) {
  if (child.state === "running") return;
  if (child.state === "queued") return link.waiting && child.retryAt ? link.seq : undefined;
  const kind = child.state === "waiting_approval" ? "approval_req" : child.state === "failed" ? "error" : child.state;
  const event = events.findLast((row) => row.kind === kind);
  if (!event || event.seq <= link.seq || (kind === "done" && JSON.parse(event.data).verified !== true)) return;
  return event.seq;
}

function pair(store: AgentStore, child: AgentJobRow, parent: AgentJobRow, article: boolean) {
  return (
    child.id !== parent.id &&
    child.city === parent.city &&
    child.owner !== parent.city &&
    child.owner === parent.owner &&
    child.asker === child.owner &&
    parent.asker === parent.owner &&
    child.payer === child.owner &&
    parent.payer === parent.owner &&
    child.bot &&
    child.bot === parent.bot &&
    !child.cap &&
    !child.holder &&
    !parent.cap &&
    !parent.holder &&
    child.createdAt >= parent.createdAt &&
    taskProject(child.clientId).projectId === taskProject(parent.clientId).projectId &&
    !store.hasBackgroundOrigin(parent.id) &&
    (!article || store.recapsForChat(parent, child.id).length === 1)
  );
}

export function linkDelegation(store: AgentStore, child: AgentJobRow, at: number): string | undefined {
  const link = origin(store.eventsAfter(child.id, 0));
  if (!link) return undefined;
  const parent = store.getJobInCity(child.city, link.parent);
  if (parent && pair(store, child, parent, link.article)) {
    store.appendEvent(parent.id, "delegation", { child: child.id }, at);
    return parent.id;
  }
  return undefined;
}

function answeredDraftWait(history: readonly AgentEventRow[], child: string) {
  const linked = history.findIndex((event) => event.kind === "delegation" && JSON.parse(event.data).child === child);
  const call = history[linked - 1];
  if (call?.kind !== "tool_call") return false;
  const { tool, callId } = JSON.parse(call.data);
  if (tool !== "event_materials" || !callId) return false;
  let received = false;
  let answered = false;
  for (const event of history.slice(linked + 1)) {
    if (event.kind === "done") return answered && JSON.parse(event.data).verified === true;
    if (event.kind === "error" || event.kind === "stopped" || event.kind === "user" || delegationInput(event)) return false;
    if (event.kind === "tool_result") {
      const result = JSON.parse(event.data);
      if (result.tool === tool && result.callId === callId && !result.isError) received = true;
    }
    if (received && event.kind === "assistant" && JSON.parse(event.data).verified === true) answered = true;
  }
  return false;
}

export function followDelegations(
  store: AgentStore,
  city: string,
  eligible: (owner: string) => boolean,
  enqueue: (parent: AgentJobRow, seq: number, ref: Delegation, text: string) => void,
) {
  const deferred = new Map<string, Set<string>>();
  function inspect(id: string) {
    if (!store.hasBackgroundOrigin(id)) return;
    const events = store.eventsAfter(id, 0);
    const link = origin(events);
    if (!link) return;
    const child = store.getJobInCity(city, id);
    const seq = child && signal(child, events, link);
    const parent = store.getJobInCity(city, link.parent);
    if (!child || !seq || !parent || !pair(store, child, parent, link.article) || !eligible(parent.owner)) return;
    const history = store.eventsAfter(parent.id, 0);
    if (delegationStopped(history, child)) return;
    if (link.article && child.state === "queued" && events.find((e) => e.kind === "routine")?.seq === seq && answeredDraftWait(history, id))
      return;
    if (
      history.some((event) => {
        const seen = delegationInput(event);
        return seen?.job === id && seen.seq >= seq;
      })
    )
      return;
    if (parent.state === "stopped" && parent.stopReason === "stopped by user") return;
    if (
      parent.state === "running" ||
      parent.state === "queued" ||
      parent.state === "waiting_approval" ||
      parent.pending ||
      parent.question
    ) {
      const queue = deferred.get(parent.id) ?? new Set();
      queue.add(child.id);
      deferred.set(parent.id, queue);
      return;
    }
    const ref = { job: child.id, seq };
    const at = Math.max(parent.updatedAt, child.updatedAt);
    const input = store.transaction(() => {
      const work = assignment(store, child);
      const peers = work && (child.state === "done" || child.state === "failed") ? peerReport(store, child, work) : undefined;
      const event = store.appendEvent(parent.id, "delegation", { text: prompt, delegation: ref, ...(peers ? { peers } : {}) }, at);
      store.updateJob(parent.id, {
        state: "queued",
        taskId: `tsk_${randomUUID().replaceAll("-", "").slice(0, 16)}`,
        beginTurn: true,
        queuedRoutine: true,
        retryAt: 0,
        capacityAttempts: 0,
        text: null,
        stopReason: null,
        error: null,
        updatedAt: at,
      });
      return event;
    });
    enqueue(parent, input.seq, ref, prompt);
  }
  const stop = store.onJobState(city, (job) => {
    if (job.state === "running" || (job.state === "queued" && !job.retryAt)) return;
    const children = deferred.get(job.id);
    if (children && job.state !== "queued" && job.state !== "waiting_approval") {
      deferred.delete(job.id);
      for (const id of children) inspect(id);
    }
    inspect(job.id);
  });
  for (const id of store.jobIds(city)) inspect(id);
  return stop;
}

export async function delegatedUpdate(
  store: AgentStore,
  parent: AgentJobRow,
  ref: Delegation,
  readable: (job: AgentJobRow) => Promise<boolean>,
) {
  if (!store.hasBackgroundOrigin(ref.job)) return;
  const child = store.getJobInCity(parent.city, ref.job);
  const events = store.eventsAfter(ref.job, 0);
  const link = origin(events);
  if (!child || !link || link.parent !== parent.id || !pair(store, child, parent, link.article)) return;
  const current = () => {
    const from = store.getJobInCity(parent.city, parent.id);
    const to = store.getJobInCity(parent.city, child.id);
    const latest = store.eventsAfter(child.id, 0);
    const next = origin(latest);
    return !!(
      from &&
      to &&
      next &&
      next.parent === from.id &&
      next.seq === link.seq &&
      from.taskId === parent.taskId &&
      pair(store, to, from, next.article) &&
      signal(to, latest, next) === ref.seq
    );
  };
  const state = { job: child.id, state: child.state, reason: safeJobReason(child) };
  if (signal(child, events, link) !== ref.seq) return { job: child.id, superseded: true };
  if (child.state === "queued") return { ...state, waitingFor: link.waiting };
  if (link.article) {
    const draft = await store.readDraft(parent, child.id);
    const ok = !!draft && (await readable(child));
    if (!current()) return { job: child.id, unavailable: true };
    if (!ok) return child.state !== "done" ? { ...state, unavailable: true } : { job: child.id, unavailable: true };
    return { ...state, ...draft.status, draft: draft.text, reply: draft.reply };
  }
  const work = assignment(store, child);
  if (work && (child.state === "done" || child.state === "failed")) {
    const peers = peerReport(store, child, work);
    return peers && current() ? { ...state, peers } : { ...state, unavailable: true };
  }
  if (child.state !== "done") return state;
  const { job } = await store.transcript(child, ref.seq);
  if (!current()) return { job: child.id, unavailable: true };
  return {
    ...state,
    result: job.text?.slice(0, 32000),
    outputs: job.deliverables.slice(0, 12).map(({ id, kind, title, summary }) => ({ id, kind, title, summary })),
  };
}

export function formatDelegatedUpdate(report: NonNullable<Awaited<ReturnType<typeof delegatedUpdate>>>): string {
  const rawState = "state" in report && typeof report.state === "string" ? report.state : undefined;
  const failed = rawState === "failed" || rawState === "stopped";
  const status = failed ? "failed" : "completed";
  const rawReason = "reason" in report && typeof report.reason === "string" ? report.reason.trim() : "";
  const fallbackReason =
    rawState === "stopped"
      ? "The delegated task stopped before finishing."
      : "The AI service could not complete this request. Try again later.";
  const summary = failed ? rawReason || fallbackReason : undefined;
  const payload = summary ? `${summary}\n${JSON.stringify({ ...report, reason: summary })}` : JSON.stringify(report);
  return `\n\n${resultPrompt(report.job, status, payload)}`;
}
