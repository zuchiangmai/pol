// 黑客松's view, V0.2's (sibian-os src/apps/hack/view.jsx), kept as it was. pol changes three things: an event's id is
// pol's ref (<host did>~<key>), not a 64-hex fingerprint; a project the city has not kept yet says so (v02/unsent.tsx);
// and the libraries are pol's copies (v02/lib, ./lib, @pol/app-kit/views/hack). The api is market/hack's, with the
// page-side flows of V0.2's index.js added (app.jsx, flows.js).
/* 黑客松的界面（React）。/hack/<一场>：项目、评分、结果、设置；/hack/<一场>/p/<项目>：项目页（文稿、链接、队员、评委打分）；
   /hack/<一场>/submit、/hack/<一场>/p/<项目>/edit：交项目、改项目。HackSlot 是放进活动页的那一节。样子见 hack.css。 */
import { useEffect, useMemo, useState } from "react";
import { CHEVRON } from "../../v02/lib/frame.js";
import { useTick, Raw } from "../../v02/lib/live.jsx";
import { sigil } from "../../v02/lib/ui.js";
import { inputValue, zoned } from "./lib/time.js";
import { CRITERIA_MAX, LINKS_MAX, FILES_MAX, TITLE_MAX, LINE_MAX, ABOUT_MAX, NAME_MAX, TEAM_MAX } from "@pol/app-kit/views/hack";
import { domain, fmt } from "../../v02/lib/i18n.js";
import { Deck } from "./deck.jsx";
import { Unsent } from "../../v02/unsent.tsx";

const t = domain("hack");
const NEXT = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M6 3l5 5-5 5" fill="none" stroke="currentColor" stroke-width="1.6"/></svg>';
const UP = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 15l6-6 6 6" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const DOWN = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const X = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 7l10 10M17 7L7 17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';
/* An event's id in pol: its ref, <host did>~<key> */
const REF = /^[^~/]+~[^/]+$/;
/* 评分标准：没写名字的那一项是总分；新开的黑客松默认三项，按开启的人的语言写进记录 */
const critName = (c) => c.name || t("总分");
const DEFAULT_CRITERIA = () => [t("创意", { $ctx: "评分标准" }), t("完成度", { $ctx: "评分标准" }), t("影响力", { $ctx: "评分标准" })].map((name) => ({ name, w: 1 }));
const due = (x, e) => fmt.dateTime(x.due, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: e.tz });
const two = (n) => fmt.number(n, { maximumFractionDigits: 2 });
const host = (u) => { try { return new URL(u).hostname.replace(/^www\./, ""); } catch (x) { return u; } };

/* 这一场现在到哪了：提交中（写截止时间）、已截止、已公布 */
function Status({ e, x }) {
  return x.open ? <span className="hk-tag ok">{t("已公布结果")}</span>
    : x.closed() ? <span className="hk-tag">{t("已截止")}</span>
    : <span className="hk-tag live">{t("截止 {time}", { time: due(x, e) })}</span>;
}
const People = ({ os, list }) => <span className="hk-people">{list.map((who) => <span key={who} className="hk-who"><Raw html={sigil(os.who(who), 18)} /><span>{os.name(who)}</span></span>)}</span>;

/* 我在这一场的样子：自己的项目、等我加入的邀请、交项目的键 */
function Mine({ os, api, e, x, run }) {
  const me = api.me, pid = x.memberOf.get(me), p = pid ? x.byId.get(pid) : null;
  const invites = x.projects.filter((q) => q.team.includes(me) && !q.members.has(me));
  return <>
    {p ? <a className="hk-row" href={`/hack/${e.id}/p/${p.id}`}><span className="grow"><b>{p.title || t("未命名")}</b><span className="m">{p.line}</span></span><span className="hk-tag ok">{t("你的项目")}</span><Raw html={NEXT} /></a> : null}
    {!x.closed() ? invites.map((q) => <div key={q.id} className="hk-row">
      <span className="grow"><b>{t("{name} 邀请你加入「{title}」", { name: os.name(q.by), title: q.title || t("未命名") })}</b></span>
      <button type="button" className="btn sm primary" onClick={run(() => api.join(e, q.id))}>{t("加入", { $ctx: "按钮：加入别人的项目队伍" })}</button>
    </div>) : null}
    {api.canSubmit(e, x) ? <a className="btn primary hk-submit" href={`/hack/${e.id}/submit`}>{t("提交项目")}</a> : null}
  </>;
}

/* 结果的前几名（公布了谁都看；没公布，主办、评委看「未公布」的） */
function Podium({ e, x, n = 3 }) {
  const rows = x.results().filter((r) => r.score !== null).slice(0, n);
  if (!rows.length) return null;
  return <ol className="plain hk-podium">{rows.map((r) => <li key={r.id}><span className={"hk-place p" + r.place}>{r.place}</span>
    <a className="grow" href={`/hack/${e.id}/p/${r.id}`}>{r.title || t("未命名")}</a><span className="m">{x.mode === "rank" ? t("{n} 分", { n: r.score }) : two(r.score)}</span></li>)}</ol>;
}
/* 「名次」：公布以后谁都看；公布以前只给评委和能公布的人（他们取得到暂存的评分） */
const sees = (api, e, x) => !!x.open || x.isJudge(api.me) || x.canPublish(api.me);

/* ---------- 放进活动页的一节 ---------- */
export function HackSlot({ os, api, sub }) {
  const e = api.world().get(sub), x = e ? api.state(e) : null;
  const run = (fn) => async () => { try { await fn(); } catch (err) { os.toast(err.message, true); } };
  if (!e || !x?.on) return null;
  const judge = x.isJudge(api.me), done = judge ? x.projects.filter((p) => (x.mode === "rank" ? x.ranks.has(api.me) : x.scores.has(api.me + " " + p.id))).length : 0;
  return (
    <section className="hk-slot">
      <h4 className="ev-sec"><span>{t("黑客松")}</span><span className="ev-n">{t("{n} 个项目", { n: x.projects.length })}</span></h4>
      <p className="hk-line"><Status e={e} x={x} />{x.open ? null : <span className="m">{x.mode === "rank" ? t("评委排名次") : t("评委多维度打分")}</span>}</p>
      <Mine {...{ os, api, e, x, run }} />
      {judge && !x.open ? <a className="hk-row" href={`/hack/${e.id}/judge`}><span className="grow"><b>{t("评分")}</b></span><span className="m">{x.mode === "rank" ? (done ? t("已排名") : t("待排名")) : t("已评 {n}/{total}", { n: done, total: x.projects.length })}</span><Raw html={NEXT} /></a> : null}
      {x.open ? <Podium e={e} x={x} /> : null}
      <p className="hk-links"><a className="link" href={`/hack/${e.id}`}>{t("全部项目")}</a>
        {sees(api, e, x) ? <a className="link" href={`/hack/${e.id}/results`}>{t("名次")}</a> : null}
        {x.runs(api.me, Date.now()) ? <a className="link" href={`/hack/${e.id}/setup`}>{t("设置")}</a> : null}</p>
    </section>);
}

/* ---------- 整页 ---------- */
export function HackView({ os, api, sub }) {
  const tick = useTick(os, ["ev/*", "hack/*", "hold/*"], { also: [api.onChange] });
  const parts = String(sub || "").split("/").filter(Boolean);
  const id = REF.test(parts[0] || "") ? parts[0] : "";
  useEffect(() => { api.look(id); }, [id]);
  const e = useMemo(() => (id ? api.world().get(id) : null), [tick, id]);
  const x = useMemo(() => (e ? api.state(e) : null), [tick, e]);
  const run = (fn) => async () => { try { await fn(); } catch (err) { os.toast(err.message, true); } };
  const [what, a, b] = parts.slice(1);
  const back = !e ? null : what === "p" && b === "edit" ? `/hack/${e.id}/p/${a}` : what ? `/hack/${e.id}` : `/events/${e.id}`;
  let body;
  if (!id) body = <Index {...{ os, api, tick }} />;
  else if (!e) body = <p className="empty">{api.online() ? t("正在查找活动…") : t("未找到活动")}</p>;
  else if (!x.on && what !== "setup") body = <p className="empty">{t("本场活动未开启黑客松")}</p>;
  else if (what === "p" && b === "edit") body = <Form {...{ os, api, e, x, pid: a, run }} key={"edit" + a} />;
  else if (what === "p") body = <Project {...{ os, api, e, x, pid: a, run }} />;
  else if (what === "submit") body = <Form {...{ os, api, e, x, run }} key="new" />;
  else if (what === "judge") body = <Judge {...{ os, api, e, x, run }} />;
  else if (what === "results") body = <Results {...{ os, api, e, x, run }} />;
  else if (what === "setup") body = <Setup {...{ os, api, e, x, run }} key={x.id || "none"} />;
  else body = <Home {...{ os, api, e, x, run }} />;
  return (
    <div className="frame hk-frame">
      <header className="hk-top">
        {back ? <a className="home" href={back} aria-label={t("返回")}><Raw html={CHEVRON} /></a> : <button type="button" className="home" data-home="" aria-label={t("返回桌面")}><Raw html={CHEVRON} /></button>}
        <div className="hk-head grow"><span className="hk-kicker">{os.title()}</span><h1>{e ? e.title || t("未命名") : os.title()}</h1></div>
        {!api.online() ? <span className="hk-tag">{t("离线")}</span> : null}
      </header>
      <main className="hk-main">{body}</main>
    </div>);
}

/* /hack：开了黑客松、跟我有关或看得到的那几场 */
function Index({ os, api, tick }) {
  const list = useMemo(() => [...api.world().values()].filter((e) => api.state(e).on).sort((p, q) => q.start - p.start), [tick]);
  if (!list.length) return <p className="empty">{t("暂无黑客松")}</p>;
  return <ul className="plain hk-list">{list.map((e) => <li key={e.id}><a className="hk-row" href={`/hack/${e.id}`}><span className="grow"><b>{e.title || t("未命名")}</b><span className="m">{fmt.date(e.start)}</span></span><Raw html={NEXT} /></a></li>)}</ul>;
}

/* 一场的首页：状态、我的、几个入口、项目一格一格 */
function Home({ os, api, e, x, run }) {
  const runs = x.runs(api.me, Date.now()), judge = x.isJudge(api.me);
  return (
    <div className="hk-home">
      {/* pol: with no project yet, 暂无项目 below says it; the count is not said twice */}
      <p className="hk-line"><Status e={e} x={x} />{x.projects.length ? <span className="m">{t("{n} 个项目", { n: x.projects.length })}</span> : null}</p>
      <Mine {...{ os, api, e, x, run }} />
      {judge || runs || x.open ? <nav className="hk-nav">
        {judge && !x.open ? <a className="btn" href={`/hack/${e.id}/judge`}>{t("评分")}</a> : null}
        {sees(api, e, x) ? <a className="btn" href={`/hack/${e.id}/results`}>{t("名次")}</a> : null}
        {runs ? <a className="btn ghost" href={`/hack/${e.id}/setup`}>{t("设置")}</a> : null}
      </nav> : null}
      {x.projects.length ? <ul className="plain hk-grid">{x.projects.map((p) => <li key={p.id}><a className="hk-card" href={`/hack/${e.id}/p/${p.id}`}>
        <b>{p.title || t("未命名")}</b>{p.line ? <span className="hk-card-l">{p.line}</span> : null}
        <span className="hk-card-m"><People os={os} list={[...p.members]} /><Unsent pending={p.pending} />{p.files.length ? <span className="hk-tag">{t("{n} 个文件", { n: p.files.length })}</span> : null}</span>
      </a></li>)}</ul> : <p className="empty">{t("暂无项目")}</p>}
    </div>);
}

/* ---------- 项目页 ---------- */
function Project({ os, api, e, x, pid, run }) {
  const p = x.byId.get(pid);
  if (!p) return <p className="empty">{api.online() ? t("正在查找项目…") : t("未找到项目")}</p>;
  const me = api.me, member = p.members.has(me), invited = p.team.includes(me) && !member, open = !x.closed();
  const waiting = p.team.filter((who) => !p.members.has(who));
  const leave = async () => { if (await api.confirm(t("退出「{title}」？", { title: p.title || t("未命名") }), "", t("退出", { $ctx: "按钮：退出项目队伍" }))) await api.leave(e, p.id); };
  return (
    <article className="hk-project">
      <h2 className="hk-title">{p.title || t("未命名")}</h2>
      {p.line ? <p className="hk-lede">{p.line}</p> : null}
      <div className="hk-team"><People os={os} list={[...p.members]} /><Unsent pending={p.pending} />
        {waiting.length && member ? <span className="m">{t("待加入 {n} 人", { n: waiting.length })}</span> : null}</div>
      {invited && open ? <div className="hk-row"><span className="grow"><b>{t("{name} 邀请你加入", { name: os.name(p.by) })}</b></span><button type="button" className="btn sm primary" onClick={run(() => api.join(e, p.id))}>{t("加入", { $ctx: "按钮：加入别人的项目队伍" })}</button></div> : null}
      {member && open ? <p className="hk-acts"><a className="btn sm" href={`/hack/${e.id}/p/${p.id}/edit`}>{t("编辑")}</a>{p.by !== me ? <button type="button" className="link" onClick={run(leave)}>{t("退出队伍")}</button> : null}</p> : null}
      {p.files.map((f) => <Deck key={f.file} os={os} api={api} f={f} />)}
      {p.links.length ? <ul className="plain hk-links-l">{p.links.map((l) => <li key={l.url}><a className="hk-link" href={l.url} target="_blank" rel="noopener noreferrer">
        <b>{l.name || l.title || host(l.url)}</b>{l.desc ? <span className="hk-link-d">{l.desc}</span> : null}<span className="m">{l.site || host(l.url)}</span></a></li>)}</ul> : null}
      {p.about ? <div className="hk-about">{p.about}</div> : null}
      {x.isJudge(me) && !member && !x.open && x.mode === "score" ? <Score {...{ os, api, e, x, p, run }} /> : null}
    </article>);
}

/* 评委给一个项目打分：每项 1–5，点「保存评分」才签（改了再存一次，最新的一条算数） */
function Score({ os, api, e, x, p, run }) {
  const had = x.scores.get(api.me + " " + p.id);
  const [s, setS] = useState(() => had?.s.slice() || x.criteria.map(() => 0));
  const ready = s.length === x.criteria.length && s.every((v) => v >= 1 && v <= 5);
  const same = had && had.s.join() === s.join();
  return (
    <section className="hk-score">
      <h4 className="ev-sec"><span>{t("评分")}</span>{had ? <span className="hk-tag ok">{t("已评分")}</span> : null}</h4>
      {x.criteria.map((c, i) => <div key={i} className="hk-crit"><span className="grow">{critName(c)}{c.w > 1 ? <span className="m"> ×{c.w}</span> : null}</span>
        <span className="hk-dots" role="radiogroup" aria-label={critName(c)}>{[1, 2, 3, 4, 5].map((v) => <button key={v} type="button" role="radio" aria-checked={s[i] === v} className={s[i] === v ? "on" : ""}
          aria-label={t("{name} {n} 分", { name: critName(c), n: v })} onClick={() => setS((o) => o.map((y, j) => (j === i ? v : y)))}>{v}</button>)}</span></div>)}
      <p className="hk-acts"><button type="button" className="btn primary" disabled={!ready || same} onClick={run(() => api.score(e, p.id, s))}>{t("保存评分")}</button></p>
      <p className="hk-dest">{t("评分在公布前仅评委和主办可见")}</p>
    </section>);
}

/* ---------- 交项目、改项目 ---------- */
function Form({ os, api, e, x, pid, run }) {
  const p = pid ? x.byId.get(pid) : null;
  const [f, setF] = useState(() => ({ title: p?.title || "", line: p?.line || "", about: p?.about || "", team: p?.team.slice() || [], links: p?.links.map((l) => ({ ...l })) || [], files: p?.files.slice() || [] }));
  const [url, setUrl] = useState(""), [busy, setBusy] = useState(false);
  const set = (k, v) => setF((o) => ({ ...o, [k]: v }));
  if (pid && (!p || !p.members.has(api.me))) return <p className="empty">{t("未找到项目")}</p>;
  if (x.closed()) return <p className="empty">{t("已截止")}</p>;
  if (!pid && !api.canSubmit(e, x)) return <p className="empty">{x.memberOf.has(api.me) ? t("你已在一个项目中") : t("请先报名本场活动")}</p>;
  const addLink = async () => {
    let u = url.trim();
    if (!u) return;
    if (!/^https?:\/\//i.test(u)) u = "https://" + u;
    try { new URL(u); } catch (err) { os.toast(t("链接格式不正确"), true); return; }
    setUrl("");
    set("links", [...f.links, { url: u, name: "" }]);
    const card = await api.cardOf(u);
    if (card) setF((o) => ({ ...o, links: o.links.map((l) => (l.url === u ? { ...l, ...card } : l)) }));
  };
  const addFiles = async (list) => {
    for (const file of list) {
      try { const got = await api.addFile(file); setF((o) => (o.files.some((y) => y.file === got.file) || o.files.length >= FILES_MAX ? o : { ...o, files: [...o.files, got] })); }
      catch (err) { os.toast(err.message, true); }
    }
  };
  const save = async () => {
    if (!f.title.trim()) { os.toast(t("请先填写名称"), true); return; }
    setBusy(true);
    try {
      if (p) { await api.edit(e, p.id, f); os.go(`hack/${e.id}/p/${p.id}`); }
      else { const id = await api.submit(e, f); os.go(`hack/${e.id}/p/${id}`); }
    } catch (err) { os.toast(err.message, true); } finally { setBusy(false); }
  };
  const drop = async () => { if (await api.confirm(t("撤回「{title}」？", { title: p.title || t("未命名") }), t("撤回后不再参与评选"), t("撤回", { $ctx: "按钮：撤回提交的项目" }))) { await api.withdraw(e, p.id); os.go(`hack/${e.id}`); } };
  return (
    <form className="hk-form" onSubmit={(ev) => { ev.preventDefault(); save(); }}>
      <h2 className="hk-title">{p ? t("编辑项目") : t("提交项目")}</h2>
      <label className="hk-f"><span>{t("名称")}</span><input className="field" value={f.title} maxLength={TITLE_MAX} onChange={(ev) => set("title", ev.target.value)} required /></label>
      <label className="hk-f"><span>{t("一句话介绍")}</span><input className="field" value={f.line} maxLength={LINE_MAX} onChange={(ev) => set("line", ev.target.value)} /></label>
      <label className="hk-f"><span>{t("介绍")}</span><textarea className="field" rows={5} value={f.about} maxLength={ABOUT_MAX} onChange={(ev) => set("about", ev.target.value)} /></label>

      <div className="hk-f"><span>{t("队员")}</span>
        <div className="hk-chips"><span className="hk-chip"><Raw html={sigil(os.who(p?.by || api.me), 18)} />{os.name(p?.by || api.me)}</span>
          {f.team.map((who) => <span key={who} className="hk-chip"><Raw html={sigil(os.who(who), 18)} />{os.name(who)}{p && !p.members.has(who) ? <span className="m">{t("待加入")}</span> : null}
            <button type="button" className="hk-ib" aria-label={t("移除 {name}", { name: os.name(who) })} onClick={() => set("team", f.team.filter((y) => y !== who))}><Raw html={X} /></button></span>)}
          {f.team.length < x.team - 1 ? <button type="button" className="link" onClick={() => api.pickTeam(e, f.team, x.team - 1, (list) => set("team", list))}>{t("邀请队员")}</button> : null}</div></div>

      {api.canUpload(e) ? <div className="hk-f"><span>{t("文件")}</span>
        <ul className="plain hk-files">{f.files.map((y) => <li key={y.file}><span className="grow"><b>{y.name}</b><span className="m">{api.kind(y.type).toUpperCase()}</span></span>
          <button type="button" className="hk-ib" aria-label={t("移除 {name}", { name: y.name })} onClick={() => set("files", f.files.filter((z) => z.file !== y.file))}><Raw html={X} /></button></li>)}</ul>
        {f.files.length < FILES_MAX ? <label className="btn sm hk-up">{t("上传文件")}<input type="file" accept=".pdf,.pptx,application/pdf,application/vnd.openxmlformats-officedocument.presentationml.presentation" multiple hidden onChange={(ev) => { addFiles([...ev.target.files]); ev.target.value = ""; }} /></label> : null}
        <span className="m">{t("PDF 或 PPTX，单个不超过 50 MB")}</span></div> : null}

      <div className="hk-f"><span>{t("链接")}</span>
        <ul className="plain hk-files">{f.links.map((l, i) => <li key={l.url}><span className="grow"><b>{l.title || host(l.url)}</b><span className="m">{l.url}</span></span>
          <button type="button" className="hk-ib" aria-label={t("移除 {name}", { name: host(l.url) })} onClick={() => set("links", f.links.filter((_, j) => j !== i))}><Raw html={X} /></button></li>)}</ul>
        {f.links.length < LINKS_MAX ? <span className="row"><input className="field grow" type="url" inputMode="url" value={url} placeholder={t("网址")} aria-label={t("网址")} onChange={(ev) => setUrl(ev.target.value)}
          onKeyDown={(ev) => { if (ev.key === "Enter") { ev.preventDefault(); addLink(); } }} /><button type="button" className="btn sm" onClick={addLink}>{t("添加链接")}</button></span> : null}</div>

      <p className="hk-acts"><button type="submit" className="btn primary" disabled={busy}>{p ? t("保存") : t("提交", { $ctx: "按钮：提交项目" })}</button>
        {p && p.by === api.me ? <button type="button" className="link danger" onClick={run(drop)}>{t("撤回项目")}</button> : null}</p>
      <p className="hk-dest">{t("项目将发布至本场活动")}</p>
    </form>);
}

/* ---------- 评分（评委） ---------- */
function Judge({ os, api, e, x, run }) {
  const me = api.me;
  if (!x.isJudge(me)) return <p className="empty">{t("仅评委可评分")}</p>;
  if (x.open) return <p className="empty">{t("已公布结果")}</p>;
  const list = x.projects.filter((p) => !p.members.has(me));
  if (x.mode === "rank") return <Rank {...{ os, api, e, x, list, run }} />;
  const done = list.filter((p) => x.scores.has(me + " " + p.id)).length;
  return (
    <div className="hk-judge">
      <h2 className="hk-title">{t("评分")}</h2>
      <p className="hk-line"><span className="m">{t("已评 {n}/{total}", { n: done, total: list.length })}</span></p>
      {list.length ? <ul className="plain hk-list">{list.map((p) => { const s = x.scores.get(me + " " + p.id); return <li key={p.id}><a className="hk-row" href={`/hack/${e.id}/p/${p.id}`}>
        <span className="grow"><b>{p.title || t("未命名")}</b><span className="m">{p.line}</span></span>
        {s ? <span className="hk-tag ok">{s.s.join(" · ")}</span> : <span className="hk-tag">{t("未评分")}</span>}<Raw html={NEXT} /></a></li>; })}</ul> : <p className="empty">{t("暂无项目")}</p>}
      <p className="hk-dest">{t("评分在公布前仅评委和主办可见")}</p>
    </div>);
}

/* 排名次：上移、下移，保存才签；没排过的从交的先后开始 */
function Rank({ os, api, e, x, list, run }) {
  const had = x.ranks.get(api.me);
  const start = () => { const ids = list.map((p) => p.id), mine = (had?.order || []).filter((id) => ids.includes(id)); return [...mine, ...ids.filter((id) => !mine.includes(id))]; };
  const [order, setOrder] = useState(start);
  useEffect(() => { setOrder((o) => { const ids = list.map((p) => p.id); const kept = o.filter((id) => ids.includes(id)); return [...kept, ...ids.filter((id) => !kept.includes(id))]; }); }, [list.map((p) => p.id).join()]);
  const move = (i, k) => setOrder((o) => { const n = o.slice(), j = i + k; if (j < 0 || j >= n.length) return o; [n[i], n[j]] = [n[j], n[i]]; return n; });
  const same = had && had.order.join() === order.join();
  return (
    <div className="hk-judge">
      <h2 className="hk-title">{t("排名次")}</h2>
      {order.length ? <ol className="plain hk-rank">{order.map((id, i) => { const p = x.byId.get(id); return p ? <li key={id}><span className="hk-place">{i + 1}</span>
        <a className="grow" href={`/hack/${e.id}/p/${id}`}><b>{p.title || t("未命名")}</b></a>
        <button type="button" className="hk-ib" disabled={i === 0} aria-label={t("上移")} onClick={() => move(i, -1)}><Raw html={UP} /></button>
        <button type="button" className="hk-ib" disabled={i === order.length - 1} aria-label={t("下移")} onClick={() => move(i, 1)}><Raw html={DOWN} /></button></li> : null; })}</ol>
        : <p className="empty">{t("暂无项目")}</p>}
      <p className="hk-acts"><button type="button" className="btn primary" disabled={!order.length || same} onClick={run(() => api.rank(e, order))}>{t("保存排名")}</button>{had ? <span className="hk-tag ok">{t("已排名")}</span> : null}</p>
      <p className="hk-dest">{t("评分在公布前仅评委和主办可见")}</p>
    </div>);
}

/* ---------- 名次 ---------- */
function Results({ os, api, e, x, run }) {
  const [openId, setOpen] = useState("");
  if (!sees(api, e, x)) return <p className="empty">{t("暂未公布")}</p>;
  const rows = x.results(), can = x.canPublish(api.me);
  const publish = async () => { if (await api.confirm(t("公布结果？"), t("公布后所有人可见评分明细，无法撤回"), t("公布"))) await api.publish(e); };
  return (
    <div className="hk-results">
      <h2 className="hk-title">{t("名次")}</h2>
      <p className="hk-line">{x.open ? <span className="hk-tag ok">{t("已公布 {time}", { time: fmt.dateTime(x.open.at, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: e.tz }) })}</span> : <span className="hk-tag warn">{t("未公布")}</span>}
        <span className="m">{x.mode === "rank" ? t("评委排名次") : t("评委多维度打分")}</span></p>
      {rows.length ? <ol className="plain hk-table">{rows.map((r) => <li key={r.id} className={openId === r.id ? "on" : ""}>
        <button type="button" className="hk-res" aria-expanded={openId === r.id} onClick={() => setOpen(openId === r.id ? "" : r.id)}>
          <span className={"hk-place p" + (r.score === null ? "" : r.place)}>{r.score === null ? "–" : r.place}</span>
          <span className="grow"><b>{r.title || t("未命名")}</b></span>
          <span className="hk-num">{r.score === null ? "–" : x.mode === "rank" ? t("{n} 分", { n: r.score }) : two(r.score)}</span>
          <span className="m">{t("{n} 位评委", { n: r.judges })}</span></button>
        {openId === r.id ? <div className="hk-detail">
          {r.by.length ? <table><thead><tr><th>{t("评委")}</th>{x.mode === "rank" ? <th>{t("名次")}</th> : x.criteria.map((c, i) => <th key={i}>{critName(c)}</th>)}{x.mode === "rank" ? null : <th>{t("加权")}</th>}</tr></thead>
            <tbody>{r.by.map((j) => <tr key={j.judge}><td><span className="hk-who"><Raw html={sigil(os.who(j.judge), 16)} />{os.name(j.judge)}</span></td>
              {x.mode === "rank" ? <td>{j.rank}</td> : j.avg.map((v, i) => <td key={i}>{v}</td>)}{x.mode === "rank" ? null : <td>{two(j.total)}</td>}</tr>)}</tbody></table> : <p className="m">{t("暂无评分")}</p>}
          <a className="link" href={`/hack/${e.id}/p/${r.id}`}>{t("查看项目")}</a></div> : null}
      </li>)}</ol> : <p className="empty">{t("暂无项目")}</p>}
      {can && !x.open ? <p className="hk-acts"><button type="button" className="btn primary" disabled={!rows.some((r) => r.score !== null)} onClick={run(publish)}>{t("公布结果")}</button></p> : null}
    </div>);
}

/* ---------- 设置（主办、本城协调者） ---------- */
function Setup({ os, api, e, x, run }) {
  const runs = x.runs(api.me, Date.now());
  const [s, setS] = useState(() => ({ on: x.on || !x.id, mode: x.mode, judges: x.judges.slice(), team: x.team,
    criteria: x.id ? x.criteria.map((c) => ({ name: c.name || t("总分"), w: c.w })) : DEFAULT_CRITERIA(), due: inputValue(x.due, e.tz) }));
  if (!runs) return <p className="empty">{t("仅主办和本城协调者可设置")}</p>;
  const set = (k, v) => setS((o) => ({ ...o, [k]: v }));
  const crit = (i, k, v) => set("criteria", s.criteria.map((c, j) => (j === i ? { ...c, [k]: v } : c)));
  const save = async () => {
    /* 截止往前挪不倒着抹掉已经交了的：选了过去的时间，就是现在截止（原来已经截止了的，不早于原来的截止） */
    const pick = zoned(s.due, e.tz), want = Number.isFinite(pick) ? pick : x.due, now = Date.now();
    const at = want < now ? Math.max(want, Math.min(x.due, now)) : want;
    const criteria = s.criteria.map((c) => ({ name: c.name.trim().slice(0, NAME_MAX), w: c.w })).filter((c) => c.name);
    if (s.mode === "score" && !criteria.length) { os.toast(t("请先填写评分标准"), true); return; }
    await api.setup(e, { on: s.on, mode: s.mode, criteria, judges: s.judges, due: at, team: s.team });
    os.go(`hack/${e.id}`);
  };
  return (
    <form className="hk-form" onSubmit={(ev) => { ev.preventDefault(); run(save)(); }}>
      <h2 className="hk-title">{t("设置")}</h2>
      <label className="hk-switch"><span className="grow"><b>{t("黑客松")}</b></span><input type="checkbox" checked={s.on} onChange={(ev) => set("on", ev.target.checked)} /><span className="m">{s.on ? t("已开启") : t("未开启")}</span></label>
      <div className="hk-f"><span>{t("打分方式")}</span>
        <span className="hk-seg" role="group" aria-label={t("打分方式")}>{[["score", t("多维度打分")], ["rank", t("排名次")]].map(([k, label]) => <button key={k} type="button" className={s.mode === k ? "on" : ""} aria-pressed={s.mode === k} onClick={() => set("mode", k)}>{label}</button>)}</span></div>
      {s.mode === "score" ? <div className="hk-f"><span>{t("评分标准")}</span>
        <ul className="plain hk-files">{s.criteria.map((c, i) => <li key={i}><input className="field grow" value={c.name} maxLength={NAME_MAX} aria-label={t("名称")} onChange={(ev) => crit(i, "name", ev.target.value)} />
          <label className="hk-w"><span>{t("权重")}</span><select value={c.w} onChange={(ev) => crit(i, "w", Number(ev.target.value))}>{[1, 2, 3, 4, 5].map((v) => <option key={v} value={v}>{v}</option>)}</select></label>
          <button type="button" className="hk-ib" aria-label={t("移除此标准")} disabled={s.criteria.length < 2} onClick={() => set("criteria", s.criteria.filter((_, j) => j !== i))}><Raw html={X} /></button></li>)}</ul>
        {s.criteria.length < CRITERIA_MAX ? <button type="button" className="link" onClick={() => set("criteria", [...s.criteria, { name: "", w: 1 }])}>{t("添加标准")}</button> : null}</div> : null}
      <div className="hk-f"><span>{t("评委")}</span>
        <div className="hk-chips">{s.judges.map((who) => <span key={who} className="hk-chip"><Raw html={sigil(os.who(who), 18)} />{os.name(who)}
          <button type="button" className="hk-ib" aria-label={t("移除 {name}", { name: os.name(who) })} onClick={() => set("judges", s.judges.filter((y) => y !== who))}><Raw html={X} /></button></span>)}
          <button type="button" className="link" onClick={() => api.pickJudges(e, s.judges, (list) => set("judges", list))}>{t("添加评委")}</button></div></div>
      <label className="hk-f"><span>{t("提交截止")}</span><input className="field" type="datetime-local" value={s.due} onChange={(ev) => set("due", ev.target.value)} /></label>
      <label className="hk-f"><span>{t("队伍人数上限")}</span><select className="field" value={s.team} onChange={(ev) => set("team", Number(ev.target.value))}>{Array.from({ length: TEAM_MAX }, (_, i) => i + 1).map((v) => <option key={v} value={v}>{v}</option>)}</select></label>
      <p className="hk-acts"><button type="submit" className="btn primary">{t("保存")}</button>
        {x.on && !x.open && x.canPublish(api.me) ? <a className="link" href={`/hack/${e.id}/results`}>{t("公布结果")}</a> : null}</p>
      {x.scores.size && s.mode === "score" && s.criteria.filter((c) => c.name.trim()).length !== x.criteria.length ? <p className="hk-dest warn">{t("修改评分标准的项数后，已有的评分作废")}</p> : null}
    </form>);
}
