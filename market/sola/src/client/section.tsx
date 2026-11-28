// Social Layer's section of 策展 (curate.section): one place drawn three
// times, as 策展 hands it `place` (its entry in the left column, its tab on a
// narrow page, and the pane). The pane: the group the city sends to, its
// login and what goes out; then three tabs: the events sent (还没结束的 on
// top, those that failed first), 收入 (pull.tsx), and the accounts that made
// events taken in, each matched to a resident. Connecting (an email, a code,
// a group), changing the group and disconnecting are sheets on the pane.

import { Sigil } from "@pol/ui-kit/figures";
import { type ReactNode, useState } from "react";
import type { SolaAccount, SolaAccountRow, SolaEvent } from "../model.ts";
import { bindOf, here, Mark, manages, Open, reviews, ruleOf, type Standing, statusAt, statusOf, useRun } from "./common.tsx";
import type { SolaPageProps, SolaProps } from "./face.ts";
import { clock, dayLabel, over, wall, wallFmt } from "./lib/ev.ts";
import { useGroup } from "./parts.tsx";
import { Pull } from "./pull.tsx";
import { CodeSheet, ConnectSheet, GroupSheet, ResidentSheet, UnbindSheet } from "./sheets.tsx";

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
  const coord = useLayer((l) => manages(l, city));
  const st = useLayer((l) => (bindOf(l, city) ? statusAt(l, city) : null));
  const bad = Object.values(st?.events ?? {}).filter((x) => x.state === "failed").length + (st?.broken ? 1 : 0);
  if (!b && !coord) return null;
  const on = sub === "sola";
  const href = `${base}/sola`;
  if (place === "nav")
    return (
      <a href={href} className={on ? "on" : ""} aria-current={on ? "page" : undefined}>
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
      <a href={href} className={on ? "on" : ""} aria-current={on ? "page" : undefined}>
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

/** A sheet open on the pane. */
type Sheet =
  | { readonly kind: "connect" }
  | { readonly kind: "code"; readonly email: string }
  | { readonly kind: "group"; readonly account: SolaAccount | null; readonly via: string }
  | { readonly kind: "unbind" };

function Pane(props: SolaPageProps & SectionOwner): ReactNode {
  const { city, item, useLayer, useCity, useStore, actions, group, setRule, origin, toast, t } = props;
  const [run, busy] = useRun(toast);
  // A closed city (zumind 0184): its group, its rule and what went are shown; nothing connects, changes or sends.
  const closed = useCity((x) => x.closed !== undefined);
  const storeTab = useStore((s) => s.tab);
  const tab = storeTab || (item === "in" || item === "who" ? item : "out");
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const c = useLayer((l) => (here(l, city) ? l.city : null));
  const b = useLayer((l) => bindOf(l, city));
  const coord = useLayer((l) => manages(l, city));
  const st = useLayer((l) => statusAt(l, city));
  const r = useLayer((l) => ruleOf(l, city));
  const reviewer = useLayer((l) => reviews(l, city));
  const img = useGroup(group, b)?.image || "";
  if (!c) return null;
  const close = (): void => setSheet(null);
  /* 只换组不重新登录：凭证还在原来那台主机上，via 照旧指着它。列哪个账号的组：主机上存着凭证的那个，问不到用 sola/bind 的 */
  const connect = (regroup = false): void => {
    if (!coord) {
      toast(t("仅协调者可连接 Social Layer"), true);
      return;
    }
    if (!regroup) {
      setSheet({ kind: "connect" });
      return;
    }
    const held = st?.account;
    let via = origin;
    try {
      via = b?.via || (st?.host ? `${new URL(origin).protocol}//${st.host}` : origin);
    } catch {
      via = origin;
    }
    setSheet({ kind: "group", account: held?.id ? held : b?.account || null, via });
  };
  const sheets = (
    <>
      {sheet?.kind === "connect" ? (
        <ConnectSheet c={c} requestCode={props.requestCode} onClose={close} onSent={(email) => setSheet({ kind: "code", email })} t={t} />
      ) : null}
      {sheet?.kind === "code" ? (
        <CodeSheet
          c={c}
          email={sheet.email}
          host={props.host}
          requestCode={props.requestCode}
          login={props.login}
          toast={toast}
          onClose={close}
          onIn={(account) => setSheet({ kind: "group", account, via: origin })}
          t={t}
        />
      ) : null}
      {sheet?.kind === "group" ? (
        <GroupSheet
          c={c}
          account={sheet.account}
          via={sheet.via}
          accountGroups={props.accountGroups}
          searchGroups={props.searchGroups}
          bindGroup={props.bindGroup}
          onClose={close}
          t={t}
        />
      ) : null}
      {sheet?.kind === "unbind" ? <UnbindSheet c={c} unbindGroup={props.unbindGroup} logout={props.logout} onClose={close} t={t} /> : null}
    </>
  );
  /* 还没挑组、但主机上已经存着这座城登录过的账号（登录成功、组没挑成）：直接挑组，不用再收一次验证码。凭证已经失效的不算，只能重新连接 */
  if (!b) {
    const held = coord && st?.here && !st.broken ? st.account : null;
    return (
      <>
        <header className="cu-head">
          <h1>Social Layer</h1>
        </header>
        <div className="cu-card sl-empty">
          <p className="cu-quiet">
            {t("尚未连接 Social Layer")}
            {held?.name ? ` · ${t("账号 {name}", { name: held.name })}` : ""}
          </p>
          {coord && closed ? <p className="cu-to">{t("这座城已关闭，不能再更改发送设置。")}</p> : null}
          {coord && !closed ? (
            <span className="sl-coord">
              {held ? (
                <button type="button" className="cu-b primary" onClick={() => connect(true)}>
                  {t("选择组", { $ctx: "按钮：用这座城已经登录的 Social Layer 账号挑一个组" })}
                </button>
              ) : null}
              <button type="button" className={`cu-b${held ? "" : " primary"}`} onClick={() => connect()}>
                {t("连接", { $ctx: "按钮：给这座城连接 Social Layer" })}
              </button>
            </span>
          ) : null}
        </div>
        {sheets}
      </>
    );
  }
  const POL = [
    ["auto", t("通过后发送")],
    ["pick", t("逐场选择")],
    ["off", t("不发送", { $ctx: "发送范围：一场也不发到 Social Layer" })],
  ] as const;
  const conn = st?.broken
    ? [t("连接已断开"), "bad"]
    : st && st.here === false
      ? [t("已在其他服务器上连接"), ""]
      : [t("已连接", { $ctx: "小标记：这座城已连接 Social Layer" }), "ok"];
  const via = (() => {
    try {
      return b.via ? new URL(b.via).host : "";
    } catch {
      return "";
    }
  })();
  return (
    <>
      <header className="cu-head">
        <h1>Social Layer</h1>
      </header>
      <section className="cu-card sl-head">
        <div className="sl-row">
          <span className="sl-gimg big" style={img ? { backgroundImage: `url("${img}")` } : undefined} />
          <span className="grow">
            <b>{b.group.nickname}</b>
            <span className="m">
              @{b.group.name}
              {b.account?.name ? ` · ${t("账号 {name}", { name: b.account.name })}` : ""}
              {st && st.here === false && via ? ` · ${via}` : ""}
            </span>
          </span>
          <i className={`cu-tag ${conn[1]}`}>{conn[0]}</i>
          {coord && !closed ? (
            <span className="sl-coord">
              <button type="button" className={`cu-b sm${st?.broken ? " primary" : ""}`} onClick={() => connect(!st?.broken)}>
                {st?.broken ? t("重新连接") : t("更换组")}
              </button>
              <button type="button" className="cu-b sm danger" onClick={() => setSheet({ kind: "unbind" })}>
                {t("断开")}
              </button>
            </span>
          ) : null}
        </div>
        <div className="sl-row">
          <span className="cu-quiet">{t("发送范围")}</span>
          {closed ? (
            <b>{POL.find(([k]) => k === r.policy)?.[1]}</b>
          ) : (
            <div className="cu-seg sl-policy" role="radiogroup" aria-label={t("发送范围")}>
              {POL.map(([k, label]) => (
                // biome-ignore lint/a11y/useSemanticElements: 策展's segmented control, as its other sections draw it; a fieldset would bring its own frame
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
        {closed ? (
          <p className="cu-to">{t("这座城已关闭，不能再更改发送设置。")}</p>
        ) : (
          <p className="cu-to">{t("标题、时间、地点、介绍、议程、封面和主办名称将发送至 Social Layer", { $key: true })}</p>
        )}
      </section>
      <div className="cu-seg" role="tablist" aria-label="Social Layer">
        <button
          type="button"
          role="tab"
          aria-selected={tab === "out"}
          className={tab === "out" ? "on" : ""}
          onClick={() => actions.setTab("out")}
        >
          {t("已发送的活动")}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "in"}
          className={tab === "in" ? "on" : ""}
          onClick={() => actions.setTab("in")}
        >
          {t("收入", { $ctx: "分页：从 Social Layer 收入活动" })}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "who"}
          className={tab === "who" ? "on" : ""}
          onClick={() => actions.setTab("who")}
        >
          {t("主办账号", { $ctx: "分页：Social Layer 上主办活动的账号，对应到本城居民" })}
        </button>
      </div>
      {tab === "out" ? <Sent {...props} /> : tab === "in" ? <Pull {...props} c={c} /> : <Accounts {...props} c={c} />}
      {sheets}
    </>
  );
}

/** The city as the pane's tabs pass it on. */
interface Here {
  readonly c: { readonly id: string; readonly name: string };
}

/* 主办账号：收进来的活动里出现过的那边的账号，办得多的在前。能审的人把一个账号对到一位本城居民，对上以后这个账号的每一场，
   活动页的主办一栏画这位居民城里的身份；解除了换回那边的名字。名字点了去他在那边的个人页 */
function Accounts({ c, useLayer, useCity, useNames, unlinkAccount, linkAccount, toast, t }: SolaProps & SectionOwner & Here): ReactNode {
  const [run, busy] = useRun(toast);
  const [picking, setPicking] = useState<SolaAccountRow | null>(null);
  const rows = useLayer((l) => (here(l, c.id) ? l.accounts : []));
  // In a closed city (zumind 0184) an account is shown as it was matched, and none is matched or unmatched.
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
        <p className="cu-empty">{t("暂无主办账号")}</p>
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
      </div>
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

/* 发出去的：这座城的公开活动每场走到哪了。没结束的在上（没发出去的排最上），结束了的另起一段、最近的在前——结束了的照样发、照样跟着改 */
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
            <a className="grow cu-plain" href={`/curate/${city}/calendar/${e.id}`}>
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
