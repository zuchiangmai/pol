import { AI_BUDGET_MAX_MICROS, AI_BUDGET_ROLES, type AiBudgetPreview, type AiBudgets } from "@pol/contract/svc/quota";
import { fmt } from "@pol/ui/helpers";
import { SectionSkeleton } from "@pol/ui-kit/page-state";
import { isDid } from "@pol/zu";
import { type ReactNode, useEffect, useState } from "react";
import type { EmbassyQuota } from "../quota.ts";
import { CityMark, Face, Ico } from "./parts.tsx";
import type { BudgetFace, Desk, T } from "./types.ts";

type Micros = number | bigint;
type BudgetAction = "set" | "clear" | "pause";
type Edit = Parameters<BudgetFace["setAiBudget"]>[0];
const PAGE_SIZE = 25;
const usd = (value: Micros) =>
  fmt.number(Number(value) / 1_000_000, {
    style: "currency",
    currency: "USD",
    currencyDisplay: "narrowSymbol",
    maximumFractionDigits: 6,
  });
const setting = (t: T, value: Micros | undefined) => (value === undefined ? t("Not Set") : usd(value));
const effective = (t: T, value: Micros | undefined) => (value === undefined ? t("Service Limits") : usd(value));

export function parseBudget(text: string) {
  const match = /^(\d+)(?:[.,](\d{1,6}))?$/.exec(text.trim());
  if (!match) return undefined;
  const micros = Number(match[1]) * 1_000_000 + Number((match[2] ?? "").padEnd(6, "0"));
  return Number.isSafeInteger(micros) && micros <= AI_BUDGET_MAX_MICROS ? micros : undefined;
}

function label(desk: Desk, key: string) {
  const { t, c, names } = desk;
  if (key === c.id) return c.name || t("City Account");
  if (isDid(key)) return names.of(key);
  switch (key) {
    case "total":
      return t("Citywide Limit");
    case "default":
      return t("Default Budget");
    case "coordinator":
      return t("Coordinator");
    case "curator":
      return t("Curator");
    case "resident":
      return t("Resident");
    case "inviter":
      return t("Inviter");
    case "personal":
      return t("Individual Budget");
    case "service":
      return t("Service Limits");
    case "unassigned":
      return t("Not Set");
    case "ai":
      return t("AI Chat & Translation");
    case "demos":
    case "agent":
      return t("Assistant");
    case "legacy":
      return t("Imported Usage");
    case "zutalk":
      return t("ZuTalk");
    case "live":
      return t("Live Captions");
    case "transcription":
    case "stt":
      return t("Transcription");
    case "writing":
      return t("Writing");
    case "vision":
      return t("Image Analysis");
    case "art":
      return t("Image Generation");
    default:
      return key;
  }
}

function Figures({ desk, balance }: { readonly desk: Desk; readonly balance: AiBudgets["total"] }) {
  const { t } = desk;
  const excess =
    balance.limit === undefined ? 0 : Number(balance.spent) + Number(balance.pending) + Number(balance.held) - Number(balance.limit);
  return (
    <dl className="em-ai-figures">
      <div>
        <dt>{t("Monthly Budget")}</dt>
        <dd>{balance.limit === undefined ? t("Not Set") : usd(balance.limit)}</dd>
      </div>
      <div>
        <dt>{t("Available")}</dt>
        <dd>{balance.available === undefined ? "—" : usd(balance.available)}</dd>
      </div>
      <div>
        <dt>{t("Spent")}</dt>
        <dd>{usd(balance.spent)}</dd>
      </div>
      <div>
        <dt>{t("Reserved")}</dt>
        <dd>{usd(balance.held)}</dd>
      </div>
      <div>
        <dt>{t("Unconfirmed")}</dt>
        <dd>{usd(balance.pending)}</dd>
      </div>
      {balance.source ? (
        <div>
          <dt>{t("Source")}</dt>
          <dd>{label(desk, balance.source)}</dd>
        </div>
      ) : null}
      {Number(balance.extra) > 0 && Number(balance.limit) > 0 ? (
        <div>
          <dt>{t("Credit")}</dt>
          <dd>{usd(balance.extra ?? 0)}</dd>
        </div>
      ) : null}
      {excess > 0 ? (
        <div>
          <dt>{t("Over Budget")}</dt>
          <dd className="attn">{usd(excess)}</dd>
        </div>
      ) : null}
    </dl>
  );
}

function Impact({
  desk,
  preview: p,
  next,
  balance,
}: {
  readonly desk: Desk;
  readonly preview: AiBudgetPreview;
  readonly next: boolean;
  readonly balance: AiBudgets["balance"];
}) {
  const { t } = desk;
  const available =
    !next && balance && p.effectiveAfter !== undefined
      ? Math.max(0, Number(p.effectiveAfter) - Number(balance.spent) - Number(balance.held) - Number(balance.pending))
      : undefined;
  return (
    <div className="em-ai-impact">
      <b>
        {setting(t, p.before)} → {setting(t, p.after)}
      </b>
      <span>{next ? t("Starts {date}", { date: fmt.dateTime(Number(p.starts)) }) : t("Starts Immediately")}</span>
      {p.sourceAfter ? (
        <span>
          {t("Effective budget")} · {effective(t, p.effectiveBefore)} → {effective(t, p.effectiveAfter)} · {label(desk, p.sourceAfter)}
        </span>
      ) : null}
      {available !== undefined ? <span>{t("Estimated available balance · {amount}", { amount: usd(available) })}</span> : null}
      {p.selfBefore !== p.selfAfter && p.key !== desk.me ? (
        <span>
          {t("Your budget")} · {effective(t, p.selfBefore)} → {effective(t, p.selfAfter)}
        </span>
      ) : null}
      {p.cityBefore !== p.cityAfter && desk.c.id !== p.key ? (
        Number(p.cityAfter) === 0 ? (
          <span className="attn">{t("The city account will pause paid work until it has a budget.")}</span>
        ) : (
          <span>
            {t("City Account")} · {effective(t, p.cityBefore)} → {effective(t, p.cityAfter)}
          </span>
        )
      ) : null}
      <span>{t("{n, plural, one {# account changes} other {# accounts change}}", { n: Number(p.changed) })}</span>
      {Number(p.overridden) > 0 ? (
        <span>
          {t("{n, plural, one {# individual budget} other {# individual budgets}}", { n: Number(p.overridden) })}
          {" · "}
          {fmt.list(p.overrides.map((id) => label(desk, id)))}
          {Number(p.overridden) > p.overrides.length ? "…" : ""}
        </span>
      ) : null}
      {Number(p.paused) > 0 ? (
        <span className="attn">{t("{n, plural, one {# account will pause} other {# accounts will pause}}", { n: Number(p.paused) })}</span>
      ) : null}
      {Number(p.tasks) > 0 ? (
        <span className="attn">
          {t("{n, plural, one {# active task may pause} other {# active tasks may pause}}", { n: Number(p.tasks) })}
          {p.pausedTasks?.map(({ payer, ref }) => (
            <span className="em-ai-line" key={ref}>
              <span>{label(desk, payer)}</span>
              <b>{ref}</b>
            </span>
          ))}
          {p.pausedTasks && Number(p.tasks) > p.pausedTasks.length ? "…" : null}
        </span>
      ) : null}
    </div>
  );
}

interface EditorProps {
  readonly desk: Desk;
  readonly api: BudgetFace;
  readonly budget: AiBudgets;
  readonly refresh: (conflict: boolean) => void;
  readonly update: (snapshot: AiBudgets) => void;
}

function Editor({ desk, api, budget, refresh, update }: EditorProps): ReactNode {
  const { t } = desk;
  const [action, setAction] = useState<BudgetAction>("set");
  const [next, setNext] = useState(false);
  const [text, setText] = useState("");
  const [reason, setReason] = useState("");
  const [review, setReview] = useState<{ input: Edit; preview: AiBudgetPreview }>();
  const [trouble, setTrouble] = useState("");
  const [busy, setBusy] = useState(false);
  const individual = isDid(budget.key) && budget.key !== desk.c.id;
  const actions: readonly [BudgetAction, string][] = [
    ["set", t("Set Budget")],
    ["pause", t("Pause Spending")],
    ["clear", individual ? t("Use Inherited Budget") : t("Clear Budget")],
  ];
  const run = async () => {
    const amount = action === "set" ? parseBudget(text) : action === "pause" ? 0 : undefined;
    if (amount === undefined && action === "set") {
      setTrouble(t("Enter up to six decimal places in US dollars."));
      return;
    }
    const input = review?.input ?? {
      key: budget.key,
      month: Number(budget.month),
      revision: Number(budget.revision),
      currency: "USD",
      clear: action === "clear",
      next,
      ...(amount !== undefined ? { amount } : {}),
      ...(reason.trim() ? { reason: reason.trim() } : {}),
    };
    setBusy(true);
    setTrouble("");
    try {
      const result = review ? await api.setAiBudget(input) : await api.previewAiBudget(input);
      if (result.conflict) {
        setReview(undefined);
        refresh(true);
      } else if (result.saved) {
        desk.props.toast(t("Budget saved."));
        refresh(false);
      } else {
        if (!input.next && result.effectiveAfter !== undefined) {
          const latest = await api.aiBudgets({ key: result.key, group: "rule" });
          if (
            latest.key !== result.key ||
            Number(latest.revision) !== Number(result.revision) ||
            Number(latest.month) !== Number(result.month)
          ) {
            refresh(true);
            return;
          }
          update(latest);
        }
        setReview({ input, preview: result });
      }
    } catch {
      setTrouble(review ? t("Couldn’t save the budget.") : t("Couldn’t preview the budget."));
    } finally {
      setBusy(false);
    }
  };
  const credit = async () => {
    setBusy(true);
    setTrouble("");
    try {
      await desk.props.readQuota();
      desk.open({ kind: "quotaGrant", did: budget.key, only: "ai.spend" });
    } catch {
      setTrouble(t("Couldn’t load credits."));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="em-ai-form">
      {review ? (
        <Impact desk={desk} preview={review.preview} next={next} balance={budget.balance} />
      ) : (
        <>
          <div className="em-chips">
            {actions.map(([kind, title]) => (
              <button
                type="button"
                key={kind}
                className={`em-chip${kind === action ? " on" : ""}`}
                disabled={busy}
                data-budget={kind}
                aria-pressed={kind === action}
                onClick={() => {
                  setAction(kind);
                  setTrouble("");
                }}
              >
                {title}
              </button>
            ))}
          </div>
          {action === "set" ? (
            <label>
              {t("Monthly Budget (USD)")}
              <input
                className="em-sheet-in num"
                value={text}
                inputMode="decimal"
                maxLength={14}
                disabled={busy}
                onChange={(e) => {
                  setText(e.target.value);
                  setTrouble("");
                }}
              />
            </label>
          ) : null}
          <div className="em-chips">
            {[false, true].map((later) => (
              <button
                type="button"
                key={String(later)}
                className={`em-chip${later === next ? " on" : ""}`}
                data-budget={later ? "next" : "now"}
                aria-pressed={next === later}
                disabled={busy}
                onClick={() => setNext(later)}
              >
                {later ? t("Next Month") : t("Now")}
              </button>
            ))}
          </div>
          <input
            className="em-sheet-in"
            placeholder={t("Reason (optional)")}
            aria-label={t("Reason")}
            maxLength={256}
            value={reason}
            disabled={busy}
            onChange={(e) => setReason(e.target.value)}
          />
        </>
      )}
      {trouble ? (
        <p className="attn" role="alert">
          {trouble}
        </p>
      ) : null}
      <div className="em-chips">
        <button type="button" className="em-b primary" disabled={busy} data-budget={review ? "save" : "preview"} onClick={run}>
          {review ? t("Save") : t("Preview")}
        </button>
        {review ? (
          <button
            type="button"
            className="em-b"
            disabled={busy}
            onClick={() => {
              setReview(undefined);
              setTrouble("");
            }}
          >
            {t("Edit")}
          </button>
        ) : budget.key !== desk.me && Number(budget.balance?.limit) > 0 ? (
          <button type="button" className="em-b" disabled={busy} onClick={credit}>
            {t("Add Temporary Credit")}
          </button>
        ) : null}
      </div>
    </div>
  );
}

function Spending({ desk, budget, api }: Pick<EditorProps, "desk" | "budget" | "api">) {
  const { t } = desk;
  const [filter, setFilter] = useState<{ group: string; month: number; cursor?: string }>();
  const [report, setReport] = useState<AiBudgets>();
  const [error, setError] = useState(false);
  const read = api.aiBudgets;
  const key = budget.key;
  useEffect(() => {
    if (!filter) return;
    let live = true;
    setReport(undefined);
    setError(false);
    read({ key, ...filter }).then(
      (data) => {
        if (live) setReport(data);
      },
      () => {
        if (live) setError(true);
      },
    );
    return () => {
      live = false;
    };
  }, [key, read, filter]);
  const options = [
    ["service", t("Services")],
    ["purpose", t("Purpose")],
    ["rule", t("Budget Source")],
    ["day", t("Day")],
    ["payer", t("People")],
  ] as const;
  const month = filter?.month ?? Number(budget.month);
  const date = fmt.dateTime(Date.UTC(Math.floor(month / 12), month % 12, 1), { year: "numeric", month: "long", timeZone: "UTC" });
  const more = report?.nextCursor;
  return (
    <div className="em-ai-form">
      <div className="em-ai-line">
        <select
          className="em-sort"
          aria-label={t("Spending")}
          value={filter?.group ?? ""}
          onChange={(e) => setFilter(e.target.value ? { month, group: e.target.value } : undefined)}
        >
          <option value="">{t("Spending")}</option>
          {options.map(([id, title]) => (
            <option key={id} value={id}>
              {title}
            </option>
          ))}
        </select>
        {filter ? (
          <div className="em-ai-line">
            <button
              type="button"
              className="em-b ghost"
              aria-label={t("Previous Month")}
              onClick={() => setFilter({ group: filter.group, month: month - 1 })}
            >
              ‹
            </button>
            <b>{date}</b>
            <button
              type="button"
              className="em-b ghost"
              aria-label={t("Next Month")}
              disabled={month >= Number(budget.month)}
              onClick={() => setFilter({ group: filter.group, month: month + 1 })}
            >
              ›
            </button>
          </div>
        ) : null}
      </div>
      {filter ? (
        error ? (
          <p role="alert">{t("Couldn’t load spending.")}</p>
        ) : !report ? (
          <SectionSkeleton label={t("Spending")} variant="rows" rows={2} />
        ) : (
          <>
            {report.groups.length ? (
              report.groups.map((row) => (
                <div key={row.key}>
                  <div className="em-ai-line">
                    <b>{label(desk, row.key)}</b>
                    <b>{usd(row.spent)}</b>
                  </div>
                  <span>{t("{reserved} reserved · {pending} unconfirmed", { reserved: usd(row.held), pending: usd(row.pending) })}</span>
                </div>
              ))
            ) : (
              <span>{t("No charges this month.")}</span>
            )}
            <div className="em-chips">
              {filter.cursor !== undefined ? (
                <button type="button" className="em-b" onClick={() => setFilter({ month, group: filter.group })}>
                  {t("First Page")}
                </button>
              ) : null}
              {more !== undefined ? (
                <button type="button" className="em-b" onClick={() => setFilter({ ...filter, cursor: more })}>
                  {t("Next Page")}
                </button>
              ) : null}
            </div>
          </>
        )
      ) : null}
    </div>
  );
}

function Detail({ desk, api, budget, refresh, update }: EditorProps) {
  const { t } = desk;
  const balance = budget.key === "total" ? budget.total : budget.balance;
  const imported = budget.groups.find((row) => row.key === "legacy")?.pending;
  return (
    <>
      <h3>{label(desk, budget.key)}</h3>
      {balance ? <Figures desk={desk} balance={balance} /> : null}
      {Number(balance?.pending) > 0 ? (
        <span>
          {balance?.limit === undefined
            ? t("Unconfirmed amounts are excluded from spending. No action needed.")
            : t("Unconfirmed amounts count toward this month’s budget but are excluded from spending. No action needed.")}
          {imported && Number(imported) > 0
            ? ` ${t("Imported usage accounts for {amount} of this amount.", { amount: usd(imported) })}`
            : null}
        </span>
      ) : null}
      {balance?.cityFull ? (
        <span role="status" className="attn">
          {t("The citywide budget is used up. New spending is paused.")}
        </span>
      ) : null}
      <div className="em-ai-line">
        <span>{t("Current Setting")}</span>
        <b>{setting(t, budget.amount)}</b>
      </div>
      {budget.amount !== budget.nextAmount ? (
        <div className="em-ai-line">
          <span>{t("Next Month")}</span>
          <b>{setting(t, budget.nextAmount)}</b>
        </div>
      ) : null}
      <div className="em-ai-line">
        <span>{t("Resets")}</span>
        <b>{fmt.dateTime(Number(budget.renews))}</b>
      </div>
      {AI_BUDGET_ROLES.some((role) => role === budget.key) ? (
        <span>{t("Individual budgets take priority. Otherwise, the highest role budget applies.")}</span>
      ) : null}
      {!desk.closed ? <Editor desk={desk} api={api} budget={budget} refresh={refresh} update={update} /> : null}
      <Spending desk={desk} budget={budget} api={api} />
      {budget.changes.length ? (
        <section>
          <h4>{t("Recent Changes")}</h4>
          {budget.changes.map((entry) => (
            <div key={String(entry.revision)} className="em-ai-change">
              <b>
                {label(desk, entry.by)} · {fmt.dateTime(Number(entry.at))}
              </b>
              <span>
                {setting(t, entry.previous)} → {setting(t, entry.amount)}
              </span>
              {entry.starts !== entry.at ? <span>{t("Starts {date}", { date: fmt.dateTime(Number(entry.starts)) })}</span> : null}
              {entry.reason ? <span>{entry.reason}</span> : null}
            </div>
          ))}
        </section>
      ) : null}
    </>
  );
}

export function AiBudgetPanel({ desk, q, api }: { readonly desk: Desk; readonly q: EmbassyQuota; readonly api: BudgetFace }) {
  const { t, c, names } = desk;
  const [roles, setRoles] = useState(false);
  const [text, setText] = useState("");
  const [size, setSize] = useState(PAGE_SIZE);
  const [request, setRequest] = useState({ key: "", conflict: false });
  const [result, setResult] = useState<{ request: typeof request; budget?: AiBudgets }>();
  const read = api.aiBudgets;
  const key = request.key || c.id;
  useEffect(() => {
    if (desk.sheet) return;
    let live = true;
    read({ key, group: "rule" }).then(
      (budget) => {
        if (live) setResult({ request, budget });
      },
      () => {
        if (live) setResult({ request });
      },
    );
    return () => {
      live = false;
    };
  }, [key, read, request, desk.sheet]);
  const pick = (id: string) => setRequest({ key: id, conflict: false });
  const refresh = (conflict: boolean) => setRequest((current) => (current === request ? { key: request.key, conflict } : current));
  const update = (budget: AiBudgets) => setResult((current) => (current?.request === request ? { request, budget } : current));
  const budget = result?.request === request ? result.budget : undefined;
  const needle = text.trim().toLowerCase();
  const usage = (
    <a className="em-b" href="/settings/hall/services">
      {t("AI Usage")}
    </a>
  );
  const visitors = desk.props.useEmbassy((s) => s.visitors);
  const list = roles
    ? [...AI_BUDGET_ROLES]
    : [
        ...new Set([
          ...(isDid(desk.me) ? [desk.me] : []),
          ...c.members,
          ...q.people.map((row) => row.did),
          ...(visitors ?? []).map((v) => v.id),
        ]),
      ];
  const visible = list.filter(
    (id) => id !== c.id && (!needle || id.toLowerCase().includes(needle) || label(desk, id).toLowerCase().includes(needle)),
  );
  if (!roles && isDid(text.trim()) && text.trim() !== c.id && !visible.includes(text.trim())) visible.unshift(text.trim());
  return (
    <div className="em-split em-qsplit em-ai" data-item={request.key}>
      <div className="em-listcol em-stack">
        <section className="em-card em-ai-summary">
          <button type="button" className="em-ai-link" data-budget="city" aria-pressed={key === c.id} onClick={() => pick(c.id)}>
            <CityMark c={c} />
            <span className="grow">
              <b>{c.name}</b>
              <span>{t("City Account")}</span>
            </span>
            <Ico name="right" size={16} />
          </button>
          <button type="button" className="em-ai-link" data-budget="total" aria-pressed={key === "total"} onClick={() => pick("total")}>
            <span className="grow">
              <b>{t("Citywide Limit")}</b>
              <span>{t("Totals include personal accounts and the city account.")}</span>
            </span>
            <b>{setting(t, budget?.total.limit)}</b>
            <Ico name="right" size={16} />
          </button>
          {budget ? <Figures desk={desk} balance={budget.total} /> : null}
          <button
            type="button"
            className="em-ai-link"
            data-budget="default"
            aria-pressed={key === "default"}
            onClick={() => pick("default")}
          >
            <b className="grow">{t("Default Budget")}</b>
            <Ico name="right" size={16} />
          </button>
        </section>
        <div className="em-card em-flush">
          <div className="em-tools em-qtools">
            <div className="em-chips">
              {[false, true].map((r) => (
                <button
                  type="button"
                  key={String(r)}
                  data-budget={r ? "roles" : "people"}
                  className={`em-chip${roles === r ? " on" : ""}`}
                  aria-pressed={roles === r}
                  onClick={() => {
                    setRoles(r);
                    setText("");
                    setSize(PAGE_SIZE);
                  }}
                >
                  {r ? t("Roles") : t("People")}
                </button>
              ))}
            </div>
            <label className="em-search">
              <Ico name="search" size={18} />
              <input
                type="search"
                value={text}
                aria-label={t("Search")}
                placeholder={t("Search")}
                onChange={(e) => {
                  setText(e.target.value);
                  setSize(PAGE_SIZE);
                }}
              />
            </label>
          </div>
          <ul className="em-rows em-pad em-qpeople">
            {visible.slice(0, size).map((id) => (
              <li key={id}>
                <button type="button" className={key === id ? "on" : ""} data-budget={roles ? id : "person"} onClick={() => pick(id)}>
                  {!roles ? <Face id={id} size={32} /> : null}
                  <span className="grow">
                    <b>{roles ? label(desk, id) : names.of(id)}</b>
                  </span>
                  {id === desk.me ? <i className="em-tag light">{t("You")}</i> : null}
                  <Ico name="right" size={16} />
                </button>
              </li>
            ))}
            {visible.length > size ? (
              <li>
                <button type="button" onClick={() => setSize(size + PAGE_SIZE)}>
                  {t("Show More")}
                </button>
              </li>
            ) : null}
            {!visible.length && !label(desk, c.id).toLowerCase().includes(needle) ? <li>{t("No matches.")}</li> : null}
          </ul>
        </div>
        {key !== desk.me ? usage : null}
      </div>
      <aside className="em-card em-detail em-ai-detail" aria-label={label(desk, key)}>
        <div className="em-dtop">
          <button type="button" data-budget="back" className="em-back" onClick={() => pick("")}>
            <Ico name="left" />
            {t("AI Budgets")}
          </button>
          <button type="button" className="em-b ghost" onClick={() => refresh(false)}>
            {t("Refresh")}
          </button>
        </div>
        {request.conflict ? (
          <p role="alert" className="attn">
            {t("The budget changed. Review the latest amounts.")}
          </p>
        ) : null}
        {result?.request !== request ? (
          <SectionSkeleton variant="rows" rows={4} label={t("AI Budgets")} />
        ) : budget ? (
          <Detail key={`${budget.key}:${budget.revision}`} desk={desk} budget={budget} api={api} refresh={refresh} update={update} />
        ) : (
          <p role="alert">{t("Couldn’t load the budget.")}</p>
        )}
        {key === desk.me ? usage : null}
      </aside>
    </div>
  );
}
