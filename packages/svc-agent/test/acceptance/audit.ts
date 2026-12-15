import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";

interface AuditOptions {
  readonly city: string;
  readonly quota: string;
  readonly agent: string;
  readonly month: string;
  readonly now?: number;
  readonly invoice?: unknown;
}

const charges = `with charges as (
  select c.*,coalesce(a.change,0) as adjustment,
    case when c.state='settled' then c.cost+coalesce(a.change,0) else 0 end as net,
    case when c.state='held' then c.ceiling else 0 end as held,
    case when c.state='pending' then c.ceiling else 0 end as pending
  from ai_calls c left join (select id,sum(delta) as change from ai_changes group by id) a on a.id=c.id
)`;

function calendar(db: DatabaseSync, month: number, now: number) {
  const rollup = db
    .prepare(`${charges},
  amounts as (select payer,net,held,pending from charges where month=?),
  grouped as (select payer,sum(net) as spent,sum(held) as held,sum(pending) as pending from amounts group by payer
     union all select '',sum(net),sum(held),sum(pending) from amounts having count(*)>0),
  balances as (select * from ai_months where month=?)
  select count(*) as errors from grouped g full outer join balances b on b.payer=g.payer
  where g.spent is not b.spent or g.held is not b.held or g.pending is not b.pending`)
    .get(month, month);
  const row = db
    .prepare(`${charges}
    select count(*) attempts,coalesce(sum(net),0) net,coalesce(sum(held),0) held,coalesce(sum(pending),0) pending,
      coalesce(sum(case when failed=1 then net else 0 end),0) failedCost,
      coalesce(sum(case when state='settled' then cost else 0 end),0) gross,
      coalesce(sum(adjustment),0) adjustment,
      count(*) filter(where state='settled') settledCount,
      count(*) filter(where state='void') voidCount,
      count(*) filter(where state='held' and at<=?) staleHolds,
      count(*) filter(where adjustment!=delta) adjustmentMismatches,
      count(*) filter(where state='held') heldCount,
      count(*) filter(where state='pending') pendingCount,
      count(*) filter(where state='pending' and at<=?) overdue,
      min(at) filter(where state='pending') oldest,
      count(*) filter(where estimated=1 and state='settled') estimated,
      count(*) filter(where state='settled' and receipt is null) unmatched,
      count(*) filter(where reason='fallback') fallbacks,
      count(*) filter(where failed=1 and net>0) paidFailures,
      count(*) filter(where state='settled' and net>ceiling) overCeiling
    from charges where month=?`)
    .get(now - 900_000, now - 86_400_000, month);
  if (!row || !rollup) throw new Error("Could not read monthly totals.");
  const { oldest, ...totals } = row;
  return {
    ...totals,
    attempts: Number(row.attempts),
    accountMismatches: Number(rollup.errors),
    oldestMs: oldest === null ? null : Math.max(0, now - Number(oldest)),
  };
}

function compare(db: DatabaseSync, month: number, invoice: unknown) {
  if (invoice === undefined) return null;
  if (!Array.isArray(invoice)) throw new Error("Use a JSON array of provider receipts.");
  const amounts = new Map<string, number>();
  for (const item of invoice) {
    if (
      !item ||
      typeof item.provider !== "string" ||
      !item.provider ||
      typeof item.receipt !== "string" ||
      !item.receipt ||
      !Number.isSafeInteger(item.micros) ||
      item.micros < 0
    )
      throw new Error("Invalid provider receipt.");
    const key = JSON.stringify([item.provider, item.receipt]);
    if (amounts.has(key)) throw new Error("Duplicate provider receipt.");
    amounts.set(key, item.micros);
  }
  let matched = 0,
    missingOnInvoice = 0,
    mismatched = 0,
    matchedDelta = 0;
  for (const row of db
    .prepare(`${charges} select provider,receipt,net from charges where month=? and state='settled' and receipt is not null`)
    .iterate(month)) {
    const key = JSON.stringify([row.provider, row.receipt]);
    const amount = amounts.get(key);
    if (amount === undefined) {
      missingOnInvoice++;
      continue;
    }
    amounts.delete(key);
    matched++;
    const difference = amount - Number(row.net);
    matchedDelta += difference;
    if (difference !== 0) mismatched++;
  }
  return { matched, missingOnInvoice, missingInLedger: amounts.size, mismatched, matchedDelta };
}

function quantiles(values: number[]) {
  values.sort((a, b) => a - b);
  const at = (p: number) => values[Math.ceil(values.length * p) - 1] ?? null;
  return { n: values.length, p50: at(0.5), p95: at(0.95) };
}

function cohort(host: DatabaseSync, db: DatabaseSync, city: string, start: number, end: number) {
  const tasks = host
    .prepare(`
    with latest_checks as (
      select task_id, max(version) as max_version, count(*) as check_count
      from agent_checks
      group by task_id
    )
    select j.id as job_id, j.task_id, j.created_at as firstAt, j.state as job_state, j.updated_at,
      coalesce(lc.check_count, 1) + (
        select count(*) from agent_events e where e.job_id = j.id and e.kind = 'approval_res'
      ) as n,
      case
        when j.state in ('done', 'stopped', 'failed', 'waiting_approval') then j.state
        else null
      end as result,
      coalesce(
        (select max(e.at) from agent_events e where e.job_id = j.id and e.kind in ('done', 'stopped', 'error')),
        j.updated_at
      ) as finished_at,
      j.state as state,
      c.kind,
      coalesce(json_extract(c.result, '$.ok'), 0) as ok,
      coalesce(json_array_length(c.result, '$.references'), 0) as outputs,
      case when c.result is not null then
        (select min(e.at) from agent_events e
          where e.job_id = j.id and e.seq > c.after_seq and e.kind = 'deliverable'
          and json_extract(e.payload_json, '$.id') in (select value from json_each(c.result, '$.references')))
      end as firstDraft
    from agent_jobs j
    left join latest_checks lc on lc.task_id = j.task_id
    left join agent_checks c on c.task_id = j.task_id and c.version = lc.max_version
    where j.city = ? and j.task_id is not null and j.created_at >= ? and j.created_at < ?
  `)
    .all(city, start, end);
  const states: Record<string, number> = {};
  const finished: number[] = [],
    first: number[] = [];
  const ids: string[] = [],
    jobIds: string[] = [],
    draftIds: string[] = [];
  let verified = 0,
    drafts = 0,
    resumed = 0,
    resumedVerified = 0;
  for (const task of tasks) {
    ids.push(String(task.task_id));
    jobIds.push(String(task.job_id));
    const isDraftTask = task.kind === "draft" || (task.kind === "answer" && task.firstDraft !== null);
    if (isDraftTask) draftIds.push(String(task.task_id));
    const success = task.result === "done" && task.ok === 1;
    const state = success
      ? "verified"
      : task.state === "stopped" && task.ok === 0 && task.result !== "done"
        ? "stopped"
        : task.result === "done"
          ? "unverified"
          : String(task.result ?? task.state);
    states[state] = (states[state] ?? 0) + 1;
    if (Number(task.n) > 1) resumed++;
    if (!success) continue;
    verified++;
    if (Number(task.n) > 1) resumedVerified++;
    finished.push(Math.max(0, Number(task.finished_at) - Number(task.firstAt)));
    if (isDraftTask) {
      drafts += Number(task.outputs);
      if (task.firstDraft !== null) first.push(Math.max(0, Number(task.firstDraft) - Number(task.firstAt)));
    }
  }
  const costs = db.prepare(`${charges}
    select count(*) attempts,coalesce(sum(net),0) net,
     count(*) filter(where state in ('pending','held')) unresolved
    from charges where task in (select value from json_each(?))`);
  const cohortIds = JSON.stringify(ids);
  const waits = host
    .prepare(`
    select res.at - max(req.at) as delay
    from agent_events res
    join agent_events req on req.job_id = res.job_id and req.kind = 'approval_req' and req.seq < res.seq
    where res.kind = 'approval_res' and res.job_id in (select value from json_each(?))
    group by res.job_id, res.seq`)
    .all(JSON.stringify(jobIds));
  const totals = costs.get(cohortIds);
  const writing = costs.get(JSON.stringify(draftIds));
  if (!totals || !writing) throw new Error("Missing task cost aggregate.");
  return {
    accepted: ids.length,
    verified,
    states,
    resumed,
    resumedVerified,
    drafts,
    completionRate: ids.length ? verified / ids.length : null,
    attempts: Number(totals.attempts),
    net: Number(totals.net),
    unresolved: Number(totals.unresolved),
    costPerVerified: verified && totals.unresolved === 0 ? Number(totals.net) / verified : null,
    costPerDraft: drafts && writing.unresolved === 0 ? Number(writing.net) / drafts : null,
    firstDraftMs: quantiles(first),
    finishedMs: quantiles(finished),
    approvalWaitMs: quantiles(waits.map((r) => Number(r.delay))),
  };
}

export function audit(opts: AuditOptions) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(opts.month)) throw new Error("Use a UTC month in YYYY-MM format.");
  const date = new Date(opts.month + "-01T00:00:00.000Z");
  const month = date.getUTCFullYear() * 12 + date.getUTCMonth();
  const start = date.getTime();
  const end = date.setUTCMonth(date.getUTCMonth() + 1);
  const ledger = new DatabaseSync(opts.quota, { readOnly: true });
  try {
    const host = new DatabaseSync(opts.agent, { readOnly: true });
    try {
      for (const db of [ledger, host]) db.exec("pragma query_only=on; begin");
      const breakdown = ledger
        .prepare(`${charges}
        select service,purpose,count(*) attempts,sum(net) net,sum(held) held,sum(pending) pending,
        sum(input) input,sum(output) output,sum(hit) cacheRead,sum(creation) cacheWrite,sum(reasoning) reasoning,sum(units) units,
        sum(request_bytes) requestBytes,sum(result_bytes) toolBytes,sum(definition_bytes) definitionBytes,
        sum(message_bytes) messageBytes,sum(image_bytes) imageBytes
        from charges left join ai_inputs on call_id=charges.id where month=? group by service,purpose order by service,purpose`)
        .all(month);
      return {
        month: opts.month,
        calendar: calendar(ledger, month, opts.now ?? Date.now()),
        breakdown,
        cohort: cohort(host, ledger, opts.city, start, end),
        supplier: compare(ledger, month, opts.invoice),
      };
    } finally {
      host.close();
    }
  } finally {
    ledger.close();
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [month, city, root, invoice, extra] = process.argv.slice(2);
  if (!month || !city || !root || extra || !city.startsWith("did:"))
    throw new Error("Usage: audit.ts YYYY-MM <city-did> <snapshot-root> [receipts.json]");
  const quota = join(root, "quota", city.replace(/[^A-Za-z0-9._-]/g, "_") + ".sqlite");
  const agent = join(root, "host.sqlite");
  const report = audit({ month, city, quota, agent, ...(invoice ? { invoice: JSON.parse(readFileSync(invoice, "utf8")) } : {}) });
  console.log(JSON.stringify(report, null, 2));
}
