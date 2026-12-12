import {
  AI_BUDGET_KEYS,
  AI_BUDGET_MAX_MICROS,
  AI_BUDGET_ROLES,
  type AiBudgetEdit,
  type AiBudgetPreview,
  type AiBudgetQuery,
  type AiBudgets,
  type AiUsage,
  type AiUsageQuery,
} from "@pol/contract/svc/quota";
import { type AiBudget, nextResetMs, type Quota, SvcFailure, utcMonthOf } from "@pol/svc-kit";
import { isDid, sha256, toHex, utf8 } from "@pol/zu";
import type { QuotaProviderOptions } from "./index.ts";

const roles = new Set<string>(AI_BUDGET_KEYS);
const personalGroups = new Set(["service", "purpose", "day", "task", "step", "group", "detail", "bot"]);
const cityGroups = new Set(["service", "purpose", "day", "rule", "payer"]);

function integer(value: unknown, max = Number.MAX_SAFE_INTEGER) {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0 || value > max)
    throw new SvcFailure("bad", "Enter a whole number in range.");
  return value;
}

function account(ai: AiBudget, key: string) {
  if (typeof key !== "string" || (!isDid(key) && !roles.has(key))) throw new SvcFailure("bad", "Choose an account or role.");
  return ai.canonical(key);
}

function current(quota: Quota) {
  const ai = quota.ai;
  if (!ai) throw new SvcFailure("none", "This city doesn’t offer AI budgets.");
  const now = quota.now();
  return { ai, now, month: utcMonthOf(now), renews: nextResetMs("month", now) ?? now };
}

function query(input: AiUsageQuery, month: number) {
  const limit = integer(input.limit ?? 25, 100);
  if (limit === 0 || (input.cursor !== undefined && (typeof input.cursor !== "string" || input.cursor.length > 2048))) {
    throw new SvcFailure("bad", "Check the page size and cursor.");
  }
  return {
    limit,
    month: integer(input.month ?? month, month),
    ...(input.cursor !== undefined ? { cursor: input.cursor } : {}),
  };
}

const reference = (payer: string, item: string) => toHex(sha256(utf8(JSON.stringify([payer, item])))).slice(0, 12);

const sourceOf = (source: string) => (isDid(source) ? "personal" : source);
const amount = (
  key:
    | "amount"
    | "nextAmount"
    | "base"
    | "selfBefore"
    | "selfAfter"
    | "before"
    | "after"
    | "effectiveBefore"
    | "effectiveAfter"
    | "cityBefore"
    | "cityAfter",
  n: number | undefined,
) => (n === undefined ? {} : { [key]: n });

function balanceOf(ai: AiBudget, key: string, now: number) {
  const { source, base, limit, extra, spent, held, pending, used, total, month } = ai.balance(key, now);
  return {
    source: sourceOf(source),
    ...(total !== undefined && ai.totals(undefined, month).used >= total ? { cityFull: true } : {}),
    spent,
    held,
    pending,
    extra,
    ...amount("base", base),
    ...(limit === undefined ? {} : { limit, available: Math.max(0, limit - used) }),
  };
}

export function usage(quota: Quota, who: string | undefined, input: AiUsageQuery): AiUsage {
  if (!who || !isDid(who)) throw new SvcFailure("deny");
  for (const field of ["did", "payer", "person", "key", "target", "who"]) {
    if (Object.hasOwn(input, field)) throw new SvcFailure("bad", "AI usage belongs to the signed-in account.");
  }
  const { ai, now, month, renews } = current(quota);
  const page = query(input, month);
  const group = input.group ?? "service";
  if (!personalGroups.has(group) || (input.task !== undefined && (typeof input.task !== "string" || input.task.length > 2048)))
    throw new SvcFailure("bad", "Choose a usage category.");
  const task = input.task === undefined ? {} : { task: input.task };
  const balance = balanceOf(ai, who, now);
  const monthSpent = month === page.month ? balance.spent : ai.totals(who, page.month).spent;
  const common = { balance, now, renews, month: page.month, monthSpent };
  if (
    page.cursor !== undefined &&
    (group === "detail" || group === "group") &&
    (!/^[1-9][0-9]*$/.test(page.cursor) || !Number.isSafeInteger(Number(page.cursor)))
  )
    throw new SvcFailure("bad", "Check the cursor.");
  const payer = ai.canonical(who);
  if (group !== "detail") {
    const report = ai.reports().groups({ key: who, group, ...page, ...task });
    const groups = group === "group" ? report.groups.map((row) => ({ ...row, key: reference(payer, row.key) })) : report.groups;
    const entries =
      group === "service" && groups.some((g) => g.pending > 0)
        ? ai
            .history(who, { ...task, month: page.month, limit: 100, pendingImports: true })
            .items.filter((row) => groups.some((g) => g.key === row.service && g.pending > 0))
            .map((row) => usageEntry(payer, row))
        : [];
    return { ...common, entries, ...report, groups };
  }
  const before = page.cursor === undefined ? undefined : Number(page.cursor);
  const { items, next } = ai.history(who, { ...task, before, month: page.month, limit: page.limit });
  const entries = items.map((row) => usageEntry(payer, row));
  const taskTotal = input.task ? ai.reports().taskTotal(payer, input.task) : undefined;
  return {
    ...common,
    groups: [],
    entries,
    ...(taskTotal ? { taskTotal } : {}),
    ...(next === undefined ? {} : { nextCursor: String(next) }),
  };
}

function usageEntry(payer: string, row: ReturnType<AiBudget["history"]>["items"][number]): AiUsage["entries"][number] {
  const {
    at,
    service,
    purpose,
    task,
    step,
    state,
    ceiling,
    cost,
    estimated,
    failed,
    reason,
    input,
    output,
    read,
    write,
    reasoning,
    units,
  } = row;
  return {
    id: toHex(sha256(utf8(row.id))),
    ...(row.bot ? { bot: row.bot } : {}),
    ...(row.requestBytes === undefined
      ? {}
      : {
          requestBytes: row.requestBytes,
          messageBytes: row.messageBytes,
          resultBytes: row.resultBytes,
          definitionBytes: row.definitionBytes,
          imageBytes: row.imageBytes,
        }),
    ...(task ? { taskRef: reference(payer, task) } : {}),
    at,
    service,
    purpose,
    task,
    step,
    state,
    ceiling,
    estimated,
    failed,
    ...(reason === "fallback" || reason === "retry" || reason === "compatibility" || reason === "migration" ? { reason } : {}),
    input,
    output,
    read,
    write,
    reasoning,
    units,
    ...(cost === undefined ? {} : { cost }),
    ...("estimatedCost" in row && typeof row.estimatedCost === "number" ? { estimatedCost: row.estimatedCost } : {}),
  };
}

export function budgets(quota: Quota, input: AiBudgetQuery): AiBudgets {
  const { ai, now, renews, month } = current(quota);
  const revision = ai.revision();
  const key = account(ai, input.key);
  const page = query(input, month);
  const group = input.group;
  if (group !== undefined && !cityGroups.has(group)) throw new SvcFailure("bad", "Choose a city spending category.");
  const reports = ai.reports();
  const { spent, held, pending, used } = ai.totals(undefined, month);
  const limit = ai.setting("total", now);
  return {
    key,
    now,
    month: page.month,
    renews,
    revision,
    total: { spent, held, pending, ...(limit === undefined ? {} : { limit, available: Math.max(0, limit - used) }) },
    ...amount("amount", ai.setting(key, now)),
    ...amount("nextAmount", ai.setting(key, renews)),
    ...(isDid(key) ? { balance: balanceOf(ai, key, now) } : {}),
    ...(group ? reports.groups({ ...page, key, group }) : { groups: [] }),
    changes: reports.changes(key),
  };
}

function impact(
  opts: QuotaProviderOptions,
  ai: AiBudget,
  by: string,
  key: string,
  starts: number,
  after: number | undefined,
  limit: number,
  offset: number,
) {
  const reports = ai.reports();
  const month = utcMonthOf(starts);
  const direct = isDid(key);
  const role = AI_BUDGET_ROLES.find((r) => r === key);
  const proposed = { key, amount: after };
  const cityBefore = ai.balance(ai.city, starts);
  const cityAfter = ai.balance(ai.city, starts, proposed);
  const candidates = new Set<string>();
  if (direct) candidates.add(key);
  else {
    for (const id of opts.members?.() ?? []) candidates.add(ai.canonical(id));
    for (const id of reports.accountsIn(month)) candidates.add(id);
    for (const rule of ai.rules(starts)) if (isDid(rule.key)) candidates.add(ai.canonical(rule.key));
    candidates.add(by);
  }
  if (key === "total" || cityBefore.limit !== cityAfter.limit) candidates.add(ai.city);
  const selfBefore = ai.balance(by, starts).limit;
  const selfAfter = ai.balance(by, starts, proposed).limit;
  const before = ai.setting(key, starts);
  const paused = new Set<string>();
  const overrides: string[] = [];
  const cityUsed = ai.totals(undefined, month).used;
  let changed = 0;
  let overridden = 0;
  for (const did of [...candidates].sort()) {
    if (role && did !== ai.city && !opts.is(did, role)) continue;
    if (did === ai.city && key !== "total" && key !== ai.city && cityBefore.limit === cityAfter.limit) continue;
    const old = did === ai.city ? cityBefore : ai.balance(did, starts);
    if (!direct && key !== "total" && did !== ai.city && isDid(old.source)) {
      if (overridden >= offset && overrides.length < limit) overrides.push(did);
      overridden++;
      continue;
    }
    const fresh = did === ai.city ? cityAfter : ai.balance(did, starts, proposed);
    const wasOpen = old.available !== 0 && (old.total === undefined || old.total > cityUsed);
    const willOpen = fresh.available !== 0 && (fresh.total === undefined || fresh.total > cityUsed);
    if (wasOpen && !willOpen) paused.add(did);
    if (old.limit !== fresh.limit || old.source !== fresh.source || wasOpen !== willOpen) changed++;
  }
  const accountAfter = direct ? ai.balance(key, starts, proposed) : undefined;
  const active = reports.activeTasks(paused, month, limit, offset);
  return {
    ...amount("before", before),
    ...amount("after", after),
    ...amount("selfBefore", selfBefore),
    ...amount("selfAfter", selfAfter),
    ...amount("cityBefore", cityBefore.limit),
    ...amount("cityAfter", cityAfter.limit),
    ...(accountAfter
      ? {
          ...amount("effectiveBefore", ai.balance(key, starts).limit),
          ...amount("effectiveAfter", accountAfter.limit),
          sourceAfter: sourceOf(accountAfter.source),
        }
      : {}),
    changed,
    overridden,
    overrides,
    paused: paused.size,
    tasks: active.count,
    ...(Math.max(active.count, overridden) > offset + limit ? { nextCursor: String(offset + limit) } : {}),
    pausedTasks: active.items.map(({ payer, task }) => ({ payer, ref: reference(payer, task) })),
  };
}

export function edit(
  opts: QuotaProviderOptions,
  who: string,
  input: AiBudgetEdit & Pick<AiBudgetQuery, "limit" | "cursor">,
  save: boolean,
): AiBudgetPreview {
  const { ai, now, month, renews } = current(opts.quota);
  const by = ai.canonical(who);
  const key = account(ai, input.key);
  if (
    input.currency !== "USD" ||
    typeof input.clear !== "boolean" ||
    typeof input.next !== "boolean" ||
    input.clear !== (input.amount === undefined) ||
    (input.reason !== undefined && (typeof input.reason !== "string" || input.reason.length > 256))
  )
    throw new SvcFailure("bad", "Check the budget, currency and date.");
  const after = input.clear ? undefined : integer(input.amount, AI_BUDGET_MAX_MICROS);
  const starts = input.next ? renews : now;
  const revision = integer(input.revision);
  const conflict = (): AiBudgetPreview => ({
    key,
    month,
    starts,
    revision: ai.revision(),
    saved: false,
    conflict: true,
    ...amount("before", ai.setting(key, starts)),
    changed: 0,
    overridden: 0,
    overrides: [],
    paused: 0,
    tasks: 0,
  });
  if (integer(input.month) !== month || ai.revision() !== revision) return conflict();
  const { limit, cursor } = query(input, month);
  if (cursor !== undefined && !/^(0|[1-9]\d{0,14})$/.test(cursor)) throw new SvcFailure("bad", "Check the preview cursor.");
  const preview = impact(opts, ai, by, key, starts, after, limit, Number(cursor ?? 0));
  let version = revision;
  if (save) {
    try {
      version = ai.configure({ key, by, month, amount: after, next: input.next, revision, reason: input.reason?.trim() ?? "" });
    } catch (error) {
      if (error instanceof SvcFailure && error.word === "busy") return conflict();
      throw error;
    }
  }
  return { key, month, starts, revision: version, saved: save, conflict: false, ...preview };
}
