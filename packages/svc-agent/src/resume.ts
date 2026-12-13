import type { DatabaseSync } from "node:sqlite";
import { SvcFailure } from "@pol/svc-kit";
import type { AgentJobRow } from "./store.ts";

const MAX_FOLLOWUP_CHARS = 32_000;

export function typedContinuation(text: string): boolean {
  return (
    /^(?:(?:请|麻烦)?(?:继续|接着)(?:吧|写|做|处理|上次的任务)?|(?:please\s+)?(?:continue|resume|go on|pick up where you left off)(?: (?:the|this) (?:interrupted )?task)?)[。！!.\s]*$/i.test(
      text,
    ) || /^(?:请)?(?:继续|接着)(?:刚才|刚刚|上次|之前)(?:被)?(?:中断|暂停|没完成|未完成)?的/.test(text)
  );
}

export function resumeSequence(text: string): number | undefined {
  const match = /^\/resume\s+([0-9]+)$/.exec(text);
  return match ? Number(match[1]) : undefined;
}

export function resumeInstruction(db: DatabaseSync, job: AgentJobRow, seq: number): string {
  const terminal = db
    .prepare(`select seq, kind from agent_events
    where job_id = ? and kind not in ('handoff', 'checkpoint') order by seq desc limit 1`)
    .get(job.id);
  if (
    !Number.isSafeInteger(seq) ||
    seq !== terminal?.seq ||
    !((job.state === "stopped" && terminal.kind === "stopped") || (job.state === "failed" && terminal.kind === "error"))
  ) {
    throw new SvcFailure("bad", "This task has changed. Open it again.");
  }

  const previous = db
    .prepare(`select kind, json_extract(payload_json, '$.skipped') as skipped from agent_events
    where job_id = ? and seq < ? and kind not in ('handoff', 'checkpoint') order by seq desc limit 1`)
    .get(job.id, seq);
  if (
    !job.taskId ||
    job.pending ||
    job.question ||
    previous?.kind === "approval_req" ||
    previous?.kind === "question" ||
    (previous?.kind === "approval_res" && previous.skipped === 1) ||
    db
      .prepare(
        "select 1 from agent_events where job_id = ? and seq > ? and kind = 'checkpoint' and json_extract(payload_json, '$.restoredSeq') is not null",
      )
      .get(job.id, seq) ||
    db.prepare("select 1 from agent_writes where job_id = ? and (task_id = ? or state = 'pending') limit 1").get(job.id, job.taskId) ||
    db
      .prepare(`select 1 from agent_inputs where job_id = ? and task_id = ? and kind = 'approval'
      and tool != 'ask_owner' and state in ('interrupted', 'cancelled') limit 1`)
      .get(job.id, job.taskId)
  ) {
    throw new SvcFailure("bad", "This task can’t be resumed.");
  }

  const original = db
    .prepare(`select prompt from agent_inputs where job_id = ? and task_id = ?
    and kind in ('start','say','steer') order by seq limit 1`)
    .get(job.id, job.taskId);
  if (typeof original?.prompt !== "string") throw new SvcFailure("bad", "This task can’t be resumed.");
  const followups = db
    .prepare(`select prompt from agent_inputs where job_id = ? and task_id = ?
    and ((kind = 'steer' and state in ('consumed','interrupted')) or (kind = 'approval' and tool = 'ask_owner' and allowed = 1))
    order by seq desc limit 16`)
    .all(job.id, job.taskId)
    .reverse();
  const check = db
    .prepare("select after_seq from agent_checks where job_id = ? and task_id = ? order by version desc limit 1")
    .get(job.id, job.taskId);
  const progress = check
    ? db
        .prepare(`select kind,json_extract(payload_json,'$.id') as id from agent_events
    where job_id = ? and seq > ? and seq < ? and kind in ('plan','deliverable')`)
        .all(job.id, Number(check.after_seq), seq)
    : [];
  const ids = new Set(progress.filter((row) => row.kind === "deliverable").map((row) => row.id));
  const context = {
    request: original.prompt,
    followups: followups
      .map((row) => row.prompt)
      .filter((prompt) => prompt && prompt !== original.prompt)
      .join("\n")
      .slice(-MAX_FOLLOWUP_CHARS),
    plan: progress.some((row) => row.kind === "plan") ? job.plan : [],
    drafts: job.deliverables
      .filter((draft) => ids.has(draft.id))
      .slice(-12)
      .map(({ id, title }) => ({ id, title })),
  };
  return [
    "Resume the interrupted task from its last confirmed progress. Check the available files and existing work first.",
    "Do not repeat completed steps, publish, or infer approval. Ask before any unconfirmed external action.",
    "Use the saved request and progress below as context. Keep the original delivery requirements.",
    JSON.stringify(context),
  ].join("\n");
}
