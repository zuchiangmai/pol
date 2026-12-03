import { recordCodeMap, recordSlug } from "@pol/app-kit";
import { Sigil } from "@pol/ui-kit/figures";
import { type ReactNode, useState } from "react";
import type { SolaAccountRow, SolaEvent } from "../model.ts";
import { bindOf, here, Mark, manages, Open, reviews, type Standing, statusAt, statusOf, useRun } from "./common.tsx";
import type { SolaPageProps, SolaProps } from "./face.ts";
import { clock, dayLabel, over, wall, wallFmt } from "./lib/ev.ts";
import { Pull } from "./pull.tsx";
import { ResidentSheet } from "./sheets.tsx";

/** What 策展 hands its section's place: which section is open, where it is drawn, the city, its address, the item open. */
export interface SectionOwner {
  readonly place: string;
  readonly city: string;
  readonly base: string;
  readonly item?: string;
}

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
  const { city, item, useLayer, useCity, useStore, actions, t } = props;
  const closed = useCity((x) => x.closed !== undefined);
  const storeTab = useStore((s) => s.tab);
  const tab = storeTab === "in" || storeTab === "out" ? storeTab : item === "in" ? "in" : "out";
  const c = useLayer((l) => (here(l, city) ? l.city : null));
  const b = useLayer((l) => bindOf(l, city));
  const follows = useLayer((l) => (here(l, city) ? l.follows : []));
  const coord = useLayer((l) => manages(l, city));
  const st = useLayer((l) => statusAt(l, city));
  if (!c) return null;
  const selectTab = (next: "out" | "in"): void => {
    actions.setTab(next);
    if (props.base) props.go(next === "out" ? `${props.base}/sola` : `${props.base}/sola/${next}`, { replace: true });
  };
  if (!b && !follows.length) {
    return (
      <>
        <header className="cu-head">
          <h2>Social Layer</h2>
        </header>
        <div className="cu-card sl-empty">
          <p className="cu-quiet">{t("尚未连接 Social Layer")}</p>
          {coord && !closed ? (
            <a className="cu-b primary" href="/embassy/channels">
              {t("前往大使馆配置")}
            </a>
          ) : null}
        </div>
      </>
    );
  }
  return (
    <>
      <header className="cu-head sl-cu-head">
        <h2>Social Layer</h2>
        <span className="grow" />
        {coord ? (
          <a className="cu-b sm ghost" href="/embassy/channels">
            {t("前往大使馆配置")}
          </a>
        ) : null}
      </header>
      {b && st?.broken && !closed ? (
        <div className="cu-note warn sl-fix">
          <span className="grow">{t("Social Layer 连接已断开")}</span>
          {coord ? (
            <a className="cu-b sm primary" href="/embassy/channels">
              {t("前往配置")}
            </a>
          ) : null}
        </div>
      ) : null}
      <div className="cu-seg" role="tablist" aria-label="Social Layer">
        <button
          type="button"
          role="tab"
          aria-selected={tab === "out"}
          className={tab === "out" ? "on" : ""}
          onClick={() => selectTab("out")}
        >
          {t("已发送的活动")}
        </button>
        <button type="button" role="tab" aria-selected={tab === "in"} className={tab === "in" ? "on" : ""} onClick={() => selectTab("in")}>
          {t("收入", { $ctx: "分页：从 Social Layer 收入活动" })}
        </button>
      </div>
      {tab === "out" ? b ? <Sent {...props} /> : <p className="cu-empty">{t("尚未绑定发送群组")}</p> : <Pull {...props} c={c} />}
    </>
  );
}

interface Here {
  readonly c: { readonly id: string; readonly name: string };
}

/** Lists imported Social Layer host accounts and lets reviewers map each to a city resident. */
export function HostAccounts({
  c,
  useLayer,
  useCity,
  useNames,
  unlinkAccount,
  linkAccount,
  toast,
  t,
  embedded = false,
}: SolaProps & Here & { readonly embedded?: boolean }): ReactNode {
  const [run, busy] = useRun(toast);
  const [picking, setPicking] = useState<SolaAccountRow | null>(null);
  const rows = useLayer((l) => (here(l, c.id) ? l.accounts : []));
  const closed = useCity((x) => x.closed !== undefined);
  const reviewer = useLayer((l) => reviews(l, c.id)) && !closed;
  const residents = useLayer((l) => l.residents);
  const names = useNames((n) => n);
  const sheet = picking ? (
    <ResidentSheet c={c} a={picking} residents={residents} names={names} linkAccount={linkAccount} onClose={() => setPicking(null)} t={t} />
  ) : null;
  if (!rows.length)
    return (
      <>
        <p className={embedded ? "cu-quiet" : "cu-empty"}>{t("暂无发起人账号")}</p>
        {sheet}
      </>
    );
  const list = (
    <ul className={`cu-rows${embedded ? "" : " cu-pad"} sl-accts`}>
      {rows.map((a) => (
        <li key={a.id}>
          <span className="sl-gimg" style={a.image ? { backgroundImage: `url("${a.image}")` } : undefined} />
          <a className="grow cu-plain" href={a.url || undefined} target="_blank" rel="noopener">
            <b dir="auto">{a.name}</b>
            <span className="m">{t("{n} 场", { n: a.n })}</span>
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
                {t("解除对应")}
              </button>
            ) : (
              <button type="button" className="cu-b sm" disabled={busy} onClick={() => setPicking(a)}>
                {t("对应居民")}
              </button>
            )
          ) : null}
        </li>
      ))}
    </ul>
  );
  return (
    <>
      {embedded ? list : <div className="cu-card cu-flush">{list}</div>}
      <p className="cu-to sl-accts-to">{t("对应后，该账号的活动以这位居民在本城的身份显示")}</p>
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
  if (!ahead.length && !past.length) return <p className="cu-empty">{t("暂无待发送的活动")}</p>;
  const again = (e: SolaEvent) => async (): Promise<void> => {
    await retry(e);
    toast(t("已重新提交"));
  };
  const list = (xs: readonly { e: SolaEvent; s: Standing }[]): ReactNode => (
    <div className="cu-card cu-flush">
      <ul className="cu-rows cu-pad">
        {xs.map(({ e, s }) => (
          <li key={e.id}>
            <DateTile ts={e.start} tz={e.tz} />
            <a className="grow cu-plain" href={`/curate/calendar/${recordSlug(e.id, e.title, evCodes)}`}>
              <b>{e.title || t("未命名")}</b>
              <span className="m" dir="auto">
                {startOf(e.start, e.tz)}
                {s.why ? ` · ${s.why}` : ""}
              </span>
            </a>
            <i className={`cu-tag sl-st ${s.cls}`}>{s.label}</i>
            {s.key === "failed" && !closed ? (
              <button type="button" className="cu-b sm" disabled={busy} onClick={run(again(e))}>
                {t("重试")}
              </button>
            ) : null}
            {s.url ? (
              <a
                className="cu-b sm ghost sl-go"
                href={s.url}
                target="_blank"
                rel="noopener"
                aria-label={t("在 Social Layer 上查看「{title}」", { title: e.title })}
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
          <h3>{t("已结束", { $ctx: "分段：已经结束的活动" })}</h3>
          {list(past)}
        </div>
      ) : null}
    </>
  );
}
