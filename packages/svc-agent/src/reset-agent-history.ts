import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

function removeConversations(path: string, city: string, jobs: string) {
  if (!existsSync(path)) return;
  const db = new DatabaseSync(path);
  try {
    db.exec("pragma busy_timeout=5000; begin immediate");
    if (!db.prepare("select 1 from sqlite_master where type='table' and name='documents'").get()) return;
    db.exec("create temp table retired_conversations(id integer primary key)");
    db.prepare(`with jobs as (select json_extract(value,'$.id') as id, json_extract(value,'$.owner') as owner from json_each(?))
      insert or ignore into retired_conversations
      select d.owner_id from documents d join document_revisions r on r.document_id=d.id
      where d.kind='pol.meta' and d.scope_kind='conversation' and r.kind='base'
        and json_extract(r.content,'$.city')=?
        and ((json_extract(r.content,'$.jobId'),json_extract(r.content,'$.owner')) in (select id,owner from jobs)
          or (json_extract(r.content,'$.jobId') is null and json_extract(r.content,'$.owner') in (select owner from jobs)))`).run(
      jobs,
      city,
    );
    db.exec(`
      create temp table retired_documents as select id from documents
        where (scope_kind='conversation' and owner_id in retired_conversations)
          or (scope_kind='task' and owner_id in (select id from tasks where conversation_id in retired_conversations));
      delete from record_ids where id in (
        select id from retired_conversations union all select id from retired_documents
        union all select id from entries where conversation_id in retired_conversations
        union all select id from tasks where conversation_id in retired_conversations
        union all select id from submissions where conversation_id in retired_conversations
      );
      delete from document_revisions where document_id in retired_documents;
      delete from documents where id in retired_documents;
      delete from entries where conversation_id in retired_conversations;
      delete from submissions where conversation_id in retired_conversations;
      delete from tasks where conversation_id in retired_conversations;
      delete from conversations where id in retired_conversations;
      commit;
    `);
  } finally {
    db.close();
  }
}

export function removeAgentJobs(
  db: DatabaseSync,
  root: string | undefined,
  city: string,
  removeFiles: (job: string, owner: string) => void,
) {
  const hasColumn = (table: string, column: string) => db.prepare("select 1 from pragma_table_info(?) where name=?").get(table, column);
  if (hasColumn("agent_bot_sessions", "city")) db.prepare("delete from agent_bot_sessions where city=?").run(city);
  db.prepare("delete from agent_client_requests where city=?").run(city);
  const rows = db.prepare("select id, coalesce(owner_did,asker) as owner from agent_jobs where city=?").all(city);
  if (!rows.length) return;
  const jobs = JSON.stringify(rows.map((row) => row.id));
  if (root) {
    const agent = join(root, "agent");
    removeConversations(join(agent, "durable.sqlite"), city, JSON.stringify(rows));
    if (hasColumn("agent_runs", "workflow_key") && hasColumn("agent_runs", "job_id")) {
      const paths = db
        .prepare(`select workflow_key from agent_runs where job_id in (select value from json_each(?))
        except select workflow_key from agent_runs where job_id is null or job_id not in (select value from json_each(?))`)
        .all(jobs, jobs);
      for (const { workflow_key: key } of paths) {
        if (typeof key !== "string" || !/^[a-f0-9]{64}$/.test(key)) continue;
        for (const suffix of ["", "-wal", "-shm", "-journal"]) rmSync(join(agent, "workflows", `${key}.sqlite${suffix}`), { force: true });
      }
    }
  }
  for (const { id, owner } of rows) {
    if (typeof id === "string" && typeof owner === "string" && /^[\w-]+$/.test(id)) removeFiles(id, owner);
  }
  for (const table of [
    "agent_checkpoint_states",
    "agent_events",
    "agent_inputs",
    "agent_runs",
    "agent_checks",
    "agent_writes",
    "agent_pi_sessions",
    "agent_pi_checkpoints",
  ]) {
    if (hasColumn(table, "job_id")) db.prepare(`delete from ${table} where job_id in (select value from json_each(?))`).run(jobs);
  }
  db.prepare("delete from agent_jobs where city=?").run(city);
}
