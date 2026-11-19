/* 现场的界面（React）。index.js 管签名、发送、取观点，这里只管画：记录变了只重画变了的几块，输入框里写了一半的字还在。
   /live 是正在进行的几场；/live/<一场> 是第一页「写」（大家的想法，点赞，写一条）；/live/<一场>/all 是第二页「全场」（席位、几种观点、共识）。
   所有人是同一套两页；主办多两样：每条想法的「隐藏」，底下的「已隐藏」。
   第一页只有墨色，颜色只标观点（席位、观点的条、「全场」键上的小比例带）；人写的话用楷体放在纸条上，界面和归纳出来的话用平常的字。样子见 live.css。 */
import { useEffect, useLayoutEffect, useMemo, useState } from "react";
import { ChevronDown, ChevronLeft, ChevronRight, ChevronUp, ThumbsUp } from "lucide-react";
import { useTick, Raw } from "../../v02/lib/live.jsx";
import { Off } from "../../v02/lib/city-off.js";
import { phase, moderates, isHost, listed, over, HOUR } from "./lib/ev.js";
import { byNew, openSays, hiddenSays, SAY_MAX } from "./lib/live.js";
import { agreed, seatOrder, thoughtsOf, UNDECIDED } from "./lib/live-views.ts";
import { seatsSvg, miniHtml, slotClass } from "./seats.ts";
import { domain, fmt, locale } from "../../v02/lib/i18n.js";
import { Unsent } from "../../v02/unsent.tsx";
import "./live.css";

const t = domain("live");

// pol: an event's id is its ref (<host DID>~<key>), not V0.2's 64-hex fingerprint.
const ID = /^[^/~]+~[^/]+$/;
const going = (e, now) => { const p = phase(e, now); return p === "live" || p === "due" || (p === "upcoming" && e.start - now <= 2 * HOUR); };
/* 谁写的这条想法：署了名的写名字，主办用本人写的写「主办」，别的是匿名 */
const whoSaid = (os, e, x) => (x.named ? os.name(x.by) : moderates(e, x.by) ? t("主办") : t("匿名"));
const hhmm = (e, at) => fmt.dateTime(at, { hour: "numeric", minute: "2-digit", timeZone: e.tz });

export function LiveView({ os, sub, api }) {
  const tick = useTick(os, ["ev/*", "live/*", "tape/*", "id/*", "name/*"], { every: 30000, also: [api.onChange] });
  const parts = (sub || "").split("/");
  const id = ID.test(parts[0]) ? parts[0] : "";
  /* 以前的「我在哪」（/where）就是现在的全场 */
  const all = parts[1] === "all" || parts[1] === "where";
  useLayoutEffect(() => { api.look(id); return () => api.look(""); }, [id]);
  const w = useMemo(() => api.world(), [tick]);
  const e = id ? w.get(id) : null;
  const s = useMemo(() => (e ? api.stateOf(e) : null), [tick, e]);
  /* 哪一页开着都盯着这一场的观点（index.js 的 watch） */
  useEffect(() => (e ? api.watch(e.id) : undefined), [e?.id]);
  const run = (fn) => async () => { try { await fn(); } catch (x) { os.toast(x.message, true); } };
  let body;
  if (!id) body = <Picker {...{ os, api, w }} />;
  else if (!e) body = (
    <div className="lv"><header className="lv-bar"><Back href="/live" /></header>
      <p className="lv-empty">{api.online() ? t("正在查找活动…") : t("未找到活动")}</p></div>);
  else {
    const open = openSays(s), placed = api.placed(e, s), view = api.view(e);
    body = all ? <All {...{ os, api, e, s, open, placed, view, run }} /> : <Write {...{ os, api, e, s, open, placed, view, run }} />;
  }
  return <div className="frame lv-frame">{body}</div>;
}

const Back = ({ href, home }) => (home
  ? <button type="button" className="lv-ib" data-home="" aria-label={t("返回桌面")}><ChevronLeft size={18} aria-hidden="true" /></button>
  : <a className="lv-ib" href={href} aria-label={t("返回")}><ChevronLeft size={18} aria-hidden="true" /></a>);

/* ---------- 没带一场的时候：现在进行中的、快开始的 ---------- */
function Picker({ os, api, w }) {
  const now = Date.now(), c = os.city.now(), me = api.me;
  /* 这座城日历上的：参观的人只看公开的，「只给这座城的人」的要是居民（和活动、档案馆、护照一样） */
  const list = [...w.values()].filter((e) => going(e, now) && (moderates(e, me) || e.going.has(me) || e.here.has(me)
    || (c && e.polis === c.id && listed(e) && (e.scope === "public" || (e.scope === "polis" && c.member)))))
    .sort((a, b) => a.start - b.start);
  return (
    <div className="lv">
      <header className="lv-bar"><Back home /><span className="lv-tt"><b>{os.title()}</b></span></header>
      <div className="lv-list">
        {list.length ? list.map((e) => (
          <a key={e.id} className="lv-card" href={"/live/" + e.id}>
            <span className="lv-card-t"><b>{e.title || t("未命名")}</b><span>{fmt.dateTime(e.start, { timeStyle: "short", timeZone: e.tz })}{e.place ? " · " + e.place : ""}</span></span>
            {isHost(e, me) ? <span className="lv-tag">{t("主办", { $ctx: "小标记：我在这一场的角色" })}</span> : null}
            <ChevronRight size={18} aria-hidden="true" />
          </a>)) : <p className="lv-empty">{t("当前没有进行中的活动")}</p>}
      </div>
    </div>);
}

/* 字幕：有人在录、开了转写，这里出一行。有译文的先看译文，点右边的小标记换成原文；12 秒没新的就收起来 */
const langName = (code) => { try { return new Intl.DisplayNames([locale()], { type: "language" }).of(code) || code; } catch (x) { return code; } };
function Captions({ api, e, onAir }) {
  const [cap, setCap] = useState(null), [orig, setOrig] = useState(false), [, tick] = useState(0);
  useEffect(() => (onAir && api.sttOn() ? api.captions(e, setCap) : undefined), [e.id, onAir, api.sttOn()]);
  useEffect(() => { const iv = setInterval(() => tick((n) => n + 1), 3000); return () => clearInterval(iv); }, []);
  /* 转写停了、在等重连：录着的时候一直写着「字幕已暂停」 */
  if (onAir && cap?.off) return <div className="lv-cap off" aria-live="polite"><p>{t("字幕已暂停")}</p></div>;
  if (!cap || Date.now() - cap.at > 12000) return null;
  const tr = cap.tr.filter(Boolean), src = cap.lines.filter(Boolean), showTr = tr.length && !orig, line = showTr ? tr[tr.length - 1] : src[src.length - 1];
  if (!line) return null;
  return (
    <div className="lv-cap" aria-live="polite">
      <p lang={showTr ? cap.lang : undefined}>{line}</p>
      {tr.length ? <button type="button" className="lv-btn quiet sm" onClick={() => setOrig(!orig)}>{showTr ? langName(cap.lang) : t("原文", { $ctx: "字幕的小标记：现在显示的是说话人的原话，点了换成译文" })}</button> : null}
    </div>);
}

/* 小比例带、席位：画法在 seats.ts，这里包一层 */
const Mini = ({ placed }) => <Raw html={miniHtml(placed)} />;
function Seats({ placed, view, ring }) {
  const name = new Map((view ? view.views : []).map((v) => [v.id, v.name]));
  const label = fmt.list(placed.seats.filter((b) => b.n > 0).map((b) => (b.key === UNDECIDED ? t("未定 {n} 人", { n: b.n }) : t("{name} {n} 人", { name: name.get(b.key) || "", n: b.n }))));
  return placed.total ? <Raw html={seatsSvg(placed, { ring, label })} /> : null;
}

/* 一条想法：一张纸条。右下角点赞（数字就是几个赞，再点收回）；我写的挂一个「你」，只看数；主办多一个「隐藏」 */
function Slip({ os, api, e, a, run, alias, mod }) {
  const mine = api.mine(e, a.by), liked = !!alias && a.likes.has(alias), ended = over(e);
  return (
    <li className="lv-slip">
      <p dir="auto">{a.text}</p>
      <div className="lv-by">
        {mine ? <span className="lv-tag">{t("你", { $ctx: "小标记：这是我写的想法" })}</span> : <span>{whoSaid(os, e, a)}</span>}
        {/* pol: a thought written here and not yet kept by the city says so */}
        <Unsent pending={a.pending} />
        <span className="lv-rt">
          {mod && !ended ? <button type="button" className="lv-btn quiet sm" onClick={run(() => api.hide(e, a.id))}>{t("隐藏")}</button> : null}
          {mine || ended
            ? <span className="lv-like st" aria-label={t("{n} 个赞", { n: a.ups })}><ThumbsUp size={16} aria-hidden="true" />{a.ups}</span>
            : <button type="button" className={"lv-like" + (liked ? " on" : "")} aria-pressed={liked} aria-label={t("点赞")} onClick={run(() => api.like(e, a, !liked))}><ThumbsUp size={16} aria-hidden="true" />{a.ups}</button>}
        </span>
      </div>
    </li>);
}

/* 写一条：一张空白的纸条。窄的时候贴在底边，只有一行，点进去向上展开（匿名 / 署名、发布）；宽的时候一直展开，在最上面 */
function Compose({ os, api, e }) {
  /* pol: 署名 first. 匿名 needs an alias for the event, which pol does not have yet; it stays, and says so when pressed */
  const [text, setText] = useState(""), [named, setNamed] = useState(true), [focus, setFocus] = useState(false), [busy, setBusy] = useState(false);
  const send = async (ev) => {
    ev.preventDefault();
    if (!text.trim() || busy) return;
    setBusy(true);
    /* 发出去以后回到署名（V0.2 回到匿名；pol 还没有化名，见上） */
    try { await api.say(e, text, named); setText(""); setNamed(true); } catch (x) { os.toast(x.message, true); }
    setBusy(false);
  };
  /* 点这几个键时字还留在输入框里：不让输入框失去焦点（不然窄的时候纸条先收起来，这一下就点空了） */
  const keep = (ev) => ev.preventDefault();
  return (
    <form className={"lv-dock" + (focus || text ? " open" : "")} onSubmit={send} onFocus={() => setFocus(true)} onBlur={(ev) => { if (!ev.currentTarget.contains(ev.relatedTarget)) setFocus(false); }}>
      <div className="lv-write">
        <textarea className="lv-tx" dir="auto" rows={1} value={text} maxLength={SAY_MAX} placeholder={t("添加想法")} aria-label={t("添加想法")}
          onChange={(ev) => setText(ev.target.value)} />
        <div className="lv-line">
          <span className="lv-seg" role="group" aria-label={t("署名方式")}>
            <button type="button" className={named ? "" : "on"} aria-pressed={!named} onMouseDown={keep} onClick={() => setNamed(false)}>{t("匿名")}</button>
            <button type="button" className={named ? "on" : ""} aria-pressed={named} onMouseDown={keep} onClick={() => setNamed(true)}>{t("署名")}</button>
          </span>
          {text.length >= SAY_MAX - 40 ? <span className="lv-r">{text.length}/{SAY_MAX}</span> : null}
        </div>
        <button type="submit" className="lv-btn solid lv-go" disabled={busy} onMouseDown={keep}>{t("发布")}</button>
      </div>
    </form>);
}

/* ---------- 第一页：写 ---------- */
function Write({ os, api, e, s, open, placed, view, run }) {
  const alias = api.myAlias(e), mod = moderates(e, api.me);
  const [peek, setPeek] = useState(false);
  const list = open.slice().sort(byNew), hidden = mod ? hiddenSays(s).sort(byNew) : [];
  return (
    <div className="lv lv-p1">
      <Captions {...{ api, e, onAir: api.onAir(e) }} />
      <header className="lv-bar">
        <Back href={"/events/" + e.id} />
        <span className="lv-sp" />
        <a className="lv-btn lv-all" href={"/live/" + e.id + "/all"}>{view ? <Mini placed={placed} /> : null}{t("全场")}<ChevronRight size={18} aria-hidden="true" /></a>
      </header>
      <h1 className="lv-ev" dir="auto">{e.title || t("未命名")}</h1>
      {over(e) ? null : <Compose {...{ os, api, e }} />}
      <main className="lv-main">
        {list.length ? <ul className="lv-feed">{list.map((a) => <Slip key={a.id} {...{ os, api, e, a, run, alias, mod }} />)}</ul> : <p className="lv-empty">{t("暂无想法")}</p>}
        {hidden.length ? <section className="lv-hid">
          <div className="lv-hid-h"><span>{t("已隐藏 {n} 条", { n: hidden.length })}</span>
            <button type="button" className="lv-btn quiet sm" aria-expanded={peek} onClick={() => setPeek(!peek)}>{peek ? t("收起") : t("查看")}</button></div>
          {peek ? <ul className="lv-feed">{hidden.map((a) => (
            <li key={a.id} className="lv-slip dim"><p dir="auto">{a.text}</p>
              <div className="lv-by"><span>{whoSaid(os, e, a)}</span><span className="lv-rt"><button type="button" className="lv-btn quiet sm" onClick={run(() => api.restore(e, a))}>{t("恢复")}</button></span></div>
            </li>))}</ul> : null}
        </section> : null}
      </main>
    </div>);
}

/* ---------- 第二页：全场 ---------- */
/* 归纳到哪了：正在归纳；有几条新想法还没归纳进去（照服务器数的条数，index.js 的 pending）；依据几条、几点更新的 */
function Status({ api, e, view }) {
  const st = api.viewState(e), k = api.pending(e);
  const text = st === "busy" ? t("正在归纳") : !view ? "" : k > 0 ? t("{k} 条新想法待归纳", { k })
    : t("依据 {n} 条想法归纳，{time} 更新", { n: view.n, time: hhmm(e, view.t) });
  return text ? <p className="lv-ainote" aria-live="polite"><span className="lv-ai" aria-hidden="true">AI</span>{text}</p> : null;
}

/* 一种观点：条的长度是人数；名称和那一句是归纳出来的，直接落在底上；点开在原处展开它依据的想法（宽的时候一直展开） */
function ViewCard({ os, api, e, v, n, most, mine, says, run, alias, mod }) {
  const [openIt, setOpen] = useState(false);
  return (
    <section className={"lv-view " + slotClass(v.slot) + (openIt ? " open" : "")}>
      <i className="lv-len" style={{ width: (most ? Math.max(4, (100 * n) / most) : 4) + "%" }} />
      <button type="button" className="lv-hd" aria-expanded={openIt} onClick={() => setOpen(!openIt)}>
        <span className="lv-nm" dir="auto">{v.name}</span><span className="lv-ct">{t("{n} 人", { n })}</span>
        {mine ? <span className="lv-tag">{t("你", { $ctx: "小标记：我算在这一种观点" })}</span> : null}
        <span className="lv-chev">{openIt ? <ChevronUp size={18} aria-hidden="true" /> : <ChevronDown size={18} aria-hidden="true" />}</span>
      </button>
      {v.say ? <p className="lv-say" dir="auto">{v.say}</p> : null}
      {says.length ? <ul className="lv-feed lv-of">{says.map((a) => <Slip key={a.id} {...{ os, api, e, a, run, alias, mod: false }} />)}</ul> : null}
    </section>);
}

function All({ os, api, e, s, open, placed, view, run }) {
  const alias = api.myAlias(e);
  const order = view ? seatOrder(view.views) : [], size = new Map(placed.views.map((x) => [x.id, x.n]));
  const most = Math.max(0, ...placed.views.map((x) => x.n));
  const agree = agreed(open, view);
  return (
    <div className="lv lv-p2">
      <header className="lv-bar">
        <Back href={"/live/" + e.id} />
        <span className="lv-tt"><b>{t("全场")}</b><span>{t("{n} 人在场", { n: placed.total })}</span></span>
      </header>
      <div className="lv-top">
        <div className="lv-hemibox">
          <Seats placed={placed} view={view} ring />
          <Status {...{ api, e, view }} />
          {view ? null : <p className="lv-empty">{t("暂无观点")}</p>}
          {view ? null : <Off off={api.viewOff(e)} className="lv-off" />}
        </div>
        {agree ? <section className="lv-blk"><span className="lv-lab">{t("共识")}</span>
          <ul className="lv-feed"><Slip {...{ os, api, e, a: agree, run, alias, mod: false }} /></ul></section> : null}
      </div>
      {order.length ? <div className="lv-views" data-n={order.length}>
        {order.map((v) => <ViewCard key={v.id} {...{ os, api, e, v, n: size.get(v.id) || 0, most, mine: placed.mine === v.id, says: thoughtsOf(open, v), run, alias }} />)}
      </div> : null}
      {view ? <p className="lv-und"><i className="lv-dot u" />{t("未定 {n} 人", { n: placed.undecided })}</p> : null}
    </div>);
}

/* ---------- 策展点开一场多的一行（curate.review）：小比例带、几条想法几人、共识；点了去全场页。这一场没有想法就不画 ---------- */
export function ReviewRow({ os, sub, api }) {
  const tick = useTick(os, ["ev/*", "live/*"], { also: [api.onChange] });
  useLayoutEffect(() => { api.look(sub); return () => api.look(""); }, [sub]);
  const e = useMemo(() => api.world().get(sub), [tick, sub]);
  const s = useMemo(() => (e ? api.stateOf(e) : null), [tick, e]);
  if (!e) return null;
  const open = openSays(s);
  if (!open.length) return null;
  const view = api.viewOnce(e).view, placed = api.placed(e, s), agree = agreed(open, view);
  return (
    <div className="lv-fill lv-cu">
      <dl className="cu-dl">
        <dt>{t("现场")}</dt>
        <dd><a className="lv-cu-a" href={"/live/" + e.id + "/all"}>{view ? <Mini placed={placed} /> : null}
          <span>{t("{n} 条想法，{k} 人", { n: open.length, k: placed.total })}</span><ChevronRight size={18} aria-hidden="true" /></a></dd>
        {agree ? <><dt>{t("共识")}</dt><dd className="lv-cu-agree" dir="auto">{agree.text}</dd></> : null}
      </dl>
    </div>);
}
