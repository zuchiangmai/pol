import { fmt } from "@pol/ui/helpers";
import { Sheet } from "@pol/ui-kit/sheet";
import { type ReactNode, useCallback, useEffect, useState } from "react";
import { type EmbassyQuota, nativeOf, type QuotaGrant, type QuotaMeter, type QuotaPerson, type QuotaPersonRow, shownIn } from "../quota.ts";
import { AiBudgetPanel, parseBudget } from "./ai-budgets.tsx";
import { acct, Face, Head, Ico, SOCIAL_NAMES } from "./parts.tsx";
import type { Desk, EmbassyProps, Names, T } from "./types.ts";

function unitWord(t: T, unit: string): string {
  switch (unit) {
    case "tokens":
      return t("tokens", { $ctx: "Quota unit: tokens of an AI model" });
    case "seconds":
      return t("minutes", { $ctx: "Quota unit: minutes of audio" });
    case "images":
      return t("images", { $ctx: "Quota unit: generated pictures" });
    case "posts":
      return t("posts", { $ctx: "Quota unit: posts to a social platform" });
    case "shots":
      return t("screenshots", { $ctx: "Quota unit: screenshots of web pages" });
    case "calls":
      return t("calls", { $ctx: "Quota unit: calls to a service" });
    case "bytes":
      return "MB";
    case "usd-micros":
      return t("US dollars", { $ctx: "Quota unit: money, in US dollars" });
    default:
      return unit;
  }
}

function amountIn(t: T, n: number, unit: string): string {
  switch (unit) {
    case "tokens":
      return t("{n} tokens", { n: fmt.number(n, { notation: "compact", maximumFractionDigits: 1 }) });
    case "seconds":
      return t("{n} min", { n: fmt.number(n / 60, { maximumFractionDigits: 1 }), $ctx: "Quota amount: minutes of audio" });
    case "images":
      return t("{n, plural, one {# image} other {# images}}", { n });
    case "posts":
      return t("{n, plural, one {# post} other {# posts}}", { n });
    case "shots":
      return t("{n, plural, one {# screenshot} other {# screenshots}}", { n });
    case "calls":
      return t("{n, plural, one {# call} other {# calls}}", { n });
    case "bytes":
      return n === 0 ? fmt.number(0, { style: "unit", unit: "megabyte", unitDisplay: "short" }) : fmt.bytes(n);
    case "usd-micros":
      if (n === Number.MAX_SAFE_INTEGER) return t("Service Limits");
      return fmt.number(n / 1_000_000, { style: "currency", currency: "USD", currencyDisplay: "narrowSymbol", maximumFractionDigits: 6 });
    default:
      return `${fmt.number(n)} ${unit}`;
  }
}

const SHADES = 6;
const FILTERS = ["all", "full", "granted", "visitors"] as const;
type Filter = (typeof FILTERS)[number];
const DID = /^did:[a-z]+:[a-zA-Z0-9._:%-]*[a-zA-Z0-9._-]$/;

function meterName(t: T, m: Pick<QuotaMeter, "key" | "service" | "id" | "label">): string {
  switch (m.key) {
    case "ai.spend":
      return t("AI Spending");
    case "ai.tokens":
      return t("AI Chat & Translation", { $ctx: "Quota: the city's AI service, counted in tokens" });
    case "stt.audio":
      return t("Transcription", { $ctx: "Quota: speech-to-text, counted in minutes of audio" });
    case "art.images":
      return t("Image Generation", { $ctx: "Quota: pictures made by the image service" });
    case "shot.shots":
      return t("Web Screenshots", { $ctx: "Quota: screenshots of web pages taken by the server" });
    case "garden.records":
      return t("Storage", { $ctx: "Quota: what a person keeps on the city's server, in bytes" });
    case "zutalk.money":
      return t("ZuTalk Captions", { $ctx: "Quota: what ZuTalk's live captions and transcription cost a person a month" });
    case "zutalk.live":
      return t("ZuTalk Caption Sessions", { $ctx: "Quota: live caption sessions ZuTalk starts for a person a day" });
    case "zutalk.ai":
      return t("ZuTalk AI", { $ctx: "Quota: AI calls ZuTalk makes for a person a day" });
  }
  if (m.id === "posts" && m.service in SOCIAL_NAMES) {
    return t("{name} Posts", { name: SOCIAL_NAMES[m.service as keyof typeof SOCIAL_NAMES], $ctx: "Quota: posts to a social platform" });
  }
  return m.label;
}

const windowWord = (t: T, w: string): string =>
  w === "day"
    ? t("Daily", { $ctx: "Quota period: the count starts again every day" })
    : w === "month"
      ? t("Monthly", { $ctx: "Quota period: the count starts again every month" })
      : t("Total", { $ctx: "Quota period: the count never starts again" });

const nowWord = (t: T, w: string): string =>
  w === "day"
    ? t("Today", { $ctx: "Quota: the count of today" })
    : w === "month"
      ? t("This Month", { $ctx: "Quota: the count of this month" })
      : t("Total", { $ctx: "Quota period: the count never starts again" });

const money = (micros: number | undefined): string =>
  micros === undefined ? "—" : fmt.number(micros / 1_000_000, { style: "currency", currency: "USD", currencyDisplay: "narrowSymbol" });

const share = (used: number, of: number | undefined): number => (of === undefined || of <= 0 ? 0 : Math.min(100, (used / of) * 100));

function Bar({ used, of, full }: { readonly used: number; readonly of: number | undefined; readonly full?: boolean }): ReactNode {
  const p = share(used, of);
  return (
    <span className="em-qbar" aria-hidden="true">
      <i className={full || p >= 90 ? "attn" : ""} style={{ width: `${p}%` }} />
    </span>
  );
}

function Seg({ desk, people, budgets }: { readonly desk: Desk; readonly people: boolean; readonly budgets: boolean }): ReactNode {
  const { t, base, props } = desk;
  const tabs: readonly (readonly [string, string, boolean])[] = [
    [`${base}/quota`, t("Services", { $ctx: "Quota view: one row per metered service" }), !people && !budgets],
    [`${base}/quota/people`, t("Residents"), people],
    ...(props.aiBudgets ? [[`${base}/quota/budgets`, t("AI Budgets"), budgets] as const] : []),
  ];
  return (
    <div
      className="em-qseg"
      role="tablist"
      aria-label={t("Quota", { $ctx: "Embassy settings: how much of each city service each person may use, and what it cost" })}
    >
      {tabs.map(([href, label, on]) => (
        <a
          key={href}
          role="tab"
          aria-selected={on}
          href={href}
          className={on ? "on" : ""}
          data-replace=""
          onClick={(ev) => {
            if (ev.defaultPrevented || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey || ev.button !== 0) return;
            ev.preventDefault();
            props.go(href, { replace: true });
          }}
        >
          {label}
        </a>
      ))}
    </div>
  );
}

export function QuotaPage({
  desk,
  item,
  personDid = "",
}: {
  readonly desk: Desk;
  readonly item: string;
  readonly personDid?: string;
}): ReactNode {
  const { t, props } = desk;
  const q = props.useQuota((s) => s);
  const { aiBudgets, previewAiBudget, setAiBudget } = props;
  const budgets = item === "budgets" && !!aiBudgets;
  const read = props.readQuota;
  const [trouble, setTrouble] = useState("");
  const ask = useCallback((): void => {
    setTrouble("");
    read().catch((err: unknown) => setTrouble(err instanceof Error ? err.message : String(err)));
  }, [read]);
  useEffect(() => {
    if (!budgets) ask();
  }, [ask, budgets]);
  const people = item === "people";
  if (budgets && previewAiBudget && setAiBudget) {
    return (
      <div className="em-quota">
        <Head title={t("AI Budgets")}>
          <Seg desk={desk} people={false} budgets />
        </Head>
        <AiBudgetPanel key={`${desk.c.id}:${desk.me}`} desk={desk} q={q} api={{ aiBudgets, previewAiBudget, setAiBudget }} />
      </div>
    );
  }
  const resets = Date.UTC(
    new Date(q.now || Date.now()).getUTCFullYear(),
    new Date(q.now || Date.now()).getUTCMonth(),
    new Date(q.now || Date.now()).getUTCDate() + 1,
  );
  const sub = `${fmt.dateTime(q.now || Date.now(), { year: "numeric", month: "long" })} · ${t("Daily quotas start again at {time}", { time: fmt.time(resets) })}`;
  return (
    <div className="em-quota">
      <Head title={t("Quota", { $ctx: "Embassy settings: how much of each city service each person may use, and what it cost" })} sub={sub}>
        <Seg desk={desk} people={people} budgets={false} />
      </Head>
      {trouble !== "" && !q.answered ? (
        <div className="em-quiet em-qtrouble">
          <p>{trouble}</p>
          <button type="button" className="em-b sm" onClick={ask}>
            {t("Try Again")}
          </button>
        </div>
      ) : !q.answered && q.offered ? (
        <p className="em-quiet">{t("Loading…")}</p>
      ) : !q.offered ? (
        <p className="em-quiet">{t("This server doesn’t count quotas.")}</p>
      ) : people ? (
        <PeopleView desk={desk} q={q} initialDid={personDid} />
      ) : (
        <ServicesView desk={desk} q={q} />
      )}
    </div>
  );
}

function ServicesView({ desk, q }: { readonly desk: Desk; readonly q: EmbassyQuota }): ReactNode {
  const { t, base, props } = desk;
  const spent = q.meters.filter((m) => (m.monthMicros ?? 0) > 0);
  const fullPeople = q.people.filter((p) => p.full.length > 0);
  const fullBy = q.meters.filter((m) => m.full > 0);
  const grantees = q.people.filter((p) => p.grants > 0);
  const residents = grantees.filter((p) => p.resident).length;
  const editable = (m: QuotaMeter): boolean => m.editable && !desk.closed;
  const openLimit = (m: QuotaMeter) => () => desk.open({ kind: "quotaLimit", meter: m.key });
  return (
    <div className="em-stack">
      <section className="em-qcards">
        <div className="em-card em-qspend">
          <div className="em-qfig">
            <span>{t("Spent This Month", { $ctx: "Quota: what the city's services cost this month" })}</span>
            <b>{money(q.monthMicros)}</b>
          </div>
          {spent.length ? (
            <>
              <span className="em-qstack" aria-hidden="true">
                {spent.map((m, i) => (
                  <i key={m.key} className={`em-qc${i % SHADES}`} style={{ flexGrow: m.monthMicros ?? 0 }} />
                ))}
              </span>
              <ul className="em-qkey">
                {spent.map((m, i) => (
                  <li key={m.key}>
                    <i className={`em-qc${i % SHADES}`} />
                    {meterName(t, m)} {money(m.monthMicros)}
                  </li>
                ))}
              </ul>
            </>
          ) : (
            <p className="em-quiet">{t("No service has cost anything this month.")}</p>
          )}
        </div>
        <a
          className="em-card em-qfig em-plain"
          href={`${base}/quota/people`}
          onClick={(ev) => {
            if (ev.defaultPrevented || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey || ev.button !== 0) return;
            ev.preventDefault();
            props.go(`${base}/quota/people`, { replace: true });
          }}
        >
          <span>{t("At Limit Today", { $ctx: "Quota: people who used up a quota" })}</span>
          <b className={fullPeople.length ? "attn" : ""}>{t("{n, plural, one {# person} other {# people}}", { n: fullPeople.length })}</b>
          {fullBy.length ? <i>{fullBy.map((m) => `${meterName(t, m)} ${fmt.number(m.full)}`).join(" · ")}</i> : null}
        </a>
        <div className="em-card em-qfig">
          <span>{t("Extra Quota in Effect", { $ctx: "Quota: grants coordinators gave that have not ended" })}</span>
          <b>{t("{n, plural, one {# grant} other {# grants}}", { n: q.grants })}</b>
          {grantees.length ? (
            <i>
              {t("{residents, plural, one {# resident} other {# residents}} · {visitors, plural, one {# visitor} other {# visitors}}", {
                residents,
                visitors: grantees.length - residents,
              })}
            </i>
          ) : null}
        </div>
      </section>
      <section className="em-card em-flush em-qtable">
        <table>
          <thead>
            <tr>
              <th>{t("Service", { $ctx: "Quota table column: the metered service" })}</th>
              <th>{t("Period", { $ctx: "Quota table column: daily, monthly or total" })}</th>
              <th>{t("Per Person", { $ctx: "Quota table column: what one person may use" })}</th>
              <th className="em-qwide">
                {t("City Use", { $ctx: "Quota table column: what the whole city used, against the city's limit" })}
              </th>
              <th>{t("At Limit", { $ctx: "Quota table column: people who used up this quota" })}</th>
              <th className="num">{t("This Month", { $ctx: "Quota table column: what this service cost this month" })}</th>
              <th>
                <span className="em-sr">{t("Actions")}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {q.meters.map((m) => (
              <tr key={m.key} data-meter={m.key}>
                <td>
                  <b>{meterName(t, m)}</b>
                  <span className="m">{t("Unit: {unit}", { unit: unitWord(t, m.unit) })}</span>
                </td>
                <td>{windowWord(t, m.window)}</td>
                <td className="num">{amountIn(t, m.perPerson, m.unit)}</td>
                <td>
                  <span className="num em-qof">
                    {amountIn(t, m.cityUsed, m.unit)}
                    <span>
                      {" / "}
                      {m.perCity === undefined
                        ? t("No limit", { $ctx: "Quota: the city as a whole has no limit" })
                        : amountIn(t, m.perCity, m.unit)}
                    </span>
                  </span>
                  <Bar used={m.cityUsed} of={m.perCity} />
                </td>
                <td className={`num${m.full ? " attn" : ""}`}>{t("{n, plural, one {# person} other {# people}}", { n: m.full })}</td>
                <td className="num">{money(m.monthMicros)}</td>
                <td className="end">
                  {editable(m) ? (
                    <button type="button" className="em-b sm" onClick={openLimit(m)}>
                      {t("Change Limit", { $ctx: "Button: change a quota's limits" })}
                    </button>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <ul className="em-qlist">
          {q.meters.map((m) => (
            <li key={m.key} data-meter={m.key}>
              <button type="button" disabled={!editable(m)} onClick={openLimit(m)}>
                <span className="grow">
                  <span className="em-qhead">
                    <b>{meterName(t, m)}</b>
                    <span className="m">
                      {windowWord(t, m.window)} · {t("{amount} each", { amount: amountIn(t, m.perPerson, m.unit) })}
                    </span>
                  </span>
                  <span className="em-qof num">
                    {t("City {used} / {limit}", {
                      used: amountIn(t, m.cityUsed, m.unit),
                      limit:
                        m.perCity === undefined
                          ? t("No limit", { $ctx: "Quota: the city as a whole has no limit" })
                          : amountIn(t, m.perCity, m.unit),
                    })}
                    {m.full ? (
                      <b className="attn"> · {t("{n, plural, one {# person at limit} other {# people at limit}}", { n: m.full })}</b>
                    ) : null}
                  </span>
                  <Bar used={m.cityUsed} of={m.perCity} />
                </span>
                {editable(m) ? <Ico name="right" size={16} /> : null}
              </button>
            </li>
          ))}
        </ul>
      </section>
      {q.meters.some((m) => m.service === "zutalk") ? (
        <p className="em-quiet">{t("ZuTalk shows and gives the same ZuTalk quotas; both read the same counts.")}</p>
      ) : null}
    </div>
  );
}

const whoWord = (t: T, desk: Desk, did: string, resident: boolean): string =>
  desk.c.coords.has(did)
    ? t("Coordinator")
    : resident
      ? t("Resident")
      : t("Visitor", { $ctx: "Quota: someone with a count who is not a resident" });

function PeopleView({
  desk,
  q,
  initialDid = "",
}: {
  readonly desk: Desk;
  readonly q: EmbassyQuota;
  readonly initialDid?: string;
}): ReactNode {
  const { t, names, props } = desk;
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [prevInitialDid, setPrevInitialDid] = useState(initialDid);
  const [picked, setPicked] = useState(initialDid);
  if (initialDid !== prevInitialDid) {
    setPrevInitialDid(initialDid);
    if (initialDid) setPicked(initialDid);
  }
  const readPerson = props.readQuotaPerson;
  const toast = props.toast;
  useEffect(() => {
    if (picked) void readPerson(picked).catch((err: unknown) => toast(err instanceof Error ? err.message : String(err), true));
  }, [picked, readPerson, toast]);
  const needle = query.trim().toLowerCase();
  const byMeter = new Map(q.meters.map((m) => [m.key, m]));
  const shown = q.people.filter(
    (p) =>
      (filter === "all" || (filter === "full" ? p.full.length > 0 : filter === "granted" ? p.grants > 0 : !p.resident)) &&
      (!needle || p.did.toLowerCase().includes(needle) || names.of(p.did).toLowerCase().includes(needle)),
  );
  const pasted = DID.test(query.trim()) && !q.people.some((p) => p.did === query.trim()) ? query.trim() : "";
  const chips: readonly (readonly [Filter, string])[] = [
    ["all", t("All")],
    ["full", t("At Limit", { $ctx: "Quota filter: people who used up a quota" })],
    ["granted", t("With Extra Quota", { $ctx: "Quota filter: people with a grant in effect" })],
    ["visitors", t("Visitors", { $ctx: "Filter: non-resident visitors associated with city services or gardens" })],
  ];
  const person = q.person?.did === picked ? q.person : undefined;
  return (
    <div className="em-split em-qsplit" data-item={picked ? "1" : ""}>
      <div className="em-listcol">
        <div className="em-card em-flush">
          <div className="em-tools em-qtools">
            <label className="em-search">
              <Ico name="search" size={18} />
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={t("Search by name or DID")}
                aria-label={t("Search by name or DID")}
              />
            </label>
            <div className="em-chips">
              {chips.map(([k, label]) => (
                <button
                  key={k}
                  type="button"
                  className={`em-chip${filter === k ? " on" : ""}`}
                  aria-pressed={filter === k}
                  onClick={() => setFilter(k)}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
          <ul className="em-rows em-pad em-qpeople">
            {pasted ? (
              <li>
                <button type="button" className={picked === pasted ? "on" : ""} onClick={() => setPicked(pasted)}>
                  <Face id={pasted} size={36} />
                  <span className="grow">
                    <b>{acct(pasted)}</b>
                    <span className="m">{t("Visitor", { $ctx: "Quota: someone with a count who is not a resident" })}</span>
                  </span>
                  <Ico name="right" size={16} />
                </button>
              </li>
            ) : null}
            {shown.map((p) => (
              <PersonRow key={p.did} desk={desk} p={p} on={picked === p.did} pick={() => setPicked(p.did)} names={names} meters={byMeter} />
            ))}
            {!shown.length && !pasted ? <li className="em-quiet">{t("No one matches.")}</li> : null}
          </ul>
        </div>
      </div>
      {picked ? (
        <PersonDetail key={picked} desk={desk} q={q} did={picked} person={person} close={() => setPicked("")} />
      ) : (
        <aside className="em-card em-detail">
          <p className="em-quiet">{t("Choose someone to see their quota.")}</p>
        </aside>
      )}
    </div>
  );
}

function PersonRow({
  desk,
  p,
  on,
  pick,
  names,
  meters,
}: {
  readonly desk: Desk;
  readonly p: QuotaPersonRow;
  readonly on: boolean;
  readonly pick: () => void;
  readonly names: Names;
  readonly meters: ReadonlyMap<string, QuotaMeter>;
}): ReactNode {
  const { t } = desk;
  const full = p.full.map((k) => meters.get(k)).filter((m) => m !== undefined);
  return (
    <li>
      <button type="button" className={on ? "on" : ""} aria-current={on ? "true" : undefined} onClick={pick}>
        <Face id={p.did} size={36} />
        <span className="grow">
          <b>{names.of(p.did)}</b>
          <span className="m">
            {whoWord(t, desk, p.did, p.resident)}
            {p.grants ? ` · ${t("With Extra Quota", { $ctx: "Quota filter: people with a grant in effect" })}` : ""}
          </span>
        </span>
        {full.length ? <span className="em-qhit">{full.map((m) => meterName(t, m)).join("、")}</span> : null}
        <span className="num em-qmoney">{money(p.monthMicros)}</span>
      </button>
    </li>
  );
}

function PersonDetail({
  desk,
  q,
  did,
  person,
  close,
}: {
  readonly desk: Desk;
  readonly q: EmbassyQuota;
  readonly did: string;
  readonly person: QuotaPerson | undefined;
  readonly close: () => void;
}): ReactNode {
  const { t, names, props, me, closed } = desk;
  const row = q.people.find((p) => p.did === did);
  const resident = person?.resident ?? row?.resident ?? false;
  const meters = new Map(q.meters.map((m) => [m.key, m]));
  const counted = (person?.meters ?? []).filter((u) => meters.has(u.key));
  return (
    <aside className="em-card em-detail em-qperson" aria-label={t("Quota of {name}", { name: names.of(did) })}>
      <div className="em-dtop">
        <button type="button" className="em-back" onClick={close}>
          <Ico name="left" size={18} />
          {t("Residents")}
        </button>
        <button type="button" className="em-x" aria-label={t("Close")} onClick={close}>
          <Ico name="x" size={18} />
        </button>
      </div>
      <div className="em-who-big">
        <Face id={did} size={44} />
        <span>
          <b>{names.of(did)}</b>
          <span className="m num">
            {whoWord(t, desk, did, resident)} · {t("Spent this month {amount}", { amount: money(row?.monthMicros ?? 0) })}
          </span>
        </span>
      </div>
      {!person ? (
        <p className="em-quiet">{t("Loading…")}</p>
      ) : (
        <ul className="em-qmeters">
          {counted.map((u) => {
            const m = meters.get(u.key) as QuotaMeter;
            return (
              <li key={u.key} data-meter={u.key} className={u.full ? "full" : ""}>
                <span className="em-qline num">
                  <span className="grow">
                    {meterName(t, m)} <span className="m">· {nowWord(t, m.window)}</span>
                  </span>
                  <b>{amountIn(t, u.used, m.unit)}</b>
                  <span className="m">/ {amountIn(t, u.limit, m.unit)}</span>
                </span>
                <Bar used={u.used} of={u.limit} full={u.full} />
              </li>
            );
          })}
        </ul>
      )}
      {closed ? null : (
        <div className="em-qacts">
          <button type="button" className="em-b primary" disabled={!person} onClick={() => desk.open({ kind: "quotaGrant", did })}>
            {t("Give Extra Quota", { $ctx: "Button: give a person more of a quota for a while" })}
          </button>
          <button
            type="button"
            className="em-b"
            disabled={!person}
            onClick={desk.run(async () => {
              await props.resetQuota(did);
              props.toast(t("Today’s use was cleared."));
            })}
          >
            {t("Clear Today’s Use", { $ctx: "Button: set a person's count of the current period back to zero" })}
          </button>
          <button type="button" className="em-b ghost" onClick={() => props.go(`/who/${encodeURIComponent(did)}`)}>
            {t("Manage in who")}
          </button>
        </div>
      )}
      {person?.grants.length ? (
        <div className="em-qgrants">
          <b>{t("Extra Quota", { $ctx: "Quota: grants a person holds" })}</b>
          <ul className="em-rows">
            {person.grants.map((g) => (
              <GrantRow
                key={g.id}
                desk={desk}
                g={g}
                m={meters.get(`${g.service}.${g.meter}`)}
                mine={g.by === me}
                ended={g.until <= q.now}
                names={names}
              />
            ))}
          </ul>
        </div>
      ) : null}
    </aside>
  );
}

function GrantRow({
  desk,
  g,
  m,
  mine,
  ended,
  names,
}: {
  readonly desk: Desk;
  readonly g: QuotaGrant;
  readonly m: QuotaMeter | undefined;
  readonly mine: boolean;
  readonly ended: boolean;
  readonly names: Names;
}): ReactNode {
  const { t, props, closed } = desk;
  const name = m ? meterName(t, m) : `${g.service}.${g.meter}`;
  return (
    <li className={ended ? "em-qended" : undefined}>
      <span className="grow">
        <span className="em-qline">
          {name} <b className="num">+{m ? amountIn(t, g.amount, m.unit) : fmt.number(g.amount)}</b>
          {m ? <span className="m"> · {windowWord(t, m.window)}</span> : null}
        </span>
        <span className="m">
          {ended
            ? t("Ended {date}", { date: fmt.date(g.until), $ctx: "Quota: the day extra quota stopped counting" })
            : t("Until {date}", { date: fmt.date(g.until) })}
          {mine ? "" : ` · ${t("Given by {name}", { name: names.of(g.by) })}`}
        </span>
      </span>
      {mine && !ended && !closed ? (
        <button type="button" className="em-b sm ghost attn" onClick={desk.run(() => props.revokeQuota(g))}>
          {t("Revoke", { $ctx: "Button: take back extra quota a coordinator gave" })}
        </button>
      ) : null}
    </li>
  );
}

interface QuotaSheetProps {
  readonly props: EmbassyProps;
  readonly t: T;
  readonly close: () => void;
}

const said = (err: unknown): string => (err instanceof Error ? err.message : String(err));

export function QuotaLimitSheet({ props, t, close, meter }: QuotaSheetProps & { readonly meter: string }): ReactNode {
  const m = props.useQuota((s) => s.meters.find((x) => x.key === meter));
  const [person, setPerson] = useState(m ? String(shownIn(m.perPerson, m.unit)) : "");
  const [city, setCity] = useState(m?.perCity === undefined ? "" : String(shownIn(m.perCity, m.unit)));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  if (!m) return null;
  const save = async (back: boolean): Promise<void> => {
    const per = Number(person);
    const all = city.trim() === "" ? undefined : Number(city);
    if (!back && (!Number.isFinite(per) || per < 0 || (all !== undefined && (!Number.isFinite(all) || all < 0)))) {
      setErr(t("Enter a number of zero or more."));
      return;
    }
    setBusy(true);
    setErr("");
    try {
      if (back) await props.setQuotaLimit(m.key);
      else await props.setQuotaLimit(m.key, nativeOf(per, m.unit), all === undefined ? undefined : nativeOf(all, m.unit));
      close();
    } catch (e) {
      setBusy(false);
      setErr(said(e));
    }
  };
  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
      title={meterName(t, m)}
      closeLabel={t("Close")}
      closable={!busy}
      {...(err ? { error: err } : {})}
      className="em-sheet"
    >
      <p className="em-sheet-meta">
        {windowWord(t, m.window)} · {t("Unit: {unit}", { unit: unitWord(t, m.unit) })}
      </p>
      <p className="em-sheet-meta">{t("Per person", { $ctx: "Quota limit field: what one person may use" })}</p>
      <input
        className="em-sheet-in em-app-in num"
        type="number"
        inputMode="decimal"
        min="0"
        value={person}
        aria-label={t("Per person", { $ctx: "Quota limit field: what one person may use" })}
        onChange={(e) => setPerson(e.target.value)}
      />
      <p className="em-sheet-meta">
        {t("Whole city (leave empty for no limit)", { $ctx: "Quota limit field: what the whole city may use" })}
      </p>
      <input
        className="em-sheet-in em-app-in num"
        type="number"
        inputMode="decimal"
        min="0"
        value={city}
        aria-label={t("Whole city (leave empty for no limit)", { $ctx: "Quota limit field: what the whole city may use" })}
        onChange={(e) => setCity(e.target.value)}
      />
      <div className="em-sheet-acts">
        <button type="button" className="em-sbtn primary" disabled={busy} onClick={() => void save(false)}>
          {t("Save", { $ctx: "Button: keep the new quota limits" })}
        </button>
        {m.overridden ? (
          <button type="button" className="em-slink" disabled={busy} onClick={() => void save(true)}>
            {t("Use the Server’s Limits", { $ctx: "Button: drop the coordinators' change and go back to the limits the server sets" })}
          </button>
        ) : null}
        <button type="button" className="em-slink" onClick={close}>
          {t("Cancel")}
        </button>
      </div>
      <p className="em-sheet-meta">
        {t("Server default: {person} per person, {city} for the city. The change takes effect at once and is written to the city log.", {
          person: amountIn(t, m.basePerPerson, m.unit),
          city:
            m.basePerCity === undefined
              ? t("No limit", { $ctx: "Quota: the city as a whole has no limit" })
              : amountIn(t, m.basePerCity, m.unit),
        })}
      </p>
    </Sheet>
  );
}

const endOfMonth = (now: number): string => {
  const d = new Date(now);
  const last = new Date(d.getFullYear(), d.getMonth() + 1, 0);
  return `${last.getFullYear()}-${String(last.getMonth() + 1).padStart(2, "0")}-${String(last.getDate()).padStart(2, "0")}`;
};

export function QuotaGrantSheet({
  props,
  t,
  close,
  did,
  names,
  only,
}: QuotaSheetProps & { readonly did: string; readonly names: Names; readonly only?: string | undefined }): ReactNode {
  const meters = props.useQuota((s) => s.meters).filter((m) => !only || m.key === only);
  const [meter, setMeter] = useState(meters[0]?.key ?? "");
  const [amount, setAmount] = useState("");
  const [until, setUntil] = useState(endOfMonth(Date.now()));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const m = meters.find((x) => x.key === meter);
  const give = async (): Promise<void> => {
    const n = Number(amount);
    const end = new Date(`${until}T23:59:59`).getTime();
    if (!m || !Number.isFinite(n) || n <= 0) {
      setErr(t("Enter an amount above zero."));
      return;
    }
    const native = m.key === "ai.spend" ? parseBudget(amount) : nativeOf(n, m.unit);
    if (native === undefined) {
      setErr(t("Enter up to six decimal places in US dollars."));
      return;
    }
    if (!Number.isFinite(end) || end <= Date.now()) {
      setErr(t("Choose a date after today."));
      return;
    }
    setBusy(true);
    setErr("");
    try {
      await props.grantQuota({ to: did, meter: m.key, amount: native, until: end });
      close();
    } catch (e) {
      setBusy(false);
      setErr(said(e));
    }
  };
  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
      title={t("Give Extra Quota", { $ctx: "Button: give a person more of a quota for a while" })}
      closeLabel={t("Close")}
      closable={!busy}
      {...(err ? { error: err } : {})}
      className="em-sheet"
    >
      <p className="em-sheet-say">{t("To {name}", { name: names.of(did) })}</p>
      <p className="em-sheet-meta">{t("Quota", { $ctx: "Grant field: which quota to add to" })}</p>
      <select
        className="em-sheet-in em-app-in"
        value={meter}
        aria-label={t("Quota", { $ctx: "Grant field: which quota to add to" })}
        onChange={(e) => setMeter(e.target.value)}
      >
        {meters.map((x) => (
          <option key={x.key} value={x.key}>
            {meterName(t, x)} · {windowWord(t, x.window)}
          </option>
        ))}
      </select>
      <p className="em-sheet-meta">{m ? t("Amount, in {unit}", { unit: unitWord(t, m.unit) }) : null}</p>
      <input
        className="em-sheet-in em-app-in num"
        type="number"
        inputMode="decimal"
        min="0"
        value={amount}
        aria-label={m ? t("Amount, in {unit}", { unit: unitWord(t, m.unit) }) : ""}
        onChange={(e) => setAmount(e.target.value)}
      />
      <p className="em-sheet-meta">{t("Until", { $ctx: "Grant field: the last day the extra quota counts" })}</p>
      <input
        className="em-sheet-in em-app-in"
        type="date"
        value={until}
        aria-label={t("Until", { $ctx: "Grant field: the last day the extra quota counts" })}
        onChange={(e) => setUntil(e.target.value)}
      />
      <div className="em-sheet-acts">
        <button type="button" className="em-sbtn primary" disabled={busy || !m} onClick={() => void give()}>
          {t("Give", { $ctx: "Button: sign the grant of extra quota" })}
        </button>
        <button type="button" className="em-slink" onClick={close}>
          {t("Cancel")}
        </button>
      </div>
      <p className="em-sheet-meta">{t("You sign the grant; only you can revoke it. It adds to every period until the day ends.")}</p>
    </Sheet>
  );
}
