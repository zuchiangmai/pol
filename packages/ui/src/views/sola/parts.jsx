/* Social Layer 插件放进别人页面的那几格（React）。index.js 管记录和动作，这里只管画；第一次画的时候才取这个文件。
   样式：放进活动页的用活动的 ev- 那一套，放进策展、大使馆的用策展的 cu- 那一套，看起来是宿主自己的；插件自己的一点在 sola.css。 */
import { useEffect, useMemo, useRef, useState } from "react";
import { useTick, Raw } from "../../v02/lib/live.jsx";
import { over, placeKey, wall, wallFmt, dayLabel, mdLabel, clock, weekday, weekStart, localTz } from "./lib/ev.js";
import { KINDS, FROM, upcoming, between, dayOf, monthCells, shiftMonth, pullState, seriesRest, event as slEvent, drift } from "./lib/sola.js";
import { domain, fmt } from "../../v02/lib/i18n.js";
import { ours } from "../../v02/lib/address.js";
import { sigil } from "../../v02/lib/ui.js";
import { FollowRow, autoState } from "./auto.jsx";

const t = domain("sola");
const MARK = (size) => `<svg viewBox="0 0 20 20" width="${size}" height="${size}" aria-hidden="true" style="flex:none"><rect x="1" y="1" width="18" height="18" rx="4.5" fill="currentColor"/><path d="M5 8.5 10 6l5 2.5-5 2.5z" style="fill:var(--sl-in, #fff)"/><path d="M5 11.5l5 2.5 5-2.5" fill="none" style="stroke:var(--sl-in, #fff)" stroke-width="1.4" stroke-linejoin="round"/></svg>`;
const Mark = ({ size = 20 }) => <Raw html={MARK(size)} />;
const OPEN = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 17 17 7M9 7h8v8"/></svg>';
const KIND = (k) => k.charAt(0).toUpperCase() + k.slice(1);

/* 重画的依据：签名记录（sola/*、活动）变了、服务器回了新的状态 */
const useSola = (os, api) => useTick(os, ["sola/*", "ev/*"], { also: [api.onChange], every: 30000 });
function useRun(os) {
  const [busy, setBusy] = useState(false);
  const run = (fn) => async () => { if (busy) return; setBusy(true); try { await fn(); } catch (x) { os.toast(x.message, true); } finally { setBusy(false); } };
  return [run, busy];
}

/* 一场在 Social Layer 上走到哪了：服务器说的（发过的），没发过的按记录推（等审过、主办不发、不发、排着）。不该出现的回 null */
function statusOf(api, e) {
  if (!e || !e.polis || e.src || e.scope !== "public" || !api.bind(e.polis)) return null;
  const x = api.status(e.polis)?.events?.[e.id];
  const r = api.rule(e.polis), p = api.picks(e);
  const LABEL = { sent: [t("已发送"), "ok"], queued: [t("排队中"), "soft"], pending: [t("Social Layer 审核中"), "warn"], unlisted: [t("已撤回"), ""], cancelled: [t("Social Layer 上已取消"), ""], failed: [t("发送失败"), "bad"] };
  if (x && LABEL[x.state]) {
    const why = x.why === "auth" ? t("连接已断开") : x.why === "later" ? t("稍后将重试") : x.said || t("Social Layer 拒绝接收");
    return { key: x.state, label: LABEL[x.state][0], cls: LABEL[x.state][1], url: x.url || "", at: x.at || 0, why: x.state === "failed" || x.why === "later" ? why : "", sent: ["sent", "pending"].includes(x.state) };
  }
  if (e.state === "cancelled") return null;
  if (p.host === false) return { key: "hostoff", label: t("主办不发送"), cls: "" };
  if (r.policy === "off" || !(p.city ?? r.policy === "auto")) return { key: "cityoff", label: t("不发送", { $ctx: "小标记：这一场不发到 Social Layer" }), cls: "" };
  if (e.review !== "ok") return { key: "wait", label: t("待审核通过"), cls: "" };
  return { key: "queued", label: t("排队中"), cls: "soft" };
}

/* ---------- 活动页侧栏：也发在（events.out） ---------- */
export function EventOut({ os, sub, api }) {
  const tick = useSola(os, api);
  const [run, busy] = useRun(os);
  const e = useMemo(() => api.world().get(sub), [tick, sub]);
  const s = statusOf(api, e);
  if (!s) return null;
  const b = api.bind(e.polis), host = api.isHost(e, api.me), p = api.picks(e);
  if (!host) return s.sent && s.url ? <><h4 className="ev-sec">{t("同时发布于")}</h4>
    <p className="ev-small"><a className="link sl-also" href={s.url} target="_blank" rel="noopener"><Mark size={18} />{t("同时发布于 Social Layer")}<Raw html={OPEN} /></a></p></> : null;
  return (
    <div className="sl-out">
      <h4 className="ev-sec">{t("同时发布于")}</h4>
      <div className="ev-who sl-row"><Mark size={28} /><span className="sl-name"><b>Social Layer</b><span>{b.group.nickname}</span></span>
        {s.url ? <a className="sl-open" href={s.url} target="_blank" rel="noopener" aria-label={t("在 Social Layer 上查看本场活动")}><Raw html={OPEN} /></a> : null}</div>
      <p className="sl-state"><span className={"ev-tag " + s.cls}>{s.label}</span>{s.why ? <span className="ev-small" dir="auto">{s.why}</span> : s.sent && s.at ? <span className="ev-small">{fmt.ago(s.at)}</span> : null}</p>
      <p className="sl-acts">
        {s.key === "failed" ? <button type="button" className="link" disabled={busy} onClick={run(() => api.retry(e))}>{t("立即重试")}</button> : null}
        {p.host === false ? <button type="button" className="link" disabled={busy} onClick={run(() => api.pick(e, true))}>{t("发送", { $ctx: "按钮：主办同意这一场发到 Social Layer" })}</button>
          : <button type="button" className="link sl-quiet" disabled={busy} onClick={run(() => api.pick(e, false))}>{s.sent ? t("从 Social Layer 撤回") : t("不发送", { $ctx: "按钮：主办不让这一场发到 Social Layer" })}</button>}
      </p>
    </div>);
}

/* ---------- 建一场的纸：一句去向（events.new） ---------- */
export function NewLine({ os, sub, scope, review, api }) {
  useSola(os, api);
  const b = api.bind(sub);
  if (!b || scope !== "public") return null;
  const r = api.rule(sub);
  if (r.policy === "off") return null;
  const text = r.policy === "pick" ? t("策展人选中后同时发送至 Social Layer · {group}", { group: b.group.nickname, $key: true })
    : review ? t("通过后同时发送至 Social Layer · {group}", { group: b.group.nickname, $key: true }) : t("同时发送至 Social Layer · {group}", { group: b.group.nickname, $key: true });
  return <p className="ev-lab-to sl-new">{text}</p>;
}

/* 城在那边的组有哪些场地（公开的读，缓存在 api 里） */
function useVenues(api, b) {
  const [venues, setVenues] = useState(null);
  useEffect(() => {
    let on = true;
    if (b) api.groupInfo(b.group.id).then((g) => { if (on) setVenues(g?.venues || []); });
    return () => { on = false; };
  }, [b?.group.id]);
  return venues;
}

/* ---------- 策展点开一场：也发到、场地、类型（curate.review） ---------- */
export function ReviewRows({ os, sub, city, api }) {
  const tick = useSola(os, api);
  const [run, busy] = useRun(os);
  const e = useMemo(() => api.world().get(sub), [tick, sub]);
  const b = api.bind(city);
  const venues = useVenues(api, b);
  if (!e || !b || e.src || e.scope !== "public" || e.polis !== city || !api.reviews(city)) return null;
  const r = api.rule(city), p = api.picks(e), s = statusOf(api, e);
  const hostOff = p.host === false, cityOn = p.city ?? r.policy === "auto", on = !hostOff && cityOn && r.policy !== "off";
  const venue = p.venue ?? (r.venues[placeKey(e.place)] || ""), kind = p.kind || r.kind;
  const keep = { ...(p.venue != null ? { venue: p.venue } : {}), ...(p.kind ? { kind: p.kind } : {}) };
  const set = (extra) => run(() => api.pick(e, cityOn, { ...keep, ...extra }));
  return (
    <div className="sl-review">
      <dl className="cu-dl sl-dl">
        <dt>{t("同时发送至")}</dt>
        <dd className="cu-inline">
          <button type="button" role="switch" aria-checked={on} aria-label={t("同时发送至 Social Layer")} className={"sl-switch" + (on ? " on" : "")} disabled={busy || hostOff || r.policy === "off"}
            onClick={run(() => api.pick(e, !cityOn, keep))}><i /></button>
          <span>Social Layer · {b.group.nickname}</span>
          {hostOff ? <i className="cu-tag">{t("主办不发送")}</i> : s && !["wait", "cityoff", "hostoff"].includes(s.key) ? <i className={"cu-tag " + s.cls}>{s.label}</i> : null}
        </dd>
        {s?.key === "failed" ? <><dt>{t("发送失败")}</dt><dd className="cu-inline"><span dir="auto">{s.why}</span>
          {venue ? <button type="button" className="cu-b sm" disabled={busy} onClick={run(() => api.retry(e, true))}>{t("不带场地发送")}</button> : null}
          <button type="button" className="cu-b sm ghost" disabled={busy} onClick={run(() => api.retry(e))}>{t("重试")}</button></dd></> : null}
        {on ? <>
          <dt>{t("Social Layer 的场地")}</dt>
          <dd><select className="sl-select" aria-label={t("Social Layer 上的场地")} value={venue} disabled={busy} onChange={(ev) => set({ venue: ev.target.value })()}>
            <option value="">{t("仅填写名称，不占用场地")}</option>
            {venue && !(venues || []).some((v) => v.id === venue) ? <option value={venue}>{r.names[venue] || venue}</option> : null}
            {(venues || []).map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}</select></dd>
          <dt>{t("类型")}</dt>
          <dd><select className="sl-select" aria-label={t("Social Layer 上的类型")} value={kind} disabled={busy} onChange={(ev) => set({ kind: ev.target.value })()}>
            {KINDS.map((k) => <option key={k} value={k}>{KIND(k)}</option>)}</select></dd>
        </> : null}
      </dl>
    </div>);
}

/* ---------- 策展的日历、待审一行：小标记（curate.row） ---------- */
export function RowTag({ os, sub, api }) {
  const tick = useSola(os, api);
  const e = useMemo(() => api.world().get(sub), [tick, sub]);
  const s = statusOf(api, e);
  if (!s || ["wait", "cityoff"].includes(s.key)) return null;
  return <i className={"cu-tag sl-tag " + s.cls}><Mark size={14} />{s.label}</i>;
}

/* ---------- 策展的常用地点：对上那边的场地（curate.place） ---------- */
export function PlaceVenue({ os, sub, city, api }) {
  useSola(os, api);
  const [run, busy] = useRun(os);
  const b = api.bind(city);
  const venues = useVenues(api, b);
  if (!b || !api.reviews(city)) return null;
  const r = api.rule(city), key = placeKey(sub), cur = r.venues[key] || "";
  const pick = (id) => run(async () => {
    const venuesNext = { ...r.venues }, names = { ...r.names };
    if (id) { venuesNext[key] = id; names[id] = (venues || []).find((v) => v.id === id)?.name || names[id] || ""; } else delete venuesNext[key];
    await api.setRule({ id: city }, { venues: venuesNext, names });
  });
  return (
    <select className="sl-select sl-venue" aria-label={t("「{place}」对应的 Social Layer 场地", { place: sub })} value={cur} disabled={busy} onChange={(ev) => pick(ev.target.value)()}>
      <option value="">{t("仅填写名称，不占用场地")}</option>
      {cur && !(venues || []).some((v) => v.id === cur) ? <option value={cur}>{r.names[cur] || cur}</option> : null}
      {(venues || []).map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
    </select>);
}

/* ---------- 大使馆今天「要处理」：连接断了、没发出去（embassy.today） ---------- */
export function TodayRows({ os, sub, api }) {
  const tick = useSola(os, api);
  const b = api.bind(sub), st = b ? api.status(sub) : null;
  const failed = useMemo(() => Object.values(st?.events || {}).filter((x) => x.state === "failed"), [tick, st]);
  if (!b || !st) return null;
  const href = "/curate/" + sub + "/sola";
  return <>
    {st.broken ? <div className="cu-today slot-row"><span className="cu-today-i sl-ti"><Mark size={20} /></span>
      <span className="grow"><b>{t("Social Layer 连接已断开")}</b><span className="m">{t("协调者重新连接后继续发送")}</span></span>
      <a className="cu-b sm primary" href={href}>{t("重新连接")}</a></div> : null}
    {!st.broken && failed.length ? <div className="cu-today slot-row"><span className="cu-today-i sl-ti"><Mark size={20} /></span>
      <span className="grow"><b>{t("{n} 场未发送至 Social Layer", { n: failed.length })}</b><span className="m">{t("最早 {date}", { date: fmt.date(Math.min(...failed.map((x) => x.at || Date.now()))) })}</span></span>
      <a className="cu-b sm" href={href}>{t("查看")}</a></div> : null}
  </>;
}

/* ---------- 策展左栏的一区（curate.section）：nav、tab 是一格入口，pane 是这一区的内容 ---------- */
export function Section({ os, sub, place, city, base, item, api }) {
  const tick = useSola(os, api);
  const b = api.bind(city), coord = api.manages(city);
  const st = b ? api.status(city) : null;
  const bad = useMemo(() => Object.values(st?.events || {}).filter((x) => x.state === "failed").length + (st?.broken ? 1 : 0), [tick, st]);
  if (!b && !coord) return null;
  const on = sub === "sola", href = base + "/sola";
  if (place === "nav") return <a href={href} className={on ? "on" : ""} aria-current={on ? "page" : undefined}><Mark size={20} /><span className="grow">Social Layer</span>{bad ? <i className="cu-badge">{bad}</i> : null}</a>;
  if (place === "tab") return <a href={href} className={on ? "on" : ""} aria-current={on ? "page" : undefined}><span className="cu-ti"><Mark size={24} />{bad ? <i className="cu-badge">{bad}</i> : null}</span><span className="cu-tl">Social Layer</span></a>;
  if (place !== "pane" || !on) return null;
  return <Pane {...{ os, api, city, item, tick }} />;
}

const DateTile = ({ ts, tz }) => { const w = wall(ts, tz); return <span className="cu-date" aria-hidden="true"><small>{wallFmt(w, { month: "short" })}</small><strong>{w.d}</strong></span>; };
const startOf = (ts, tz) => { const w = wall(ts, tz); return dayLabel(w) + " " + clock(w); };

function Pane({ os, api, city, item, tick }) {
  const [run, busy] = useRun(os);
  const [tab, setTab] = useState(item === "in" || item === "who" ? item : "out");
  const c = os.city.get(city);
  const b = api.bind(city), coord = api.manages(city);
  const [img, setImg] = useState("");
  useEffect(() => { let live = true; if (b) api.groupInfo(b.group.id).then((g) => { if (live) setImg(g?.image || ""); }); return () => { live = false; }; }, [b?.group.id]);
  if (!c) return null;
  /* 还没挑组、但这台服务器上已经存着这座城登录过的账号（登录成功、组没挑成）：直接挑组，不用再收一次验证码。凭证已经失效的不算，只能重新连接 */
  if (!b) {
    const s0 = api.status(city), held = coord && s0?.here && !s0.broken && s0.account;
    return <>
      <header className="cu-head"><h1>Social Layer</h1></header>
      <div className="cu-card sl-empty"><p className="cu-quiet">{t("尚未连接 Social Layer")}{held?.name ? " · " + t("账号 {name}", { name: held.name }) : ""}</p>
        {coord ? <span className="sl-coord">
          {held ? <button type="button" className="cu-b primary" onClick={() => api.connect(c, { regroup: true })}>{t("选择组", { $ctx: "按钮：用这座城已经登录的 Social Layer 账号挑一个组" })}</button> : null}
          <button type="button" className={"cu-b" + (held ? "" : " primary")} onClick={() => api.connect(c)}>{t("连接", { $ctx: "按钮：给这座城连接 Social Layer" })}</button></span> : null}</div>
    </>;
  }
  const st = api.status(city), r = api.rule(city);
  const reviewer = api.reviews(city);
  const POL = [["auto", t("通过后发送")], ["pick", t("逐场选择")], ["off", t("不发送", { $ctx: "发送范围：一场也不发到 Social Layer" })]];
  const conn = st?.broken ? [t("连接已断开"), "bad"] : st && st.here === false ? [t("已在其他服务器上连接"), ""] : [t("已连接", { $ctx: "小标记：这座城已连接 Social Layer" }), "ok"];
  const via = (() => { try { return b.via ? new URL(b.via).host : ""; } catch (e) { return ""; } })();
  return <>
    <header className="cu-head"><h1>Social Layer</h1></header>
    <section className="cu-card sl-head">
      <div className="sl-row">
        <span className="sl-gimg big" style={img ? { backgroundImage: `url("${img}")` } : undefined} />
        <span className="grow"><b>{b.group.nickname}</b><span className="m">@{b.group.name}{b.account?.name ? " · " + t("账号 {name}", { name: b.account.name }) : ""}{st && st.here === false && via ? " · " + via : ""}</span></span>
        <i className={"cu-tag " + conn[1]}>{conn[0]}</i>
        {coord ? <span className="sl-coord">
          <button type="button" className={"cu-b sm" + (st?.broken ? " primary" : "")} onClick={() => api.connect(c, st?.broken ? {} : { regroup: true })}>{st?.broken ? t("重新连接") : t("更换组")}</button>
          <button type="button" className="cu-b sm danger" onClick={() => api.unbind(c)}>{t("断开")}</button></span> : null}
      </div>
      <div className="sl-row">
        <span className="cu-quiet">{t("发送范围")}</span>
        <div className="cu-seg sl-policy" role="radiogroup" aria-label={t("发送范围")}>{POL.map(([k, label]) => (
          <button key={k} type="button" role="radio" aria-checked={r.policy === k} className={r.policy === k ? "on" : ""} disabled={busy || !reviewer} onClick={run(() => api.setRule(c, { policy: k }))}>{label}</button>))}</div>
      </div>
      <p className="cu-to">{t("标题、时间、地点、介绍、议程、封面和主办名称将发送至 Social Layer", { $key: true })}</p>
    </section>
    <div className="cu-seg" role="tablist" aria-label="Social Layer">
      <button type="button" role="tab" aria-selected={tab === "out"} className={tab === "out" ? "on" : ""} onClick={() => setTab("out")}>{t("已发送的活动")}</button>
      <button type="button" role="tab" aria-selected={tab === "in"} className={tab === "in" ? "on" : ""} onClick={() => setTab("in")}>{t("收入", { $ctx: "分页：从 Social Layer 收入活动" })}</button>
      <button type="button" role="tab" aria-selected={tab === "who"} className={tab === "who" ? "on" : ""} onClick={() => setTab("who")}>{t("主办账号", { $ctx: "分页：Social Layer 上主办活动的账号，对应到本城居民" })}</button>
    </div>
    {tab === "out" ? <Sent {...{ os, api, city, tick }} /> : tab === "in" ? <Pull {...{ os, api, c, tick }} /> : <Accounts {...{ os, api, c, tick }} />}
  </>;
}

/* 主办账号（#456）：收进来的活动里出现过的那边的账号，办得多的在前。能审的人把一个账号对到一位本城居民（polis/account），
   对上以后这个账号的每一场，活动页的主办一栏画这位居民城里的身份；解除了换回那边的名字。名字点了去他在那边的个人页 */
function Accounts({ os, api, c, tick }) {
  const [run, busy] = useRun(os);
  const rows = useMemo(() => api.accounts(c.id), [tick, c.id]);
  const reviewer = api.reviews(c.id);
  if (!rows.length) return <p className="cu-empty">{t("暂无主办账号")}</p>;
  return <>
    <div className="cu-card cu-flush"><ul className="cu-rows cu-pad sl-accts">{rows.map((a) => (
      <li key={a.id}>
        <span className="sl-gimg" style={a.image ? { backgroundImage: `url("${a.image}")` } : undefined} />
        <a className="grow cu-plain" href={a.url || undefined} target="_blank" rel="noopener"><b dir="auto">{a.name}</b>
          <span className="m">{t("{n} 场", { n: a.n })}</span></a>
        {a.who ? <span className="sl-as"><Raw html={sigil(a.who, 22)} /><span dir="auto">{api.name(a.who)}</span></span> : null}
        {reviewer ? (a.who
          ? <button type="button" className="cu-b sm ghost" disabled={busy} onClick={run(() => api.unlinkAccount(c, a))}>{t("解除对应")}</button>
          : <button type="button" className="cu-b sm" disabled={busy} onClick={() => api.pickResident(c, a)}>{t("对应居民")}</button>) : null}
      </li>))}</ul></div>
    <p className="cu-to sl-accts-to">{t("对应后，该账号的活动以这位居民在本城的身份显示")}</p>
  </>;
}

/* 发出去的：这座城的公开活动每场走到哪了。没结束的在上（没发出去的排最上），结束了的另起一段、最近的在前——结束了的照样发、照样跟着改 */
function Sent({ os, api, city, tick }) {
  const [run, busy] = useRun(os);
  const [ahead, past] = useMemo(() => {
    const rows = [...api.world().values()]
      .filter((e) => e.polis === city && !e.src && e.scope === "public" && e.review === "ok")
      .map((e) => ({ e, s: statusOf(api, e) })).filter((x) => x.s);
    const failed = (a, b) => +(b.s.key === "failed") - +(a.s.key === "failed");
    return [rows.filter((x) => !over(x.e)).sort((a, b) => failed(a, b) || a.e.start - b.e.start),
      rows.filter((x) => over(x.e)).sort((a, b) => failed(a, b) || b.e.start - a.e.start)];
  }, [tick, city]);
  if (!ahead.length && !past.length) return <p className="cu-empty">{t("暂无待发送的活动")}</p>;
  const list = (rows) => (
    <div className="cu-card cu-flush"><ul className="cu-rows cu-pad">{rows.map(({ e, s }) => (
      <li key={e.id}><DateTile ts={e.start} tz={e.tz} />
        <a className="grow cu-plain" href={"/curate/" + city + "/calendar/" + e.id}><b>{e.title || t("未命名")}</b>
          <span className="m" dir="auto">{startOf(e.start, e.tz)}{s.why ? " · " + s.why : ""}</span></a>
        <i className={"cu-tag sl-st " + s.cls}>{s.label}</i>
        {s.key === "failed" ? <button type="button" className="cu-b sm" disabled={busy} onClick={run(() => api.retry(e))}>{t("重试")}</button> : null}
        {s.url ? <a className="cu-b sm ghost sl-go" href={s.url} target="_blank" rel="noopener" aria-label={t("在 Social Layer 上查看「{title}」", { title: e.title })}><Raw html={OPEN} /></a> : null}
      </li>))}</ul></div>);
  return <>
    {ahead.length ? <div className="cu-day">{list(ahead)}</div> : null}
    {past.length ? <div className="cu-day"><h3>{t("已结束", { $ctx: "分段：已经结束的活动" })}</h3>{list(past)}</div> : null}
  </>;
}

/* 那边的一场看过就记几分钟（取不到的也记）：页面每半分钟重画一次，收进来的有几百场也不会一遍遍去取 */
const PEEKED = new Map();
const peek = (id) => {
  const hit = PEEKED.get(id);
  if (hit && Date.now() - hit.at < 5 * 60e3) return hit.p;
  const p = slEvent(id);
  p.catch(() => {});
  PEEKED.set(id, { at: Date.now(), p });
  return p;
};
/* 一次最多同时取 6 场 */
async function pool(list, fn, n = 6) {
  const out = new Array(list.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, list.length) }, async () => { while (i < list.length) { const k = i++; out[k] = await fn(list[k]); } }));
  return out;
}

/* 收进来的：左边订的组，右边月历——订的组每天有几场、收了几场，过去的日子也有；点一天列出那天的全部，按每场的样子收入、跳过。
   那边改过、取消了的几场（收进来以后）在最上面一行「同步更新」 */
function Pull({ os, api, c, tick }) {
  const [run, busy] = useRun(os);
  const follows = useMemo(() => api.follows(c.id), [tick, c.id]);
  const skips = useMemo(() => api.skips(c.id), [tick, c.id]);
  const [got, setGot] = useState({});
  const [fixes, setFixes] = useState([]);
  const key = follows.map((f) => f.group.id + ":" + f.tags.join(",")).join(" ");
  useEffect(() => {
    let live = true;
    for (const f of follows) upcoming(f.group.id, { tags: f.tags }).then((list) => { if (live) setGot((g) => ({ ...g, [f.group.id]: list })); }, () => { if (live) setGot((g) => ({ ...g, [f.group.id]: null })); });
    return () => { live = false; };
  }, [key]);
  const mine = useMemo(() => [...api.world().values()].filter((e) => e.polis === c.id), [tick, c.id]);
  const taken = useMemo(() => new Map(mine.filter((e) => e.src?.from === FROM).map((e) => [e.src.id, e])), [mine]);
  /* 收进来的每一场（结束了的、取消了的也算）：去那边看一眼改没改、取没取消、恢复没恢复。最近的先看 */
  useEffect(() => {
    let live = true;
    const all = [...taken.values()].sort((a, b) => b.start - a.start);
    /* 开着自动收入的组由服务器跟着改；它跟不上的只有一样——那边后来增减联合主办（列表里看不出来，服务器只在建的账号变了时重取）：
       这几场只列主办名单那一项，由能审的人按一下。还没补上名单的（服务器正在补）不列 */
    const mine = (e, d) => (!d || !api.autoCovers(c.id, e) ? d : d.srcHosts && e.srcHosts.length ? { srcHosts: d.srcHosts } : null);
    pool(all, (e) => peek(e.src.id).then((x) => [e, mine(e, drift(e, x))], () => [e, null])).then((xs) => { if (live) setFixes(xs.filter(([, d]) => d)); });
    return () => { live = false; };
  }, [taken.size, tick]);
  /* 本城发出去的：服务器说发到了哪一场，或者回链指着本城的活动页 */
  const ctx = useMemo(() => {
    const pushed = new Set(Object.values(api.status(c.id)?.events || {}).map((x) => (x.url || "").split("/").pop()).filter(Boolean));
    const mine = (u) => { try { return ours(u) && new URL(u).pathname.startsWith("/events/"); } catch (e) { return false; } };
    return { taken, skips, ours: (x) => pushed.has(x.id) || mine(x.external) };
  }, [taken, skips, tick, c.id]);
  return <>
    {fixes.length ? <div className="cu-note warn sl-fix"><span className="grow">{t("已收入的 {n} 场在 Social Layer 上有改动", { n: fixes.length })}</span>
      <button type="button" className="cu-b sm" disabled={busy} onClick={run(async () => { await api.follow2(c, fixes); setFixes([]); })}>{t("同步更新")}</button></div> : null}
    <div className="sl-pull">
      <section className="cu-card">
        <h3>{t("已订阅的组")}<span className="grow" /><button type="button" className="cu-b sm" onClick={() => api.followSheet(c)}>{t("订阅")}</button></h3>
        {follows.length ? <ul className="cu-rows">{follows.map((f) => (
          <FollowRow key={f.group.id} {...{ api, c, f, busy, run }} got={got[f.group.id]} n={mine.filter((e) => e.src?.gid === f.group.id).length} />))}</ul>
          : <p className="cu-quiet">{t("尚未订阅组")}</p>}
      </section>
      <Cal {...{ api, c, follows, got, ctx, run, busy }} />
    </div>
  </>;
}

/* 一个月向那边取一次，五分钟内翻回来不再取；取不到的不留，下次重取 */
const MONTHS = new Map();
function monthOf(gid, from, to, tags) {
  const k = gid + "|" + from + "|" + to + "|" + tags.join(","), hit = MONTHS.get(k);
  if (hit && Date.now() - hit.at < 300000) return hit.p;
  const p = between(gid, from, to, { tags });
  p.catch(() => { if (MONTHS.get(k)?.p === p) MONTHS.delete(k); });
  MONTHS.set(k, { at: Date.now(), p });
  return p;
}
const todayKey = () => wall(Date.now(), localTz()).key;
const wallOf = (k) => ({ y: +k.slice(0, 4), mo: +k.slice(5, 7), d: +k.slice(8, 10) });
/* 圆点的先后：收了的在前，没收的其次，别的（跳过的、本城发出的、取消了的）淡的在后 */
const DOT = { taken: 0, open: 1, skipped: 2, ours: 3, cancelled: 4 };

/* 月历和那一天：日子由人挑，过去的也能挑；同一天的几场按时间排 */
function Cal({ api, c, follows, got, ctx, run, busy }) {
  const [day, setDay] = useState(todayKey);
  const [again, setAgain] = useState(0);
  const [data, setData] = useState({});
  const grid = useRef(null), keyed = useRef(false);
  const month = day.slice(0, 7), ws = useMemo(weekStart, []), now = todayKey();
  const { cells, from, to } = useMemo(() => monthCells(month, ws), [month, ws]);
  /* 订的组连同只要的标签：标签变了算另一份 */
  const keys = follows.map((f) => f.group.id + ":" + f.tags.join(",")), multi = keys.length > 1;
  useEffect(() => {
    let live = true;
    follows.forEach((f, i) => {
      const k = keys[i] + "|" + from;
      monthOf(f.group.id, from, to, f.tags).then((xs) => { if (live) setData((d) => ({ ...d, [k]: xs })); }, () => { if (live) setData((d) => ({ ...d, [k]: null })); });
    });
    return () => { live = false; };
  }, [keys.join(" "), from, again]);
  const lists = keys.map((k) => data[k + "|" + from]);
  const loading = lists.some((x) => x === undefined), failed = lists.length > 0 && lists.every((x) => x === null);
  /* 几个组里有取不到的（不是全部）：写出是哪几个，能重试；取到的照常列 */
  const missing = failed ? [] : follows.filter((_, i) => lists[i] === null).map((f) => f.group.nickname);
  const byDay = useMemo(() => {
    const m = new Map(), seen = new Set();
    for (const xs of lists) for (const x of xs || []) {
      if (seen.has(x.id)) continue;
      seen.add(x.id);
      const k = dayOf(x);
      if (!m.has(k)) m.set(k, []);
      m.get(k).push(x);
    }
    for (const xs of m.values()) xs.sort((a, b) => a.start - b.start);
    return m;
  }, [data, from, keys.join(" ")]);
  /* 方向键换了日子：焦点跟过去（翻到别的月也一样） */
  useEffect(() => { if (keyed.current) { keyed.current = false; grid.current?.querySelector(`[data-day="${day}"]`)?.focus(); } }, [day]);
  const step = (k, n) => { const d = new Date(Date.UTC(+k.slice(0, 4), +k.slice(5, 7) - 1, +k.slice(8, 10) + n)); return d.toISOString().slice(0, 10); };
  const toMonth = (n) => { const m = shiftMonth(month, n), last = new Date(Date.UTC(+m.slice(0, 4), +m.slice(5, 7), 0)).getUTCDate(); setDay(m + "-" + String(Math.min(+day.slice(8, 10), last)).padStart(2, "0")); };
  const onKey = (ev) => {
    const n = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[ev.key];
    if (n) { ev.preventDefault(); keyed.current = true; setDay(step(day, document.documentElement.dir === "rtl" && Math.abs(n) === 1 ? -n : n)); }
    else if (ev.key === "PageUp" || ev.key === "PageDown") { ev.preventDefault(); keyed.current = true; toMonth(ev.key === "PageUp" ? -1 : 1); }
  };
  const xs = byDay.get(day) || [];
  /* 开始了的（过去的、正在进行的）只能收入，不再给「跳过」「整个系列」 */
  /* 收进来以后删了的几场（不再自动收回来，能恢复）：那边的编号 → 这边的一场 */
  const binned = useMemo(() => api.binned(c.id), [ctx]);
  const rows = xs.map((x) => ({ x, s: pullState(x, ctx), started: Date.now() >= x.start }));
  const open = rows.filter((r) => r.s === "open" && !binned.has(r.x.id)).map((r) => r.x), have = rows.filter((r) => r.s === "taken").length;
  const pool = useMemo(() => [...Object.values(got).flatMap((g) => g || []), ...lists.flatMap((l) => l || [])], [got, data, from]);
  /* 自动收入：开着的几个组里最早的起始日期（那以后的日子铺一层淡色） */
  const autoFrom = follows.map((f) => autoState(api, c, f)).filter((s) => ["ok", "bad", "wait", "away"].includes(s.key)).map((s) => s.since).sort()[0] || "";
  return (
    <section className="cu-card sl-cal-card"><div className="sl-cal-in">
      <div className="sl-cal">
        <div className="sl-cal-top">
          <b>{wallFmt(wallOf(month + "-01"), { year: "numeric", month: "long" })}</b>
          {day !== now ? <button type="button" className="cu-b sm ghost" onClick={() => setDay(now)}>{t("今天")}</button> : null}
          <button type="button" className="sl-nav" aria-label={t("上个月")} onClick={() => toMonth(-1)}>‹</button>
          <button type="button" className="sl-nav" aria-label={t("下个月")} onClick={() => toMonth(1)}>›</button>
        </div>
        <div className="sl-cal-wd" aria-hidden="true">{Array.from({ length: 7 }, (_, i) => <span key={i}>{weekday((i + ws) % 7, "narrow")}</span>)}</div>
        <div className="sl-cal-g" ref={grid} onKeyDown={onKey} aria-busy={loading}>{cells.map((cell) => {
          /* 收进来以后删了的（不再自动收回来）和跳过的一样画成淡的 */
          const ys = byDay.get(cell.key) || [], ss = ys.map((x) => (binned.has(x.id) ? "skipped" : pullState(x, ctx))).sort((a, b) => DOT[a] - DOT[b]), k = ss.filter((s) => s === "taken").length;
          const date = mdLabel(wallOf(cell.key));
          return <button key={cell.key} type="button" data-day={cell.key} tabIndex={cell.key === day ? 0 : -1} aria-pressed={cell.key === day}
            aria-label={ys.length ? t("{date}，{n} 场，已收入 {k} 场", { date, n: ys.length, k }) : date}
            className={"sl-cal-d" + (cell.out ? " out" : "") + (cell.key === now ? " now" : "") + (cell.key === day ? " on" : "") + (autoFrom && cell.key >= autoFrom ? " auto" : "")} onClick={() => setDay(cell.key)}>
            <span>{cell.d}</span><i className="sl-dots">{ss.slice(0, 5).map((s, i) => <u key={i} className={s} />)}</i></button>;
        })}</div>
        <p className="sl-legend" aria-hidden="true"><u className="taken" />{t("已收入", { $ctx: "小标记：这一场已收进城的日历" })}<u className="open" />{t("未收入")}{autoFrom ? <><u className="auto" />{t("自动收入")}</> : null}</p>
      </div>
      <div className="sl-day">
        <div className="sl-day-h">
          <h3>{dayLabel(wallOf(day))}</h3>
          {xs.length ? <span className="cu-quiet">{t("{n} 场", { n: xs.length })}{have ? " · " + t("已收入 {n}", { n: have }) : ""}</span> : null}
          <span className="grow" />
          {open.length > 1 ? <button type="button" className="cu-b sm primary" disabled={busy} onClick={run(() => api.take(c, open))}>{t("收入这一天的 {n} 场", { n: open.length })}</button> : null}
        </div>
        {!follows.length ? <p className="cu-empty">{t("暂无订阅的组")}</p>
          : failed ? <p className="cu-empty sl-retry">{t("无法连接 Social Layer")}<button type="button" className="cu-b sm ghost" onClick={() => setAgain((n) => n + 1)}>{t("重试")}</button></p>
          : <>{missing.length ? <p className="cu-quiet sl-retry">{fmt.list(missing) + " · " + t("无法连接")}<button type="button" className="cu-b sm ghost" onClick={() => setAgain((n) => n + 1)}>{t("重试")}</button></p> : null}
          {!xs.length ? <p className="cu-empty">{loading ? t("正在读取") : t("这一天暂无活动")}</p>
          : <ul className="cu-rows sl-evs">{rows.map(({ x, s, started }) => {
            const gone = s === "open" ? binned.get(x.id) : null;
            const rest = s === "open" && !started && !gone ? seriesRest(x, pool, ctx).filter((y) => !binned.has(y.id)) : [];
            const meta = [multi ? x.group.nickname : "", x.place].filter(Boolean).join(" · ");
            const e = s === "taken" ? ctx.taken.get(x.id) : null;
            return <li key={x.id} className={"sl-ev " + s}>
              <span className="sl-time">{clock(wall(x.start, x.tz))}</span>
              <a className="grow cu-plain" href={x.url} target="_blank" rel="noopener"><b dir="auto">{x.title}</b>
                {meta ? <span className="m" dir="auto">{meta}</span> : null}
                {rest.length ? <span className="m">{t("同系列之后另有 {n} 场", { n: rest.length })}</span> : null}</a>
              <span className="sl-do">
                {s === "taken" ? <a className="cu-tag ok" href={"/curate/" + c.id + "/calendar/" + e.id}>{t("已收入", { $ctx: "小标记：这一场已收进城的日历" })}</a> : null}
                {s === "ours" ? <i className="cu-tag on">{t("由本城发送")}</i> : null}
                {s === "cancelled" ? <i className="cu-tag">{t("已取消", { $ctx: "小标记：Social Layer 上这一场已取消" })}</i> : null}
                {s === "skipped" ? <i className="cu-tag">{t("已跳过")}</i> : null}
                {gone ? <><i className="cu-tag">{t("已删除", { $ctx: "小标记：收进城的日历以后删除了，不再自动收入" })}</i>
                  <button type="button" className="cu-b sm" disabled={busy} onClick={run(() => api.restore(c, gone))}>{t("恢复", { $ctx: "按钮：把删除了的活动放回原来的地方" })}</button></> : null}
                {!gone && (s === "open" || s === "skipped") ? <button type="button" className="cu-b sm" disabled={busy} onClick={run(() => api.take(c, [x]))}>{t("收入", { $ctx: "按钮：把 Social Layer 上的这一场收进城的日历" })}</button> : null}
                {rest.length ? <button type="button" className="cu-b sm" disabled={busy} onClick={run(() => api.take(c, [x, ...rest]))}>{t("整个系列")}</button> : null}
                {s === "open" && !started && !gone ? <button type="button" className="cu-b sm ghost" disabled={busy} onClick={run(() => api.skip(c, [x.id]))}>{t("跳过")}</button> : null}
              </span></li>;
          })}</ul>}</>}
        <p className="cu-to sl-from">{t("取自 Social Layer · 收入的活动进入 {city} 的日历，署名为你", { city: c.name, $key: true })}</p>
      </div>
    </div></section>);
}
