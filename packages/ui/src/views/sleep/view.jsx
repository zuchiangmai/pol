/* 睡眠的界面（React）。index.js 管明细和动作，这里只管画。
   手机上两页：「我」是夜空色的一块（选中那一夜的指数、时长、几点到几点、阶段）加上近七天、分享、导入；
   「城里」是这座城的居民分享的指数，点进一条看评论、写一句。宽的时候左边是我、右边是城里。
   明细只在这台设备上，顶上一个「本机」的小标记；发出去的只有分享那一行写着的几个数，旁边写明发到哪座城。 */
import { useEffect, useMemo, useRef, useState } from "react";
import { sigil } from "../../v02/lib/ui.js";
import { CHEVRON } from "../../v02/lib/frame.js";
import { useTick, Raw } from "../../v02/lib/live.jsx";
import { domain, fmt } from "../../v02/lib/i18n.js";
import { scoreOf, weekOf, shareBody, shift, SAY_MAX } from "./lib/sleep.js";
import { Unsent } from "../../v02/unsent.tsx";
import "./sleep.css";

const t = domain("sleep");
const LOCK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>';
const NEXT = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 6l6 6-6 6"/></svg>';
const TALK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="M4 5h16v11H9l-5 4z"/></svg>';

/* 记录时的时区里的钟点、日期：先挪到那个时区，再按 UTC 写 */
const clock = (ms, off) => fmt.dateTime(ms + off * 60000, { hour: "2-digit", minute: "2-digit", timeZone: "UTC" });
const noon = (day) => Date.parse(day + "T12:00:00Z");
const dayLong = (day) => fmt.dateTime(noon(day), { month: "long", day: "numeric", weekday: "short", timeZone: "UTC" });
const dayShort = (day) => fmt.dateTime(noon(day), { month: "numeric", day: "numeric", timeZone: "UTC" });
const weekday = (day) => fmt.dateTime(noon(day), { weekday: "narrow", timeZone: "UTC" });
const hm = (min) => {
  const h = Math.floor(min / 60), m = min % 60;
  return h ? (m ? t("{h} 小时 {m} 分", { h, m }) : t("{h} 小时", { h })) : t("{m} 分", { m });
};
const band = (s) => (s >= 85 ? "a" : s >= 70 ? "b" : s >= 50 ? "c" : "d");
const period = (b) => (b.span === "week" ? `${dayShort(shift(b.day, -6))} – ${dayShort(b.day)}` : dayShort(b.day));
const STAGES = () => [["deep", t("深睡"), 2], ["rem", t("快速眼动"), 3], ["light", t("浅睡"), 1], ["awake", t("清醒"), 0]];
/* pol: a shared night's or week's hours (half hours) in the same words as a night's length */
const hours = (h) => hm(Math.round(h * 60));

export function SleepView({ os, sub, api }) {
  const tick = useTick(os, ["sleep/*", "id/*", "name/*"], { also: [api.watch] });
  const parts = (sub || "").split("/");
  const tab = parts[0] === "city" || parts[0] === "s" ? "city" : "me";
  /* pol: when the city side has nothing to show (no share, no city, no share opened), a wide page is one column and
     the city's note sits under the person's own, instead of a column of blank (sleep.css) */
  const c = os.city.now();
  const shares = useMemo(() => (c ? api.feed(c.id).length : 0), [tick, c?.id]);
  const quiet = !(parts[0] === "s" && parts[1]) && shares === 0;
  const [drag, setDrag] = useState(false);
  const run = (fn) => async (...args) => { try { return await fn(...args); } catch (e) { os.toast(e.message, true); return false; } };
  const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes("Files");
  return (
    <div className="frame sl-frame"
      onDragOver={(e) => { if (hasFiles(e)) { e.preventDefault(); setDrag(true); } }}
      onDragLeave={(e) => { if (e.currentTarget === e.target) setDrag(false); }}
      onDrop={(e) => { if (!hasFiles(e)) return; e.preventDefault(); setDrag(false); api.importFile(e.dataTransfer.files[0]); }}>
      <div className="sl" data-tab={tab} data-quiet={quiet ? "" : undefined}>
        <header className="sl-top">
          <button type="button" className="home" data-home aria-label={t("返回桌面")}><Raw html={CHEVRON} /></button>
          <h1>{os.title()}</h1>
          <nav className="sl-tabs">
            <a href="/sleep" className={tab === "me" ? "on" : ""}>{t("个人")}</a>
            <a href="/sleep/city" className={tab === "city" ? "on" : ""}>{t("城内")}</a>
          </nav>
          <span className="sl-lock" title={t("明细仅存于本机")}><Raw html={LOCK} />{t("本机")}</span>
        </header>
        <section className="sl-me"><Mine {...{ os, api, tick, run }} /></section>
        <section className="sl-city">
          {parts[0] === "s" && parts[1] ? <Detail key={parts[1]} {...{ os, api, tick, run, id: parts[1] }} /> : <Feed {...{ os, api, tick }} />}
        </section>
      </div>
      {drag ? <div className="sl-drop">{t("松开以导入")}</div> : null}
    </div>);
}

/* ---------- 我 ---------- */
function Mine({ os, api, tick, run }) {
  const all = api.nights();
  const days = useMemo(() => [...all.keys()].sort(), [tick, all.size]);
  const [pick, setPick] = useState("");
  const day = pick && all.has(pick) ? pick : days.at(-1) || "";
  if (!api.loaded()) return <div className="sl-hero" />;
  /* pol: with no night there is no index to show: no empty dial, no 「– 指数」 */
  if (!day) return <>
    <div className="sl-hero sl-blank">
      <p className="sl-say-one">{api.broken() ? t("无法打开已保存的数据") : t("暂无睡眠数据")}</p>
      <Import api={api} primary />
    </div>
    <div className="sl-body"><More {...{ api, run }} /></div>
  </>;
  const i = days.indexOf(day);
  return <>
    <Hero {...{ all, day, prev: days[i - 1], next: days[i + 1], setPick }} />
    <div className="sl-body">
      <Week {...{ all, day, setPick }} />
      <Share {...{ os, api, tick, run, all, day }} />
      <Import api={api} />
      <More {...{ api, run }} />
    </div>
  </>;
}

function Dial({ score, size = 168 }) {
  const r = 70, len = 2 * Math.PI * r, on = score === null ? 0 : Math.max(0.02, score / 100);
  return (
    <div className={"sl-dial" + (score === null ? "" : " " + band(score))} style={{ "--s": size + "px" }}>
      <svg viewBox="0 0 160 160" aria-hidden="true">
        <circle cx="80" cy="80" r={r} className="track" />
        {score === null ? null : <circle cx="80" cy="80" r={r} className="arc" strokeDasharray={`${len * on} ${len}`} transform="rotate(-90 80 80)" />}
      </svg>
      <span className={"n" + (score === null ? " none" : "")}>{score === null ? "–" : score}</span>
      <span className="l">{t("指数")}</span>
    </div>);
}

function Hero({ all, day, prev, next, setPick }) {
  const n = all.get(day), s = scoreOf(n, all);
  const staged = n.deep + n.rem + n.light > 0;
  const total = Math.max(1, Math.round((n.e - n.s) / 60000));
  return (
    <div className="sl-hero">
      <div className="sl-daynav">
        <button type="button" disabled={!prev} onClick={() => setPick(prev)} aria-label={t("前一夜")}><Raw html={CHEVRON} /></button>
        <span>{dayLong(day)}</span>
        <button type="button" disabled={!next} onClick={() => setPick(next)} aria-label={t("后一夜")}><Raw html={NEXT} /></button>
      </div>
      <Dial score={s.score} />
      <p className="sl-dur">{hm(n.asleep)}</p>
      <p className="sl-span">{clock(n.s, n.off)} – {clock(n.e, n.off)}</p>
      <div className={"sl-hypno" + (staged ? "" : " flat")} aria-hidden="true">
        {n.segs.map(([at, len, code], k) => <i key={k} className={"k" + code} style={{ left: (at / total) * 100 + "%", width: Math.max(0.3, (len / total) * 100) + "%" }} />)}
      </div>
      {staged ? <ul className="sl-stages">
        {/* pol: a stage the source did not record (no REM from some watches) is left out, not written as 0 分 */}
        {STAGES().filter(([k]) => n[k] > 0).map(([k, label, code]) => <li key={k}><i className={"k" + code} />{label}<b>{hm(n[k])}</b></li>)}
      </ul> : null}
      <p className="sl-parts">
        <span>{t("时长")} <b>{s.duration}</b></span>
        <span>{t("规律")} <b>{s.regular ?? "—"}</b></span>
        <span>{t("连续")} <b>{s.continuity ?? "—"}</b></span>
      </p>
    </div>);
}

function Week({ all, day, setPick }) {
  const w = weekOf(all, day);
  const list = Array.from({ length: 7 }, (_, i) => shift(day, i - 6));
  return (
    <div className="sl-card">
      <div className="sl-cardhead"><h3>{t("近 7 天")}</h3>{w ? <span className={"sl-badge " + band(w.score)}>{w.score}</span> : null}</div>
      <div className="sl-bars">
        {list.map((d) => {
          const n = all.get(d), s = n ? scoreOf(n, all).score : null;
          return (
            /* pol: a bar's length is said, not written under it: the night picked shows it above, in the one way lengths are written */
            <button type="button" key={d} className={"sl-bar" + (d === day ? " on" : "")} disabled={!n} onClick={() => setPick(d)} aria-label={n ? `${dayLong(d)} ${hm(n.asleep)}` : dayLong(d)}>
              <span className="col">{n ? <i className={band(s)} style={{ height: Math.min(100, (n.asleep / 600) * 100) + "%" }} /> : <i className="none" />}</span>
              <span className="d">{weekday(d)}</span>
            </button>);
        })}
      </div>
      {w ? <p className="meta">{t("平均 {time}", { time: hm(w.asleep) })}{w.regular !== null ? " · " + t("规律 {n}", { n: w.regular }) : ""}</p> : null}
    </div>);
}

/* 分享：只有这一行写着的几个数出去，发到现在这座城 */
function Share({ os, api, tick, run, all, day }) {
  const [span, setSpan] = useState("night");
  const [busy, setBusy] = useState(false);
  const c = os.city.now();
  const feed = useMemo(() => (c ? api.feed(c.id) : []), [tick, c?.id]);
  if (!c) return null;
  if (!c.member) return <p className="sl-note">{t("仅本城居民可分享")}</p>;
  const weekBody = shareBody("week", all, day), body = span === "week" ? weekBody : shareBody("night", all, day);
  const mine = feed.find((r) => r.by === api.me && r.body.span === span && r.body.day === day);
  const go = (fn) => async () => { setBusy(true); try { await run(fn)(); } finally { setBusy(false); } };
  return (
    <div className="sl-card sl-share">
      <div className="sl-seg" role="tablist">
        <button type="button" role="tab" aria-selected={span === "night"} className={span === "night" ? "on" : ""} onClick={() => setSpan("night")}>{t("当夜")}</button>
        <button type="button" role="tab" aria-selected={span === "week"} className={span === "week" ? "on" : ""} disabled={!weekBody} onClick={() => setSpan("week")}>{t("本周")}</button>
      </div>
      {body ? <p className="sl-preview">
        <b className={band(body.score)}>{body.score}</b>
        <span>{hours(body.hours)}</span>
        {body.regular !== undefined ? <span>{t("规律 {n}", { n: body.regular })}</span> : null}
        {body.nights ? <span>{t("{n} 夜", { n: body.nights })}</span> : null}
      </p> : null}
      <div className="sl-act">
        {mine ? <><span className="chip ok">{t("已分享")}</span><button type="button" className="link danger" disabled={busy} onClick={go(() => api.off(mine))}>{t("撤回")}</button></>
          : <button type="button" className="btn primary" disabled={!body || busy} onClick={go(() => api.share(span, day))}>{t("分享")}</button>}
        <span className="sl-to">{t("发送至「{city}」", { city: c.name })}</span>
      </div>
    </div>);
}

function Import({ api, primary = false }) {
  const input = useRef(null);
  const job = api.job(), meta = api.meta();
  return (
    <div className="sl-import">
      <input ref={input} type="file" hidden accept=".zip,.xml,.db,.sqlite,application/zip,text/xml,application/x-sqlite3,application/vnd.sqlite3"
        onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) api.importFile(f); }} />
      {job ? <div className="sl-prog" role="progressbar" aria-valuenow={Math.round(job.p * 100)} aria-valuemin={0} aria-valuemax={100}>
        <i style={{ width: job.p * 100 + "%" }} /><span>{t("读取 {p}%", { p: Math.round(job.p * 100) })}</span></div>
        : <button type="button" className={"btn" + (primary ? " primary sl-moon" : "")} onClick={() => input.current.click()}>{t("导入")}</button>}
      {meta && !job && !primary ? <span className="meta">{fmt.date(meta.at)} · {meta.kind === "hc" ? "Health Connect" : t("Apple 健康")}</span> : null}
    </div>);
}

function More({ api, run }) {
  const [armed, setArmed] = useState(false);
  useEffect(() => { if (!armed) return; const x = setTimeout(() => setArmed(false), 4000); return () => clearTimeout(x); }, [armed]);
  const n = api.nights().size;
  return <>
    <details className="sl-more">
      <summary>{t("导出方法")}</summary>
      <p><b>iPhone</b>{" "}{t("健康 → 右上角头像 → 导出所有健康数据 → 存储到「文件」")}</p>
      <p><b>{t("安卓")}</b>{" "}{t("Health Connect → 管理数据 → 备份和恢复 → 导出")}</p>
    </details>
    <details className="sl-more">
      <summary>{t("指数算法")}</summary>
      <ul>
        <li>{t("时长占 50%：睡眠 7–9 小时为满分")}</li>
        <li>{t("规律占 30%：睡眠中点与前几夜相差半小时以内为满分")}</li>
        <li>{t("连续占 20%：睡眠时间占比 90% 以上为满分")}</li>
      </ul>
    </details>
    {n ? <details className="sl-more">
      <summary>{t("本机明细")}</summary>
      <p className="sl-wipe">
        <span className="chip">{t("{n} 夜 · 加密", { n })}</span>
        <button type="button" className="link danger" onClick={armed ? run(async () => { await api.wipe(); setArmed(false); }) : () => setArmed(true)}>{armed ? t("再次点击以清除") : t("清除")}</button>
      </p>
      <p className="meta">{t("清除后需重新导入；已分享的内容不受影响")}</p>
    </details> : null}
  </>;
}

/* ---------- 城里 ---------- */
function Feed({ os, api, tick }) {
  const c = os.city.now();
  const list = useMemo(() => (c ? api.feed(c.id) : []), [tick, c?.id]);
  if (!c) return <p className="empty sl-pad">{t("尚未加入城")}</p>;
  return (
    <div className="sl-pad">
      <header className="sl-ch"><h2>{c.name}</h2>{c.member ? null : <span className="chip sm">{t("参观")}</span>}</header>
      {list.length ? <div className="sl-feed">
        {list.map((r) => (
          <a key={r.id} className="sl-row" href={"/sleep/s/" + r.id}>
            <Raw html={sigil(r.by, 44)} />
            <span className="grow">
              <strong>{os.name(r.by)} <Unsent pending={r.pending} /></strong>
              <span>{period(r.body)} · {hours(r.body.hours)}{r.body.regular !== undefined ? " · " + t("规律 {n}", { n: r.body.regular }) : ""}</span>
            </span>
            {r.says.length ? <span className="sl-n"><Raw html={TALK} />{r.says.length}</span> : null}
            <span className={"sl-badge " + band(r.body.score)}>{r.body.score}</span>
          </a>))}
      </div> : <p className="empty">{t("城内暂无分享")}</p>}
    </div>);
}

function Detail({ os, api, tick, run, id }) {
  const c = os.city.now();
  const list = useMemo(() => (c ? api.feed(c.id) : []), [tick, c?.id]);
  const r = list.find((x) => x.id === id);
  const back = <a className="home ghost sl-back" href="/sleep/city" aria-label={t("返回城内列表")}><Raw html={CHEVRON} /></a>;
  if (!r) return <div className="sl-pad">{back}<p className="empty">{t("此分享已不存在")}</p></div>;
  const b = r.body;
  return (
    <div className="sl-pad">
      {back}
      <div className="sl-dcard">
        <Raw html={sigil(r.by, 56)} />
        <h2>{os.name(r.by)}</h2>
        <p className="meta">{b.span === "week" ? t("{range} 当周", { range: period(b) }) : dayLong(b.day)}</p>
        <Dial score={b.score} size={132} />
        <p className="sl-stats">
          <span>{hours(b.hours)}</span>
          {b.regular !== undefined ? <span>{t("规律 {n}", { n: b.regular })}</span> : null}
          {b.nights ? <span>{t("{n} 夜", { n: b.nights })}</span> : null}
        </p>
        {r.by === api.me ? <button type="button" className="link danger" onClick={run(async () => { await api.off(r); os.go("sleep/city"); })}>{t("撤回")}</button> : null}
      </div>
      <div className="sl-says">
        {r.says.map((s) => (
          <div key={s.id} className="sl-say">
            <Raw html={sigil(s.by, 32)} />
            <div className="grow"><b>{os.name(s.by)}</b> <span className="meta">{fmt.ago(s.at)}</span> <Unsent pending={s.pending} /><p>{s.body.text}</p></div>
            {s.by === api.me ? <button type="button" className="sl-x" aria-label={t("撤回")} onClick={run(() => api.off(s))}>×</button> : null}
          </div>))}
      </div>
      {c?.member ? <Say {...{ api, run, id: r.id, city: c }} /> : null}
    </div>);
}

function Say({ api, run, id, city }) {
  const [text, setText] = useState(""), [busy, setBusy] = useState(false);
  const send = async (e) => {
    e.preventDefault();
    if (!text.trim() || busy) return;
    setBusy(true);
    const ok = await run(() => api.say(id, text))();
    setBusy(false);
    if (ok !== false) setText("");
  };
  return (
    <form className="sl-sayform" onSubmit={send}>
      <textarea className="field" rows={2} value={text} maxLength={SAY_MAX} placeholder={t("发表评论")}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) send(e); }} />
      <div className="sl-act"><button type="submit" className="btn primary" disabled={!text.trim() || busy}>{t("发送")}</button><span className="sl-to">{t("发送至「{city}」", { city: city.name })}</span></div>
    </form>);
}
