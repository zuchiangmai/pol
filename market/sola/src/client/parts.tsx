// Social Layer's parts in other apps' pages, each in the place its owner
// leaves for it (index.ts): 活动's page of an event (events.out) and sheet for
// a new one (events.new); 策展's opened event (curate.review), its rows
// (curate.row) and its usual places (curate.place); 大使馆's today
// (embassy.today). The owners' props are V0.2's and stay as they are. A part
// in 活动 dresses as 活动 (ev-), one in 策展 or 大使馆 as 策展 (cu-); what
// is Social Layer's own is in sola.css.

import { fmt } from "@pol/ui/helpers";
import { type ReactNode, useEffect, useState } from "react";
import { KINDS, type SolaBind } from "../model.ts";
import { bindOf, hosts, Mark, Open, picksOf, reviews, ruleOf, statusAt, statusOf, useRun } from "./common.tsx";
import type { SolaFace, SolaProps } from "./face.ts";
import { placeKey } from "./lib/ev.ts";
import type { Group } from "./lib/sola.ts";
import "./sola.css";
import "./auto.css";

const KIND = (k: string): string => k.charAt(0).toUpperCase() + k.slice(1);

/** The city's group on Social Layer, read from its public interface: its venues and picture. Undefined while it is read. */
export function useGroup(group: SolaFace["group"], b: SolaBind | null): Group | null | undefined {
  const [got, setGot] = useState<Group | null | undefined>(undefined);
  const id = b?.group.id;
  useEffect(() => {
    let live = true;
    if (id !== undefined)
      group(id).then(
        (g) => {
          if (live) setGot(g);
        },
        () => {
          if (live) setGot(null);
        },
      );
    return () => {
      live = false;
    };
  }, [group, id]);
  return got;
}

/* ---------- 活动's page of an event, the side column: where else it is published (events.out) ---------- */
export function EventOut({ sub, useLayer, useNow, pick, retry, toast, t }: SolaProps): ReactNode {
  const l = useLayer((x) => x);
  const now = useNow((n) => n);
  const [run, busy] = useRun(toast);
  const e = l.events.get(sub);
  const s = statusOf(l, e, t);
  const b = bindOf(l, e?.polis);
  if (!e || !s || !b) return null;
  const host = hosts(l, e);
  const p = picksOf(l, e);
  if (!host)
    return s.sent && s.url ? (
      <>
        <h4 className="ev-sec">{t("同时发布于")}</h4>
        <p className="ev-small">
          <a className="link sl-also" href={s.url} target="_blank" rel="noopener">
            <Mark size={18} />
            {t("同时发布于 Social Layer")}
            <Open />
          </a>
        </p>
      </>
    ) : null;
  const again = async (): Promise<void> => {
    await retry(e);
    toast(t("已重新提交"));
  };
  return (
    <div className="sl-out">
      <h4 className="ev-sec">{t("同时发布于")}</h4>
      <div className="ev-who sl-row">
        <Mark size={28} />
        <span className="sl-name">
          <b>Social Layer</b>
          <span>{b.group.nickname}</span>
        </span>
        {s.url ? (
          <a className="sl-open" href={s.url} target="_blank" rel="noopener" aria-label={t("在 Social Layer 上查看本场活动")}>
            <Open />
          </a>
        ) : null}
      </div>
      <p className="sl-state">
        <span className={`ev-tag ${s.cls}`}>{s.label}</span>
        {s.why ? (
          <span className="ev-small" dir="auto">
            {s.why}
          </span>
        ) : s.sent && s.at ? (
          <span className="ev-small">{fmt.ago(s.at, now)}</span>
        ) : null}
      </p>
      <p className="sl-acts">
        {s.key === "failed" ? (
          <button type="button" className="link" disabled={busy} onClick={run(again)}>
            {t("立即重试")}
          </button>
        ) : null}
        {p.host === false ? (
          <button type="button" className="link" disabled={busy} onClick={run(() => pick(e, true))}>
            {t("发送", { $ctx: "按钮：主办同意这一场发到 Social Layer" })}
          </button>
        ) : (
          <button type="button" className="link sl-quiet" disabled={busy} onClick={run(() => pick(e, false))}>
            {s.sent ? t("从 Social Layer 撤回") : t("不发送", { $ctx: "按钮：主办不让这一场发到 Social Layer" })}
          </button>
        )}
      </p>
    </div>
  );
}

/** What 活动's sheet for a new event hands its place: the city picked, who sees the event, whether the city reviews it. */
export interface NewOwner {
  readonly scope?: string;
  readonly review?: boolean;
}

/* ---------- 活动's sheet for a new event: one line on where it will go (events.new) ---------- */
export function NewLine({ sub, scope, review, useLayer, t }: SolaProps & NewOwner): ReactNode {
  const b = useLayer((l) => bindOf(l, sub));
  const r = useLayer((l) => ruleOf(l, sub));
  if (!b || scope !== "public") return null;
  if (r.policy === "off") return null;
  const text =
    r.policy === "pick"
      ? t("策展人选中后同时发送至 Social Layer · {group}", { group: b.group.nickname, $key: true })
      : review
        ? t("通过后同时发送至 Social Layer · {group}", { group: b.group.nickname, $key: true })
        : t("同时发送至 Social Layer · {group}", { group: b.group.nickname, $key: true });
  return <p className="ev-lab-to sl-new">{text}</p>;
}

/** What 策展 hands the places it leaves in a city's pages: the city. */
export interface CityOwner {
  readonly city: string;
}

/* ---------- 策展, one event opened: send it too, its venue and kind there (curate.review) ---------- */
export function ReviewRows({ sub, city, useLayer, group, pick, retry, toast, t }: SolaProps & CityOwner): ReactNode {
  const l = useLayer((x) => x);
  const [run, busy] = useRun(toast);
  const e = l.events.get(sub);
  const b = bindOf(l, city);
  const venues = useGroup(group, b)?.venues ?? null;
  if (!e || !b || e.src || e.scope !== "public" || e.polis !== city || !reviews(l, city)) return null;
  const r = ruleOf(l, city);
  const p = picksOf(l, e);
  const s = statusOf(l, e, t);
  const hostOff = p.host === false;
  const cityOn = p.city ?? r.policy === "auto";
  const on = !hostOff && cityOn && r.policy !== "off";
  const venue = p.venue ?? (r.venues[placeKey(e.place)] || "");
  const kind = p.kind || r.kind;
  const keep = { ...(p.venue != null ? { venue: p.venue } : {}), ...(p.kind ? { kind: p.kind } : {}) };
  const set = (extra: { venue?: string; kind?: string }) => run(() => pick(e, cityOn, { ...keep, ...extra }));
  const again = (novenue?: boolean) => async (): Promise<void> => {
    await retry(e, novenue);
    toast(t("已重新提交"));
  };
  return (
    <div className="sl-review">
      <dl className="cu-dl sl-dl">
        <dt>{t("同时发送至")}</dt>
        <dd className="cu-inline">
          <button
            type="button"
            role="switch"
            aria-checked={on}
            aria-label={t("同时发送至 Social Layer")}
            className={`sl-switch${on ? " on" : ""}`}
            disabled={busy || hostOff || r.policy === "off"}
            onClick={run(() => pick(e, !cityOn, keep))}
          >
            <i />
          </button>
          <span>Social Layer · {b.group.nickname}</span>
          {hostOff ? (
            <i className="cu-tag">{t("主办不发送")}</i>
          ) : s && !["wait", "cityoff", "hostoff"].includes(s.key) ? (
            <i className={`cu-tag ${s.cls}`}>{s.label}</i>
          ) : null}
        </dd>
        {s?.key === "failed" ? (
          <>
            <dt>{t("发送失败")}</dt>
            <dd className="cu-inline">
              <span dir="auto">{s.why}</span>
              {venue ? (
                <button type="button" className="cu-b sm" disabled={busy} onClick={run(again(true))}>
                  {t("不带场地发送")}
                </button>
              ) : null}
              <button type="button" className="cu-b sm ghost" disabled={busy} onClick={run(again())}>
                {t("重试")}
              </button>
            </dd>
          </>
        ) : null}
        {on ? (
          <>
            <dt>{t("Social Layer 的场地")}</dt>
            <dd>
              <select
                className="sl-select"
                aria-label={t("Social Layer 上的场地")}
                value={venue}
                disabled={busy}
                onChange={(ev) => set({ venue: ev.target.value })()}
              >
                <option value="">{t("仅填写名称，不占用场地")}</option>
                {venue && !(venues || []).some((v) => v.id === venue) ? <option value={venue}>{r.names[venue] || venue}</option> : null}
                {(venues || []).map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.name}
                  </option>
                ))}
              </select>
            </dd>
            <dt>{t("类型")}</dt>
            <dd>
              <select
                className="sl-select"
                aria-label={t("Social Layer 上的类型")}
                value={kind}
                disabled={busy}
                onChange={(ev) => set({ kind: ev.target.value })()}
              >
                {KINDS.map((k) => (
                  <option key={k} value={k}>
                    {KIND(k)}
                  </option>
                ))}
              </select>
            </dd>
          </>
        ) : null}
      </dl>
    </div>
  );
}

/* ---------- 策展's calendar and waiting list, one row: a small tag (curate.row) ---------- */
export function RowTag({ sub, useLayer, t }: SolaProps): ReactNode {
  const l = useLayer((x) => x);
  const s = statusOf(l, l.events.get(sub), t);
  if (!s || ["wait", "cityoff"].includes(s.key)) return null;
  return (
    <i className={`cu-tag sl-tag ${s.cls}`}>
      <Mark size={14} />
      {s.label}
    </i>
  );
}

/* ---------- 策展's usual places: the Social Layer venue a place is (curate.place) ---------- */
export function PlaceVenue({ sub, city, useLayer, group, setRule, toast, t }: SolaProps & CityOwner): ReactNode {
  const b = useLayer((l) => bindOf(l, city));
  const r = useLayer((l) => ruleOf(l, city));
  const may = useLayer((l) => reviews(l, city));
  const [run, busy] = useRun(toast);
  const venues = useGroup(group, b)?.venues ?? null;
  if (!b || !may) return null;
  const key = placeKey(sub);
  const cur = r.venues[key] || "";
  const choose = (id: string) =>
    run(async () => {
      const venuesNext: Record<string, string> = { ...r.venues };
      const names: Record<string, string> = { ...r.names };
      if (id) {
        venuesNext[key] = id;
        names[id] = (venues || []).find((v) => v.id === id)?.name || names[id] || "";
      } else delete venuesNext[key];
      await setRule({ id: city }, { venues: venuesNext, names });
    });
  return (
    <select
      className="sl-select sl-venue"
      aria-label={t("「{place}」对应的 Social Layer 场地", { place: sub })}
      value={cur}
      disabled={busy}
      onChange={(ev) => choose(ev.target.value)()}
    >
      <option value="">{t("仅填写名称，不占用场地")}</option>
      {cur && !(venues || []).some((v) => v.id === cur) ? <option value={cur}>{r.names[cur] || cur}</option> : null}
      {(venues || []).map((v) => (
        <option key={v.id} value={v.id}>
          {v.name}
        </option>
      ))}
    </select>
  );
}

/* ---------- 大使馆's today, what to see to: the login broke, events not sent (embassy.today) ---------- */
export function TodayRows({ sub, useLayer, useNow, t }: SolaProps): ReactNode {
  const b = useLayer((l) => bindOf(l, sub));
  const st = useLayer((l) => statusAt(l, sub));
  const now = useNow((n) => n);
  if (!b || !st) return null;
  const failed = Object.values(st.events).filter((x) => x.state === "failed");
  const href = `/curate/${sub}/sola`;
  return (
    <>
      {st.broken ? (
        <div className="cu-today slot-row">
          <span className="cu-today-i sl-ti">
            <Mark size={20} />
          </span>
          <span className="grow">
            <b>{t("Social Layer 连接已断开")}</b>
            <span className="m">{t("协调者重新连接后继续发送")}</span>
          </span>
          <a className="cu-b sm primary" href={href}>
            {t("重新连接")}
          </a>
        </div>
      ) : null}
      {!st.broken && failed.length ? (
        <div className="cu-today slot-row">
          <span className="cu-today-i sl-ti">
            <Mark size={20} />
          </span>
          <span className="grow">
            <b>{t("{n} 场未发送至 Social Layer", { n: failed.length })}</b>
            <span className="m">{t("最早 {date}", { date: fmt.date(Math.min(...failed.map((x) => x.at || now))) })}</span>
          </span>
          <a className="cu-b sm" href={href}>
            {t("查看")}
          </a>
        </div>
      ) : null}
    </>
  );
}
