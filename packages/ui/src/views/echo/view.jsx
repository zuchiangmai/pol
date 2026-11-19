/* 回声的界面（React）。index.js 管数据和动作（城的记录、和服务器说话、签名），这里只管画。
   三处：所有活动（一墙小剧场，或者一张表）；一场的回声（大剧场、一句话、几个数、最响的几声、在哪、谁带起来的、跟同类比、留下、怎么听的）；
   叠在上面的几张：听一次、听不清和抽查、设置。设计见 EVENTS.md「回声」。 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { cityMark } from "../../v02/lib/ui.js";
import { keysHref } from "../../v02/lib/city-off.js";
import { CHEVRON } from "../../v02/lib/frame.js";
import { useTick, Raw } from "../../v02/lib/live.jsx";
import { FileImage } from "../../v02/file.tsx";
import { wall, mdLabel, endOf, over, hueOf } from "./lib/ev.js";
import { termsOf, tooCommon, windowOf, median, rankOf, rowOf } from "./lib/echo.js";
import { domain, fmt } from "../../v02/lib/i18n.js";
import { said } from "../../v02/lib/said.js";
import { GEO, geometry, theaterHtml, WEDGE_NAME, PF_NAME } from "./draw.js";
import { metrics } from "./metrics.js";
import { GROUPS, SOURCES, CALLS, FREE, CJK, onFor, JOA, callsOf, KEY_OF } from "./plan.js";
import "./echo.css";

const t = domain("echo");
const DAY = 864e5;
/* 去哪听、各打几次：plan.js（能力 echo.listen 也用） */


const dayName = (d) => (d == null ? "" : d === 0 ? t("当天") : d > 0 ? t("第 {n} 天", { n: d }) : t("前 {n} 天", { n: -d }));
const ROW_NAMES = () => [t("活动前"), t("当天"), t("1–3 天"), t("4–7 天"), t("之后")];
const WHO_NAME = () => ({ city: t("城内"), own: t("主办发布"), person: t("个人"), org: t("媒体与机构"), unsure: t("待确认") });
const pct = (v) => fmt.number(v, { style: "percent", maximumFractionDigits: 0 });
/* 这一场第几天了；满 30 天就算听完 */
const ageOf = (api, e) => api.dayOf(Date.now(), e);
const markOf = (api, m) => (!m.heard ? [t("未统计"), ""] : m.sum.unsure ? [t("待确认 {n}", { n: m.sum.unsure }), "warn"] : ageOf(api, m.e) >= 30 ? [t("已定稿"), "done"] : [dayName(ageOf(api, m.e)), "ok"]);

export function EchoView({ os, sub, api }) {
  const tick = useTick(os, ["ev/*", "arc/*", "id/*", "name/*"], { also: [api.onChange] });
  const c = api.here(), ok = !!c && api.steward(c.id);
  const [kind, id, panel] = (sub || "").split("/");
  useEffect(() => { if (ok) api.loadCity(c.id); }, [c?.id, ok]);
  const w = useMemo(() => api.arch(), [tick]);
  const frame = useRef(null);
  useLayoutEffect(() => { if (frame.current) frame.current.scrollTop = 0; }, [kind, id]);
  const cd = ok ? api.city(c.id) : null;
  const use = cd?.view?.usage;
  const p = { os, api, c, w, tick };
  const body = !c ? <p className="ec-none">{t("请先进入一座城")}</p>
    : !ok ? <p className="ec-none">{t("回声仅限本城协调者使用")}</p>
    : kind === "e" ? <Event key={id} {...p} id={id} panel={panel} />
    : <Home {...p} />;
  return (
    <div className="frame ec-frame" ref={frame}>
      <header className="ec-bar">
        <button type="button" className="home" data-home="" aria-label={t("返回桌面")}><Raw html={CHEVRON} /></button>
        <h1><a href="/echo">{os.title()}</a></h1>
        {c ? <span className="ec-city"><Raw html={cityMark(c, 18)} />{c.name}</span> : null}
        <span className="grow" />
        {ok && use ? <span className="ec-use">{t("{month} 调用 {n} 次", { month: fmt.date(Date.now(), { month: "long" }), n: use.calls })}</span> : null}
        {ok ? <a className="ec-btn" href="/echo/settings">{t("设置")}</a> : null}
      </header>
      <div className="ec">{body}</div>
      {ok && kind === "settings" ? <Settings {...p} /> : null}
    </div>);
}

/* ---------- 零件 ---------- */
const Tag = ({ tone = "", children }) => <span className={"ec-tag " + tone}>{children}</span>;
/* 小剧场：墙上、同类比 */
const Mini = ({ m, g, label }) => <Raw html={theaterHtml(geometry(m.pts, m.seats, g, { unheard: !m.heard }), { label })} />;

/* ---------- 所有活动 ---------- */
function Home({ os, api, c, w }) {
  const cd = api.city(c.id), view = cd?.view;
  const models = api.eventsIn(c.id).map((e) => api.model(e, w));
  const [cat, setCat] = useState("");
  const cats = [...new Set(models.map((m) => m.cat).filter(Boolean))];
  const shown = models.filter((m) => !cat || m.cat === cat);
  const keys = view?.keys || {};
  const canHear = api.canHear(keys);
  /* 要处理：听不清的；结束了一个月以内、还没听的（只给有链接的人看的不算） */
  const todo = [...models.filter((m) => m.sum.unsure).slice(0, 3).map((m) => ({ m, kind: "check" })),
    ...models.filter((m) => !m.heard && m.e.scope !== "link" && over(m.e) && Date.now() - endOf(m.e) < 30 * DAY).slice(0, 3).map((m) => ({ m, kind: "hear" }))].slice(0, 3);
  const look = api.pref.view === "table" ? "table" : "wall";
  return <>
    {cd?.err ? <p className="ec-say bad">{cd.err}</p> : null}
    {todo.length ? <div className="ec-todo">{todo.map(({ m, kind }) => (
      <a key={kind + m.e.id} className={"ec-todo-c" + (kind === "check" ? " check" : "")} href={"/echo/e/" + m.e.id + (kind === "check" ? "/check" : canHear ? "/listen" : "")}>
        <span><b>{m.e.title}</b><span>{mdLabel(wall(m.e.start, m.e.tz))}</span></span>
        {/* pol: one primary per screen; these are the same step on several events, so none is the primary */}
        {kind === "check" ? <Tag tone="warn">{t("待确认 {n}", { n: m.sum.unsure })}</Tag> : <span className="ec-btn">{t("开始统计")}</span>}
      </a>))}</div> : null}
    <div className="ec-tools">
      {cats.length ? <div className="ec-seg" role="group" aria-label={t("类别")}>
        {["", ...cats].map((x) => <button key={x || "all"} type="button" className={x === cat ? "on" : ""} aria-pressed={x === cat} onClick={() => setCat(x)}>{x || t("全部")}</button>)}</div> : null}
      <span className="grow" />
      <div className="ec-seg" role="group" aria-label={t("视图")}>
        <button type="button" className={look === "wall" ? "on" : ""} aria-pressed={look === "wall"} onClick={() => api.setPref("view", "wall")}>{t("剧场")}</button>
        <button type="button" className={look === "table" ? "on" : ""} aria-pressed={look === "table"} onClick={() => api.setPref("view", "table")}>{t("表格")}</button>
      </div>
    </div>
    {!models.length ? <p className="ec-none">{t("暂无活动")}</p>
      : look === "wall" ? <div className="ec-wall">{shown.map((m) => { const [mark, tone] = markOf(api, m);
        /* pol: an event never counted, with no seats and nothing said in the city, has nothing to draw:
           one plain 未统计 where the theatre would be, no empty arc, no zeros or dashes. Numbers are shown when there are some */
        const blank = !m.heard && !m.seats.n && !m.pts.length;
        const nums = m.heard ? [t("签到人数 {n}", { n: fmt.number(m.seats.came) }), t("提及 {n}", { n: fmt.number(m.sum.items) }), t("互动 {n}", { n: fmt.number(m.sum.eng) })]
          : m.seats.came ? [t("签到人数 {n}", { n: fmt.number(m.seats.came) })] : [];
        return (
        <a key={m.e.id} className="ec-cell" href={"/echo/e/" + m.e.id}>
          <span className="ec-cell-th">{blank ? <span className="ec-th-none" style={{ width: GEO.wall.w, height: GEO.wall.h }}>{mark}</span> : <Mini m={m} g={GEO.wall} label={m.e.title} />}</span>
          <span className="ec-cell-h"><span>{mdLabel(wall(m.e.start, m.e.tz))}</span>{blank ? null : <Tag tone={tone}>{mark}</Tag>}</span>
          <b className="ec-cell-t">{m.e.title}</b>
          {nums.length ? <span className="ec-cell-n">{nums.map((x) => <span key={x}>{x}</span>)}</span> : null}
        </a>); })}</div>
      : <Table {...{ api, shown, cat }} />}
  </>;
}

/* 表：一场一行，按第 7 天的提及排；最后一行是这些活动的中位 */
function Table({ api, shown, cat }) {
  const rows = shown.map((m) => ({ m, s7: api.by7(m), a: m.seats }))
    .sort((a, b) => (b.m.heard ? b.s7.items : -1) - (a.m.heard ? a.s7.items : -1) || (b.m.heard ? b.s7.eng : 0) - (a.m.heard ? a.s7.eng : 0));
  const heard = rows.filter((r) => r.m.heard), rated = rows.filter((r) => r.a.rate !== null);
  const n = (v) => fmt.number(v);
  return (
    <div className="ec-table" role="table" aria-label={t("所有活动")}>
      <div className="ec-tr head" role="row"><span role="columnheader">{t("活动")}</span><span role="columnheader">{t("日期")}</span><span role="columnheader">{t("类别")}</span>
        <span role="columnheader">{t("签到人数")}</span><span role="columnheader">{t("签到率")}</span><span role="columnheader" className="sort">{t("提及 · 第 7 天")}</span>
        <span role="columnheader">{t("互动 · 第 7 天")}</span><span role="columnheader">{t("城内")}</span><span role="columnheader" /></div>
      {rows.map(({ m, s7, a }) => { const [mark, tone] = markOf(api, m); return (
        <a key={m.e.id} className="ec-tr" role="row" href={"/echo/e/" + m.e.id}>
          <b role="cell">{m.e.title}</b><span role="cell">{mdLabel(wall(m.e.start, m.e.tz))}</span><span role="cell">{m.cat || "—"}</span>
          <span role="cell">{n(m.seats.came)}</span><span role="cell">{a.rate === null ? "—" : pct(a.rate)}</span>
          <b role="cell">{m.heard ? n(s7.items) : "—"}</b><span role="cell">{m.heard ? n(s7.eng) : "—"}</span><span role="cell">{n(m.sum.city)}</span>
          <span role="cell"><Tag tone={tone}>{mark}</Tag></span>
        </a>); })}
      {rows.length > 2 ? <div className="ec-tr foot" role="row"><span role="cell">{cat ? t("{cat} · 中位数", { cat }) : t("中位数")}</span><span role="cell" /><span role="cell" />
        <span role="cell">{n(median(rows.map((r) => r.m.seats.came)))}</span><span role="cell">{rated.length ? pct(median(rated.map((r) => r.a.rate))) : "—"}</span>
        <span role="cell">{heard.length ? n(median(heard.map((r) => r.s7.items))) : "—"}</span><span role="cell">{heard.length ? n(median(heard.map((r) => r.s7.eng))) : "—"}</span>
        <span role="cell">{n(median(rows.map((r) => r.m.sum.city)))}</span><span role="cell" /></div> : null}
    </div>);
}

/* ---------- 一场的回声 ---------- */
function Event({ os, api, c, w, id, panel }) {
  const e = api.find(id);
  const [sel, setSel] = useState(null);
  useEffect(() => { if (e) api.loadEvent(e); }, [id, !!e]);
  if (!e) return <p className="ec-none">{t("正在载入…")}</p>;
  if (e.polis !== c.id) return <p className="ec-none">{t("本场活动不属于本城")}</p>;
  const m = api.model(e, w, true), ed = api.event(e.id), job = api.job(e.id), view = api.city(c.id)?.view;
  const keys = view?.keys || {};
  const peers = api.eventsIn(c.id).map((x) => (x.id === e.id ? m : api.model(x, w))).filter((x) => x.cat === m.cat && (x.heard || x.e.id === e.id));
  const loud = m.pts.filter((p) => p.who === "person" || p.who === "org").sort((a, b) => (b.eng || 0) - (a.eng || 0));
  const picked = m.pts.find((p) => p.id === sel) || loud[0] || m.pts.find((p) => p.who === "unsure") || null;
  const age = ageOf(api, e);
  /* 上一回真听了的地方（跳过的不算）、判过的条数：城外没听到时，说清楚是没听还是听了没有 */
  const last = ed?.view?.runs?.slice(-1)[0];
  const heardAt = Object.entries(last?.src || {}).filter(([, x]) => x.st === "done").map(([k]) => k);
  const judged = (ed?.view?.items || []).filter((x) => x.ai || x.human).length;
  /* 同类其他活动（统计过的）第 7 天互动的中位：至少两场才比 */
  const others = peers.filter((x) => x !== m && x.heard).map((x) => api.by7(x));
  const med7 = others.length >= 2 && median(others.map((x) => x.eng)) > 0 ? median(others.map((x) => x.eng)) : null;
  return <>
    <nav className="ec-up"><a href="/echo"><Raw html={CHEVRON} />{t("所有活动")}</a><span className="grow" /><a className="ec-link" href={"/echo/e/" + e.id + "/share"}>{t("分享卡")}</a></nav>
    <section className="ec-head">
      {/* pol: the cover is a file the shell shows by its CID (os.file) */}
      {api.coverOf(e) ? <a className="ec-poster img" href={"/events/" + e.id} aria-label={t("活动页面")}><FileImage os={os} cid={api.coverOf(e).cid} type={api.coverOf(e).type} alt="" /></a>
        : <a className="ec-poster" href={"/events/" + e.id} style={{ "--h": hueOf(e) }} aria-label={t("活动页面")}><span>{e.title}</span></a>}
      <div className="ec-head-m">
        <span className="ec-meta">{[mdLabel(wall(e.start, e.tz)), e.place, os.name(e.host)].filter(Boolean).join(" · ")}</span>
        <h2 className="ec-serif ec-title">{e.title}</h2>
        <div className="ec-tags">
          <CatButton {...{ api, e, cat: m.cat, cats: [...new Set(api.eventsIn(c.id).map((x) => api.model(x, w).cat).filter(Boolean))] }} />
          {age >= 0 ? <Tag tone={age >= 7 ? "ok" : ""}>{age >= 30 ? t("已定稿") : dayName(age)}</Tag> : null}
          {m.sum.unsure ? <Tag tone="warn">{t("待确认 {n}", { n: m.sum.unsure })}</Tag> : null}
          {ed?.view?.runs?.length ? <Tag tone="line">{t("已统计 {n} 次", { n: ed.view.runs.length })}</Tag> : null}
          {e.scope === "link" ? <Tag tone="line">{t("仅限持链接者")}</Tag> : null}
        </div>
      </div>
      {e.scope !== "link" && !job ? <a className={"ec-btn primary" + (api.canHear(keys) ? "" : " off")} href={"/echo/e/" + e.id + "/listen"}>{m.heard ? t("重新统计") : t("开始统计")}</a> : null}
    </section>
    <p className="ec-serif ec-line">{sentence(m, heardAt, med7, api.by7(m))}</p>
    {m.heard && !m.sum.authors && !job ? <div className="ec-unsure">
      {heardAt.length === 1 && heardAt[0] === "web" ? <Tag tone="line">{t("仅统计网页")}</Tag> : null}
      {judged ? <span className="ec-meta">{t("已判定 {n} 条，均与本场无关", { n: judged })}</span> : null}
      <span className="grow" />
      {!keys.justoneapi ? <a href={keysHref(e.polis)}>{t("配置社交平台密钥 ›")}</a> : null}
      {e.scope !== "link" ? <a href={"/echo/e/" + e.id + "/listen"}>{t("更换关键词 ›")}</a> : null}</div> : null}
    {job ? <Listening {...{ api, e, job }} /> : null}
    {ed?.err ? <p className="ec-say bad">{ed.err}</p> : null}
    <div className="ec-main">
      <div className="ec-stage-col">
        <Theater {...{ m, picked, setSel, pending: age < 30 ? 4 : -1 }} />
        <Legend />
      </div>
      <Pan {...{ os, api, e, p: picked }} />
    </div>
    <Numbers {...{ api, m, peers }} />
    {m.sum.unsure ? <div className="ec-unsure"><b>{t("待确认 {n}", { n: m.sum.unsure })}</b>
      {m.pts.filter((p) => p.who === "unsure").slice(0, 6).map((p) => <button key={p.id} type="button" className={"ec-chip dashed" + (picked?.id === p.id ? " on" : "")} onClick={() => setSel(p.id)}>{[PF_NAME()[p.pf], dayName(p.day)].filter(Boolean).join(" · ")}</button>)}
      <span className="grow" /><a href={"/echo/e/" + e.id + "/check"}>{t("审核 ›")}</a></div>
      : m.heard ? <div className="ec-unsure"><span className="grow" /><a href={"/echo/e/" + e.id + "/check"}>{t("已排除与抽查 ›")}</a></div> : null}
    {m.heard ? <Timeline {...{ m, setSel }} /> : null}
    {e.scope !== "link" ? <AddLink {...{ os, api, e, busy: !!job }} /> : null}
    {loud.length ? <><h3 className="ec-h">{t("互动最多的内容")}</h3><div className="ec-loud">{loud.slice(0, 3).map((p) => <Card key={p.id} p={p} onPick={() => setSel(p.id)} />)}</div></> : null}
    {m.heard ? <div className="ec-two"><Where {...{ m, ed }} /><Themes {...{ m, ed, setSel }} /></div> : null}
    {m.heard && loud.length ? <Voices {...{ loud }} /> : null}
    {peers.length > 1 ? <Peers {...{ api, m, peers }} /> : null}
    {m.heard ? <Keep {...{ os, api, e, m, w, ed }} /> : null}
    {ed?.view?.runs?.length ? <How {...{ os, ed }} /> : null}
    {panel === "listen" ? <ListenSheet {...{ api, e, m, ed, view }} /> : null}
    {panel === "check" ? <Check {...{ os, api, e }} /> : null}
    {panel === "share" ? <ShareSheet {...{ os, api, e, m }} /> : null}
  </>;
}

/* 那一句话：全是数，程序填句型，不让模型写。heardAt 是上一回真统计了的平台；med 是同类其他活动第 7 天互动的中位（没有就是 null） */
function sentence(m, heardAt = [], med = null, m7 = m.sum) {
  const a = m.seats, n = (v) => fmt.number(v);
  const head = !a.all ? "" : a.rate === null ? t("签到人数 {n}。", { n: n(a.came) }) : t("签到人数 {n}，签到率 {rate}。", { n: n(a.came), rate: pct(a.rate) });
  if (!m.heard) return head + t("网上未统计。");
  if (!m.sum.items) return head + (heardAt.length === 1 && heardAt[0] === "web" ? t("网页上 0 条提及。") : t("网上 0 条提及。"));
  const v = { items: n(m.sum.items), authors: n(m.sum.authors), platforms: m.sum.platforms, eng: n(m.sum.eng), views: n(m.sum.views) };
  const out = m.sum.viewsN ? t("网上 {items} 条提及，来自 {authors} 位作者、{platforms} 个平台，互动 {eng} 次，浏览至少 {views} 次。", v)
    : t("网上 {items} 条提及，来自 {authors} 位作者、{platforms} 个平台，互动 {eng} 次。", v);
  const cmp = med ? t("第 7 天的互动是同类中位的 {x} 倍。", { x: fmt.number(m7.eng / med, { maximumFractionDigits: 1 }) }) : "";
  return head + out + cmp;
}

/* 类别：只在同类活动之间比。点一下改 */
function CatButton({ api, e, cat, cats }) {
  const [open, setOpen] = useState(false), [v, setV] = useState(cat);
  if (!open) return <button type="button" className="ec-tag btn" onClick={() => { setV(cat); setOpen(true); }}>{cat || t("未分类")} ▾</button>;
  const save = async (x) => { setOpen(false); if (x !== cat) await api.setCat(e, x.trim()); };
  return <span className="ec-cat">
    <input className="field" value={v} maxLength={20} list="ec-cats" autoFocus aria-label={t("类别")} placeholder={t("例如：讲座")} onChange={(x) => setV(x.target.value)}
      onKeyDown={(x) => { if (x.key === "Enter") save(v); if (x.key === "Escape") setOpen(false); }} />
    <datalist id="ec-cats">{cats.map((x) => <option key={x} value={x} />)}</datalist>
    <button type="button" className="ec-btn" onClick={() => save(v)}>{t("保存", { $ctx: "按钮：保存类别" })}</button>
  </span>;
}

/* 大剧场：宽的时候按宽屏那一座画，窄的时候按手机那一座；再按盒子的宽度整体缩放。每个点都是按钮 */
function Theater({ m, picked, setSel, pending }) {
  const box = useRef(null), [wd, setWd] = useState(820);
  useLayoutEffect(() => {
    const el = box.current, fit = () => setWd(el.clientWidth || 820);
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const g = wd >= 600 ? GEO.big : GEO.phone;
  const geo = useMemo(() => geometry(m.pts, m.seats, g, { unheard: !m.heard, pending }), [m, g, pending]);
  const k = Math.min(1.25, wd / g.w), names = WEDGE_NAME(), rows = ROW_NAMES(), who = WHO_NAME(), pf = PF_NAME();
  /* 方向键：左右按从左到右的顺序走，上下按由近到远；Home、End 到头 */
  const order = useMemo(() => geo.dots.slice().sort((a, b) => a.x - b.x || b.y - a.y).map((d) => d.p.id), [geo]);
  const tab = picked && order.includes(picked.id) ? picked.id : order[0];
  const walk = (x) => {
    const i = order.indexOf(x.target?.dataset?.id);
    if (i < 0) return;
    const j = x.key === "ArrowRight" || x.key === "ArrowDown" ? i + 1 : x.key === "ArrowLeft" || x.key === "ArrowUp" ? i - 1 : x.key === "Home" ? 0 : x.key === "End" ? order.length - 1 : -2;
    if (j === -2) return;
    x.preventDefault();
    const id = order[Math.max(0, Math.min(order.length - 1, j))];
    setSel(id);
    box.current?.querySelector(`[data-id="${id}"]`)?.focus();
  };
  return (
    <div className="ec-stage" ref={box} style={{ height: g.h * k }}>
      <div className={"ec-th " + (g === GEO.big ? "big" : "small")} style={{ width: g.w, height: g.h, transform: `scale(${k})` }} role="group" aria-label={t("本场提及分布：由内向外按时间排列，扇区表示平台")} onKeyDown={walk}>
        <span className="ec-rings" style={{ height: g.cy }}>
          <i className="ec-floor" style={{ left: g.cx - g.stage, top: g.cy - g.stage, width: 2 * g.stage, height: 2 * g.stage }} />
          {geo.rows.map((r, i) => <i key={r} className={"ec-ring" + (i === pending ? " pending" : "")} style={{ left: g.cx - r, top: g.cy - r, width: 2 * r, height: 2 * r }} />)}
        </span>
        {geo.seps.map((deg) => <i key={deg} className="ec-sep" style={{ left: g.cx, top: g.cy, width: g.sepOut, "--in": g.sepIn + "px", transform: `rotate(${-deg}deg)` }} />)}
        <i className="ec-base" style={{ top: g.cy }} />
        {geo.seats.map((s, i) => <i key={i} className={"ec-seat" + (s.on ? " on" : "")} style={{ left: s.x - g.seatD / 2, top: s.y - g.seatD / 2, width: g.seatD, height: g.seatD }} />)}
        {geo.dots.map((d) => <button key={d.p.id} type="button" className={"ec-dot " + d.p.who + (picked?.id === d.p.id ? " on" : "")} data-id={d.p.id} tabIndex={d.p.id === tab ? 0 : -1}
          style={{ left: d.x - d.d / 2, top: d.y - d.d / 2, width: d.d, height: d.d }} onClick={() => setSel(d.p.id)}
          aria-label={[pf[d.p.pf] || names[d.p.w], dayName(d.p.day), who[d.p.who]].filter(Boolean).join(" · ")} />)}
        {geo.labels.map((l) => <span key={l.k} className="ec-wl" style={{ left: l.x, top: l.y }}>{names[l.k]}</span>)}
        {g.labelR ? geo.rows.map((r, i) => <span key={"r" + i} className="ec-rl" style={{ left: g.cx - r, top: g.cy + 5 }}>{g === GEO.big ? rows[i] : [t("前"), t("当天"), "1–3", "4–7", t("后")][i]}</span>) : null}
        <span className="ec-stage-n" style={{ left: g.cx, top: g.cy + 8 }}>{m.seats.all ? t("签到人数 {n} · 缺席 {m}", { n: m.seats.came, m: m.seats.absent }) : t("暂无报名")}</span>
      </div>
    </div>);
}

const Legend = () => {
  const who = WHO_NAME();
  return (
    <div className="ec-legend">
      <span><i className="ec-seat on" />{t("已签到")}</span>
      {["city", "own", "person", "org", "unsure"].map((k) => <span key={k}><i className={"ec-dot " + k} />{who[k]}</span>)}
      <span className="grow" />
      <span>{t("互动")}<i className="ec-sz s" />{t("<100")}<i className="ec-sz m" />{t("100–999")}<i className="ec-sz l" />{t("≥1000")}</span>
    </div>);
};

/* 点开的那一条：原文里标出判断的依据；听不清的就地判；判错了的能改 */
function Pan({ os, api, e, p }) {
  const [busy, setBusy] = useState(false), box = useRef(null);
  /* 窄屏上原文在剧场下面：选中一个点就把它滚进来 */
  useEffect(() => { if (p && box.current && box.current.getBoundingClientRect().top > innerHeight - 80) box.current.scrollIntoView({ block: "nearest", behavior: "smooth" }); }, [p?.id]);
  if (!p) return <aside className="ec-pan"><p className="ec-none-s">{t("选择一个点查看原文")}</p></aside>;
  const pf = PF_NAME(), who = WHO_NAME();
  const go = (v) => async () => { setBusy(true); try { await api.verdict(e, p.id, v); } catch (x) { os.toast(x.message, true); } setBusy(false); };
  if (p.city) {
    const what = p.kind === "connect" ? t("{name} 将本场的一件素材添加到自己的专题", { name: os.name(p.by) })
      : p.kind === "comment" ? t("{name} 评论了本场的一件素材", { name: os.name(p.by) }) : t("本场已收入专题");
    return <aside className="ec-pan"><div className="ec-pan-h"><b>{t("城内")}</b><span>{dayName(p.day)}</span></div><p>{what}</p><span className="grow" /><div className="ec-pan-f"><a href={p.href}>{t("前往档案馆 ›")}</a></div></aside>;
  }
  const text = p.text || p.title || "", i = p.span ? text.indexOf(p.span) : -1;
  const src = p.human ? t("人工确认") : p.ai === "u" ? "" : t("AI 判定");
  return (
    <aside className="ec-pan" ref={box}>
      <div className="ec-pan-h"><b>{pf[p.pf] || p.pf}</b><span>{[dayName(p.day), p.own ? t("主办发布") : p.org ? (p.author || who.org) : t("个人")].filter(Boolean).join(" · ")}</span></div>
      {text ? <p className="ec-pan-t">{i >= 0 ? <>{text.slice(0, i)}<mark>{p.span}</mark>{text.slice(i + p.span.length)}</> : text}</p> : null}
      {metrics(p) ? <span className="ec-pan-m">{metrics(p)}</span> : null}
      {p.via ? <span className="ec-meta">{p.via === "hand" ? t("手动添加") : p.q ? t("{src} · 检索词「{q}」", { src: PF_NAME()[p.via] || PF_NAME()[p.pf] || p.via, q: p.q }) : PF_NAME()[p.via] || p.via}</span> : null}
      {p.who === "unsure" ? <div className="ec-pan-q">
        <Tag tone="warn">{p.on ? t("待确认 · 依据：{on}", { on: p.on }) : t("待确认")}</Tag>
        <div className="ec-two-b"><button type="button" className="ec-btn" disabled={busy} onClick={go("n")}>{t("不相关")}</button><button type="button" className="ec-btn primary" disabled={busy} onClick={go("y")}>{t("相关")}</button></div>
      </div> : <div className="ec-tags">{src ? <Tag tone={p.human ? "ok" : "ai"}>{src}</Tag> : null}{p.on ? <Tag tone="line">{t("依据：{on}", { on: p.on })}</Tag> : null}
        {!p.human && typeof p.sc === "number" ? <Tag tone="line">{t("把握度 {p}", { p: pct(p.sc) })}</Tag> : null}</div>}
      <span className="grow" />
      <div className="ec-pan-f">{p.url ? <a href={p.url} target="_blank" rel="noopener noreferrer">{t("原帖 ↗")}</a> : null}
        {p.who !== "unsure" ? <button type="button" className="ec-link" disabled={busy} onClick={go(p.human ? "" : "n")}>{p.human ? t("撤回确认") : t("与本场无关")}</button> : null}</div>
    </aside>);
}

/* 影响力的几个数：签到人数、网上提及、互动、浏览、媒体和机构、城内；同类中位按第 7 天、只比同类别里统计过的其他活动 */
function Numbers({ api, m, peers }) {
  const a = m.seats, s = m.sum, n = (v) => fmt.number(v);
  const others = peers.filter((x) => x !== m && x.heard).map((x) => api.by7(x));
  const med = (k) => (others.length >= 2 ? t("同类中位数 {n}", { n: n(median(others.map((x) => x[k]))) }) : "");
  const cells = [
    /* 报名写开始那一刻已报名的人数：就是签到率的分母 */
    [t("签到人数"), n(a.came), [t("报名 {n}", { n: n(a.registered) }), a.rate === null ? "" : t("签到率 {p}", { p: pct(a.rate) }), a.walk ? t("临时到场 {n}", { n: n(a.walk) }) : ""]],
    [t("网上提及"), m.heard ? n(s.items) : "—", m.heard ? [t("{n} 位作者", { n: n(s.authors) }), t("{n} 个平台", { n: s.platforms }), med("items")] : []],
    [t("互动"), m.heard ? n(s.eng) : "—", m.heard ? [t("点赞、评论、转发、收藏"), med("eng"), s.share ? t("最高单条占 {p}", { p: pct(s.share) }) : ""] : []],
    [t("浏览"), s.viewsN ? "≥ " + n(s.views) : "—", m.heard ? [s.viewsN ? t("{n} 条有公开浏览数", { n: n(s.viewsN) }) : t("平台未提供浏览数")] : []],
    [t("媒体与机构"), m.heard ? n(s.orgs.length) : "—", [s.orgs.slice(0, 3).join(t("、", { $ctx: "并列的几个名字之间的分隔号" }))]],
    [t("城内"), n(s.city), [t("添加到专题 {a} · 评论 {b} · 收入专题 {c}", { a: n(s.connects), b: n(s.comments), c: n(s.sets) })]],
  ];
  return (
    <>
      <div className="ec-nums">{cells.map(([label, v, sub]) => (
        <div key={label}><span className="k">{label}</span><b>{v}</b><span>{sub.filter(Boolean).join(" · ")}</span></div>))}</div>
      {m.heard && s.items ? <p className="ec-meta ec-when">{[s.peakDay === null ? "" : s.peakDay === 0 ? t("当天提及最多") : t("第 {d} 天提及最多", { d: s.peakDay }),
        t("开始后 7 天内占 {p}", { p: pct(s.week) })].filter(Boolean).join(" · ")}</p> : null}
    </>);
}

/* 时间线：开始前 7 天到之后 30 天，一天一根，按谁发的分段（待确认的不算）；最高的那天标出来，点一根选中那天互动最多的一条 */
function Timeline({ m, setSel }) {
  const days = [];
  for (let d = -7; d <= 30; d++) days.push({ d, ps: [] });
  for (const p of m.pts) if (p.who !== "unsure") { const i = Math.max(-7, Math.min(30, p.day)) + 7; days[i].ps.push(p); }
  const top = Math.max(1, ...days.map((x) => x.ps.length));
  if (top === 1 && !days.some((x) => x.ps.length)) return null;
  const peak = days.reduce((a, b) => (b.ps.length > a.ps.length ? b : a));
  const who = WHO_NAME(), order = ["own", "person", "org", "city"];
  return (
    <section className="ec-tl" aria-label={t("每日提及")}>
      <div className="ec-h-row"><h3 className="ec-h">{t("每日提及")}</h3><span className="ec-meta">{t("{day}最多 · {n} 条", { day: dayName(peak.d), n: peak.ps.length })}</span></div>
      <div className="ec-tl-b">{days.map((x) => (
        <button key={x.d} type="button" className={"ec-tl-d" + (x.d === 0 ? " zero" : "") + (x === peak ? " peak" : "")} disabled={!x.ps.length}
          aria-label={dayName(x.d) + " · " + t("{n} 条", { n: x.ps.length })} onClick={() => setSel(x.ps.slice().sort((a, b) => (b.eng || 0) - (a.eng || 0))[0].id)}>
          {order.map((k) => { const n = x.ps.filter((p) => p.who === k).length; return n ? <i key={k} className={k} style={{ height: (n / top) * 100 + "%" }} title={who[k] + " " + n} /> : null; })}
        </button>))}</div>
      <div className="ec-tl-x"><span>{dayName(-7)}</span><span>{t("当天")}</span><span>{dayName(30)}</span></div>
    </section>);
}

/* 贴链接：自己看到的一条，贴进来就算相关 */
function AddLink({ os, api, e, busy }) {
  const [url, setUrl] = useState(""), [going, setGoing] = useState(false);
  const go = async () => {
    if (!/^https?:\/\/\S+$/.test(url.trim())) return os.toast(t("请粘贴以 http 开头的链接"), true);
    setGoing(true);
    try { await api.addLink(e, url.trim()); setUrl(""); } catch (x) { os.toast(x.message, true); }
    setGoing(false);
  };
  return (
    <div className="ec-add-link">
      <input className="field" value={url} placeholder={t("粘贴链接，添加为相关内容")} aria-label={t("添加链接")} maxLength={600} onChange={(x) => setUrl(x.target.value)} onKeyDown={(x) => { if (x.key === "Enter") go(); }} />
      <button type="button" className="ec-btn" disabled={going || busy || !url.trim()} onClick={go}>{going ? t("正在添加…") : t("添加", { $ctx: "按钮：把贴的链接加进这一场的回声" })}</button>
    </div>);
}

const Card = ({ p, onPick }) => {
  const text = p.text || p.title || "", i = p.span ? text.indexOf(p.span) : -1, cut = (s) => (s.length > 160 ? s.slice(0, 160) + "…" : s);
  return (
    <article className="ec-card2">
      <button type="button" className="ec-card2-h" onClick={onPick}><i className={"ec-dot " + p.who} /><b>{PF_NAME()[p.pf] || p.pf}</b><span>{dayName(p.day)}</span><span className="grow" /><span>{p.org ? p.author : t("个人")}</span></button>
      <p>{i >= 0 ? <>{cut(text.slice(Math.max(0, i - 40), i))}<mark>{p.span}</mark>{cut(text.slice(i + p.span.length))}</> : cut(text)}</p>
      <div className="ec-card2-f"><span>{metrics(p)}</span><span className="grow" />{p.url ? <a href={p.url} target="_blank" rel="noopener noreferrer">{t("原帖 ↗")}</a> : null}</div>
    </article>);
};

/* 各平台：几条、互动、浏览（平台给了才有）；这一回跳过的平台和为什么 */
function Where({ m, ed }) {
  const pf = PF_NAME(), last = ed?.view?.runs?.slice(-1)[0];
  const by = new Map();
  for (const p of m.pts) if (p.who !== "unsure") { const k = p.city ? "city" : p.pf; by.set(k, [...(by.get(k) || []), p]); }
  const why = Object.entries(last?.src || {}).filter(([, s]) => s.st === "skip" && s.why);
  return (
    <section>
      <h3 className="ec-h">{t("各平台")}</h3>
      {[...by].sort((a, b) => b[1].length - a[1].length).map(([k, ps]) => (
        <div key={k} className="ec-row"><b>{pf[k] || k}</b><span>{t("{n} 条", { n: ps.length })}</span>
          <span className="m">{[k === "city" || !ps.some((p) => p.eng) ? "" : t("互动 {n}", { n: fmt.number(ps.reduce((s, p) => s + (p.eng || 0), 0)) }),
            ps.some((p) => p.views > 0) ? t("浏览 {n}", { n: fmt.number(ps.reduce((s, p) => s + (p.views || 0), 0)) }) : ""].filter(Boolean).join(" · ")}</span></div>))}
      {why.map(([k, s]) => <div key={"x" + k} className="ec-row"><b>{pf[k] || k}</b><span>—</span><span className="m"><Tag tone="line">{said(s.why)}</Tag></span></div>)}
    </section>);
}

/* 话题：相关的那些，模型归成几个（每个几条），不满的标「负面」；点一行，剧场里选中那个话题互动最多的一条 */
function Themes({ m, ed, setSel }) {
  const by = new Map(m.pts.filter((p) => !p.city && p.who !== "unsure").map((p) => [p.id, p]));
  const rows = (ed?.view?.themes || []).map((th) => ({ ...th, ps: th.ids.map((i) => by.get(i)).filter(Boolean) })).filter((x) => x.ps.length).sort((a, b) => b.ps.length - a.ps.length);
  return (
    <section>
      <div className="ec-h-row"><h3 className="ec-h">{t("话题")}</h3>{rows.length ? <Tag tone="ai">{t("AI 归类")}</Tag> : null}</div>
      {rows.length ? rows.map((r) => (
        <button key={r.name} type="button" className="ec-row btn" onClick={() => setSel(r.ps.slice().sort((a, b) => (b.eng || 0) - (a.eng || 0))[0].id)}>
          <b>{r.name}</b><span>{t("{n} 条", { n: r.ps.length })}</span><span className="m">{r.c ? <Tag tone="warn">{t("负面")}</Tag> : null}</span></button>))
        : <p className="ec-none-s">{t("相关内容少于三条")}</p>}
    </section>);
}

/* 互动最多的作者：前三个；个人的名字点了才显示 */
function Voices({ loud }) {
  const [shown, setShown] = useState(new Set());
  const seen = new Set(), top = [];
  for (const p of loud) { const k = p.pf + ":" + (p.author || p.id); if (!seen.has(k)) { seen.add(k); top.push(p); } if (top.length === 3) break; }
  if (!top.length) return <section />;
  return (
    <section>
      <h3 className="ec-h">{t("互动最多的作者")}</h3>
      {top.map((p, i) => (
        <div key={p.id} className="ec-row"><b className="n">{i + 1}</b><Tag tone={p.org ? "line" : ""}>{p.org ? t("媒体与机构") : t("个人")}</Tag>
          <span className="who">{p.org || shown.has(p.id) ? (p.author || "—") : <button type="button" className="ec-link" onClick={() => setShown(new Set([...shown, p.id]))}>{t("显示作者")}</button>}<span className="m"> · {PF_NAME()[p.pf]}</span></span>
          <span className="m">{metrics(p)}</span></div>))}
    </section>);
}

/* 同类对比：同一类的每一场一座小剧场，提及、互动都按第 7 天；这一场描一圈 */
function Peers({ api, m, peers }) {
  const heard = peers.filter((x) => x.heard), s7 = (x) => api.by7(x).items, e7 = (x) => api.by7(x).eng;
  return (
    <section>
      <div className="ec-h-row"><h3 className="ec-h">{t("同类对比")}</h3><span className="ec-meta">{t("{cat} · {n} 场 · 按第 7 天", { cat: m.cat || t("未分类"), n: peers.length })}</span></div>
      <div className="ec-peers">{peers.slice(0, 12).map((x) => (
        <a key={x.e.id} className={"ec-peer" + (x === m ? " me" : "")} href={"/echo/e/" + x.e.id}>
          <Mini m={x} g={GEO.mini} label={x.e.title} />
          <span className="ec-meta">{mdLabel(wall(x.e.start, x.e.tz))}</span><b>{x.e.title}</b>
          <span className="ec-meta">{x.heard ? t("提及 {n} · 互动 {e}", { n: fmt.number(s7(x)), e: fmt.number(e7(x)) }) : t("未统计")} · {t("签到人数 {n}", { n: x.seats.came })}</span></a>))}</div>
      {m.heard && heard.length > 1 ? <div className="ec-tags">
        <Tag>{t("提及 第 {k}", { k: rankOf(s7(m), heard.map(s7)) })}</Tag>
        <Tag>{t("签到人数：第 {k} 名", { k: rankOf(m.seats.came, peers.map((x) => x.seats.came)) })}</Tag>
        <Tag>{t("互动 第 {k}", { k: rankOf(e7(m), heard.map(e7)) })}</Tag></div> : null}
    </section>);
}

/* 留下：挑几条城外的链接放进这一场的频道（公开，或者先藏着）；手记只给协调者看 */
function Keep({ os, api, e, m, w, ed }) {
  const have = new Set((w.chans.get(e.id)?.list || []).map((x) => w.blocks.get(x.block)?.url).filter(Boolean));
  const cands = m.pts.filter((p) => (p.who === "person" || p.who === "org" || p.who === "own") && p.url && !have.has(p.url)).sort((a, b) => (b.eng || 0) - (a.eng || 0)).slice(0, 8);
  const [on, setOn] = useState(() => new Set(cands.slice(0, 3).map((p) => p.id)));
  const [hide, setHide] = useState(true), [busy, setBusy] = useState(false);
  const [note, setNote] = useState(ed?.view?.note || ""), [dirty, setDirty] = useState(false);
  useEffect(() => { if (!dirty) setNote(ed?.view?.note || ""); }, [ed?.view?.note]);
  const put = async () => {
    setBusy(true);
    try { await api.keep(e, cands.filter((p) => on.has(p.id)), hide); setOn(new Set()); }
    catch (x) { os.toast(x.message, true); }
    setBusy(false);
  };
  const n = cands.filter((p) => on.has(p.id)).length;
  return (
    <>
      <h3 className="ec-h" id="keep">{t("存档")}</h3>
      <div className="ec-keep">
        <section className="ec-box">
          <b className="ec-box-h">{t("添加至本场活动")}</b>
          {cands.length ? cands.map((p) => (
            <label key={p.id} className="ec-check"><input type="checkbox" checked={on.has(p.id)} onChange={() => { const s = new Set(on); s.has(p.id) ? s.delete(p.id) : s.add(p.id); setOn(s); }} />
              <span className="m">{PF_NAME()[p.pf]}</span><span className="t">{p.title || p.text}</span></label>)) : <p className="ec-none-s">{t("暂无可添加的链接")}</p>}
          {cands.length ? <>
            <div className="ec-keep-go">
              <div className="ec-seg" role="group" aria-label={t("添加后")}>
                <button type="button" className={!hide ? "on" : ""} aria-pressed={!hide} onClick={() => setHide(false)}>{t("公开")}</button>
                <button type="button" className={hide ? "on" : ""} aria-pressed={hide} onClick={() => setHide(true)}>{t("隐藏")}</button>
              </div>
              <button type="button" className="ec-btn primary" disabled={!n || busy} onClick={put}>{t("添加 {n} 件", { n })}</button>
            </div>
            <span className="ec-meta">{hide ? t("添加至「{title}」· 隐藏", { title: e.title, $key: true }) : t("添加至「{title}」· 所有人可见", { title: e.title, $key: true })}</span>
          </> : null}
        </section>
        <section className="ec-box">
          <label className="ec-box-h" htmlFor="ec-note">{t("备注")}</label>
          <textarea id="ec-note" className="field" rows={5} value={note} placeholder={t("下次改进……")} maxLength={4000} onChange={(x) => { setNote(x.target.value); setDirty(true); }} />
          <div className="ec-keep-go"><span className="ec-meta">{t("仅协调者可见")}</span><span className="grow" />
            {dirty ? <button type="button" className="ec-btn" onClick={async () => { try { await api.note(e, note); setDirty(false); } catch (x) { os.toast(x.message, true); } }}>{t("保存", { $ctx: "按钮：保存手记" })}</button> : null}</div>
        </section>
      </div>
    </>);
}

/* 怎么听的：最近一回听了什么、各处怎样、打了几次（折着） */
function How({ os, ed }) {
  const runs = ed.view.runs, last = runs[runs.length - 1], plan = ed.view.plan || {}, pf = PF_NAME();
  const calls = runs.reduce((s, r) => s + (r.calls || 0), 0);
  /* 拿不到的：这一回跳过的地方和为什么；公众号的搜索不带阅读数 */
  const gaps = [...Object.entries(last.src || {}).filter(([, x]) => x.st === "skip" && x.why).map(([k, x]) => (pf[k] || k) + "：" + said(x.why)),
    ...((ed.view.items || []).some((x) => x.pf === "wx") ? [t("公众号：无阅读数")] : [])];
  return (
    <details className="ec-how">
      <summary><b>{t("数据来源")}</b><span>{t("统计 {n} 次 · 调用 {c} 次 · 相关 {y} · 待确认 {u}", { n: runs.length, c: calls, y: last.yes || 0, u: last.unsure || 0 })}</span></summary>
      <div className="ec-how-b">
        <div><b>{t("关键词")}</b><span className="ec-chips">{(plan.terms || []).map((x) => <span key={x} className="ec-chip">{x}</span>)}{(plan.accounts || []).map((x) => <span key={"@" + x} className="ec-chip">{"@" + x}</span>)}</span>
          {plan.from ? <span className="ec-meta">{fmt.dateRange ? fmt.dateRange(plan.from, plan.to) : mdLabel(wall(plan.from, "UTC")) + " – " + mdLabel(wall(plan.to, "UTC"))}</span> : null}</div>
        <div><b>{t("各平台")}</b>{Object.entries(last.src || {}).map(([k, s]) => <span key={k} className="ec-meta">{pf[k] || k}{"："}{s.st === "done" ? t("{n} 条", { n: s.n }) : said(s.why) || s.st}</span>)}</div>
        {last.queries?.length ? <div><b>{t("网页检索词")}</b><span className="ec-chips">{last.queries.map((x) => <span key={x} className="ec-chip">{x}</span>)}</span></div> : null}
        {last.snow?.length ? <div><b>{t("追加检索")}</b><span className="ec-chips">{last.snow.map((x) => <span key={x} className="ec-chip">{"#" + x}</span>)}</span></div> : null}
        <div><b>{t("时间")}</b>{runs.slice(-5).reverse().map((r) => <span key={r.at} className="ec-meta">{fmt.dateTime(r.at, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}{" · "}{r.by === "auto" ? t("自动") : os.name(r.by)}{" · "}{t("{n} 次", { n: r.calls || 0 })}{typeof r.new === "number" ? " · " + t("新增 {n} 条", { n: r.new }) : ""}</span>)}
          <span className="ec-meta">{t("判定：每条附原文依据和把握度，有把握的自动收录或排除")}</span></div>
        {gaps.length ? <div><b>{t("缺失数据")}</b>{gaps.map((x) => <span key={x} className="ec-meta">{x}</span>)}</div> : null}
        {ed.view.calls?.length ? <details className="ec-calls"><summary>{t("调用记录 ›")}</summary>
          <div className="ec-calls-b" role="table">{ed.view.calls.slice().reverse().slice(0, 120).map((x, i) => (
            <div key={i} role="row"><span role="cell">{fmt.dateTime(x.at, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}</span>
              <span role="cell">{pf[x.src] || x.src}</span><span role="cell">{x.code === 0 ? t("成功") : x.code === 602 || x.code === 303 ? t("额度已用完") : t("失败")}</span>
              <span role="cell">{x.fee ? "¥" + fmt.number(x.fee, { maximumFractionDigits: 2 }) : "—"}</span></div>))}</div></details> : null}
      </div>
    </details>);
}

/* 正在听：一行总数，每个地方一行 */
function Listening({ api, e, job }) {
  const pf = PF_NAME();
  const [asked, setAsked] = useState(false);
  return (
    <section className="ec-listen">
      <div className="ec-listen-h"><Tag tone="run">{job.state === "judging" ? t("判定中") : t("统计中")}</Tag>
        <span>{t("调用 {n} 次", { n: job.calls })}</span><span>{t("检索到 {n}", { n: job.found })}</span>{job.todo ? <span>{t("判定 {n} / {m}", { n: job.judged, m: job.todo })}</span> : null}
        <span className="grow" /><Tag tone="line">{t("可关闭页面")}</Tag>
        <button type="button" className="ec-btn sm" disabled={asked || job.stop} onClick={() => { setAsked(true); api.stop(e).catch(() => setAsked(false)); }}>{asked || job.stop ? t("正在停止") : t("停止")}</button></div>
      <div className="ec-listen-s">{Object.entries(job.src || {}).map(([k, s]) => (
        <span key={k} className={"ec-src " + s.st}><i />{pf[k] || k}{s.st === "done" ? " · " + t("{n} 条", { n: s.n }) : s.why ? " · " + said(s.why) : ""}</span>))}</div>
    </section>);
}

/* ---------- 叠在上面的几张 ---------- */
function Sheet({ onClose, label, children, wide }) {
  useEffect(() => { const k = (x) => { if (x.key === "Escape") onClose(); }; addEventListener("keydown", k); return () => removeEventListener("keydown", k); }, []);
  return <div className="ec-veil" onClick={(x) => { if (x.target === x.currentTarget) onClose(); }}><section className={"ec-sheet" + (wide ? " wide" : "")} role="dialog" aria-label={label}>{children}</section></div>;
}

/* 听一次：听这些（自动带出来，能删能加）、去这些地方（开关，带单价）、时间；按钮上写最多几次、约多少钱 */
function ListenSheet({ api, e, m, ed, view }) {
  const plan0 = ed?.view?.plan || {};
  const [terms, setTerms] = useState(() => plan0.terms?.length ? plan0.terms : termsOf(e, api.eventsIn(e.polis)));
  const [accounts, setAccounts] = useState(() => plan0.accounts || []);
  const [queries, setQueries] = useState(() => plan0.queries || []), [qAdd, setQAdd] = useState(""), [asking, setAsking] = useState(false);
  /* 网址：报名页这些只属于这一场的地址，帖子里出现了就算是在说这一场；没听过的先从介绍里摘 */
  const [links, setLinks] = useState(() => plan0.links || [...new Set((e.about || "").match(/https?:\/\/[^\s<>"'，。、）)]+/g) || [])].slice(0, 6));
  const [lnk, setLnk] = useState("");
  const [srcs, setSrcs] = useState(() => new Set(plan0.sources?.length ? plan0.sources : onFor(e)));
  const [add, setAdd] = useState(""), [acc, setAcc] = useState(""), [busy, setBusy] = useState(false), [err, setErr] = useState("");
  const keys = view?.keys || {}, prices = view?.prices || {}, use = view?.usage || { calls: 0 }, s = view?.settings || { perMonth: 300, perEvent: 40 };
  const [w0, w1] = plan0.from ? [plan0.from, plan0.to] : windowOf(e);
  const oldNews = Date.now() - w0 > 83 * DAY;
  const keyed = (k) => FREE.has(k) || !!keys[KEY_OF[k] || "justoneapi"];
  const avail = (k) => keyed(k) && !(k === "news" && oldNews);
  const unkeyed = SOURCES.filter((k) => !keyed(k)).length;
  const chosen = SOURCES.filter((k) => srcs.has(k) && avail(k));
  const per = (k) => callsOf(k, terms.length, queries.length);
  const calls = Math.min(s.perEvent, chosen.reduce((n, k) => n + per(k), 0));
  const fee = Math.min(1, calls / Math.max(1, chosen.reduce((n, k) => n + per(k), 0))) * chosen.reduce((n, k) => n + per(k) * (prices[k] || 0.2), 0) + (keys.deepseek ? 0.3 : 0);
  const webOn = chosen.some((k) => KEY_OF[k]);
  const plan = async () => { setAsking(true); try { setQueries(await api.suggest(e, { terms })); } catch (x) { setErr(x.message); } setAsking(false); };
  const common = terms.length && terms.every(tooCommon);
  /* 要用的几把钥匙：有用不了的（余额已用完、密钥无效）不开始，写一句原因；余额较低的写一句提示 */
  const gate = api.keyCheck(e.polis, chosen);
  const to = [chosen.some((k) => JOA.has(k)) ? "Just One API" : "", chosen.includes("web") ? "OpenRouter" : "", chosen.includes("bocha") ? t("博查") : "", chosen.includes("cfweb") ? "Cloudflare" : "",
    chosen.includes("hn") ? "Hacker News" : "", chosen.includes("bsky") ? "Bluesky" : "", chosen.includes("masto") ? "Mastodon" : ""].filter(Boolean);
  const sep = t("、", { $ctx: "并列的几个名字之间的分隔号" });   // 单拿出来：套在别的 t() 参数里，它的上下文会被当成外面那句的
  const pf = PF_NAME(), close = () => api.go("echo/e/" + e.id);
  const go = async () => {
    setBusy(true); setErr("");
    try { await api.listen(e, { terms, accounts, links, queries, sources: chosen, cat: m.cat }); close(); }
    catch (x) { setErr(x.message); setBusy(false); }
  };
  const chip = (list, set, x) => <span key={x} className="ec-chip x">{x}<button type="button" aria-label={t("移除")} onClick={() => set(list.filter((y) => y !== x))}>×</button></span>;
  return (
    <Sheet label={t("开始统计")} onClose={close} wide>
      <div className="ec-sheet-h"><div><h2 className="ec-serif">{t("开始统计")}</h2><span className="ec-meta">{e.title}</span></div><button type="button" className="ec-x" aria-label={t("关闭")} onClick={close}>×</button></div>
      <div className="ec-sheet-b">
        <b className="ec-lab">{t("关键词")}</b>
        <div className="ec-chips">{terms.map((x) => (tooCommon(x) ? <span key={x} className="ec-chip x warn">{x}<button type="button" aria-label={t("移除")} onClick={() => setTerms(terms.filter((y) => y !== x))}>×</button></span> : chip(terms, setTerms, x)))}
          <input className="ec-add" value={add} placeholder={t("+ 添加")} aria-label={t("添加关键词")} maxLength={60}
            onChange={(x) => setAdd(x.target.value)} onKeyDown={(x) => { if (x.key === "Enter" && add.trim()) { setTerms([...new Set([...terms, add.trim()])].slice(0, 8)); setAdd(""); } }} /></div>
        {common ? <p className="ec-say bad">{t("关键词过于常见，请添加限定词")}</p> : null}
        <b className="ec-lab">{t("主办账号")}</b>
        <div className="ec-chips">{accounts.map((x) => chip(accounts, setAccounts, x))}
          <input className="ec-add" value={acc} placeholder={t("+ 账号")} aria-label={t("添加主办账号")} maxLength={60}
            onChange={(x) => setAcc(x.target.value)} onKeyDown={(x) => { if (x.key === "Enter" && acc.trim()) { setAccounts([...new Set([...accounts, acc.trim().replace(/^@/, "")])].slice(0, 6)); setAcc(""); } }} /></div>
        <b className="ec-lab">{t("网址")}</b>
        <div className="ec-chips">{links.map((x) => chip(links, setLinks, x))}
          <input className="ec-add" value={lnk} placeholder={t("+ 网址")} aria-label={t("添加网址")} maxLength={300}
            onChange={(x) => setLnk(x.target.value)} onKeyDown={(x) => { const v = lnk.trim(); if (x.key === "Enter" && /^https?:\/\/\S+$/.test(v)) { setLinks([...new Set([...links, v])].slice(0, 6)); setLnk(""); } }} /></div>
        {webOn ? <>
          <div className="ec-row2"><b className="ec-lab">{t("网页检索词")}</b><span className="grow" />
            {keys.deepseek ? <button type="button" className="ec-link" disabled={asking} onClick={plan}>{asking ? t("正在生成…") : queries.length ? t("重新生成") : t("生成")}</button> : null}</div>
          <div className="ec-chips">{queries.map((x) => chip(queries, setQueries, x))}
            <input className="ec-add" value={qAdd} placeholder={t("+ 添加")} aria-label={t("添加网页检索词")} maxLength={60}
              onChange={(x) => setQAdd(x.target.value)} onKeyDown={(x) => { if (x.key === "Enter" && qAdd.trim()) { setQueries([...new Set([...queries, qAdd.trim()])].slice(0, 8)); setQAdd(""); } }} /></div>
          {!queries.length ? <span className="ec-meta">{keys.deepseek ? t("开始后自动生成") : t("按关键词检索")}</span> : null}
        </> : null}
        {/* pol: only the platforms that can be used are offered; those without a key are said once, under them */}
        {GROUPS.map(([g, ks]) => [g, ks.filter(avail)]).filter(([, ks]) => ks.length).map(([g, ks]) => <div key={g}>
          <b className="ec-lab">{g === "cn" ? t("中文平台") : g === "intl" ? t("国际平台") : t("网页")}</b>
          <div className="ec-pills">{ks.map((k) => { const onk = srcs.has(k); return (
            <button key={k} type="button" className={"ec-pill" + (onk ? " on" : "")} aria-pressed={onk} onClick={() => { const n = new Set(srcs); n.has(k) ? n.delete(k) : n.add(k); setSrcs(n); }}>
              {pf[k]}<span>{FREE.has(k) ? t("免费") : "¥" + fmt.number(prices[k] || 0, { maximumFractionDigits: 2 })}</span></button>); })}</div></div>)}
        {unkeyed ? <p className="ec-meta">{t("另有 {n} 个平台未配置密钥", { n: unkeyed })} · <a className="ec-link" href={keysHref(e.polis)}>{t("前往大使馆配置 ›")}</a></p> : null}
        <div className="ec-row2"><b className="ec-lab">{t("时间")}</b><span>{mdLabel(wall(w0, e.tz)) + " – " + mdLabel(wall(w1, e.tz))}</span></div>
      </div>
      <div className="ec-sheet-f">
        {!api.canHear(keys) ? <span className="ec-meta">{t("无法统计网上")} · <a className="ec-link" href={keysHref(e.polis)}>{t("前往大使馆配置 ›")}</a></span>
          : <span className="ec-meta">{t("名称与简介将发送至 {to}，检索结果将发送至 DeepSeek", { to: to.join(sep) || "—", $key: true })}</span>}
        <div className="ec-sheet-go">
          <span className="ec-warn">{t("按次计费，不退款", { $key: true })}</span>
          <Tag tone="line">{t("本月剩余 {n} 次", { n: Math.max(0, s.perMonth - use.calls) })}</Tag>
          <span className="grow" />
          <span className="ec-meta">{t("最多 {n} 次 · 约 ¥{fee}", { n: calls, fee: fmt.number(fee, { minimumFractionDigits: 1, maximumFractionDigits: 1 }) })}</span>
          <button type="button" className="ec-btn primary big" disabled={busy || !chosen.length || common || e.scope === "link" || !!(gate.stop && !gate.stop.stale)} onClick={go}>{t("开始统计")}</button>
        </div>
        {gate.stop ? <p className="ec-say bad" data-key-stop>{gate.stop.text}{gate.stop.href ? <> · <a className="ec-link" href={gate.stop.href}>{t("前往大使馆配置 ›")}</a></> : null}</p>
          : gate.low ? <p className="ec-meta" data-key-low>{gate.low.text}</p> : null}
        {err ? <p className="ec-say bad">{err}</p> : null}
      </div>
    </Sheet>);
}

/* 审核：一张表，三页。待确认（模型拿不准的，把握度高的在前，按检索词分组，可以一批判）；已排除（自动排除和判了不是的，能改回）；
   抽查（从自动收和自动排除两边各抽几条，不给看模型怎么判的）。键盘：J、K 上下，Y、N 判，X 勾选 */
const hash = (s) => { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; } return h; };
const eff = (x) => x.human || x.ai;
function Check({ os, api, e }) {
  const ed = api.event(e.id), close = () => api.go("echo/e/" + e.id);
  if (!ed?.view) return <Sheet label={t("审核")} onClose={close}><p className="ec-none-s">{t("正在载入…")}</p></Sheet>;
  return <Review {...{ os, api, e, ed, close }} />;
}
function Review({ os, api, e, ed, close }) {
  const items = ed.view.items || [];
  const [tab, setTab] = useState("u"), [sel, setSel] = useState(() => new Set()), [cur, setCur] = useState(0), [busy, setBusy] = useState(false);
  /* 抽查那几条开页时定下，判了也不换 */
  const [spot] = useState(() => {
    const pick = (v) => items.filter((x) => !x.human && x.ai === v).sort((a, b) => hash(a.id) - hash(b.id)).slice(0, 5);
    return [...pick("y"), ...pick("n")].map((x) => x.id);
  });
  const lists = {
    u: items.filter((x) => eff(x) === "u" || (!x.human && !x.ai)).sort((a, b) => (b.sc ?? 0.4) - (a.sc ?? 0.4)),
    n: items.filter((x) => eff(x) === "n").sort((a, b) => (b.sc ?? 0) - (a.sc ?? 0)),
    s: spot.map((id) => items.find((x) => x.id === id)).filter(Boolean),
  };
  const list = lists[tab], blind = tab === "s";
  const groups = [];
  for (const x of list) { const k = blind ? "" : x.q || ""; const g = groups.find((y) => y.k === k); g ? g.xs.push(x) : groups.push({ k, xs: [x] }); }
  const flat = groups.flatMap((g) => g.xs);
  const judge = async (ids, v) => {
    if (!ids.length) return;
    setBusy(true);
    try { await api.verdict(e, ids, v); setSel(new Set([...sel].filter((x) => !ids.includes(x)))); }
    catch (x) { os.toast(x.message, true); }
    setBusy(false);
  };
  const toggle = (id) => { const n = new Set(sel); n.has(id) ? n.delete(id) : n.add(id); setSel(n); };
  useEffect(() => {
    const k = (x) => {
      if (/^(INPUT|TEXTAREA)$/.test(x.target?.tagName)) return;
      const it = flat[Math.min(cur, flat.length - 1)];
      if (x.key === "j") setCur(Math.min(flat.length - 1, cur + 1));
      else if (x.key === "k") setCur(Math.max(0, cur - 1));
      else if (it && x.key === "x") toggle(it.id);
      else if (it && (x.key === "y" || x.key === "n") && !busy) judge([it.id], x.key);
      else return;
      x.preventDefault();
    };
    addEventListener("keydown", k);
    return () => removeEventListener("keydown", k);
  });
  useEffect(() => { document.querySelector(".ec-rv-row.cur")?.scrollIntoView({ block: "nearest" }); }, [cur, tab]);
  const pf = PF_NAME(), chosen = [...sel].filter((id) => list.some((x) => x.id === id));
  const tabs = [["u", t("待确认"), lists.u.length], ["n", t("已排除"), lists.n.length], ["s", t("抽查"), lists.s.length]];
  const row = (x) => {
    const text = x.text || x.title || "", at = !blind && x.span ? text.indexOf(x.span) : -1, i = flat.indexOf(x);
    const cut = (z) => (z.length > 220 ? z.slice(0, 220) + "…" : z);
    return (
      <div key={x.id} className={"ec-rv-row" + (i === cur ? " cur" : "")} onClick={() => setCur(i)}>
        <input type="checkbox" checked={sel.has(x.id)} aria-label={t("选择")} onChange={() => toggle(x.id)} />
        <div className="ec-rv-m">
          <span className="ec-meta">{[pf[x.pf] || x.pf, dayName(api.dayOf(x.at || e.start, e)), x.own ? t("主办发布") : x.org ? x.author : t("个人")].filter(Boolean).join(" · ")}
            {x.url ? <> · <a href={x.url} target="_blank" rel="noopener noreferrer">{t("原帖 ↗")}</a></> : null}</span>
          <p>{at >= 0 ? <>{cut(text.slice(0, at))}<mark>{x.span}</mark>{cut(text.slice(at + x.span.length))}</> : cut(text)}</p>
          {!blind ? <div className="ec-tags">
            {x.on ? <Tag tone="line">{t("依据：{on}", { on: x.on })}</Tag> : null}
            {typeof x.sc === "number" && !x.human ? <Tag tone="ai">{t("把握度 {p}", { p: pct(x.sc) })}</Tag> : null}
            {x.human ? <Tag tone="ok">{t("人工确认")}</Tag> : null}</div> : null}
        </div>
        <div className="ec-rv-b">
          {tab === "n" && x.human === "n" ? <button type="button" className="ec-btn sm" disabled={busy} onClick={() => judge([x.id], "")}>{t("撤回确认")}</button> : null}
          {tab !== "n" ? <button type="button" className="ec-btn sm" disabled={busy} onClick={() => judge([x.id], "n")}>{t("不相关")}</button> : null}
          <button type="button" className="ec-btn sm primary" disabled={busy} onClick={() => judge([x.id], "y")}>{t("相关")}</button>
        </div>
      </div>);
  };
  return (
    <Sheet label={t("审核")} onClose={close} wide>
      <div className="ec-sheet-h"><b>{t("审核")}</b>
        <div className="ec-seg" role="group" aria-label={t("审核")}>{tabs.map(([k, name, n]) => (
          <button key={k} type="button" className={tab === k ? "on" : ""} aria-pressed={tab === k} onClick={() => { setTab(k); setCur(0); setSel(new Set()); }}>{name} {n}</button>))}</div>
        <span className="grow" /><button type="button" className="ec-x" aria-label={t("关闭")} onClick={close}>×</button></div>
      <div className="ec-sheet-b ec-rv">
        {!list.length ? <p className="ec-none-s">{tab === "u" ? t("没有待确认的内容") : tab === "n" ? t("没有已排除的内容") : t("没有可抽查的内容")}</p>
          : groups.map((g) => (
            <section key={g.k || "-"}>
              {groups.length > 1 || g.k ? <div className="ec-rv-g"><b>{g.k ? t("检索词「{q}」", { q: g.k }) : t("其他")}</b><span className="ec-meta">{t("{n} 条", { n: g.xs.length })}</span><span className="grow" />
                {tab === "u" ? <button type="button" className="ec-link" disabled={busy} onClick={() => judge(g.xs.map((x) => x.id), "n")}>{t("整组不相关")}</button> : null}</div> : null}
              {g.xs.map(row)}
            </section>))}
      </div>
      <div className="ec-sheet-f"><div className="ec-sheet-go">
        <span className="ec-meta">{chosen.length ? t("已选 {n} 条", { n: chosen.length }) : t("J、K 移动 · Y、N 判定 · X 选择")}</span><span className="grow" />
        {chosen.length ? <>
          <button type="button" className="ec-btn" disabled={busy} onClick={() => judge(chosen, "n")}>{t("不相关")}</button>
          <button type="button" className="ec-btn primary" disabled={busy} onClick={() => judge(chosen, "y")}>{t("相关")}</button></>
          : tab === "u" && list.length ? <button type="button" className="ec-btn" disabled={busy} onClick={() => judge(list.map((x) => x.id), "n")}>{t("其余全部不相关")}</button> : null}
      </div></div>
    </Sheet>);
}

/* 分享卡：画好给看一眼，存成图片 */
function ShareSheet({ os, api, e, m }) {
  const [url, setUrl] = useState(""), close = () => api.go("echo/e/" + e.id);
  useEffect(() => {
    let live = true;
    api.shareCard(e, m).then((cv) => { if (live) setUrl(cv.toDataURL("image/png")); }).catch((x) => os.toast(x.message, true));
    return () => { live = false; };
  }, [e.id, m.sum.authors, m.sum.city, m.seats.came]);
  const name = (t("回声") + "-" + String(e.title || "")).replace(/[\\/:*?"<>|\s]+/g, "").slice(0, 60) + ".png";
  return (
    <Sheet label={t("分享卡")} onClose={close}>
      <div className="ec-sheet-h"><b>{t("分享卡")}</b><span className="grow" /><button type="button" className="ec-x" aria-label={t("关闭")} onClick={close}>×</button></div>
      <div className="ec-sheet-b ec-share">{url ? <img src={url} alt={e.title} /> : <p className="ec-none-s">{t("正在生成…")}</p>}</div>
      <div className="ec-sheet-f"><div className="ec-sheet-go"><span className="grow" />
        <a className={"ec-btn primary" + (url ? "" : " off")} href={url || undefined} download={name}>{t("保存图片")}</a></div></div>
    </Sheet>);
}

/* 设置：每场结束后自动听（第 1、7、30 天）、每场和每月的上限、三把钥匙的状态 */
function Settings({ os, api, c }) {
  const view = api.city(c.id)?.view, s0 = view?.settings || { auto: false, perEvent: 40, perMonth: 300 };
  const [s, setS] = useState(s0), [busy, setBusy] = useState(false), [err, setErr] = useState("");
  const keys = view?.keys || {}, use = view?.usage || { calls: 0, fee: 0 };
  const close = () => os.go("echo");
  const save = async () => { setBusy(true); try { await api.saveSettings(c.id, { ...s, perEvent: s.perEvent || 1, perMonth: s.perMonth || 1 }); close(); } catch (x) { setErr(x.message); setBusy(false); } };
  /* 清空了先留着空的，保存时再夹到至少 1 */
  const num = (k) => (x) => setS({ ...s, [k]: x.target.value === "" ? "" : Math.max(1, parseInt(x.target.value, 10) || 1) });
  return (
    <Sheet label={t("设置")} onClose={close}>
      <div className="ec-sheet-h"><h2>{t("设置")}</h2><span className="grow" /><button type="button" className="ec-x" aria-label={t("关闭")} onClick={close}>×</button></div>
      <div className="ec-sheet-b">
        <label className="ec-switch"><span><b>{t("自动统计")}</b><span className="ec-meta">{t("第 1、7、30 天 · 已通过审核的公开活动")}</span></span>
          <input type="checkbox" role="switch" checked={s.auto} onChange={(x) => setS({ ...s, auto: x.target.checked })} /></label>
        <b className="ec-lab">{t("上限")}</b>
        <div className="ec-row2">
          <label className="ec-num">{t("每场最多")}<input className="field" type="number" min="1" max="500" value={s.perEvent} onChange={num("perEvent")} />{t("次")}</label>
          <label className="ec-num">{t("每月最多")}<input className="field" type="number" min="1" max="10000" value={s.perMonth} onChange={num("perMonth")} />{t("次")}</label>
        </div>
        <span className="ec-bar-use"><i style={{ width: Math.min(100, (use.calls / Math.max(1, s.perMonth)) * 100) + "%" }} /></span>
        <span className="ec-meta">{t("本月调用 {n} 次 · 约 ¥{fee}", { n: use.calls, fee: fmt.number(use.fee || 0, { maximumFractionDigits: 1 }) })}</span>
        <b className="ec-lab">{t("API 密钥")}</b>
        {[["justoneapi", "Just One API", t("社交平台")], ["openrouter", "OpenRouter", t("网页")], ["bocha", t("博查"), t("中文网页")], ["cloudflare", "Cloudflare", t("网页")], ["deepseek", "DeepSeek", t("检索计划与判定")]].map(([k, name, what]) => (
          <div key={k} className="ec-row"><b>{name}</b><span className="m">{what}</span><span className="grow" /><Tag tone={keys[k] ? "ok" : "line"}>{keys[k] ? t("已配置") : t("未配置")}</Tag></div>))}
        <a className="ec-link" href={keysHref(c.id)}>{t("前往大使馆更换 ›")}</a>
      </div>
      <div className="ec-sheet-f">
        <span className="ec-meta">{t("名称与简介将发送至已配置的检索服务，检索结果将发送至 DeepSeek", { $key: true })}</span>
        <div className="ec-sheet-go"><span className="grow" /><button type="button" className="ec-btn primary" disabled={busy} onClick={save}>{t("保存", { $ctx: "按钮：保存回声的设置" })}</button></div>
        {err ? <p className="ec-say bad">{err}</p> : null}
      </div>
    </Sheet>);
}
