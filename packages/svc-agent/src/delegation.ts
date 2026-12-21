import { randomUUID } from "node:crypto";
import { asObject } from "@pol/svc-kit";
import { safeJobReason } from "./draft-evidence.ts";
import { assignment, peerReport } from "./peer-work.ts";
import type { AgentEventRow, AgentJobRow, AgentStore } from "./store.ts";
import { privateTurn, taskProject } from "./turn-context.ts";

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
    privateTurn(parent.clientId) &&
    privateTurn(child.clientId) &&
    child.createdAt >= parent.createdAt &&
    taskProject(child.clientId).projectId === taskProject(parent.clientId).projectId &&
    !store.hasBackgroundOrigin(parent.id) &&
    (!article || store.recapsForChat(parent, child.id).length === 1)
  );
}

export function linkDelegation(store: AgentStore, child: AgentJobRow, at: number) {
  const link = origin(store.eventsAfter(child.id, 0));
  if (!link) return;
  const parent = store.getJobInCity(child.city, link.parent);
  if (parent && pair(store, child, parent, link.article)) store.appendEvent(parent.id, "delegation", { child: child.id }, at);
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
    if (
      history.some((event) => {
        const seen = delegationInput(event);
        if (seen?.job === id && seen.seq >= seq) return true;
        return event.kind === "stopped" && event.at >= child.createdAt && JSON.parse(event.data).reason === "stopped by user";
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
      const peers = work && child.state === "done" ? peerReport(store, child, work) : undefined;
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
    if (!draft || !(await readable(child)) || !current()) return { job: child.id, unavailable: true };
    return { ...state, ...draft.status, draft: draft.text };
  }
  if (child.state !== "done") return state;
  const work = assignment(store, child);
  if (work) {
    const peers = peerReport(store, child, work);
    return peers && current() ? { ...state, peers } : { job: child.id, unavailable: true };
  }
  const { job } = await store.transcript(child, ref.seq);
  if (!current()) return { job: child.id, unavailable: true };
  return {
    ...state,
    result: job.text?.slice(0, 32000),
    outputs: job.deliverables.slice(0, 12).map(({ id, kind, title, summary }) => ({ id, kind, title, summary })),
  };
}
