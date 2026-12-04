import { recordCodeMap, recordSlug } from "@pol/app-kit";
import { Sigil } from "@pol/ui-kit/figures";
import { type ReactNode, useState } from "react";
import { KINDS, type SolaAccountRow, type SolaEvent } from "../model.ts";
import { bindOf, here, Mark, manages, Open, reviews, ruleOf, type Standing, statusAt, statusOf, useRun } from "./common.tsx";
import type { SolaPageProps, SolaProps } from "./face.ts";
import { clock, dayLabel, over, wall, wallFmt } from "./lib/ev.ts";
import { PlaceVenue, useGroup } from "./parts.tsx";
import { Pull } from "./pull.tsx";
import { ResidentSheet } from "./sheets.tsx";

/** What 策展 hands its section's place: which section is open, where it is drawn, the city, its address, the item open. */
export interface SectionOwner {
  readonly place: string;
  readonly city: string;
  readonly base: string;
  readonly item?: string;
}

const KIND = (k: string): string => k.charAt(0).toUpperCase() + k.slice(1);

export function Section(props: SolaPageProps & SectionOwner): ReactNode {
  const { sub, place, city, base, useLayer } = props;
  const b = useLayer((l) => bindOf(l, city));
  const hasFollows = useLayer((l) => (here(l, city) ? l.follows.length > 0 : false));
  const reviewer = useLayer((l) => reviews(l, city));
  const coord = useLayer((l) => manages(l, city));
  const st = useLayer((l) => (bindOf(l, city) ? statusAt(l, city) : null));
  const bad = Object.values(st?.events ?? {}).filter((x) => x.state === "failed").length + (st?.broken ? 1 : 0);
  if (!b && !hasFollows && !coord) return null;
  if (!reviewer && !coord) return null;
  const on = sub === "sola";
  const href = `${base}/sola`;
  if (place === "nav")
    return (
      <a href={href} className={on ? "on" : ""} aria-current={on ? "page" : undefined} {...(sub === "more" ? {} : { "data-replace": "" })}>
        <Mark size={20} />
        <span className="grow">Social Layer</span>
        {bad ? <i className="cu-badge">{bad}</i> : null}
        {sub === "more" ? (
          <span style={{ display: "contents" }}>
            <svg
              viewBox="0 0 24 24"
              width="16"
              height="16"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.9"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
              style={{ flex: "none" }}
            >
              <path d="m9 6 6 6-6 6" />
            </svg>
          </span>
        ) : null}
      </a>
    );
  if (place === "tab")
    return (
      <a href={href} className={on ? "on" : ""} aria-current={on ? "page" : undefined} data-replace="">
        <span className="cu-ti">
          <Mark size={24} />
          {bad ? <i className="cu-badge">{bad}</i> : null}
        </span>
        <span className="cu-tl">Social Layer</span>
      </a>
    );
  if (place !== "pane" || !on) return null;
  return <Pane {...props} />;
}

function Pane(props: SolaPageProps & SectionOwner): ReactNode {
  const { city, item, useLayer, useCity, useStore, actions, group, setRule, toast, t } = props;
  const [run, busy] = useRun(toast);
  const closed = useCity((x) => x.closed !== undefined);
  const storeTab = useStore((s) => s.tab);
  const tab = storeTab || (item === "in" || item === "who" ? item : "out");
  const c = useLayer((l) => (here(l, city) ? l.city : null));
  const b = useLayer((l) => bindOf(l, city));
  const follows = useLayer((l) => (here(l, city) ? l.follows : []));
  const coord = useLayer((l) => manages(l, city));
  const reviewer = useLayer((l) => reviews(l, city));
  const st = useLayer((l) => statusAt(l, city));
  const r = useLayer((l) => ruleOf(l, city));
  const spaces = useLayer((l) => (here(l, city) ? (l.spaces ?? []) : []));
  const img = useGroup(group, b)?.image || "";
  if (!c) return null;
  const selectTab = (next: "out" | "in" | "who"): void => {
    actions.setTab(next);
    if (props.base) props.go(next === "out" ? `${props.base}/sola` : `${props.base}/sola/${next}`, { replace: true });
  };
  if (!b && !follows.length) {
    const held = coord && st?.here && !st.broken ? st.account : null;
    return (
      <>
        <header className="cu-head">
          <h2>Social Layer</h2>
        </header>
        <div className="cu-card sl-empty">
          <p className="cu-quiet">
            {t("Social Layer isn’t connected yet")}
            {held?.name ? ` · ${t("Account {name}", { name: held.name })}` : ""}
          </p>
          {coord && closed ? <p className="cu-to">{t("This city has closed. You can no longer change what it posts.")}</p> : null}
          {coord && !closed ? (
            <a className="cu-b primary" href="/embassy/channels">
              {t("Configure in Embassy")}
            </a>
          ) : null}
        </div>
      </>
    );
  }
  const POL = [
    ["auto", t("Post When Approved")],
    ["pick", t("One by One")],
    ["off", t("None", { $ctx: "Send scope: no events posted to Social Layer" })],
  ] as const;
  const conn = st?.broken
    ? [t("Disconnected"), "bad"]
    : st && st.here === false
      ? [t("Connected on another server"), ""]
      : [t("Connected", { $ctx: "Tag: this city is connected to Social Layer" }), "ok"];
  const via = (() => {
    try {
      return b?.via ? new URL(b.via).host : "";
    } catch {
      return "";
    }
  })();
  return (
    <>
      <header className="cu-head sl-cu-head">
        <h2>Social Layer</h2>
        {!b && coord ? (
          <>
            <span className="grow" />
            <a className="cu-b sm ghost" href="/embassy/channels">
              {t("Configure in Embassy")}
            </a>
          </>
        ) : null}
      </header>
      {b ? (
        <section className="cu-card sl-head">
          <div className="sl-row">
            <span className="sl-gimg big" style={img ? { backgroundImage: `url("${img}")` } : undefined} />
            <span className="grow">
              <b>{b.group.nickname}</b>
              <span className="m">
                @{b.group.name}
                {b.account?.name ? ` · ${t("Account {name}", { name: b.account.name })}` : ""}
                {st && st.here === false && via ? ` · ${via}` : ""}
              </span>
            </span>
            <i className={`cu-tag ${conn[1]}`}>{conn[0]}</i>
            {coord && !closed ? (
              <span className="sl-coord">
                <a className={`cu-b sm${st?.broken ? " primary" : " ghost"}`} href="/embassy/channels">
                  {st?.broken ? t("Configure") : t("Configure in Embassy")}
                </a>
              </span>
            ) : null}
          </div>
          <div className="sl-row">
            <span className="cu-quiet">{t("What to post")}</span>
            {closed ? (
              <b>{POL.find(([k]) => k === r.policy)?.[1]}</b>
            ) : (
              <div className="cu-seg sl-policy" role="radiogroup" aria-label={t("What to post")}>
                {POL.map(([k, label]) => (
                  // biome-ignore lint/a11y/useSemanticElements: segmented control matching curate controls
                  <button
                    key={k}
                    type="button"
                    role="radio"
                    aria-checked={r.policy === k}
                    className={r.policy === k ? "on" : ""}
                    disabled={busy || !reviewer}
                    onClick={run(() => setRule(c, { policy: k }))}
                  >
                    {label}
                  </button>
                ))}
              </div>
            )}
          </div>
          <div className="sl-row">
            <span className="cu-quiet">{t("Default Kind")}</span>
            {closed ? (
              <b>{KIND(r.kind)}</b>
            ) : (
              <select
                className="sl-select"
                aria-label={t("Default Kind")}
                value={r.kind}
                disabled={busy || !reviewer}
                onChange={(ev) => void run(() => setRule(c, { kind: ev.target.value }))()}
              >
                {KINDS.map((k) => (
                  <option key={k} value={k}>
                    {KIND(k)}
                  </option>
                ))}
              </select>
            )}
          </div>
          {closed ? (
            <p className="cu-to">{t("This city has closed. You can no longer change what it posts.")}</p>
          ) : (
            <p className="cu-to">{t("The title, time, location, description, agenda, cover and host’s name are sent to Social Layer.")}</p>
          )}
        </section>
      ) : null}
      <div className="cu-seg" role="tablist" aria-label="Social Layer">
        <button
          type="button"
          role="tab"
          aria-selected={tab === "out"}
          className={tab === "out" ? "on" : ""}
          onClick={() => selectTab("out")}
        >
          {t("Posted Events")}
        </button>
        <button type="button" role="tab" aria-selected={tab === "in"} className={tab === "in" ? "on" : ""} onClick={() => selectTab("in")}>
          {t("Import", { $ctx: "Tab: import events from Social Layer" })}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "who"}
          className={tab === "who" ? "on" : ""}
          onClick={() => selectTab("who")}
        >
          {t("Host Accounts")}
        </button>
      </div>
      {tab === "out" ? (
        b ? (
          <>
            {spaces.length > 0 && reviewer ? (
              <section className="cu-card">
                <h3>{t("Social Layer venue")}</h3>
                <ul className="cu-rows">
                  {spaces.map((sp) => (
                    <li key={sp.id}>
                      <span className="grow" dir="auto">
                        <b>{sp.name}</b>
                      </span>
                      <PlaceVenue {...props} sub={sp.name} city={city} />
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}
            <Sent {...props} />
          </>
        ) : (
          <p className="cu-empty">{t("No target group selected yet")}</p>
        )
      ) : tab === "in" ? (
        <Pull {...props} c={c} />
      ) : (
        <HostAccounts {...props} c={c} />
      )}
    </>
  );
}

interface Here {
  readonly c: { readonly id: string; readonly name: string };
}

function HostAccounts({ c, useLayer, useCity, useNames, unlinkAccount, linkAccount, toast, t }: SolaProps & Here): ReactNode {
  const [run, busy] = useRun(toast);
  const [picking, setPicking] = useState<SolaAccountRow | null>(null);
  const closed = useCity((x) => x.closed !== undefined);
  const rows = useLayer((l) => (here(l, c.id) ? l.accounts : []));
  const residents = useLayer((l) => (here(l, c.id) ? l.residents : []));
  const reviewer = useLayer((l) => reviews(l, c.id)) && !closed;
  const names = useNames((n) => n);
  const sheet = picking ? (
    <ResidentSheet c={c} a={picking} residents={residents} names={names} linkAccount={linkAccount} onClose={() => setPicking(null)} t={t} />
  ) : null;
  if (!rows.length)
    return (
      <>
        <p className="cu-empty">{t("No host accounts yet")}</p>
        {sheet}
      </>
    );
  return (
    <>
      <div className="cu-card cu-flush">
        <ul className="cu-rows cu-pad sl-accts">
          {rows.map((a) => (
            <li key={a.id}>
              <span className="sl-gimg" style={a.image ? { backgroundImage: `url("${a.image}")` } : undefined} />
              <a className="grow cu-plain" href={a.url || undefined} target="_blank" rel="noopener">
                <b dir="auto">{a.name}</b>
                <span className="m">{t("{n, plural, one {# event} other {# events}}", { n: a.n })}</span>
              </a>
              {a.who ? (
                <span className="sl-as">
                  <span style={{ display: "contents" }}>
                    <Sigil value={a.who} size={22} />
                  </span>
                  <span dir="auto">{names.of(a.who)}</span>
                </span>
              ) : null}
              {reviewer ? (
                a.who ? (
                  <button type="button" className="cu-b sm ghost" disabled={busy} onClick={run(() => unlinkAccount(c, a))}>
                    {t("Unlink")}
                  </button>
                ) : (
                  <button type="button" className="cu-b sm" disabled={busy} onClick={() => setPicking(a)}>
                    {t("Link Resident")}
                  </button>
                )
              ) : null}
            </li>
          ))}
        </ul>
      </div>
      <p className="cu-to sl-accts-to">{t("Once linked, this account’s events appear under this resident’s identity in this city.")}</p>
      {sheet}
    </>
  );
}

function DateTile({ ts, tz }: { readonly ts: number; readonly tz: string }): ReactNode {
  const w = wall(ts, tz);
  return (
    <span className="cu-date" aria-hidden="true">
      <small>{wallFmt(w, { month: "short" })}</small>
      <strong>{w.d}</strong>
    </span>
  );
}
const startOf = (ts: number, tz: string): string => {
  const w = wall(ts, tz);
  return `${dayLabel(w)} ${clock(w)}`;
};

function Sent({ city, useLayer, useNow, useCity, retry, toast, t }: SolaProps & SectionOwner): ReactNode {
  const [run, busy] = useRun(toast);
  const closed = useCity((x) => x.closed !== undefined);
  const l = useLayer((x) => x);
  const now = useNow((n) => n);
  const rows = [...l.events.values()]
    .filter((e) => e.polis === city && !e.src && e.scope === "public" && e.review === "ok")
    .map((e) => ({ e, s: statusOf(l, e, t) }))
    .filter((x): x is { e: SolaEvent; s: Standing } => x.s !== null);
  const failed = (a: { s: Standing }, b: { s: Standing }): number => +(b.s.key === "failed") - +(a.s.key === "failed");
  const ahead = rows.filter((x) => !over(x.e, now)).sort((a, b) => failed(a, b) || a.e.start - b.e.start);
  const past = rows.filter((x) => over(x.e, now)).sort((a, b) => failed(a, b) || b.e.start - a.e.start);
  const evCodes = recordCodeMap(rows.map(({ e }) => e.id));
  if (!ahead.length && !past.length) return <p className="cu-empty">{t("No events to post yet")}</p>;
  const again = (e: SolaEvent) => async (): Promise<void> => {
    await retry(e);
    toast(t("Resubmitted"));
  };
  const list = (xs: readonly { e: SolaEvent; s: Standing }[]): ReactNode => (
    <div className="cu-card cu-flush">
      <ul className="cu-rows cu-pad">
        {xs.map(({ e, s }) => (
          <li key={e.id}>
            <DateTile ts={e.start} tz={e.tz} />
            <a className="grow cu-plain" href={`/curate/calendar/${recordSlug(e.id, e.title, evCodes)}`}>
              <b>{e.title || t("Untitled")}</b>
              <span className="m" dir="auto">
                {startOf(e.start, e.tz)}
                {s.why ? ` · ${s.why}` : ""}
              </span>
            </a>
            <i className={`cu-tag sl-st ${s.cls}`}>{s.label}</i>
            {s.key === "failed" && !closed ? (
              <button type="button" className="cu-b sm" disabled={busy} onClick={run(again(e))}>
                {t("Try Again")}
              </button>
            ) : null}
            {s.url ? (
              <a
                className="cu-b sm ghost sl-go"
                href={s.url}
                target="_blank"
                rel="noopener"
                aria-label={t("View “{title}” on Social Layer", { title: e.title })}
              >
                <Open />
              </a>
            ) : null}
          </li>
        ))}
      </ul>
    </div>
  );
  return (
    <>
      {ahead.length ? <div className="cu-day">{list(ahead)}</div> : null}
      {past.length ? (
        <div className="cu-day">
          <h3>{t("Ended", { $ctx: "Segment: events that have ended" })}</h3>
          {list(past)}
        </div>
      ) : null}
    </>
  );
}
