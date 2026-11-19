// 布告栏's view, V0.2's (sibian-os src/apps/bulletin/view.jsx), kept as it
// was: one board, with three counts and today's events at the top, the open
// residency programmes, and below them the coordinators' notices, one sheet
// each, newest first. A coordinator also has a box to write in and a 撤回 on
// each sheet, asked once more before it is done. The app (market/bulletin)
// keeps the records and the actions; this only draws. One thing is pol's: a
// notice the city has not kept yet says so on its sheet (v02/unsent.tsx). A day with no notice yet has no
// 今日告示 count, and one nobody joined on has no 今日入城: a 0 there says nothing. And an event's time is in its
// own zone, followed by the zone when the device's differs, as 活动 writes it (lib/ev.ts).

import { type BoardCity, type BoardNotice, type BoardProgram, type BulletinBoard, NOTICE_MAX } from "@pol/app-kit/views/bulletin";
import { type FormEvent, type ReactNode, useEffect, useState } from "react";
import type { ViewOs } from "../../os.ts";
import { CHEVRON } from "../../v02/lib/frame.js";
import { domain, fmt } from "../../v02/lib/i18n.js";
import { Raw, useTick } from "../../v02/lib/live.jsx";
import { Unsent } from "../../v02/unsent.tsx";
import "./bulletin.css";
import { startsAt } from "./lib/ev.ts";

const t = domain("bulletin");

interface Given {
  readonly os: ViewOs;
  readonly api: BulletinBoard;
}

export function BulletinView({ os, api }: Given): ReactNode {
  useTick(os, ["notice/*", "ev/*", "id/*", "name/*"], { also: [api.watch] });
  const c = api.city();
  // Open, or in another city now: read again.
  // biome-ignore lint/correctness/useExhaustiveDependencies: as in V0.2, read again when the city changes
  useEffect(() => {
    api.load();
  }, [c?.id]);
  return (
    <div className="frame bb-frame">
      <div className="bb">
        <header className="bb-top">
          <button type="button" className="home" data-home aria-label={t("返回桌面")}>
            <Raw html={CHEVRON} />
          </button>
          <h1>{os.title()}</h1>
          {c ? (
            <span className="bb-city" dir="auto">
              {c.name}
            </span>
          ) : null}
        </header>
        {c ? <Board os={os} api={api} c={c} /> : os.city.ready() ? <p className="bb-empty">{t("暂无所在的城")}</p> : null}
      </div>
    </div>
  );
}

function Board({ os, api, c }: Given & { readonly c: BoardCity }): ReactNode {
  const day = api.today(c);
  const list = api.notices(c);
  const can = api.can(c);
  const progs = api.programs(c);
  return (
    <main className="bb-main">
      <section className="bb-head">
        <div className="bb-stats">
          <Stat n={api.count(c)} label={t("居民")} />
          {day.joined ? <Stat n={day.joined} label={t("今日入城")} /> : null}
          {day.posted ? <Stat n={day.posted} label={t("今日告示")} /> : null}
        </div>
        <div className="bb-today">
          <h2>
            {t("今日活动")}
            <span>{fmt.dateTime(day.from, { month: "long", day: "numeric", weekday: "short" })}</span>
          </h2>
          {day.events.length ? (
            <ul className="bb-evs">
              {day.events.map((e) => (
                <li key={e.id}>
                  <a href={`/events/${e.id}`}>
                    <time>{e.start < day.from ? t("进行中") : startsAt(e.start, e.tz)}</time>
                    <span dir="auto">{e.title || t("未命名活动")}</span>
                  </a>
                </li>
              ))}
            </ul>
          ) : (
            <p className="bb-quiet">{t("今日暂无活动")}</p>
          )}
        </div>
      </section>
      {progs.length ? (
        <section className="bb-public">
          <h2>{t("驻留计划")}</h2>
          {progs.map((p) => (
            <a key={p.id} className="bb-prog" href={`/passport/apply/${c.id}/${p.id}`}>
              <b dir="auto">{p.title}</b>
              <span>{factsOf(p)}</span>
            </a>
          ))}
        </section>
      ) : null}
      {can ? <Compose os={os} api={api} /> : null}
      <section className="bb-notes" aria-label={t("告示")}>
        {list.length ? list.map((r) => <Note key={r.id} os={os} api={api} r={r} can={can} />) : <p className="bb-empty">{t("暂无告示")}</p>}
      </section>
    </main>
  );
}

/** One programme's few facts: when it runs, when asking closes, how many places are left. */
const factsOf = (p: BoardProgram): string =>
  [
    p.from && p.to ? fmt.dateRange(p.from, p.to) : p.from ? fmt.date(p.from) : "",
    p.until ? t("{date} 截止", { date: fmt.date(p.until) }) : "",
    p.seats ? t("剩余 {n} 个名额", { n: p.seats }) : "",
  ]
    .filter(Boolean)
    .join(" · ");

function Stat({ n, label }: { readonly n: number; readonly label: string }): ReactNode {
  return (
    <div className="bb-stat">
      <b>{fmt.number(n)}</b>
      <span>{label}</span>
    </div>
  );
}

const said = (err: unknown): string => (err instanceof Error ? err.message : String(err));

function Compose({ os, api }: Given): ReactNode {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const go = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (!text.trim() || busy) return;
    setBusy(true);
    try {
      if (await api.post(text)) setText("");
    } catch (err) {
      os.toast(said(err), true);
    }
    setBusy(false);
  };
  return (
    <form className="bb-compose" onSubmit={go}>
      <textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        maxLength={NOTICE_MAX}
        rows={3}
        dir="auto"
        placeholder={t("告示内容")}
        aria-label={t("告示")}
      />
      <div className="bb-send">
        <span>{t("所有人可见")}</span>
        <button type="submit" className="bb-post" disabled={!text.trim() || busy}>
          {t("张贴")}
        </button>
      </div>
    </form>
  );
}

function Note({ os, api, r, can }: Given & { readonly r: BoardNotice; readonly can: boolean }): ReactNode {
  const [asking, setAsking] = useState(false);
  const off = async (): Promise<void> => {
    try {
      await api.takeDown(r);
    } catch (err) {
      os.toast(said(err), true);
    }
    setAsking(false);
  };
  return (
    <article className="bb-note">
      <p dir="auto">{r.body.text}</p>
      <footer>
        <span>
          {os.name(r.by)} · {fmt.stamp(r.at)}
        </span>
        <Unsent pending={r.pending} />
        {r.archived ? (
          /* pol: a notice the city keeps from V0.2 for a coordinator who has not upgraded yet: marked, and nobody takes it down */
          <span className="chip sm" title={t("本城从旧版保留下来的告示，发布的协调者升级后由本人接管")}>
            {t("旧版", { $ctx: "小标记：本城从旧版保留下来的告示" })}
          </span>
        ) : null}
        {can && !r.archived && !asking ? (
          <button type="button" className="bb-off" onClick={() => setAsking(true)}>
            {t("撤回")}
          </button>
        ) : null}
      </footer>
      {asking ? (
        <div className="bb-ask" role="alertdialog" aria-label={t("撤回这条告示？")}>
          <span>{t("撤回这条告示？")}</span>
          <button type="button" className="bb-off" data-yes onClick={off}>
            {t("撤回")}
          </button>
          <button type="button" onClick={() => setAsking(false)}>
            {t("取消")}
          </button>
        </div>
      ) : null}
    </article>
  );
}
