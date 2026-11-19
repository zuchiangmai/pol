/* 友人的界面（React）。index.js 管记录和动作，这里只管画：记录变了只重画变了的那几块，列表滚到哪儿、正在改的名字都留着。
   首页：最上面「面对面」，一排筛选（全部、差一半、现在这座城），下面按在哪认识的分组；每个人右边一枚小小的符契记号，
   合上的是两半都在，一边虚的是差一半（我那一半刚放进信箱、等对方签回的，写「确认中」）。
   一个人：上面一枚符契（左半是我的印纹，右半是 TA 的），我起的名字（点了就改）、TA 自称的名字、我们俩都住着的城；
   「在哪认识的」「都去过」是活动放进来的，「TA 的园地」是园地放进来的（friends.person），友人自己不读活动、不读网站。
   手机上一次一层；宽的时候左边一列人，右边是点开的那一个，没点的时候是我的码。
   「面对面」（/friends/meet）把屏幕分成两半：上半倒过来朝着对面的人，是我的码；下半是相机。两半合上了，整屏换成青绿色。
   pol: 面对面 is the one way in to scanning (the top bar's and 我的码's 扫码 led to the same page). Beside my code, 复制我的码
   copies the very code it shows, and 粘贴码 takes the other person's: two people with no camera become friends by text.
   A filter that would list the same people as 全部 is not drawn; with none left, the row is not drawn. */
import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { qr, sigil, lens } from "../../v02/lib/ui.js";
import { CHEVRON } from "../../v02/lib/frame.js";
import { useTick, Editable, Raw } from "../../v02/lib/live.jsx";
import { domain, fmt } from "../../v02/lib/i18n.js";
import { Unsent } from "../../v02/unsent.tsx";
import { REDO } from "./lib/pass.js";
import "./friends.css";

const t = domain("friends");
const state = (p) => (p.mine && p.theirs ? "mutual" : p.mine ? "mine" : "theirs");
const STATE = () => ({ mutual: t("友人"), mine: t("待对方确认"), theirs: t("对方已确认") });
/* 只有我这一半、我那一半刚放进信箱等对方签回的（drop.js，两分钟内）：确认中，不用对方再扫；过了还没回音就是待对方确认，回执照样在 */
const label = (api, p) => (state(p) === "mine" && api.waiting(p.id) ? t("确认中") : STATE()[state(p)]);
const when = (at) => (at ? fmt.date(at) : "");
const TALLY = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="M11 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h5l-2-4 2-4-2-4 2-4Z"/><path d="M13 4h5a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-5l2-4-2-4 2-4-2-4Z"/></svg>';
const CLOSE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>';
const SEARCH = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="M20 20l-4.2-4.2"/></svg>';
const COPY = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="8.5" y="8.5" width="11.5" height="11.5" rx="2"/><path d="M15.5 8.5V5.5A1.5 1.5 0 0 0 14 4H5.5A1.5 1.5 0 0 0 4 5.5V14a1.5 1.5 0 0 0 1.5 1.5h3"/></svg>';
const DOWN = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>';

/* 我的码：半分钟换一张（此刻是我要现签），二维码装不下就换短一点的那一张。
   画好了才连同 key 一起换上，码下面那行字（给谁的回执）和码一起变；n 每换一张加一，码下面那道细线从头走。
   enabled 为 false（码不在屏幕上）就不签、不开新钥匙：每一张码都开一把一次性钥匙，友人还要去它的房号取信 */
function useCode(load, key, enabled = true) {
  const [shown, setShown] = useState(null);
  useEffect(() => {
    if (!enabled) return undefined;
    let on = true, n = 0;
    const draw = async () => {
      let svg = "", text = "";
      try { for (const code of await load()) { text ||= code; try { svg = await qr(code); text = code; break; } catch (e) { /* 装不下，试短的 */ } } } catch (e) { /* 签不出来 */ }
      if (on) setShown({ svg, code: text, key, n: ++n });
    };
    draw();
    const timer = setInterval(draw, REDO);
    return () => { on = false; clearInterval(timer); };
  }, [key, enabled]);
  return shown?.key === key ? shown : null;
}

/* 这一块在不在屏幕上：手机上首页的右栏藏着（一次一层），里面的码没人看得见 */
function useOnScreen(ref) {
  const [on, setOn] = useState(typeof IntersectionObserver !== "function");
  useEffect(() => {
    if (typeof IntersectionObserver !== "function" || !ref.current) return undefined;
    const io = new IntersectionObserver((list) => setOn(list.some((x) => x.isIntersecting)));
    io.observe(ref.current);
    return () => io.disconnect();
  }, []);
  return on;
}

export function FriendsView({ os, sub, api, renderSlot }) {
  /* 「确认中」两分钟没回音就退回「待对方确认」：到那一刻 onWaiting 叫一声，不用隔一会儿整页重算 */
  const tick = useTick(os, ["link/*", "id/*", "name/*"], { also: [api.onWaiting] });
  if (sub === "meet") return <Meet os={os} api={api} tick={tick} />;
  return <People os={os} api={api} tick={tick} at={sub || ""} renderSlot={renderSlot} />;
}

/* ---------- 首页和右栏 ---------- */
function People({ os, api, tick, at, renderSlot }) {
  const [filter, setFilter] = useState("all");
  const [finding, setFinding] = useState(false);
  const [q, setQ] = useState("");
  const d = useMemo(() => {
    const all = api.people(), city = os.city.now();
    const here = new Set(all.filter((p) => api.inCity(p.id)).map((p) => p.id));
    return { all, city, here, halves: all.filter((p) => !(p.mine && p.theirs)).length };
  }, [tick]);
  /* 筛选没得挑了（差一半的都合上了、换到一座没有熟人的城），回到全部。pol: a filter is drawn only when it lists some of
     everyone, not none and not all: with one city and everyone in it, there is no row of filters */
  const half = d.halves > 0 && d.halves < d.all.length, here = !!d.city && d.here.size > 0 && d.here.size < d.all.length;
  const f = filter === "half" && !half ? "all" : filter === "city" && !here ? "all" : filter;
  const groups = useMemo(() => {
    const words = q.trim().toLowerCase();
    const hit = (p) => !words || [os.name(p.id), api.profile(p.id).name || "", api.profile(p.id).bio || "", p.where].some((s) => String(s).toLowerCase().includes(words));
    return api.groups(d.all.filter((p) => (f === "half" ? !(p.mine && p.theirs) : f === "city" ? d.here.has(p.id) : true) && hit(p)));
  }, [d, f, q]);
  /* 手机上整屏一起滚：点进一个人从顶上看起，回来时列表还在原来的地方；宽的时候右栏自己滚，换人也从顶上看起 */
  const frame = useRef(null), main = useRef(null), kept = useRef(0), find = useRef(null);
  useLayoutEffect(() => {
    const el = frame.current;
    el.scrollTop = at ? 0 : kept.current;
    main.current.scrollTop = 0;
    const on = () => { if (!at) kept.current = el.scrollTop; };
    el.addEventListener("scroll", on, { passive: true });
    return () => el.removeEventListener("scroll", on);
  }, [at]);
  useEffect(() => { if (finding) find.current?.focus(); else setQ(""); }, [finding]);
  const run = (fn) => async () => { try { await fn(); } catch (x) { os.toast(x.message, true); } };
  const chip = (key, label, n, dot) => (
    <button type="button" className={"fr-chip" + (f === key ? " on" : "")} aria-pressed={f === key} onClick={() => setFilter(key)}>{dot}{label}{n != null ? <b>{n}</b> : null}</button>);
  return (
    <div className="frame" ref={frame}>
      <div className="fr" data-at={at}>
        <aside className="fr-side">
          <header className="fr-top">
            <button type="button" className="home" data-home aria-label={t("返回桌面")}><Raw html={CHEVRON} /></button>
            <h1>{os.title()}</h1>
            <button type="button" className="fr-icon" aria-label={t("搜索友人")} aria-pressed={finding} onClick={() => setFinding((x) => !x)}><Raw html={SEARCH} /></button>
          </header>
          {finding ? <input ref={find} className="field fr-find" type="search" value={q} onChange={(ev) => setQ(ev.target.value)} placeholder={t("搜索友人")} aria-label={t("搜索友人")} /> : null}
          <a className="fr-meetbtn" href="/friends/meet"><Raw html={TALLY} />
            <span className="grow"><b>{t("面对面")}</b><span>{t("互相扫码")}</span></span></a>
          {half || here ? (
            <div className="fr-chips" role="group" aria-label={t("筛选")}>
              {chip("all", t("全部"), d.all.length)}
              {half ? chip("half", t("待确认"), d.halves, <i className="fr-mark mine" aria-hidden="true" />) : null}
              {here ? chip("city", d.city.name, d.here.size, <i className="fr-dot" aria-hidden="true" />) : null}
            </div>) : null}
          <div>
            {groups.map((g) => (
              <Fragment key={g.label}>
                <div className="fr-h"><h3>{g.label || t("其他")}</h3>{g.label ? <span>{when(g.at)}</span> : null}</div>
                <div className="fr-group">{g.people.map((p) => <Row key={p.id} {...{ os, api, p, on: p.id === at }} />)}</div>
              </Fragment>))}
            {d.all.length ? (groups.length ? null : <p className="fr-none">{t("未找到匹配的人")}</p>) : <p className="fr-none">{t("暂无友人")}</p>}
          </div>
        </aside>
        <main className="fr-main" ref={main}>
          {at ? <Person key={at} {...{ os, api, id: at, run, renderSlot, tick }} /> : <Mine api={api} />}
        </main>
      </div>
    </div>);
}

function Row({ os, api, p, on }) {
  const prof = api.profile(p.id), pet = api.petOf(p.id);
  const second = pet && prof.name && pet !== prof.name ? t("自称「{name}」", { name: prof.name }) : prof.bio || "";
  return (
    <a className={"fr-row" + (on ? " on" : "")} href={"/friends/" + p.id}><Raw html={sigil(p.id, 44)} />
      <span className="grow"><strong>{os.name(p.id)}</strong>{second ? <span>{second}</span> : null}</span>
      <i className={"fr-mark " + state(p)} aria-label={label(api, p)} /></a>);
}

/* 游客：还没有自己的码，先选新来的还是我有账号 */
function Fork({ api }) {
  return (
    <div className="fr-fork">
      <p className="fr-who">{t("欢迎")}</p>
      <button type="button" className="btn" onClick={() => api.join().catch((e) => api.say(e.message))}>{t("新建身份")}</button>
      <button type="button" className="btn" onClick={() => api.login()}>{t("登录已有账号")}</button>
    </div>);
}

/* 右栏什么都没点：摆着我的码，给旁边的人扫 */
function Mine({ api }) {
  const box = useRef(null), visible = useOnScreen(box), guest = api.guest();
  const shown = useCode(() => api.codes(""), "mine", visible && !guest);
  if (guest) return <div className="fr-mine" ref={box}><Fork api={api} /></div>;
  return (
    <div className="fr-mine" ref={box}>
      {shown?.svg ? <><div className="fr-code"><Raw html={shown.svg} /></div><div className="fr-bar" aria-hidden="true"><i key={shown.n} /></div></> : null}
      <p className="fr-who">{api.myName()}</p>
      {shown?.code ? <button type="button" className="fr-mycode" onClick={() => api.copy(shown.code)}><Raw html={COPY} />{t("复制我的码")}</button> : null}
    </div>);
}

/* 一枚符契：左半是我的印纹，右半是对方的。两半都在就合上，只有一半就错开 */
const Tally = ({ me, them, g, size = 104 }) => (
  <span className={"fr-tally " + g} style={{ "--s": size + "px" }} aria-hidden="true">
    <span className="l"><Raw html={sigil(me, size)} /></span><span className="r"><Raw html={sigil(them, size)} /></span></span>);

/* ---------- 一个人 ---------- */
function Person({ os, api, id, run, renderSlot, tick }) {
  const p = useMemo(() => api.people().find((x) => x.id === id), [tick, id]);
  const rel = useMemo(() => api.relation(id), [tick, id]);
  /* 放进这一页的（活动、园地）拿到的上下文：这个人、在哪一场认识的 */
  const owner = useMemo(() => ({ sub: id, ev: p?.ev || "" }), [id, p?.ev]);
  const head = <header className="fr-dhead"><a className="home ghost" href="/friends" aria-label={t("返回友人")}><Raw html={CHEVRON} /></a></header>;
  if (!p) return <>{head}<p className="fr-none">{t("未找到此人")}</p></>;
  const prof = api.profile(id), g = state(p), given = api.petOf(id);
  /* 我起的名字：没起过、或者和 TA 自称的一样，就算没起 */
  const pet = given && given !== (prof.name || "") ? given : "";
  const save = (fn) => async (value) => { try { await fn(id, value); return true; } catch (e) { return e.message; } };
  return <>
    {head}
    <div className="fr-card"><Tally me={api.me} them={id} g={g} />
      <Editable as="h2" value={pet} onSave={save(api.pet)} ph={prof.name || t("设置备注名")} max={40} />
      {pet && prof.name ? <p className="fr-self">{t("自称「{name}」", { name: prof.name })}</p> : prof.name ? null : <p className="fr-self">{t("未填写名字")}</p>}
      <p className="fr-state">
        <span className={"chip fr-st " + g}>{g === "mutual" ? <Raw html={TALLY} /> : null}{label(api, p)}</span>
        {rel.cities.map((c) => <span key={c.id} className="chip fr-city">{t("{city} · 居民", { city: c.name })}</span>)}
        {p.since ? <span className="meta">{when(p.since)}</span> : null}
        <Unsent pending={p.pending} />
      </p></div>
    {prof.bio ? <p className="fr-bio">{prof.bio}</p> : null}
    {g === "mutual" ? null : (
      <div className="fr-acts">
        {p.mine ? <button type="button" className="btn primary" onClick={run(() => api.give(id))}>{t("出示回执")}</button>
          : <button type="button" className="btn primary" onClick={run(() => api.know(id))}>{t("确认认识")}</button>}
      </div>)}
    {p.mine && !p.ev ? <div className="fr-field"><span>{t("相识场合")}</span><Editable as="p" value={p.where} onSave={save(api.where)} ph={t("填写相识场合")} max={80} /></div> : null}
    {renderSlot ? renderSlot("friends.person", owner) : null}
    {p.mine ? (
      <details className="fr-more">
        <summary>{t("更多")}<Raw html={DOWN} /></summary>
        <div><button type="button" className="link danger" onClick={run(() => api.forget(id))}>{t("解除友人关系")}</button><p>{t("对方的确认记录仍然保留")}</p></div>
      </details>) : null}
  </>;
}

/* ---------- 面对面：上半是我的码（倒过来给对面看），下半是相机 ---------- */
function Meet({ os, api, tick }) {
  const [them, setThem] = useState("");
  const [got, setGot] = useState(null);
  const [round, setRound] = useState(0);
  const shown = useCode(() => api.codes(them), them + ":" + round);
  const box = useRef(null), busy = useRef(false), seen = useRef(new Set()), hit = useRef(null);
  /* 相机每 300ms 认一次，同一张码会连着来好几回：正在处理的时候不接，处理过的码不再接 */
  hit.current = async (code) => {
    if (busy.current || seen.current.has(code)) return;
    busy.current = true;
    try {
      const r = await api.meet(code);
      seen.current.add(code);
      if (r.opened) return;
      if (r.err) { setGot({ err: r.err }); return; }
      setGot({ them: r.them });
      /* 我这一半签好了：码换成给 TA 的回执，TA 一扫就两半都在 */
      setThem(r.them);
    } finally { busy.current = false; }
  };
  /* 相机照 lens 的规矩：没被允许过就等人点「打开相机」 */
  useEffect(() => lens(box.current, (code) => hit.current(code)), []);
  /* 两半刚刚都在了（我扫的人签回来了，或者扫我的人那一半到了、替我签回了）：这一页画「已成为友人」 */
  useEffect(() => api.onMet((who) => { setGot({ them: who }); return true; }), []);
  const p = useMemo(() => (got?.them ? api.people().find((x) => x.id === got.them) : null), [tick, got]);
  const joined = !!p && p.mine && p.theirs;
  const again = () => { seen.current.clear(); setGot(null); setThem(""); setRound((n) => n + 1); };
  return (
    <div className="frame">
      <div className="fr-meet">
        <section className="fr-half mine">
          {api.guest() ? <Fork api={api} /> : <>
          <div className="fr-code">{shown ? (shown.svg ? <Raw html={shown.svg} /> : <p className="fr-camsay">{t("码过长，无法显示")}</p>) : null}</div>
          {shown?.svg ? <div className="fr-bar" aria-hidden="true"><i key={shown.n} /></div> : null}
          <p className="fr-who">{them ? t("给 {name} 的回执", { name: os.name(them) }) : api.myName() || t("身份码")}</p>
          </>}
        </section>
        <section className="fr-half lens">
          <div ref={box} />
          <div className={"fr-got" + (got?.err ? " bad" : "")} hidden={!got}>
            {got?.err ? got.err : got ? <><Raw html={sigil(got.them, 28)} /><span className="grow">{os.name(got.them)}</span>
              <span className="chip fr-half-chip">{joined ? t("已成为友人") : p && label(api, p)}</span></> : null}
          </div>
          <a className="fr-close" href="/friends" aria-label={t("关闭")}><Raw html={CLOSE} /></a>
          <button type="button" className="fr-paste" onClick={() => api.paste((code) => hit.current(code))}>{t("粘贴码")}</button>
          {shown?.code && !api.guest() ? <button type="button" className="fr-paste fr-copy" onClick={() => api.copy(shown.code)}>{t("复制我的码")}</button> : null}
        </section>
        {joined ? (
          <div className="fr-done" role="dialog" aria-label={t("已成为友人")}>
            <a className="fr-done-x" href="/friends" aria-label={t("关闭")}><Raw html={CLOSE} /></a>
            <div className="fr-done-mid">
              <span className="fr-halo"><Tally me={api.me} them={p.id} g="mutual" size={160} /></span>
              <b>{os.name(p.id)}</b>
              <p><span className="chip">{t("友人")}</span>{p.where ? <span className="chip soft">{p.where}</span> : null}</p>
            </div>
            <div className="fr-done-acts">
              <a className="fr-done-main" href={"/friends/" + p.id}>{t("设置备注名")}</a>
              <button type="button" className="fr-done-again" onClick={again}>{t("继续扫码")}</button>
              <span>{t("仅你们双方持有")}</span>
            </div>
          </div>) : null}
      </div>
    </div>);
}
