import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";

interface AuditThreadRow {
  readonly taskId: string;
  readonly state: string;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly deliverables: readonly { readonly createdAt?: number }[];
  readonly turnInputs: readonly { readonly resumeSeq?: number; readonly restoredSeq?: number }[];
  readonly resolvedApprovals: readonly { readonly requestedAt?: number; readonly at?: number }[];
  readonly lastTerminalAt?: number;
}

function readThreadHistory(root: string, city: string, start: number, end: number): AuditThreadRow[] {
  const hostPath = join(root, "host.sqlite");
  if (!existsSync(hostPath)) return [];
  const db = new DatabaseSync(hostPath, { readOnly: true });
  try {
    db.exec("pragma query_only=on");
    const rows = db
      .prepare(
        "select task_id, state, created_at, updated_at, meta_json from agent_threads where city = ? and task_id is not null and created_at >= ? and created_at < ?",
      )
      .all(city, start, end) as {
      task_id: string;
      state: string;
      created_at: number;
      updated_at: number;
      meta_json: string;
    }[];
    return rows.map((row) => {
      let meta: Record<string, unknown> = {};
      try {
        const parsed = JSON.parse(row.meta_json);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) meta = parsed as Record<string, unknown>;
      } catch {
        meta = {};
      }
      const deliverables = Array.isArray(meta.deliverables) ? (meta.deliverables as { createdAt?: number }[]) : [];
      const turnInputs = Array.isArray(meta.turnInputs) ? (meta.turnInputs as { resumeSeq?: number; restoredSeq?: number }[]) : [];
      const resolvedApprovals = Array.isArray(meta.resolvedApprovals)
        ? (meta.resolvedApprovals as { requestedAt?: number; at?: number }[])
        : [];
      const lastTerminal = meta.lastTerminal as { at?: number } | undefined;
      return {
        taskId: row.task_id,
        state: row.state,
        createdAt: Number(row.created_at),
        updatedAt: Number(row.updated_at),
        deliverables,
        turnInputs,
        resolvedApprovals,
        ...(typeof lastTerminal?.at === "number" ? { lastTerminalAt: lastTerminal.at } : {}),
      };
    });
  } finally {
    db.close();
  }
}

interface AuditOptions {
  readonly city: string;
  readonly quota: string;
  readonly root: string;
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

function cohort(host: readonly AuditThreadRow[], db: DatabaseSync) {
  const states: Record<string, number> = {};
  const finished: number[] = [],
    first: number[] = [],
    waits: number[] = [];
  const ids: string[] = [],
    draftIds: string[] = [];
  let verified = 0,
    drafts = 0,
    resumed = 0,
    resumedVerified = 0;
  for (const row of host) {
    ids.push(row.taskId);
    let continued = row.turnInputs.some((input) => input?.resumeSeq != null || input?.restoredSeq != null);
    for (const approval of row.resolvedApprovals) {
      continued = true;
      if (typeof approval.requestedAt === "number" && typeof approval.at === "number") {
        waits.push(Math.max(0, approval.at - approval.requestedAt));
      }
    }
    const outputs = row.deliverables.length;
    let firstDraft: number | undefined;
    for (const item of row.deliverables) {
      if (typeof item.createdAt === "number") firstDraft = Math.min(firstDraft ?? item.createdAt, item.createdAt);
    }
    const state = row.state === "done" ? "verified" : row.state;
    states[state] = (states[state] ?? 0) + 1;
    if (continued) resumed++;
    if (outputs) draftIds.push(row.taskId);
    if (state !== "verified") continue;
    verified++;
    if (continued) resumedVerified++;
    finished.push(Math.max(0, (row.lastTerminalAt ?? row.updatedAt) - row.createdAt));
    drafts += outputs;
    if (firstDraft !== undefined) first.push(Math.max(0, firstDraft - row.createdAt));
  }
  const costs = db.prepare(`${charges}
    select count(*) attempts,coalesce(sum(net),0) net,
     count(*) filter(where state in ('pending','held')) unresolved
    from charges where task in (select value from json_each(?))`);
  const totals = costs.get(JSON.stringify(ids));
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
    approvalWaitMs: quantiles(waits),
  };
}

export async function audit(opts: AuditOptions) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(opts.month)) throw new Error("Use a UTC month in YYYY-MM format.");
  const date = new Date(opts.month + "-01T00:00:00.000Z");
  const month = date.getUTCFullYear() * 12 + date.getUTCMonth();
  const start = date.getTime();
  const end = date.setUTCMonth(date.getUTCMonth() + 1);
  const ledger = new DatabaseSync(opts.quota, { readOnly: true });
  try {
    const host = readThreadHistory(opts.root, opts.city, start, end);
    ledger.exec("pragma query_only=on; begin");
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
      cohort: cohort(host, ledger),
      supplier: compare(ledger, month, opts.invoice),
    };
  } finally {
    ledger.close();
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [month, city, root, invoice, extra] = process.argv.slice(2);
  if (!month || !city || !root || extra || !city.startsWith("did:"))
    throw new Error("Usage: audit.ts YYYY-MM <city-did> <snapshot-root> [receipts.json]");
  const quota = join(root, "quota", city.replace(/[^A-Za-z0-9._-]/g, "_") + ".sqlite");
  const report = await audit({ month, city, quota, root, ...(invoice ? { invoice: JSON.parse(readFileSync(invoice, "utf8")) } : {}) });
  console.log(JSON.stringify(report, null, 2));
}
