import { resultPrompt } from "rakazo-context/helper-prompt";
import { safeJobReason } from "./draft-evidence.ts";
import { assignment, delegationStopped, peerReport } from "./peer-work.ts";
import type { AgentJobRow, AgentStore } from "./store.ts";
import { taskProject } from "./turn-context.ts";

export type Delegation = { job: string; seq: number };
const prompt = "A delegated task has an update. Follow the owner's latest instructions in this conversation.";

export function currentDelegation(store: AgentStore, jobId: string): Delegation | undefined {
  const active = store.getActiveDelegation(jobId);
  return active ? { job: active.job, seq: active.seq } : undefined;
}

function origin(store: AgentStore, jobId: string) {
  const rec = store.getDelegationOrigin(jobId);
  if (!rec || !rec.manual || !rec.followUp) return undefined;
  return {
    parent: rec.parentJob,
    article: Boolean(rec.article),
    seq: rec.seq,
    firstRoutineSeq: rec.firstRoutineSeq,
    waiting: rec.waitingStatus,
  };
}

function signal(store: AgentStore, child: AgentJobRow, link: NonNullable<ReturnType<typeof origin>>) {
  if (child.state === "running") return;
  if (child.state === "queued") return link.waiting && child.retryAt ? link.seq : undefined;
  if (child.state === "waiting_approval") {
    const seq = child.inputSeq;
    return seq > link.seq ? seq : undefined;
  }
  const term = store.getLastTerminal(child.id);
  if (!term || term.state !== child.state || term.seq <= link.seq) return;
  if (child.state === "done" && term.verified !== true) return;
  return term.seq;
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
  const link = origin(store, child.id);
  if (!link) return undefined;
  const parent = store.getJobInCity(child.city, link.parent);
  if (parent && pair(store, child, parent, link.article)) {
    store.recordDelegationLink(parent.id, child.id, at);
    return parent.id;
  }
  return undefined;
}

function answeredDraftWait(store: AgentStore, parentId: string, child: string): boolean {
  return store.getLinkedChild(parentId, child)?.answeredDraftWait === true;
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
    const link = origin(store, id);
    if (!link) return;
    const child = store.getJobInCity(city, id);
    const seq = child && signal(store, child, link);
    const parent = store.getJobInCity(city, link.parent);
    if (!child || !seq || !parent || !pair(store, child, parent, link.article) || !eligible(parent.owner)) return;
    if (delegationStopped(store, parent.id, child)) return;
    if (link.article && child.state === "queued" && link.firstRoutineSeq === seq && answeredDraftWait(store, parent.id, id)) return;
    if (store.hasReportedDelegation(parent.id, id, seq)) return;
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
      return store.recordDelegationReturn(parent.id, ref, prompt, peers, at);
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
  const link = origin(store, ref.job);
  if (!child || !link || link.parent !== parent.id || !pair(store, child, parent, link.article)) return;
  const current = () => {
    const from = store.getJobInCity(parent.city, parent.id);
    const to = store.getJobInCity(parent.city, child.id);
    const next = origin(store, child.id);
    return !!(
      from &&
      to &&
      next &&
      next.parent === from.id &&
      next.seq === link.seq &&
      from.taskId === parent.taskId &&
      pair(store, to, from, next.article) &&
      signal(store, to, next) === ref.seq
    );
  };
  const state = { job: child.id, state: child.state, reason: safeJobReason(child) };
  if (signal(store, child, link) !== ref.seq) return { job: child.id, superseded: true };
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
  const text = await store.resolveJobText(child);
  if (!current()) return { job: child.id, unavailable: true };
  return {
    ...state,
    result: text?.slice(0, 32000),
    outputs: child.deliverables.slice(0, 12).map(({ id, kind, title, summary }) => ({ id, kind, title, summary })),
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
