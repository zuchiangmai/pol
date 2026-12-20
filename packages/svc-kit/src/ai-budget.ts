import type { DatabaseSync, SQLOutputValue } from "node:sqlite";
import { AI_BUDGET_KEYS, AI_BUDGET_MAX_MICROS } from "@pol/contract/svc/quota";
import { AiReports } from "./ai-reports.ts";
import { SvcFailure } from "./provider.ts";
import type { MeterSpec, QuotaGrant } from "./quota.ts";

export interface AiAccounts {
  readonly city: string;
  roles(person: string): Iterable<string>;
  aliases(): ReadonlyMap<string, string>;
}

export interface AiRuleChange {
  readonly by: string;
  readonly key: string;
  readonly revision: number;
  readonly amount?: number | undefined;
  readonly next?: boolean;
  readonly reason?: string;
  readonly month?: number;
}

interface RequestBytes {
  readonly requestBytes: number;
  readonly messageBytes: number;
  readonly resultBytes: number;
  readonly definitionBytes: number;
  readonly imageBytes: number;
}

export interface AiAttempt {
  readonly bot?: string;
  readonly bytes?: RequestBytes;
  readonly id: string;
  readonly payer: string;
  readonly service: string;
  readonly purpose: string;
  readonly task?: string;
  readonly step?: string;
  readonly group?: string;
  readonly reason?: string;
  readonly provider: string;
  readonly model?: string;
  readonly ceiling?: number | undefined;
  readonly taskLimitMicros?: number;
  readonly price?: string;
}

export interface AiReceipt {
  readonly cost: number;
  readonly source: "catalog" | "provider" | "configured" | "waived" | "reconciled";
  readonly receipt?: string;
  readonly input?: number;
  readonly output?: number;
  readonly read?: number;
  readonly write?: number;
  readonly reasoning?: number;
  readonly units?: number;
  readonly estimated?: boolean;
  readonly provisional?: boolean;
  readonly failed?: boolean;
}

type Row = Record<string, SQLOutputValue>;
const PUBLIC_USAGE = "public-service";

const money = (value: number) => {
  if (!Number.isSafeInteger(value) || value < 0 || value > AI_BUDGET_MAX_MICROS)
    throw new SvcFailure("bad", "Invalid amount in microdollars.");
  return value;
};
const monthOf = (now: number) => {
  const dt = new Date(now);
  return dt.getUTCFullYear() * 12 + dt.getUTCMonth();
};
function readTotals(row: Row | undefined) {
  const spent = Number(row?.spent ?? 0),
    held = Number(row?.held ?? 0),
    pending = Number(row?.pending ?? 0);
  return { spent, held, pending, used: spent + held + pending };
}
function budgetStatus(totals: ReturnType<typeof readTotals>, limit: number, amount: number) {
  if (limit === 0) return "paused";
  if (totals.spent >= limit) return "exhausted";
  if (Math.max(1, amount) > limit - totals.spent) return "insufficient";
  return totals.pending > 0 ? "pending" : "held";
}

function summary(row: Row) {
  return {
    id: String(row.id),
    at: Number(row.at),
    service: String(row.service),
    purpose: String(row.purpose),
    reason: String(row.reason),
    task: String(row.task),
    step: String(row.step),
    group: String(row.bundle),
    ...(row.bot ? { bot: String(row.bot) } : {}),
    ...(typeof row.request_bytes === "number"
      ? {
          requestBytes: row.request_bytes,
          messageBytes: Number(row.message_bytes),
          resultBytes: Number(row.result_bytes),
          definitionBytes: Number(row.definition_bytes),
          imageBytes: Number(row.image_bytes),
        }
      : {}),
    state: String(row.state),
    source: String(row.source),
    ...(row.cost !== null ? { cost: Number(row.cost) + Number(row.delta) } : {}),
    ...(typeof row.estimate === "number" ? { estimatedCost: row.estimate } : {}),
    ceiling: Number(row.ceiling),
    input: Number(row.input),
    output: Number(row.output),
    read: Number(row.hit),
    write: Number(row.creation),
    reasoning: Number(row.reasoning),
    units: Number(row.units),
    estimated: row.estimated === 1,
    failed: row.failed === 1,
  };
}

type UnitService = "image" | "transcription" | "search";
type UnitPrice = (provider: string) => number | undefined;

export class AiBudget {
  private readonly runningIds = new Set<string>();
  private readonly prices = new Map<UnitService, UnitPrice>();

  bindPrice(kind: UnitService, read: UnitPrice) {
    this.prices.set(kind, read);
    return () => {
      if (this.prices.get(kind) === read) this.prices.delete(kind);
    };
  }

  unitPrice(kind: UnitService, provider: string) {
    return this.prices.get(kind)?.(provider);
  }

  private readonly db: DatabaseSync;
  private readonly accounts: AiAccounts;
  private readonly now: () => number;
  private readonly credits: (now: number) => readonly QuotaGrant[];
  readonly city: string;

  constructor(opts: { db: DatabaseSync; accounts: AiAccounts; now: () => number; credits: (now: number) => readonly QuotaGrant[] }) {
    this.db = opts.db;
    this.accounts = opts.accounts;
    this.now = opts.now;
    this.city = opts.accounts.city;
    this.credits = opts.credits;
    this.db.exec(`
   pragma busy_timeout = 5000;
   create table if not exists ai_rules(
     seq integer primary key, name text not null, amount integer, actor text not null, at integer not null, starts integer not null
   ) strict;
   create index if not exists ai_by_name on ai_rules(name, starts desc, seq desc);
   create table if not exists ai_rule_reviews(
     seq integer primary key references ai_rules(seq), previous integer, prior integer references ai_rules(seq), reason text not null
   ) strict;
   create table if not exists ai_calls(
     seq integer primary key, id text not null unique, payer text not null, month integer not null, at integer not null,
     service text not null, purpose text not null, task text not null, step text not null, bundle text not null, reason text not null,
     provider text not null, model text not null, price text not null, rule text not null, revision integer not null,
     ceiling integer not null, state text not null check(state in ('held','settled','pending','void')),
     source text not null default '', cost integer, delta integer not null default 0, receipt text, closed integer,
     input integer not null default 0, output integer not null default 0, hit integer not null default 0, creation integer not null default 0,
     reasoning integer not null default 0, units integer not null default 0, estimated integer not null default 0, failed integer not null default 0,
     unique(provider,receipt)
   ) strict;
   create table if not exists ai_inputs(
     call_id text primary key references ai_calls(id),bot text not null,
     request_bytes integer,message_bytes integer,result_bytes integer,definition_bytes integer,image_bytes integer
   ) strict;
   create table if not exists ai_observed(id text primary key references ai_calls(id), receipt text, estimate integer) strict;
   create index if not exists ai_month_rule on ai_calls(month,rule);
   create index if not exists ai_task on ai_calls(payer,task,seq desc);
   create index if not exists ai_route_task on ai_calls(service,purpose,provider,task) where task<>'';
   create index if not exists ai_page on ai_calls(payer,month,seq desc);
   create index if not exists ai_unresolved on ai_calls(state,at) where state in ('held','pending');
   create table if not exists ai_changes(ref text primary key, id text not null references ai_calls(id), delta integer not null, actor text not null, at integer not null) strict;
   create table if not exists ai_months(month integer not null,payer text not null,spent integer not null,held integer not null,pending integer not null, primary key(month,payer)) strict;
  `);
  }

  private transaction<T>(apply: () => T): T {
    this.db.exec("begin immediate");
    try {
      const out = apply();
      this.db.exec("commit");
      return out;
    } catch (e) {
      this.db.exec("rollback");
      throw e;
    }
  }

  reports() {
    return new AiReports(this.db, {
      aliases: this.accounts.aliases(),
      canonical: (did) => this.canonical(did),
      ids: (did) => this.ids(did),
    });
  }

  canonical(did: string) {
    return this.accounts.aliases().get(did) ?? did;
  }
  private ids(person: string) {
    const who = this.canonical(person);
    return [who, ...Array.from(this.accounts.aliases(), ([alias, canonical]) => (canonical === who ? alias : "")).filter(Boolean)];
  }

  active() {
    return !!this.db.prepare("select 1 from ai_rules union all select 1 from ai_months limit 1").get();
  }

  revision() {
    return Number(this.db.prepare("select coalesce(max(seq),0) as rev from ai_rules").get()?.rev);
  }
  private record(keys: string[], at: number) {
    return this.db
      .prepare(
        "select name,amount,starts,seq from ai_rules where name in (select value from json_each(?)) and starts<=? order by starts desc, seq desc limit 1",
      )
      .get(JSON.stringify(keys), at);
  }

  private policy(keys: string[], at: number, change?: Pick<AiRuleChange, "key" | "amount">) {
    if (change && keys.includes(change.key)) {
      return change.amount === undefined ? undefined : { source: change.key, amount: change.amount };
    }
    const row = this.record(keys, at);
    return !row || row.amount === null ? undefined : { source: String(row.name), amount: Number(row.amount) };
  }

  setting(key: string, at = this.now()) {
    return this.policy(this.ids(key), at)?.amount;
  }

  rules(at = this.now()) {
    return this.db
      .prepare(
        "select name,amount,starts,seq from (select *,row_number() over (partition by name order by starts desc,seq desc) as rn from ai_rules where starts<=?) where rn=1 and amount is not null order by name",
      )
      .all(at)
      .map((r) => ({ key: String(r.name), amount: Number(r.amount), starts: Number(r.starts), revision: Number(r.seq) }));
  }

  configure(change: AiRuleChange) {
    return this.transaction(() => {
      if (this.revision() !== change.revision) throw new SvcFailure("busy", "The budget changed. Review the current amounts.");
      if (!change.key.startsWith("did:") && !AI_BUDGET_KEYS.some((key) => key === change.key))
        throw new SvcFailure("bad", "Choose an account or role.");
      const key = this.canonical(change.key);
      const now = this.now();
      if (change.month !== undefined && monthOf(now) !== change.month)
        throw new SvcFailure("busy", "The month changed. Review the amounts.");
      const date = new Date(now);
      const starts = change.next ? Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1) : now;
      const amount = change.amount === undefined ? null : money(change.amount);
      const prior = this.record(this.ids(key), starts);
      const { lastInsertRowid } = this.db
        .prepare("insert into ai_rules(name,amount,actor,at,starts) values(?,?,?,?,?)")
        .run(key, amount, change.by, now, starts);
      this.db
        .prepare("insert into ai_rule_reviews(seq,previous,prior,reason) values(?,?,?,?)")
        .run(lastInsertRowid, prior?.amount ?? null, prior?.seq ?? null, change.reason ?? "");
      return Number(lastInsertRowid);
    });
  }

  private base(person: string, now: number, change?: Pick<AiRuleChange, "key" | "amount">) {
    const payer = this.canonical(person);
    const direct = this.policy(this.ids(payer), now, change);
    if (direct) return direct;
    if (payer === this.city) {
      const configured =
        change?.amount !== undefined || this.rules(now).some(({ key }) => this.policy(this.ids(key), now, change) !== undefined);
      return configured ? { source: "unassigned", amount: 0 } : undefined;
    }
    const fallback = this.policy(["default"], now, change);
    const roles = Array.from(this.accounts.roles(payer)).sort();
    let chosen: { source: string; amount: number } | undefined;
    for (const role of roles) {
      const rule = this.policy([role], now, change);
      if (rule && (!chosen || rule.amount > chosen.amount)) chosen = rule;
    }
    return chosen ?? fallback;
  }

  totals(person?: string, month = monthOf(this.now())) {
    if (person === undefined)
      return readTotals(this.db.prepare("select spent,held,pending from ai_months where month=? and payer=''").get(month));
    return readTotals(
      this.db
        .prepare(
          "select sum(spent) spent, sum(held) held, sum(pending) pending from ai_months where month=? and payer in (select value from json_each(?))",
        )
        .get(month, JSON.stringify(this.ids(person))),
    );
  }

  balance(person: string, now = this.now(), change?: Pick<AiRuleChange, "key" | "amount">) {
    const payer = this.canonical(person);
    const policy = this.base(payer, now, change);
    const month = monthOf(now);
    const totals = this.totals(payer, month);
    const extra = this.credits(now).reduce(
      (sum, g) =>
        g.service === "ai" && g.meter === "spend" && this.canonical(g.to) === payer && this.canonical(g.by) !== payer && g.until > now
          ? sum + g.amount
          : sum,
      0,
    );
    const limit = policy ? (policy.amount === 0 ? 0 : policy.amount + extra) : undefined;
    const total = this.policy(["total"], now, change)?.amount;
    return {
      payer,
      month,
      ...totals,
      source: policy?.source ?? "service",
      base: policy?.amount,
      limit,
      extra,
      available: limit === undefined ? undefined : Math.max(0, limit - totals.used),
      total,
    };
  }

  private add(month: number, payer: string, spent: number, held: number, pending: number) {
    const q = this.db.prepare(`insert into ai_months(month,payer,spent,held,pending) values(?,?,?,?,?)
     on conflict(month,payer) do update set spent=spent+excluded.spent,held=held+excluded.held,pending=pending+excluded.pending`);
    for (const account of [payer, ""]) q.run(month, account, spent, held, pending);
  }
  private lookup(id: string) {
    const row = this.db.prepare("select * from ai_calls where id=?").get(id);
    if (!row) throw new SvcFailure("none", "Unknown AI call.");
    return row;
  }
  servicePayer(asker: string) {
    if (asker && asker !== PUBLIC_USAGE) return asker;
    if (this.rules().length) throw new SvcFailure("deny", "Sign in to use your AI allowance.");
    return PUBLIC_USAGE;
  }

  check(person: string, amount = 0, now = this.now()) {
    const b = this.balance(this.servicePayer(person), now);
    if (b.limit !== undefined && b.used + Math.max(1, amount) > b.limit) {
      const city = b.payer === this.city;
      throw new SvcFailure("full", city ? "The city's own AI budget is exhausted." : "This request exceeds the available AI budget.", {
        kind: "budget",
        scope: city ? "city" : "personal",
        status: budgetStatus(b, b.limit, amount),
      });
    }
    if (b.total !== undefined) {
      const totals = this.totals(undefined, b.month);
      if (totals.used + Math.max(1, amount) > b.total)
        throw new SvcFailure("full", "This request exceeds the city-wide AI budget.", {
          kind: "budget",
          scope: "total",
          status: budgetStatus(totals, b.total, amount),
        });
    }
    return b;
  }

  reserve(call: AiAttempt) {
    return this.transaction(() => {
      if (!call.id || !call.payer || !call.service || !call.purpose) throw new SvcFailure("bad", "Missing AI call identity.");
      if (this.db.prepare("select 1 from ai_calls where id=?").get(call.id))
        throw new SvcFailure("busy", "The AI call has already been submitted.");
      const now = this.now();
      const amount = money(call.ceiling ?? 0);
      const b = this.check(call.payer, amount, now);
      if ((b.limit !== undefined || b.total !== undefined || call.taskLimitMicros !== undefined) && call.ceiling === undefined)
        throw new SvcFailure("busy", "No price is available for this AI request.", { kind: "price" });
      if (call.taskLimitMicros !== undefined) {
        if (!call.task) throw new SvcFailure("bad", "A task limit needs a task identifier.");
        const totals = this.reports().taskTotal(b.payer, call.task);
        const used = totals ? totals.spent + totals.held + totals.pending : 0;
        if (used + Math.max(1, amount) > money(call.taskLimitMicros)) throw new SvcFailure("full", "This request exceeds the task budget.");
      }
      this.db
        .prepare(`insert into ai_calls(id,payer,month,at,service,purpose,task,step,bundle,reason,provider,model,price,rule,revision,ceiling,state)
      values(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'held')`)
        .run(
          call.id,
          b.payer,
          b.month,
          now,
          call.service,
          call.purpose,
          call.task ?? "",
          call.step ?? "",
          call.group ?? call.id,
          call.reason ?? "initial",
          call.provider,
          call.model ?? "",
          call.price ?? "",
          b.source,
          this.revision(),
          amount,
        );
      if (call.bot || call.bytes) {
        const sizes = call.bytes;
        this.db
          .prepare(
            "insert into ai_inputs(call_id,bot,request_bytes,message_bytes,result_bytes,definition_bytes,image_bytes) values(?,?,?,?,?,?,?)",
          )
          .run(
            call.id,
            call.bot ?? "",
            sizes?.requestBytes ?? null,
            sizes?.messageBytes ?? null,
            sizes?.resultBytes ?? null,
            sizes?.definitionBytes ?? null,
            sizes?.imageBytes ?? null,
          );
      }
      this.add(b.month, b.payer, 0, amount, 0);
      return call.id;
    });
  }

  async runReserved<T>(id: string, execute: (accepted: (receipt: string) => void) => Promise<T>): Promise<T> {
    this.runningIds.add(id);
    try {
      return await execute((receipt) => {
        this.db.prepare("insert or ignore into ai_observed(id,receipt) values(?,?)").run(id, receipt);
      });
    } finally {
      this.runningIds.delete(id);
    }
  }

  private defer(row: Row, usage?: AiReceipt) {
    if (row.state !== "held") return;
    const id = String(row.id);
    this.db
      .prepare("update ai_calls set state='pending',input=?,output=?,hit=?,creation=?,reasoning=?,units=?,estimated=?,failed=? where id=?")
      .run(
        usage?.input ?? 0,
        usage?.output ?? 0,
        usage?.read ?? 0,
        usage?.write ?? 0,
        usage?.reasoning ?? 0,
        usage?.units ?? 0,
        usage?.estimated ? 1 : 0,
        usage?.failed ? 1 : 0,
        id,
      );
    if (usage)
      this.db
        .prepare("insert into ai_observed(id,receipt,estimate) values(?,?,?) on conflict(id) do update set estimate=excluded.estimate")
        .run(id, usage.receipt ?? null, money(usage.cost));
    this.add(Number(row.month), String(row.payer), 0, -Number(row.ceiling), Number(row.ceiling));
  }

  pending(id: string, usage?: AiReceipt) {
    this.transaction(() => this.defer(this.lookup(id), usage));
  }

  recover(at = this.now()) {
    const cutoff = at - 15 * 60_000;
    if (!this.db.prepare("select 1 from ai_calls where state='held' and at<=? limit 1").get(cutoff)) return 0;
    return this.transaction(() => {
      const rows = this.db
        .prepare("select * from ai_calls where state='held' and at<=? and id not in (select value from json_each(?)) order by at limit 500")
        .all(cutoff, JSON.stringify([...this.runningIds]));
      for (const row of rows) this.defer(row);
      return rows.length;
    });
  }

  unresolved(after = 0, limit = 100, scope?: { service: string; purpose: string; provider: string; since: number; until: number }) {
    const now = this.now();
    const filter = scope
      ? `and c.service=? and c.purpose=? and c.provider=? and c.at between ? and ? and c.task<>''
      and not exists(select 1 from ai_calls d where d.task<>'' and d.service=c.service and d.purpose=c.purpose
        and d.provider=c.provider and d.task=c.task and d.seq<>c.seq)`
      : "";
    return this.db
      .prepare(
        `select c.seq,c.id,c.at,c.month,c.task,c.provider,c.model,c.ceiling,c.price,o.receipt,o.estimate from ai_calls c left join ai_observed o on c.id=o.id where c.state='pending' and c.seq>? ${filter} order by c.seq limit ?`,
      )
      .all(
        after,
        ...(scope ? [scope.service, scope.purpose, scope.provider, scope.since, scope.until] : []),
        Math.max(1, Math.min(500, Math.floor(limit))),
      )
      .map((row) => ({
        seq: Number(row.seq),
        id: String(row.id),
        task: String(row.task),
        at: Number(row.at),
        month: Number(row.month),
        provider: String(row.provider),
        model: String(row.model),
        ceiling: Number(row.ceiling),
        price: String(row.price),
        manual: now - Number(row.at) >= 86_400_000,
        ...(typeof row.receipt === "string" ? { receipt: row.receipt } : {}),
        ...(typeof row.estimate === "number" ? { estimatedCost: row.estimate } : {}),
      }));
  }

  settle(id: string, payment: AiReceipt) {
    if (payment.provisional) return this.pending(id, payment);

    this.transaction(() => {
      const row = this.lookup(id);
      const cost = money(payment.cost);
      if (payment.source === "waived" && cost !== 0) throw new SvcFailure("bad", "A waived request has no cost.");
      const ref = payment.receipt || null;
      if (row.state === "settled" || row.state === "void") {
        if (row.cost === cost && row.receipt === ref && row.source === payment.source) return;
        throw new SvcFailure("bad", "Conflicting settlement.");
      }
      if (ref && this.db.prepare("select 1 from ai_calls where provider=? and receipt=?").get(row.provider ?? "", ref))
        throw new SvcFailure("bad", "This receipt was already applied.");
      const state = payment.source === "waived" ? "void" : "settled";
      this.db
        .prepare(
          `update ai_calls set state=?,source=?,cost=?,receipt=?,closed=?,input=?,output=?,hit=?,creation=?,reasoning=?,units=?,estimated=?,failed=? where id=?`,
        )
        .run(
          state,
          payment.source,
          cost,
          ref,
          this.now(),
          payment.input ?? Number(row.input),
          payment.output ?? Number(row.output),
          payment.read ?? Number(row.hit),
          payment.write ?? Number(row.creation),
          payment.reasoning ?? Number(row.reasoning),
          payment.units ?? Number(row.units),
          payment.estimated ? 1 : 0,
          (payment.failed ?? row.failed === 1) ? 1 : 0,
          id,
        );
      this.add(
        Number(row.month),
        String(row.payer),
        cost,
        row.state === "held" ? -Number(row.ceiling) : 0,
        row.state === "pending" ? -Number(row.ceiling) : 0,
      );
    });
  }
  carryService(
    service: string,
    at: number,
    rows: readonly {
      id: string;
      payer: string;
      purpose: string;
      group?: string;
      amount: number;
      units: number;
      state: "held" | "settled" | "pending";
    }[],
  ): void {
    if (!rows.length) return;
    this.transaction(() => {
      const month = monthOf(at);
      if (!service || month !== monthOf(this.now())) throw new SvcFailure("bad", "Carry only this month's service receipts.");
      const provider = `legacy:${service}`;
      const existing = this.db.prepare("select month,payer,provider,purpose,ceiling,price from ai_calls where id=?");
      const insert = this.db.prepare(`insert into ai_calls(
        id,payer,month,at,service,purpose,task,step,bundle,reason,provider,model,price,rule,revision,ceiling,state,units,source,cost,receipt,closed
      ) values(?,?,?,?,?,?,'','',?,'migration',?,'',?,'legacy',?,?,?,?,?,?,?,?)`);
      const revision = this.revision();
      for (const row of rows) {
        const payer = this.canonical(row.payer);
        const amount = money(row.amount);
        if (!row.id || !payer || !row.purpose || !Number.isSafeInteger(row.units) || row.units < 0)
          throw new SvcFailure("bad", "Invalid legacy service receipt.");
        const price = JSON.stringify({ state: row.state, units: row.units });
        const prior = existing.get(row.id);
        if (prior) {
          if (
            prior.provider !== provider ||
            prior.month !== month ||
            this.canonical(String(prior.payer)) !== payer ||
            prior.purpose !== row.purpose ||
            prior.ceiling !== amount ||
            prior.price !== price
          )
            throw new SvcFailure("bad", "Conflicting legacy service receipt.");
          continue;
        }
        const paid = row.state === "settled";
        insert.run(
          row.id,
          payer,
          month,
          at,
          service,
          row.purpose,
          row.group ?? row.id,
          provider,
          price,
          revision,
          amount,
          row.state,
          row.units,
          paid ? "reconciled" : "",
          paid ? amount : null,
          paid ? row.id : null,
          paid ? at : null,
        );
        this.add(month, payer, paid ? amount : 0, row.state === "held" ? amount : 0, row.state === "pending" ? amount : 0);
      }
    });
  }

  adjust(change: { id: string; by: string; reference: string; delta: number }) {
    this.transaction(() => {
      const row = this.lookup(change.id);
      if (!change.reference || !Number.isSafeInteger(change.delta) || row.state !== "settled")
        throw new SvcFailure("bad", "Invalid adjustment.");
      const prior = this.db.prepare("select id,delta from ai_changes where ref=?").get(change.reference);
      if (prior) {
        if (prior.id !== change.id || prior.delta !== change.delta) throw new SvcFailure("bad", "Conflicting adjustment.");
        return;
      }
      money(Number(row.cost) + Number(row.delta) + change.delta);
      this.db
        .prepare("insert into ai_changes(ref,id,delta,actor,at) values(?,?,?,?,?)")
        .run(change.reference, change.id, change.delta, change.by, this.now());
      this.db.prepare("update ai_calls set delta=delta+? where id=?").run(change.delta, change.id);
      this.add(Number(row.month), String(row.payer), change.delta, 0, 0);
    });
  }

  history(
    person: string,
    opts: { limit?: number; before?: number | undefined; month?: number; task?: string; pendingImports?: boolean } = {},
  ) {
    const limit = Math.max(1, Math.min(100, Math.trunc(opts.limit ?? 25)));
    const where = opts.task === undefined ? "month=?" : opts.month === undefined ? "task=?" : "task=? and month=?";
    const rows = this.db
      .prepare(
        `select *, (select estimate from ai_observed where id=ai_calls.id) as estimate from ai_calls left join ai_inputs on call_id=ai_calls.id where payer in(select value from json_each(?)) and ${where} ${opts.pendingImports ? "and state='pending' and reason='migration'" : ""} and seq<? order by seq desc limit ?`,
      )
      .all(
        JSON.stringify(this.ids(person)),
        opts.task ?? opts.month ?? monthOf(this.now()),
        ...(opts.task !== undefined && opts.month !== undefined ? [opts.month] : []),
        opts.before ?? Number.MAX_SAFE_INTEGER,
        limit + 1,
      );
    return { items: rows.slice(0, limit).map(summary), ...(rows.length > limit ? { next: Number(rows[limit - 1]?.seq) } : {}) };
  }

  meter(): MeterSpec {
    return {
      service: "ai",
      id: "spend",
      label: "AI spending",
      unit: "usd-micros",
      window: "month",
      editable: false,
      perPerson: () => this.policy(["default"], this.now())?.amount ?? 0,
      source: {
        used: (person, now) => this.totals(person, monthOf(now)).used,
        cityUsed: (now) => this.totals(undefined, monthOf(now)).used,
        people: (now) =>
          new Set(
            this.db
              .prepare("select payer from ai_months where month=? and payer<>'' and payer<>?")
              .all(monthOf(now), PUBLIC_USAGE)
              .map((r) => this.canonical(String(r.payer))),
          ),
        spentMicros: (person, now) => this.totals(person, monthOf(now)).spent,
        baseOf: (person) => this.base(person, this.now())?.amount ?? Number.MAX_SAFE_INTEGER,
      },
    };
  }
}
