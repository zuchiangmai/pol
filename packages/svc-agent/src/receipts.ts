import type { DatabaseSync } from "node:sqlite";
import type { Storage } from "@pol/host";
import { bodyCid, type ValueMap } from "@pol/zu";
import type { CityRecordSigner } from "./city-pass.ts";
import type { AgentStore } from "./store.ts";
import {
  declaredGoal,
  draftKind,
  type Goal,
  inputDigest,
  type PublicationType,
  type Published,
  requestedGoal,
  type Verdict,
} from "./verification.ts";

const SCHEMA = `
create table if not exists agent_writes (
  operation_id text primary key,
  city text not null,
  job_id text not null,
  task_id text not null,
  version integer not null,
  call_id text not null unique,
  type text not null,
  target_key text not null,
  body_cid text not null,
  previous_cid text,
  state text not null,
  record_cid text
) strict;
create index if not exists agent_write_version on agent_writes(version);
create index if not exists agent_unknown_write on agent_writes(city, job_id) where state = 'pending';
create table if not exists agent_checks (
  task_id text not null,
  version integer primary key,
  job_id text not null,
  after_seq integer not null,
  kind text not null,
  count integer not null,
  expected text,
  illustrated integer not null,
  sourced integer not null,
  target text,
  result text
) strict;
create index if not exists agent_check_task on agent_checks(task_id, version);
`;

export interface TaskReceiptScope {
  readonly jobId: string;
  readonly taskId: string;
  readonly version?: number;
}

export interface PublicationAuthority {
  readonly kind: "foreground" | "routine" | "approved";
  readonly callId: string;
  readonly approver?: string;
}

export class PublicationApproval {
  readonly callId: string;

  constructor(callId: string) {
    this.callId = callId;
  }
}

interface PublicationInput {
  readonly authority: PublicationAuthority;
  readonly jobId: string;
  readonly city: string;
  readonly type: PublicationType;
  readonly built: { readonly key: string; readonly body: ValueMap };
  readonly requestedKey: string | undefined;
  readonly signer: CityRecordSigner;
  readonly storage: Storage;
  readonly coordinator: (actor: string) => boolean;
}

interface Declined {
  readonly published: false;
  readonly pending?: true;
  readonly denied?: true;
  readonly error: string;
}

const unknownResult: Declined = { published: false, pending: true, error: "Check the previous publication before continuing." };
const denied = (error: string): Declined => ({ published: false, denied: true, error });

function goalFields(goal: Goal) {
  return [
    goal.kind,
    "count" in goal ? goal.count : 1,
    goal.kind === "draft" ? (goal.expected ?? null) : goal.kind === "shortlist" && goal.missingOnly ? "missing_article" : null,
    Number(goal.kind === "draft" && goal.illustrated),
    Number(goal.kind === "draft" && goal.sourced),
    goal.kind === "publish" ? (goal.target ?? null) : null,
  ];
}

function matchingRecord(storage: Storage, city: string, type: string, key: string, expected: string): string | undefined {
  const held = storage.existing(city)?.current(type, key);
  return held?.header.to === city && held.header.body?.toString() === expected ? held.cid.toString() : undefined;
}

export class AgentReceipts {
  private readonly db: DatabaseSync;
  private readonly store: AgentStore;

  constructor(db: DatabaseSync, store: AgentStore) {
    this.db = db;
    this.store = store;
    db.exec(SCHEMA);
  }

  private latest(taskId: string) {
    const row = this.db.prepare("select * from agent_checks where task_id = ? order by version desc limit 1").get(taskId);
    let goal: Goal = { kind: "answer" };
    if (row?.kind === "draft") {
      goal = {
        kind: "draft",
        count: Number(row.count),
        expected: draftKind(row.expected),
        illustrated: row.illustrated === 1,
        sourced: row.sourced === 1,
      };
    } else if (row?.kind === "shortlist") {
      goal = { kind: "shortlist", count: Number(row.count), ...(row.expected === "missing_article" ? { missingOnly: true } : {}) };
    } else if (row?.kind === "publish") {
      goal = row.target === "arc/item" || row.target === "notice/post" ? { kind: "publish", target: row.target } : { kind: "publish" };
    }
    return { goal, after: Number(row?.after_seq ?? 0), version: Number(row?.version ?? 0) };
  }

  beginTurn(input: { readonly jobId: string; readonly taskId: string; readonly prompt?: string; readonly resume?: boolean }): number {
    return this.store.transaction(() => {
      const previous = this.latest(input.taskId);
      const nextVersion =
        Number((this.db.prepare("select coalesce(max(version), 0) as m from agent_checks").get() as { m?: unknown } | undefined)?.m ?? 0) +
        1;
      const goal = input.resume && previous.version > 0 ? previous.goal : requestedGoal(input.prompt, previous.goal);
      const afterSeq =
        input.resume && previous.version > 0
          ? previous.after
          : Number(
              (
                this.db.prepare("select coalesce(max(seq), 0) as m from agent_events where job_id = ?").get(input.jobId) as
                  | { m?: unknown }
                  | undefined
              )?.m ?? 0,
            );
      this.db
        .prepare(
          `insert into agent_checks (task_id, version, job_id, after_seq, kind, count, expected, illustrated, sourced, target)
           values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(input.taskId, nextVersion, input.jobId, afterSeq, ...goalFields(goal));
      this.db.prepare("update agent_jobs set task_id = ?, task_version = ? where id = ?").run(input.taskId, nextVersion, input.jobId);
      return nextVersion;
    });
  }

  declare(scope: TaskReceiptScope, input: Record<string, unknown>) {
    return this.store.transaction(() => {
      const { jobId, taskId } = scope;
      const jobRow = this.db.prepare("select task_id, task_version, state from agent_jobs where id = ?").get(jobId);
      if (!jobRow || jobRow.state !== "running" || String(jobRow.task_id ?? "") !== taskId) {
        throw new Error("A delivery goal requires an active task.");
      }
      if (scope.version !== undefined && Number(jobRow.task_version ?? 0) !== scope.version) {
        throw new Error("The task has changed. Review the latest instructions.");
      }
      const { version, goal: current } = this.latest(taskId);
      if (!version) throw new Error("This task is no longer accepting a delivery goal.");
      const goal = declaredGoal(input, current);
      const updated = this.db
        .prepare(
          `update agent_checks set kind = ?, count = ?, expected = ?, illustrated = ?, sourced = ?, target = ?
           where version = ? and task_id = ? and job_id = ? and result is null`,
        )
        .run(...goalFields(goal), version, taskId, jobId);
      if (!updated.changes) throw new Error("This task is no longer accepting a delivery goal.");
      return { version, goal };
    });
  }

  stageReview(input: Omit<PublicationInput, "signer">): PublicationApproval | Declined {
    return this.store.transaction(() => {
      const res = this.prepare({ ...input, authority: { kind: "foreground", callId: input.authority.callId } });
      if (res instanceof PublicationApproval) return res;
      if ("published" in res && !res.published) return res;
      return denied("This operation has already been reviewed.");
    });
  }

  private prepare(
    input: Omit<PublicationInput, "signer">,
  ): { id: string; key: string; body: string } | Declined | Published | PublicationApproval {
    const { jobId, city, type, authority, coordinator } = input;
    const state = this.db
      .prepare("select task_id, task_version, payer_did, owner_did from agent_jobs where id = ? and city = ? and state = 'running'")
      .get(jobId, city);
    if (!state || state.owner_did !== city || !coordinator(String(state.payer_did))) {
      return denied("The requester no longer has permission to publish.");
    }
    const taskId = String(state.task_id ?? "");
    const { goal, version } = this.latest(taskId);
    if (
      !version ||
      goal.kind === "draft" ||
      goal.kind === "shortlist" ||
      (goal.kind === "publish" && goal.target && goal.target !== type)
    ) {
      return denied("This task does not request publication at that destination.");
    }
    if (Number(state.task_version ?? 0) > version) {
      return denied("The task has changed. Review the new instructions before publishing.");
    }
    const body = bodyCid(input.built.body).toString();
    const id = inputDigest({ taskId, city, type, key: input.requestedKey?.trim() || undefined, body });
    const previous = this.db.prepare("select * from agent_writes where operation_id = ?").get(id);
    const key = previous ? String(previous.target_key) : input.built.key;
    if (previous?.state === "confirmed" && typeof previous.record_cid === "string") {
      return { published: true, type, key, cid: previous.record_cid };
    }
    if (this.db.prepare("select 1 from agent_writes where city = ? and job_id = ? and state = 'pending' limit 1").get(city, jobId)) {
      return unknownResult;
    }
    const prior = input.storage.existing(city)?.current(type, key)?.cid.toString() ?? null;
    if (authority.kind === "approved") {
      const approver =
        authority.approver ??
        (
          this.db
            .prepare(
              `select json_extract(payload_json, '$.approver') as approver from agent_events
               where job_id = ? and kind = 'approval_res' and json_extract(payload_json, '$.callId') = ?
               and json_extract(payload_json, '$.allow') = 1 order by seq desc limit 1`,
            )
            .get(jobId, authority.callId) as { approver?: unknown } | undefined
        )?.approver;
      if (
        previous?.state !== "review" ||
        previous.call_id !== authority.callId ||
        previous.version !== version ||
        previous.previous_cid !== prior ||
        typeof approver !== "string" ||
        !coordinator(approver)
      ) {
        return denied("The task or its approval has changed. Review it again.");
      }
      this.db.prepare("update agent_writes set state = 'pending' where operation_id = ? and state = 'review'").run(id);
    } else {
      if (previous) return denied("This operation has already been reviewed.");
      const approval = new PublicationApproval(authority.callId);
      this.db
        .prepare(
          `insert into agent_writes
           (operation_id, city, job_id, task_id, version, call_id, type, target_key, body_cid, previous_cid, state)
           values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          city,
          jobId,
          taskId,
          version,
          approval.callId,
          type,
          key,
          body,
          prior,
          authority.kind === "routine" ? "pending" : "review",
        );
      if (authority.kind === "foreground") return approval;
    }
    return { id, key, body };
  }

  async publish(input: PublicationInput): Promise<Published | Declined | PublicationApproval> {
    const action = this.store.transaction(() => this.prepare(input));
    if (!("id" in action)) return action;
    const { id, key, body } = action;
    const { signer, storage, city, type } = input;
    let cid: string | undefined;
    try {
      const written = await signer.putRecord(type, key, input.built.body);
      if (written.stat !== "ok" && written.stat !== "have") {
        this.store.transaction(() =>
          this.db.prepare("update agent_writes set state = 'rejected' where operation_id = ? and state = 'pending'").run(id),
        );
        return denied("The destination rejected the publication.");
      }
      cid = written.cid?.toString();
    } catch {
      cid = undefined;
    }
    if (!this.db.isOpen) return unknownResult;
    cid ??= matchingRecord(storage, city, type, key, body);
    if (!cid) return unknownResult;
    const confirmed = cid;
    this.store.transaction(() =>
      this.db
        .prepare("update agent_writes set state = 'confirmed', record_cid = ? where operation_id = ? and state = 'pending'")
        .run(confirmed, id),
    );
    return { published: true, type, key, cid };
  }

  reconcile(city: string, storage: Storage, now: number): void {
    const rows = this.db
      .prepare(
        `select w.* from agent_writes w join agent_jobs j on j.id = w.job_id
         where w.city = ? and w.state = 'pending' and j.state != 'running'`,
      )
      .all(city);
    for (const row of rows) {
      const type = String(row.type);
      const key = String(row.target_key);
      const cid = matchingRecord(storage, city, type, key, String(row.body_cid));
      if (!cid) continue;
      this.store.transaction(() => {
        const updated = this.db
          .prepare("update agent_writes set state = 'confirmed', record_cid = ? where operation_id = ? and state = 'pending'")
          .run(cid, String(row.operation_id));
        if (!updated.changes) return;
        const jobId = String(row.job_id);
        const tool = type === "notice/post" ? "publish_city_notice" : "publish_city_archive";
        this.store.appendEvent(jobId, "tool_result", { callId: row.call_id, tool, result: { published: true, type, key, cid } }, now);
        const current = this.db
          .prepare(
            `select 1 from agent_jobs j join agent_checks c on c.task_id = j.task_id
             where j.id = ? and j.state = 'stopped' and c.version = ? and j.task_version = c.version and c.kind in ('publish', 'answer')
             and (c.target is null or c.target = ?) and (c.result is null or json_extract(c.result,'$.pending') = 1)
             and exists (
               select 1 from agent_events e
               where e.job_id = j.id and e.kind = 'approval_res'
               and json_extract(e.payload_json, '$.callId') = ?
               and json_extract(e.payload_json, '$.allow') = 1
             )
             and not exists (select 1 from agent_writes where version = c.version and state = 'pending')`,
          )
          .get(jobId, Number(row.version), type, String(row.call_id));
        if (!current) return;
        const text = "Published.";
        this.db
          .prepare("update agent_checks set result = ? where version = ?")
          .run(JSON.stringify({ ok: true, references: [cid] }), Number(row.version));
        this.store.updateJob(jobId, { state: "done", text, stopReason: null, pending: null, question: null, updatedAt: now });
        this.store.appendEvent(jobId, "assistant", { text, calls: 0, verified: true }, now);
        this.store.appendEvent(jobId, "done", { verified: true }, now);
      });
    }
  }

  evidence({ jobId, taskId }: Pick<TaskReceiptScope, "taskId" | "jobId">) {
    const { goal, after, version } = this.latest(taskId);
    const published: Published[] = [];
    const events = this.store.eventsAfter(jobId, after);
    let pending = false;
    for (const row of this.db.prepare("select state, type, target_key, record_cid from agent_writes where version = ?").all(version)) {
      if (row.state === "pending") pending = true;
      if (row.state === "confirmed" && (row.type === "notice/post" || row.type === "arc/item") && typeof row.record_cid === "string") {
        published.push({ published: true, type: row.type, key: String(row.target_key), cid: row.record_cid });
      }
    }
    return { goal, events, published, pending };
  }

  record({ taskId }: Pick<TaskReceiptScope, "taskId">, result: Verdict): void {
    const { version } = this.latest(taskId);
    this.db.prepare("update agent_checks set result = ? where version = ? and task_id = ?").run(JSON.stringify(result), version, taskId);
  }
}
