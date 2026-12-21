import { chmodSync, existsSync, mkdirSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import type { Storage } from "@earendil-works/pi-durable";
import { arr, compile, int, obj, oneOf, opt, str, type Validator } from "@earendil-works/pi-schema";
import { AI_SUB_CAPABILITIES, asObject, isAiCapabilityProfileId } from "@pol/svc-kit";
import { workKey } from "./city-work.ts";
import { isTextRef } from "./ledger.ts";
import { AGENT_ROLE_IDS } from "./roles.ts";
import { type AgentEventRow, type AgentJobRow, type CheckpointStateSnapshot, parsePending } from "./store.ts";

interface LegacyJob {
  job: AgentJobRow;
  events: AgentEventRow[];
  checkpoints: { seq: number; state: CheckpointStateSnapshot }[];
  restoreSeq: number;
  approvalSeq: number;
  approvalInput?: string;
  envelopes?: Record<string, string>;
  clients: { city: string; asker: string; clientId: string; digest: string; createdAt: number }[];
  pendingRestore?: { seq: number; sourceBot?: string };
}

const children = ["agent_events", "agent_checkpoint_states", "agent_client_requests", "agent_pending_bot_restores", "agent_turn_envelopes"];
const tables = [...children, "agent_jobs", "agent_city_work"];
const positive = int({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER });
const nonNegative = compile(int({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }));
const text = compile(str());
const strings = compile(arr(str()));
const state = compile(oneOf(["queued", "running", "waiting_approval", "done", "stopped", "failed"]));
const event = compile(
  obj({
    seq: positive,
    at: int(),
    data: str(),
    kind: oneOf([
      "user",
      "steer",
      "assistant",
      "tool_call",
      "approval_req",
      "approval_res",
      "tool_result",
      "plan",
      "checkpoint",
      "question",
      "deliverable",
      "routine",
      "done",
      "stopped",
      "error",
    ]),
  }),
);
const plan = compile(arr(obj({ title: str(), status: oneOf(["pending", "in_progress", "done", "skipped"]) })));
const delivery = compile(
  obj({
    id: str(),
    kind: oneOf(["post_article", "archive_batch", "bulletin_notice", "report", "plugin_actions"]),
    title: str(),
    summary: str(),
    body: str(),
    createdAt: int(),
    blobs: opt(arr(obj({ path: str(), cid: str(), mime: str(), size: int(), alt: opt(str()) }))),
  }),
);
const records = compile(arr(obj({ seq: positive, label: str(), createdAt: int(), bytes: int(), sha256: opt(str()) })));
const client = compile(obj({ city: str(), asker: str(), clientId: str(), digest: str(), createdAt: int() }));
const question = compile(obj({ callId: str(), prompt: str(), options: arr(str()) }));

function checked<T>(validator: Validator<T>, value: unknown): T {
  if (!validator.check(value)) throw new Error("Invalid legacy agent data.");
  return value;
}

function json(value: unknown): unknown {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value);
  } catch {
    throw new Error("Invalid legacy agent JSON.");
  }
}

function names(value: unknown) {
  return [
    ...new Set(
      checked(strings, json(value))
        .map((name) => name.trim().toLowerCase())
        .filter(Boolean),
    ),
  ];
}

function readJob(row: Record<string, unknown>, events: AgentEventRow[], snapshots: Record<string, unknown>[]) {
  const bySeq = new Map(events.map((e) => [e.seq, e]));
  function payload(seq: unknown, kind: AgentEventRow["kind"]) {
    const entry = bySeq.get(checked(nonNegative, seq));
    const data = entry?.kind === kind && asObject(json(entry.data));
    if (!data) throw new Error("Missing legacy agent event reference.");
    return data;
  }
  function controls(steps: unknown, drafts: unknown, ref: unknown) {
    if (ref != null && !isTextRef(ref)) throw new Error("Invalid legacy Pi entry reference.");
    if (drafts != null && !Array.isArray(drafts)) throw new Error("Invalid legacy deliveries.");
    return {
      plan: checked(plan, typeof steps === "number" ? payload(steps, "plan").steps : (asObject(steps)?.steps ?? steps ?? [])),
      deliverables: (drafts ?? []).map((item: unknown) =>
        checked(delivery, typeof item === "number" ? payload(item, "deliverable") : item),
      ),
      ...(ref ? { textRef: ref } : {}),
    };
  }
  const checkpoints = snapshots.map((record) => {
    const seq = checked(nonNegative, record.seq);
    const data = asObject(json(record.snapshot_v2_json ?? record.snapshot_json));
    if (!seq || !data || (data.workspaceSeq != null && (checked(nonNegative, data.workspaceSeq) === 0 || Number(data.workspaceSeq) >= seq)))
      throw new Error("Invalid legacy agent checkpoint.");
    return {
      seq,
      state: {
        ...controls(data.plan, data.deliverables, data.textRef),
        ...(data.conversationId != null ? { conversationId: checked(nonNegative, data.conversationId) } : {}),
        ...(data.entryId != null ? { entryId: checked(nonNegative, data.entryId) } : {}),
        ...(typeof data.text === "string" ? { text: data.text } : {}),
        workspaceArchive: data.workspaceArchive === true,
        ...(data.workspaceSeq === null || typeof data.workspaceSeq === "number" ? { workspaceSeq: data.workspaceSeq } : {}),
        ...(data.workspaceUnavailable === true ? { workspaceUnavailable: true } : {}),
      },
    };
  });
  const jobState = checked(state, row.state);
  const last = events.findLast((e) => e.kind === "approval_req" || e.kind === "done" || e.kind === "stopped" || e.kind === "error");
  const approvalSeq = checked(nonNegative, row.approval_seq ?? (last?.kind === "approval_req" ? last.seq : 0));
  const request = approvalSeq ? payload(approvalSeq, "approval_req") : undefined;
  if (request && !parsePending(JSON.stringify(request))) throw new Error("Invalid legacy agent request.");
  if (row.outcome_seq != null && jobState === "done") payload(row.outcome_seq, "done");
  const pendingJson = row.pending_json ?? (jobState === "waiting_approval" && request ? JSON.stringify(request) : null);
  const approval = pendingJson != null ? parsePending(checked(text, pendingJson)) : undefined;
  if ((pendingJson != null || jobState === "waiting_approval") && !approval) throw new Error("Invalid legacy agent approval.");
  const pending = approval && typeof row.approval_input === "string" ? { ...approval, input: row.approval_input } : approval;
  const askOwner = pending?.tool === "ask_owner" ? asObject(json(pending.input)) : undefined;
  const prompt =
    json(row.question_json) ??
    (askOwner && pending ? { callId: pending.callId, prompt: askOwner.prompt, options: askOwner.options ?? [] } : undefined);
  const outcome =
    row.outcome_seq != null && (jobState === "failed" || jobState === "stopped")
      ? payload(row.outcome_seq, jobState === "failed" ? "error" : "stopped")
      : undefined;
  const reason = outcome?.error ?? outcome?.reason ?? row.stop_reason;
  const error = jobState === "failed" ? (outcome?.error ?? row.error) : row.error;
  const asker = checked(text, row.asker);
  const uses = row.uses_json != null ? names(row.uses_json) : undefined;
  const job: AgentJobRow = {
    id: checked(text, row.id),
    city: checked(text, row.city),
    asker,
    owner: typeof row.owner_did === "string" && row.owner_did.trim() ? row.owner_did : asker,
    payer: typeof row.payer_did === "string" && row.payer_did.trim() ? row.payer_did : asker,
    ...(row.task_id ? { taskId: checked(text, row.task_id) } : {}),
    ...(row.conversation_id != null ? { conversationId: checked(nonNegative, row.conversation_id) } : {}),
    ...(row.pending_task_id != null ? { pendingTaskId: checked(nonNegative, row.pending_task_id) } : {}),
    ...(row.ui_lang ? { uiLang: checked(text, row.ui_lang) } : {}),
    ...(row.holder_did ? { holder: checked(text, row.holder_did) } : {}),
    ...(row.cap_cid ? { cap: checked(text, row.cap_cid) } : {}),
    role: AGENT_ROLE_IDS.find((role) => role === row.role_id) ?? "general",
    ...(isAiCapabilityProfileId(row.profile_id) ? { profile: row.profile_id } : {}),
    ...(uses ? { uses: uses.flatMap((name) => AI_SUB_CAPABILITIES.filter((cap) => cap === name)) } : {}),
    ...(row.bot_id ? { bot: checked(text, row.bot_id) } : {}),
    ...(row.soul_text ? { soul: checked(text, row.soul_text) } : {}),
    ...(row.plugins_json != null ? { plugins: names(row.plugins_json) } : {}),
    ...(row.plugin_schemas_json ? { pluginSchemas: checked(text, row.plugin_schemas_json) } : {}),
    ...(row.client_id != null ? { clientId: checked(text, row.client_id) } : {}),
    ...(row.client_digest != null ? { clientDigest: checked(text, row.client_digest) } : {}),
    ask: checked(text, row.ask === "" ? payload(row.ask_seq ?? 1, "user").text : row.ask),
    state: jobState,
    slot: checked(text, row.slot),
    think: row.think === 1,
    ...(row.max_steps != null ? { maxSteps: checked(nonNegative, row.max_steps) } : {}),
    ...(row.model != null ? { model: checked(text, row.model) } : {}),
    stepsUsed: checked(nonNegative, row.steps_used ?? 0),
    tokensUsed: checked(nonNegative, row.tokens_used ?? 0),
    turnStartSteps: checked(nonNegative, row.turn_start_steps ?? 0),
    turnStartTokens: checked(nonNegative, row.turn_start_tokens ?? 0),
    capacityAttempts: checked(nonNegative, row.capacity_attempts ?? 0),
    retryAt: checked(nonNegative, row.retry_at ?? 0),
    queuedRoutine: row.queued_routine === 1,
    submittedEventSeq: checked(nonNegative, row.submitted_event_seq ?? 0),
    ...(typeof row.text === "string" ? { text: row.text } : {}),
    ...(typeof reason === "string" && reason.trim() ? { stopReason: reason } : {}),
    ...(typeof error === "string" ? { error } : {}),
    ...(pending ? { pending } : {}),
    ...(prompt ? { question: checked(question, prompt) } : {}),
    ...controls(json(row.plan_json), json(row.deliverables_json), json(row.text_ref)),
    checkpoints: checked(records, json(row.checkpoints_json) ?? []).map((record) => ({ ...record, sha256: record.sha256 ?? "" })),
    createdAt: checked(nonNegative, row.created_at),
    updatedAt: checked(nonNegative, row.updated_at),
  };
  if (job.submittedEventSeq > events.length) throw new Error("Invalid submitted event sequence.");
  return {
    job,
    events,
    checkpoints,
    restoreSeq: checked(nonNegative, row.restore_seq ?? 0),
    approvalSeq,
    ...(typeof row.approval_input === "string" ? { approvalInput: row.approval_input } : {}),
  };
}

export function legacyReferences(db: DatabaseSync) {
  const columns = db.prepare("pragma table_info(agent_checkpoint_states)").all();
  return columns.length ? columns.some((row) => row.name === "snapshot_v2_json") : undefined;
}

export function* readLegacyJobs(db: DatabaseSync): Generator<LegacyJob> {
  const present = new Set(
    db
      .prepare("select lower(name) as name from main.sqlite_schema where type='table' and lower(name) glob 'agent_*'")
      .all()
      .map((r) => r.name),
  );
  for (const table of children) {
    if (!present.has(table)) continue;
    const orphan = present.has("agent_jobs") ? "where not exists (select 1 from main.agent_jobs j where j.id=e.job_id)" : "";
    if (db.prepare(`select 1 from main.${table} e ${orphan} limit 1`).get()) throw new Error(`Orphan records in ${table}.`);
  }
  if (present.has("agent_city_work")) {
    for (const row of db.prepare("select * from main.agent_city_work order by job").iterate()) {
      const city = checked(text, row.city);
      const at = checked(nonNegative, row.updated);
      const status = checked(state, row.state);
      if (status === "waiting_approval") throw new Error("Unexpected workflow approval.");
      const interrupted = status === "queued" || status === "running";
      const tokens = checked(nonNegative, row.tokens);
      const replyBot = row.bot == null ? undefined : checked(text, row.bot);
      yield {
        job: {
          id: checked(text, row.job),
          city,
          owner: city,
          payer: city,
          asker: city,
          role: "general",
          clientId: workKey(checked(text, row.request)),
          clientDigest: checked(text, row.digest),
          taskId: checked(text, row.task),
          dispatch: {
            kind: "evidence",
            agentId: checked(text, row.agent),
            room: !!(row.in_room || replyBot),
            ...(replyBot ? { replyBot } : {}),
          },
          ask: "",
          slot: replyBot ? "assistant" : "operations",
          think: false,
          maxSteps: 1,
          state: interrupted ? "stopped" : status,
          text: checked(text, row.text),
          ...(interrupted
            ? { stopReason: "Interrupted. Check billing before retrying." }
            : row.error == null
              ? {}
              : { error: checked(text, row.error) }),
          tokensUsed: tokens,
          stepsUsed: tokens ? 1 : 0,
          turnStartSteps: 0,
          turnStartTokens: 0,
          capacityAttempts: 0,
          retryAt: 0,
          queuedRoutine: false,
          submittedEventSeq: 0,
          createdAt: at,
          updatedAt: at,
          plan: [],
          deliverables: [],
          checkpoints: [],
        },
        events: [],
        clients: [],
        checkpoints: [],
        approvalSeq: 0,
        restoreSeq: 0,
      };
    }
  }
  if (!present.has("agent_jobs")) return;
  const entries =
    present.has("agent_events") && db.prepare("select seq,kind,payload_json as data,at from main.agent_events where job_id=? order by seq");
  const states = present.has("agent_checkpoint_states")
    ? db.prepare("select * from main.agent_checkpoint_states where job_id=? order by seq")
    : undefined;
  const requests = new Map<string, LegacyJob["clients"]>();
  if (present.has("agent_client_requests")) {
    const rows = db.prepare(
      "select job_id,city,asker,client_id as clientId,client_digest as digest,created_at as createdAt from main.agent_client_requests order by city,asker,client_id",
    );
    for (const { job_id, ...value } of rows.iterate()) {
      const id = checked(text, job_id);
      const clients = requests.get(id) ?? [];
      clients.push(checked(client, value));
      requests.set(id, clients);
    }
  }
  const suffixes = present.has("agent_turn_envelopes")
    ? db.prepare("select user_index,suffix from main.agent_turn_envelopes where job_id=? order by user_index")
    : undefined;
  const restores = present.has("agent_pending_bot_restores")
    ? db.prepare("select * from main.agent_pending_bot_restores where job_id=?")
    : undefined;
  for (const row of db.prepare("select * from main.agent_jobs order by id").iterate()) {
    const id = checked(text, row.id);
    if (!entries) throw new Error("Missing legacy agent events.");
    const events = entries.all(id).map((r, i) => {
      const value = checked(event, r);
      const data = asObject(json(value.data));
      if (
        value.seq !== i + 1 ||
        !data ||
        (data.durableConversation !== undefined && !isTextRef({ conversationId: data.durableConversation, entryId: data.entryId }))
      )
        throw new Error("Invalid legacy agent timeline.");
      return value;
    });
    if (events[0]?.kind !== "user") throw new Error("Missing initial agent request.");
    const clients = requests.get(id) ?? [];
    if (clients.some((c) => c.city !== row.city)) throw new Error("Mismatched legacy agent city.");
    const restore = restores?.get(id);
    const envelopes = suffixes?.all(id).map((r) => [checked(nonNegative, r.user_index), checked(text, r.suffix)] as const);
    yield {
      ...readJob(row, events, states?.all(id) ?? []),
      clients,
      ...(envelopes?.length ? { envelopes: Object.fromEntries(envelopes) } : {}),
      ...(restore
        ? {
            pendingRestore: {
              seq: checked(nonNegative, restore.seq),
              ...(restore.source_bot ? { sourceBot: checked(text, restore.source_bot) } : {}),
            },
          }
        : {}),
    };
  }
}

export function dropLegacyJobs(db: DatabaseSync): void {
  db.exec("savepoint retire_legacy_jobs");
  try {
    const names = JSON.stringify(tables);
    if (
      db
        .prepare(`select 1 from main.sqlite_schema s,pragma_foreign_key_list(s.name,'main') fk where s.type='table'
      and lower(s.name) not in (select value from json_each(?)) and lower(fk."table") in (select value from json_each(?)) limit 1`)
        .get(names, names)
    )
      throw new Error("Legacy agent data is referenced by another table.");
    for (const table of tables) db.exec(`drop table if exists main.${table}`);
    db.exec("release retire_legacy_jobs");
  } catch (error) {
    db.exec("rollback to retire_legacy_jobs; release retire_legacy_jobs");
    throw error;
  }
}

export async function backupLegacyJobs(path: string, host: DatabaseSync, storage: Storage) {
  if (path === ":memory:") return;
  const work = host.prepare("select 1 from main.sqlite_schema where type='table' and lower(name)='agent_city_work'").get();
  const legacy = host.prepare("select 1 from main.sqlite_schema where type='table' and lower(name)='agent_jobs'").get();
  if (
    !work &&
    !legacy &&
    !(await storage.scanDocuments({ scope: { kind: "session" }, kind: "pol.job", at: "current" }, 1, undefined, ctx)).items.length
  )
    return;
  const parent = join(dirname(path), "migrations");
  const directory = join(parent, work ? "workflow-jobs-v1" : "pi-native-v1");
  const check = (file: string) => {
    using snapshot = new DatabaseSync(file, { readOnly: true });
    if (
      !snapshot.prepare("pragma page_count").get()?.page_count ||
      snapshot.prepare("pragma integrity_check").get()?.integrity_check !== "ok"
    )
      throw new Error("Invalid agent migration backup.");
  };
  if (existsSync(directory)) {
    check(join(directory, "host.sqlite"));
    check(join(directory, "agent", "durable.sqlite"));
    return;
  }
  mkdirSync(parent, { recursive: true, mode: 0o700 });
  const temp = mkdtempSync(join(parent, ".pi-native-"));
  try {
    mkdirSync(join(temp, "agent"), { mode: 0o700 });
    using pi = new DatabaseSync(path, { readOnly: true });
    for (const [db, name] of [
      [host, "host.sqlite"],
      [pi, "agent/durable.sqlite"],
    ] as const) {
      const file = join(temp, name);
      await backup(db, file);
      chmodSync(file, 0o600);
      if (work && db === host) {
        using copy = new DatabaseSync(file);
        const room = copy
          .prepare("pragma table_info(agent_city_work)")
          .all()
          .some((column) => column.name === "in_room");
        copy.exec("pragma secure_delete=on");
        copy.exec(
          room
            ? "update agent_city_work set text='' where in_room=1 or bot is not null"
            : "update agent_city_work set text='' where bot is not null",
        );
      }
      check(file);
    }
    renameSync(temp, directory);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}
