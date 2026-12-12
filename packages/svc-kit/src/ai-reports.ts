import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import { SvcFailure } from "./provider.ts";

const spend = `count(*) attempts,
        sum(coalesce(cost,0)+delta) spent,
        sum(case when state='held' then ceiling else 0 end) held,
        sum(case when state='pending' then ceiling else 0 end) pending`;

const fields = new Map([
  ["service", "service"],
  ["bot", "coalesce((select bot from ai_inputs where call_id=ai_calls.id),'')"],
  ["purpose", "purpose"],
  ["day", "strftime('%Y-%m-%d',at/1000,'unixepoch')"],
  ["task", "task"],
  ["step", "step"],
  ["group", "bundle"],
  ["rule", "case when rule like 'did:%' then 'personal' else rule end"],
]);

interface Breakdown {
  readonly key: string;
  readonly month: number;
  readonly group: string;
  readonly cursor?: string;
  readonly limit: number;
  readonly task?: string;
}

interface ReportAccounts {
  readonly aliases: ReadonlyMap<string, string>;
  canonical(did: string): string;
  ids(did: string): string[];
}

export class AiReports {
  private readonly db: DatabaseSync;
  private readonly accounts: ReportAccounts;

  constructor(db: DatabaseSync, accounts: ReportAccounts) {
    this.db = db;
    this.accounts = accounts;
  }

  private source(claimed: boolean) {
    const aliases = this.accounts.aliases;
    if (!claimed || !aliases.size) return { from: "ai_calls", payer: "payer", params: [] };
    return {
      from: "ai_calls left join (select key as alias,value as claimed from json_each(?)) claims on claims.alias=payer",
      payer: "coalesce(claims.claimed,payer)",
      params: [JSON.stringify(Object.fromEntries(aliases))],
    };
  }

  taskTotal(who: string, task: string) {
    const row = this.db
      .prepare(`select ${spend},
    count(*) filter(where state in ('pending','held')) unresolved
    from ai_calls where payer in (select value from json_each(?)) and task=? having count(*)>0`)
      .get(JSON.stringify(this.accounts.ids(who)), task);
    if (!row) return;
    return {
      attempts: Number(row.attempts),
      spent: Number(row.spent),
      held: Number(row.held),
      pending: Number(row.pending),
      unresolved: Number(row.unresolved),
    };
  }

  accountsIn(month: number) {
    const rows = this.db.prepare("select payer from ai_months where month=? and payer<>''").all(month);
    return rows.map((row) => this.accounts.canonical(String(row.payer)));
  }

  activeTasks(people: ReadonlySet<string>, month: number, limit: number, offset: number) {
    if (!people.size) return { count: 0, items: [] };
    const { from, payer, params } = this.source(true);
    const rows = this.db
      .prepare(
        `with affected as (select ${payer} account,task from ${from}
        where state='held' and month=? and task<>'' and ${payer} in (select value from json_each(?))
        group by account,task), page as (select * from affected order by account,task limit ? offset ?)
        select n,account,task from (select count(*) n from affected) left join page on true order by account,task`,
      )
      .all(...params, month, JSON.stringify([...people]), limit, offset);
    return {
      count: Number(rows[0]?.n ?? 0),
      items: rows.filter((row) => row.account !== null).map((row) => ({ payer: String(row.account), task: String(row.task) })),
    };
  }

  changes(key: string, limit = 5) {
    return this.db
      .prepare(
        `select r.seq,r.actor,r.amount,r.starts,r.at,a.reason,a.previous,a.prior from ai_rules r left join ai_rule_reviews a on a.seq=r.seq
        where r.name in (select value from json_each(?)) order by r.seq desc limit ?`,
      )
      .all(JSON.stringify(this.accounts.ids(key)), limit)
      .map((row) => ({
        revision: Number(row.seq),
        by: String(row.actor),
        at: Number(row.at),
        starts: Number(row.starts),
        ...(row.amount === null ? {} : { amount: Number(row.amount) }),
        ...(row.previous === null ? {} : { previous: Number(row.previous) }),
        ...(row.prior === null ? {} : { prior: Number(row.prior) }),
        ...(row.reason ? { reason: String(row.reason) } : {}),
      }));
  }

  groups(input: Breakdown) {
    const source = this.source(input.group === "payer");
    const field = input.group === "payer" ? source.payer : fields.get(input.group);
    if (!field) throw new SvcFailure("bad", "Choose a usage category.");
    const bundle = input.group === "group";
    const where = ["month=?"];
    const params: SQLInputValue[] = [...source.params, input.month];
    if (input.key.startsWith("did:")) {
      where.push("payer in (select value from json_each(?))");
      params.push(JSON.stringify(this.accounts.ids(input.key)));
    } else if (input.key !== "total") {
      where.push("rule=?");
      params.push(input.key);
    }
    if (input.task !== undefined) {
      where.push("task=?");
      params.push(input.task);
    }
    if (!bundle && input.cursor !== undefined) {
      where.push(`${field}>?`);
      params.push(input.cursor);
    }
    if (bundle) params.push(Number(input.cursor ?? 0));
    const ordered = bundle ? "having min(seq)>? order by min(seq)" : "order by category";
    const rows = this.db
      .prepare(
        `select ${field} category, min(seq) first, ${spend},
        sum(case when failed=1 then coalesce(cost,0)+delta else 0 end) failed
       from ${source.from} where ${where.join(" and ")} group by category ${ordered} limit ?`,
      )
      .all(...params, input.limit + 1);
    const groups = rows.slice(0, input.limit).map((row) => ({
      key: String(row.category),
      attempts: Number(row.attempts),
      spent: Number(row.spent),
      held: Number(row.held),
      pending: Number(row.pending),
      failed: Number(row.failed),
    }));
    return { groups, ...(rows.length > input.limit ? { nextCursor: String(rows[input.limit - 1]?.[bundle ? "first" : "category"]) } : {}) };
  }
}
