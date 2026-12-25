import type { AiUsage, AiUsageQuery } from "@pol/contract/svc/quota";
import { fmt } from "@pol/ui/helpers";
import { Button } from "@pol/ui-kit/button";
import { SectionSkeleton } from "@pol/ui-kit/page-state";
import { type ReactNode, useEffect, useState } from "react";
import type { ServicesProps } from "./nav.tsx";

type T = ServicesProps["t"];
type Integer = number | bigint;
const dollars = (value: Integer) =>
  fmt.number(Number(value) / 1_000_000, {
    style: "currency",
    currency: "USD",
    currencyDisplay: "narrowSymbol",
    maximumFractionDigits: 6,
  });

function name(t: T, key: string) {
  switch (key) {
    case "personal":
      return t("Personal");
    case "default":
      return t("City Default");
    case "resident":
      return t("Resident");
    case "curator":
      return t("Curator");
    case "coordinator":
      return t("Coordinator");
    case "inviter":
      return t("Inviter");
    case "service":
      return t("Service Limits");
    case "ai":
      return t("AI Chat & Translation");
    case "demos":
    case "agent":
      return t("Assistant");
    case "art":
      return t("Image Generation");
    case "stt":
      return t("Transcription");
    case "zutalk":
      return t("ZuTalk");
    case "writing":
    case "write":
      return t("Writing");
    case "repair":
      return t("Revision");
    case "image":
      return t("Images");
    case "translate":
    case "translation":
      return t("Translation");
    case "chat":
      return t("Chat");
    case "title":
      return t("Title");
    case "search":
      return t("Search");
    case "vision":
      return t("Image Analysis");
    case "verification":
      return t("Review");
    case "live":
      return t("Live Captions");
    case "venue":
      return t("Venue");
    case "echo":
      return t("Echo");
    case "align_events":
      return t("Event Matching");
    case "judge_break":
      return t("Break Detection");
    case "align_slides":
      return t("Slide Alignment");
    case "deck_article":
      return t("Illustrated Notes");
    case "transcribe":
    case "transcription":
      return t("Transcription");
    case "tool":
      return t("Tools");
    case "compression":
      return t("Context Summary");
    case "summary":
    case "summarize":
    case "compress":
      return t("Summaries");
    case "":
      return t("Other");
    default:
      return key;
  }
}

function Balance({ usage, t }: { readonly usage: AiUsage; readonly t: T }) {
  const b = usage.balance;
  const excess = b.limit === undefined ? 0 : Number(b.spent) + Number(b.held) + Number(b.pending) - Number(b.limit);
  return (
    <>
      <div className="sv-ai-head">
        <b>{b.available === undefined ? t("Service Limits") : t("{amount} available", { amount: dollars(b.available) })}</b>
        <span>
          {t("Resets {date}", {
            date: fmt.dateTime(Number(usage.renews), {
              year: "numeric",
              month: "short",
              day: "numeric",
              hour: "numeric",
              minute: "2-digit",
              timeZone: "UTC",
              timeZoneName: "short",
            }),
          })}
        </span>
      </div>
      <dl className="sv-ai-balance">
        {b.limit !== undefined ? (
          <div>
            <dt>{t("Monthly Budget")}</dt>
            <dd>{dollars(b.limit)}</dd>
          </div>
        ) : null}
        <div>
          <dt>{t("Spent This Month")}</dt>
          <dd>{dollars(b.spent)}</dd>
        </div>
        {Number(b.held) > 0 ? (
          <div>
            <dt>{t("Reserved")}</dt>
            <dd>{dollars(b.held)}</dd>
          </div>
        ) : null}
        {Number(b.pending) > 0 ? (
          <div>
            <dt>{t("Unconfirmed")}</dt>
            <dd>{dollars(b.pending)}</dd>
          </div>
        ) : null}
        {b.source && b.source !== "service" ? (
          <div>
            <dt>{t("Source")}</dt>
            <dd>{name(t, b.source)}</dd>
          </div>
        ) : null}
        {Number(b.extra) > 0 && Number(b.limit) > 0 ? (
          <div>
            <dt>{t("Credit")}</dt>
            <dd>{dollars(b.extra ?? 0)}</dd>
          </div>
        ) : null}
        {excess > 0 ? (
          <div>
            <dt>{t("Over Budget")}</dt>
            <dd>{dollars(excess)}</dd>
          </div>
        ) : null}
      </dl>
      {Number(b.pending) > 0 ? (
        <p>
          {b.limit === undefined
            ? t("Unconfirmed amounts are excluded from spending. No action needed.")
            : t("Unconfirmed amounts count toward this month’s budget but are excluded from spending. No action needed.")}
        </p>
      ) : null}
      {b.cityFull ? <p role="status">{t("The citywide budget is used up. New spending is paused.")}</p> : null}
    </>
  );
}

function groupSummary(t: T, item: AiUsage["groups"][number], entries: AiUsage["entries"]) {
  const older = entries.filter(
    (row) =>
      row.service === item.key &&
      row.reason === "migration" &&
      row.purpose === "transcription" &&
      row.state === "pending" &&
      Number(row.ceiling) > 0 &&
      Number(row.units) > 0,
  );
  const amount = older.reduce((sum, row) => sum + Number(row.ceiling), 0);
  const seconds = older.reduce((sum, row) => sum + Number(row.units), 0);
  const imported = amount > 0 && amount <= Number(item.pending);
  const rest = Number(item.pending) - (imported ? amount : 0);
  return [
    imported
      ? t("Earlier transcription total · {duration} · {amount} unconfirmed", {
          duration: t("{h} hr {m} min {s} sec", { h: Math.floor(seconds / 3600), m: Math.floor(seconds / 60) % 60, s: seconds % 60 }),
          amount: dollars(amount),
        })
      : t("{n, plural, one {# attempt} other {# attempts}}", { n: Number(item.attempts) }),
    Number(item.held) > 0 ? t("{amount} reserved", { amount: dollars(item.held) }) : "",
    rest > 0 ? t("{amount} unconfirmed", { amount: dollars(rest) }) : "",
    Number(item.failed) > 0 ? t("{amount} on unsuccessful attempts", { amount: dollars(item.failed) }) : "",
  ]
    .filter(Boolean)
    .join(" · ");
}

function taskName(t: T, key: string) {
  return /^[a-f0-9-]{32,}$/i.test(key) ? t("Task {reference}", { reference: key.slice(0, 10) }) : name(t, key);
}

function stepName(t: T, key: string) {
  return /^\d+$/.test(key) ? t("Step {n}", { n: Number(key) }) : /^[a-f0-9]{32,}$/i.test(key) ? key.slice(0, 10) : key;
}

function unitsOf(t: T, entry: AiUsage["entries"][number]) {
  const n = Number(entry.units ?? 0);
  if (n <= 0) return;
  if (entry.purpose === "transcribe" || entry.purpose === "transcription") return t("Seconds · {n}", { n });
  if (entry.purpose === "ai" && entry.service === "zutalk" && entry.reason === "migration") return t("Requests · {n}", { n });
  if (entry.purpose === "live") return t("Channel seconds · {n}", { n });
  if (entry.purpose === "image") return t("Images · {n}", { n });
  if (entry.purpose === "search") return t("Searches · {n}", { n });
}

function Charge({ entry, t }: { readonly entry: AiUsage["entries"][number]; readonly t: T }) {
  const units = unitsOf(t, entry);
  const imported = entry.reason === "migration";
  const overhead =
    Number(entry.requestBytes ?? 0) -
    [entry.messageBytes, entry.definitionBytes, entry.resultBytes, entry.imageBytes].reduce<number>(
      (total, n) => total + Number(n ?? 0),
      0,
    );
  const unknown = entry.cost === undefined && Number(entry.ceiling) === 0 && (entry.state === "pending" || entry.state === "held");
  const label =
    entry.state === "void"
      ? t("No Charge")
      : entry.state === "pending"
        ? t("Unconfirmed")
        : entry.state === "held"
          ? t("Reserved")
          : entry.failed
            ? t("Unsuccessful")
            : entry.estimated
              ? t("Estimated")
              : t("Spent");
  return (
    <li>
      <details>
        <summary>
          {imported
            ? `${t("Imported Usage")} · ${name(t, entry.service)}`
            : fmt.dateTime(Number(entry.at), {
                month: "numeric",
                day: "numeric",
                hour: "numeric",
                minute: "2-digit",
                timeZone: "UTC",
              })}{" "}
          · {name(t, entry.purpose)} · {label} <b>{unknown ? t("Amount unknown") : dollars(entry.cost ?? entry.ceiling)}</b>
        </summary>
        {!imported ? (
          <span>
            {[name(t, entry.service), entry.bot, entry.task && taskName(t, entry.task), stepName(t, entry.step)]
              .filter(Boolean)
              .join(" · ")}
          </span>
        ) : null}
        {imported && entry.state === "pending" && Number(entry.ceiling) > 0 ? (
          <span>{t("This earlier amount is unconfirmed and excluded from spending.")}</span>
        ) : null}
        {entry.taskRef ? <span>{t("Task reference {reference}", { reference: entry.taskRef })}</span> : null}
        {entry.estimatedCost !== undefined ? <span>{t("Estimate {amount}", { amount: dollars(entry.estimatedCost) })}</span> : null}
        {entry.reason === "fallback" ? (
          <span>{t("Alternate Service")}</span>
        ) : entry.reason === "retry" || entry.reason === "compatibility" ? (
          <span>{t("Retry")}</span>
        ) : null}
        {Number(entry.input) > 0 || Number(entry.output) > 0 ? (
          <span>{t("{input} input · {output} output", { input: Number(entry.input ?? 0), output: Number(entry.output ?? 0) })}</span>
        ) : null}
        {Number(entry.read) > 0 || Number(entry.write) > 0 ? (
          <span>{t("{read} cached · {write} stored", { read: Number(entry.read ?? 0), write: Number(entry.write ?? 0) })}</span>
        ) : null}
        {units ? <span>{units}</span> : null}
        {Number(entry.reasoning) > 0 ? <span>{t("Reasoning tokens · {n}", { n: Number(entry.reasoning) })}</span> : null}
        {entry.requestBytes !== undefined ? (
          <details className="sv-ai-input">
            <summary>{t("Request size · {bytes} bytes", { bytes: Number(entry.requestBytes) })}</summary>
            {[
              [t("Messages"), entry.messageBytes],
              [t("Tool Results"), entry.resultBytes],
              [t("Tool Definitions"), entry.definitionBytes],
              [t("Encoded Images"), entry.imageBytes],
              [t("Other request data"), overhead],
            ].map(([label, size]) =>
              Number(size) > 0 ? (
                <span key={String(label)}>
                  {label} · {t("{bytes} bytes", { bytes: Number(size) })}
                </span>
              ) : null,
            )}
          </details>
        ) : null}
      </details>
    </li>
  );
}

export function AiUsagePanel({ read, t }: { readonly read: NonNullable<ServicesProps["aiUsage"]>; readonly t: T }): ReactNode {
  const [query, setQuery] = useState<AiUsageQuery>({ group: "service" });
  const [result, setResult] = useState<{ query: AiUsageQuery; data?: AiUsage }>();
  useEffect(() => {
    let live = true;
    read(query).then(
      (data) => {
        if (live) setResult({ query, data });
      },
      () => {
        if (live) setResult({ query });
      },
    );
    return () => {
      live = false;
    };
  }, [query, read]);
  const usage = result?.query === query ? result.data : undefined;
  const month = Number(usage?.month ?? 0);
  const date = new Date(Number(usage?.now ?? 0));
  const current = date.getUTCFullYear() * 12 + date.getUTCMonth();
  const monthLabel = fmt.dateTime(Date.UTC(Math.floor(month / 12), month % 12, 1), { year: "numeric", month: "long", timeZone: "UTC" });
  const group = query.group ?? "service";
  const next = usage?.nextCursor;
  const taskTotal = usage?.taskTotal;
  const showMonth = (month: number) => setQuery({ group, month, ...(query.task === undefined ? {} : { task: query.task }) });
  return (
    <section className="sv-ai-usage" aria-label={t("AI Usage")}>
      <div className="sv-ai-head">
        <h3>{t("AI Usage")}</h3>
        <Button variant="ghost" onClick={() => setQuery({ ...query })}>
          {t("Refresh")}
        </Button>
      </div>
      {result?.query !== query ? (
        <SectionSkeleton variant="rows" rows={3} label={t("AI Usage")} />
      ) : !usage ? (
        <p role="alert">{t("Couldn’t load AI usage.")}</p>
      ) : (
        <>
          <Balance usage={usage} t={t} />
          <div className="sv-ai-tools">
            <select aria-label={t("Group By")} value={group} onChange={(e) => setQuery({ group: e.target.value, month })}>
              <option value="service">{t("Services")}</option>
              <option value="bot">{t("Bots")}</option>
              <option value="task">{t("Tasks")}</option>
              <option value="purpose">{t("Purpose")}</option>
              <option value="day">{t("Day")}</option>
              <option value="step">{t("Steps")}</option>
              <option value="group">{t("Requests")}</option>
              <option value="detail">{t("Charges")}</option>
            </select>
            <div className="sv-ai-month">
              <Button variant="ghost" aria-label={t("Previous Month")} onClick={() => showMonth(month - 1)}>
                ‹
              </Button>
              <b>{t("{month} (UTC)", { month: monthLabel })}</b>
              <Button variant="ghost" aria-label={t("Next Month")} disabled={month >= current} onClick={() => showMonth(month + 1)}>
                ›
              </Button>
            </div>
          </div>
          {query.task !== undefined ? (
            <div className="sv-ai-head">
              <Button variant="ghost" onClick={() => setQuery({ group: "task", month })}>
                {t("All Tasks")}
              </Button>
              <b>{taskName(t, query.task)}</b>
            </div>
          ) : null}
          {taskTotal ? (
            <div className="sv-ai-head">
              <div>
                <b>{t("Task spending across all months")}</b>
                <span>
                  {[
                    t("{n, plural, one {# attempt} other {# attempts}}", { n: Number(taskTotal.attempts) }),
                    Number(taskTotal.held) > 0 ? t("{amount} reserved", { amount: dollars(taskTotal.held) }) : "",
                    Number(taskTotal.pending) > 0 ? t("{amount} unconfirmed", { amount: dollars(taskTotal.pending) }) : "",
                    Number(taskTotal.unresolved) > 0
                      ? t("{n, plural, one {# unsettled attempt} other {# unsettled attempts}}", { n: Number(taskTotal.unresolved) })
                      : "",
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
              </div>
              <b>{dollars(taskTotal.spent)}</b>
            </div>
          ) : null}
          <ul className="sv-ai-items">
            {group === "detail"
              ? usage.entries.map((entry) => <Charge key={entry.id} entry={entry} t={t} />)
              : usage.groups.map((item) => (
                  <li key={item.key}>
                    <div className="sv-ai-head">
                      {group === "task" ? (
                        <Button variant="ghost" data-usage-task="" onClick={() => setQuery({ group: "detail", month, task: item.key })}>
                          {taskName(t, item.key)} ›
                        </Button>
                      ) : (
                        <b>
                          {group === "bot"
                            ? item.key || t("No Bot")
                            : group === "step" && item.key
                              ? stepName(t, item.key)
                              : name(t, item.key)}
                        </b>
                      )}
                      <b>
                        {dollars(item.spent)}
                        {group === "service" && Number(usage.monthSpent) > 0
                          ? ` · ${fmt.number(Number(item.spent) / Number(usage.monthSpent), { style: "percent", maximumFractionDigits: 1 })}`
                          : ""}
                      </b>
                    </div>
                    <span>{groupSummary(t, item, group === "service" ? usage.entries : [])}</span>
                  </li>
                ))}
          </ul>
          {!(group === "detail" ? usage.entries.length : usage.groups.length) ? <p>{t("No charges this month.")}</p> : null}
          {query.cursor !== undefined || next !== undefined ? (
            <div className="sv-ai-tools">
              {query.cursor !== undefined ? <Button onClick={() => showMonth(month)}>{t("First Page")}</Button> : null}
              {next !== undefined ? <Button onClick={() => setQuery({ ...query, month, cursor: next })}>{t("Next Page")}</Button> : null}
            </div>
          ) : null}
        </>
      )}
    </section>
  );
}
