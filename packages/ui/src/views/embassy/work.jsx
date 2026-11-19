/* 办事：一位协调者签了就算的那些事（设计见 EMBASSY.md「办事」）。
   今天（一个队列：议事里等我表态的放最上面，再是要处理的事）、入城（一条管线：待审 → 待领取 → 落脚，审的时候一次一人）、
   居民（名单、点开一位看谱系）、授权（邀请人、策展人）、城的资料、城志。 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { keyLine } from "../../v02/lib/city-off.js";
import { sigil, cityMark } from "../../v02/lib/ui.js";
import { seatState, applicationOf, programState, enrollsOf, enrollOf, cohortOf, motionsOf, stewardsOf } from "./lib/polis.js";
import { CHEVRON } from "../../v02/lib/frame.js";
import { Editable, Raw } from "../../v02/lib/live.jsx";
import { fmt } from "../../v02/lib/i18n.js";
import { Unsent } from "../../v02/unsent.tsx";
import { residents, linkLive, toCsv, lineage, branchSize, ancestors, pipeline, grants, DAY } from "./model.js";
import { t, when, acct, byId, daysSince, daysLeft, SEAT, Ico, Face, Head, Card, Scan, Invite, viaLine, roles, RoleTags, viaTag, Known, Allied, motionTitle, logText, KINDS, APPS } from "./parts.jsx";

/* 放进插槽时给的 props 要一直是同一个对象（按城缓存），不然每次重画，放进来的那几块都跟着重画 */
const OWNERS = new Map();
const owners = (id) => { if (!OWNERS.has(id)) OWNERS.set(id, { sub: id }); return OWNERS.get(id); };

/* ---------- 今天：一个队列 ---------- */
/* 驻留：一期还在等录取的有几份；一座城的几期加起来 */
export const waitingOf = (p) => enrollsOf(p).filter((x) => x.state === "wait").length;
export const programWaiting = (c) => [...c.programs.values()].reduce((n, p) => n + waitingOf(p), 0);
const spanOf = (p) => (p.from && p.to ? fmt.dateRange(p.from, p.to) : p.from ? fmt.date(p.from) : "");
const programFacts = (p) => [spanOf(p), p.until ? t("{date} 截止", { date: when(p.until) }) : "", t("已录取 {n}", { n: cohortOf(p).length }) + (p.seats ? " / " + p.seats : "")].filter(Boolean).join(" · ");
/* 议事里等我表态的（我是协调者、还没投过的）：今天最上面那一块、左栏「议事」上的数都用它 */
export const myMotions = (c, me) => motionsOf(c).filter((m) => !m.votes.has(me));
/* 还没表态的协调者：「你」写在最前面 */
export function undecided(os, c, m, me) {
  const xs = stewardsOf(c).filter((w) => !m.votes.has(w));
  return [...xs.filter((w) => w === me).map(() => t("你", { $ctx: "议案上还没表态的人：就是看页面的这位协调者" })), ...xs.filter((w) => w !== me).map((w) => os.name(w))];
}

export function Today({ os, api, c, base, evs, renderSlot }) {
  const now = Date.now();
  const people = useMemo(() => residents(c), [c]);
  const flow = useMemo(() => pipeline(c, now), [c]);
  const log = useMemo(() => api.log(c).filter((e) => e.type !== "polis/join" && e.type !== "polis/enroll").slice(0, 5), [c]);
  const week = people.filter((p) => now - p.at < 7 * DAY).length;
  const oldest = c.pending.reduce((m, j) => Math.min(m, j.at), Infinity);
  const seats = c.invites.filter((i) => i.name), open = seats.filter((i) => seatState(i, now) === "open");
  const live = c.invites.filter((i) => !i.name && linkLive(i, now));
  const soon = live.filter((i) => i.until - now < DAY), stale = open.filter((i) => now - i.at > 30 * DAY);
  const motions = myMotions(c, api.me);
  const letters = api.alliesOf(c).filter((a) => a.state === "received");
  /* 城的钥匙没配：一把一行，点「配置」到议事里城的根基那一格（只有协调者配得了）。还没问到的不列 */
  const keys = api.keyStatus(c) || {};
  const known = c.pending.filter((j) => api.knownBy(c, j.by).length).length;
  const todo = [
    c.pending.length ? { key: "p", icon: "gate", text: t("{n} 份入城申请", { n: c.pending.length }), meta: [t("最早 {date}", { date: when(oldest) }), known ? t("{n} 份有居民认识", { n: known }) : ""].filter(Boolean).join(" · "), act: t("逐个审"), href: base + "/review", primary: true } : null,
    ...[...c.programs.values()].filter((p) => waitingOf(p)).map((p) => ({ key: "r-" + p.id, icon: "visa", text: t("「{program}」{n} 份驻留申请", { program: p.title, n: waitingOf(p) }),
      meta: programFacts(p), act: t("处理"), href: base + "/programs/" + p.id, primary: true })),
    soon.length ? { key: "s", icon: "link", text: t("{n} 个邀请链接将在一天内过期", { n: soon.length }), meta: t("已用 {used} / {n}", { used: soon.reduce((s, i) => s + i.used.length, 0), n: soon.reduce((s, i) => s + i.n, 0) }), act: t("查看"), href: base + "/gate" } : null,
    ...stale.slice(0, 3).map((i) => ({ key: i.id, icon: "visa", text: t("「{name}」的签证已 30 天未领取", { name: i.name }), meta: t("{who} 签发 · {date}", { who: os.name(i.by), date: when(i.at) }), act: t("重发链接"), onClick: () => api.showInvite(c, i) })),
    ...Object.entries(api.keyKinds()).filter(([k, v]) => keys[k] === false && !v[2]).map(([k, [name, use]]) => ({ key: "key-" + k, icon: "key", text: t("{name} 密钥未配置", { name }),
      meta: t("{use}未启用", { use, $note: "use 是这把钥匙管的几样功能，比如「转写」" }), act: t("配置"), href: base + "/foundations/keys" })),
    /* 配了、服务器测出用不了（余额已用完、密钥无效）或余额较低的：一把一行（经窗口 os.city.key 问，状态见 server/keystate.py） */
    ...Object.entries(api.keyKinds()).filter(([k]) => keys[k] === true).map(([k, [, use]]) => [k, use, api.keyDetail(c)?.[k]])
      .filter(([, , s]) => s?.on && (s.state === "empty" || s.state === "invalid" || s.state === "low"))
      .map(([k, use, s]) => ({ key: "keyst-" + k, icon: "key", text: keyLine(c.name, k, s.state), meta: use, act: t("查看"), href: base + "/foundations/keys", primary: s.state !== "low" })),
  ].filter(Boolean);
  const Stat = ({ label, value, foot, attn }) => <div className="em-card em-stat"><span>{label}</span><b className={attn ? "attn" : ""}>{value}</b><i>{foot}</i></div>;
  return (
    <>
      <Head title={t("概览", { $ctx: "大使馆的一区：要处理的事，一件一行" })} sub={fmt.date(now)}><Scan api={api} /><Invite api={api} c={c} /></Head>
      <div className="em-stats">
        <Stat label={t("居民")} value={fmt.number(c.members.size)} foot={t("本周新增 {n} 位", { n: week })} />
        <Stat label={t("待准入")} value={c.pending.length} attn={c.pending.length > 0} foot={c.pending.length ? t("最早 {date}", { date: when(oldest) }) : ""} />
        <Stat label={t("待领签证")} value={open.length} foot={t("累计签发 {n} 张", { n: seats.length })} />
      </div>
      <div className="em-today">
        <div className="em-stack">
          {motions.length || letters.length ? <>
            <span className="em-kick"><Ico name="shield" size={15} />{t("议事", { $ctx: "大使馆的两半之一：要几位协调者点头的事" })}</span>
            <section className="em-dark em-card em-flush"><ul className="em-rows em-pad">
              {motions.map((m) => (
                <li key={m.id}><Face id={m.who} size={34} />
                  <span className="grow"><b>{motionTitle(os, m)}</b><span className="m">{t("{have}/{need} 票 · 剩 {days} 天", { have: m.votes.size, need: m.need, days: daysLeft(m.until, now) })} · {t("未表态：{who}", { who: fmt.list(undecided(os, c, m, api.me)) })}</span></span>
                  <span className="em-tag seal">{t("待你表态")}</span>
                  <a className="em-b sm light" href={base + "/council"}>{t("表态", { $ctx: "按钮：去议案那一页同意或反对" })}</a></li>))}
              {letters.map((a) => (
                <li key={a.id}><Raw html={a.city ? cityMark(a.city, 34) : sigil(a.id, 34)} /><span className="grow"><b>{t("「{city}」来信建交", { city: a.name || acct(a.id) })}</b><span className="m">{t("待确认", { $ctx: "建交的状态：对方认了我城，等我城回应" })}</span></span>
                  <a className="em-b sm light" href={base + "/foundations"}>{t("查看")}</a></li>))}
            </ul></section></> : null}
          <span className="em-kick">{t("待处理", { $ctx: "大使馆概览：等协调者处理的事" })}</span>
          {/* 别的应用放进来的事（策展：几场等审；Social Layer：连接断了）画在自己的几行后面；它们的根元素带 slot-row，有了就不写「暂无待办」 */}
          <Card className="em-todo">{todo.length ? <ul className="em-rows">{todo.map((x) => (
            <li key={x.key}><span className="em-ico"><Ico name={x.icon} size={19} /></span><span className="grow"><b>{x.text}</b><span className="m">{x.meta}</span></span>
              {x.href ? <a className={"em-b sm" + (x.primary ? " primary" : "")} href={x.href}>{x.act}</a> : <button type="button" className="em-b sm" onClick={x.onClick}>{x.act}</button>}</li>))}</ul>
            : <p className="em-quiet">{t("暂无待办")}</p>}
            {renderSlot ? <div className={"em-slot" + (todo.length ? "" : " first")}>{renderSlot("embassy.today", owners(c.id))}</div> : null}</Card>
        </div>
        <div className="em-stack">
          <span className="em-kick">{t("落脚 · 入城 {n} 天内", { n: 30 })}</span>
          <Card right={flow.settle.length > 5 ? <a className="em-more" href={base + "/gate"}>{t("全部 {n} 位", { n: flow.settle.length })}</a> : null}>{flow.settle.length ? <ul className="em-rows">{flow.settle.slice(0, 5).map(({ p }) => (
            <li key={p.id}><Face id={p.id} size={34} /><a className="grow em-plain" href={base + "/people/" + p.id}><b>{os.name(p.id)}</b><span className="m">{[t("{n} 天", { n: daysSince(p.at, now) }), viaLine(os, p)].filter(Boolean).join(" · ")}</span></a></li>))}</ul>
            : <p className="em-quiet">{t("暂无新居民")}</p>}</Card>
          <Card title={t("最近动态")} right={<a className="em-more" href={base + "/log"}>{t("城志", { $ctx: "控制台的一区：这座城里签过名的操作，按时间排" })}</a>}>{log.length ? <ul className="em-rows">{log.map((e) => (
            <li key={e.id}><Face id={e.by} size={28} /><span className="grow"><b>{os.name(e.by)}</b><span className="m">{logText(os, e)} · {fmt.ago(e.at)}</span></span></li>))}</ul> : <p className="em-quiet">{t("暂无记录")}</p>}</Card>
          <nav className="em-also" aria-label={t("更多")}>
            <a href={base + "/profile"}><Ico name="flag" size={18} /><span className="grow">{t("城的资料")}</span><Ico name="right" size={16} /></a>
            <a href={base + "/log"}><Ico name="log" size={18} /><span className="grow">{t("城志", { $ctx: "控制台的一区：这座城里签过名的操作，按时间排" })}</span><Ico name="right" size={16} /></a>
          </nav>
        </div>
      </div>
    </>
  );
}

/* ---------- 入城：一条管线 ---------- */
const SOURCES = () => [["", t("全部")], ["join", t("申请", { $ctx: "入城的来源：自己申请的" })], ["enroll", t("驻留", { $ctx: "标题：这座城的驻留计划、每一期的申请和录取" })], ["seat", t("待领签证")], ["link", t("邀请链接", { $ctx: "标题：发出去的邀请链接列表" })]];
/* pol: how joins are admitted, on the city's card (api.setAdmit): one choice, said in one line under it */
function Admission({ api, c, run }) {
  if (!c.admit) return null;
  const open = c.admit === "open";
  const pick = (mode) => run(() => api.setAdmit(c, mode));
  return (
    <div className="em-admit">
      <div className="em-chips" role="radiogroup" aria-label={t("入城方式", { $ctx: "入城的设置：申请的人直接成为居民，还是等协调者逐个审核" })}>
        <button type="button" role="radio" className={"em-chip" + (open ? "" : " on")} aria-checked={!open} onClick={open ? pick("manual") : undefined}>{t("逐个审核", { $ctx: "入城方式：申请由协调者一份一份审" })}</button>
        <button type="button" role="radio" className={"em-chip" + (open ? " on" : "")} aria-checked={open} onClick={open ? undefined : pick("open")}>{t("直接入城", { $ctx: "入城方式：申请的人马上成为居民" })}</button>
      </div>
      <p className="em-quiet">{open ? t("申请加入的人马上成为居民。") : t("申请由协调者逐个审核。")}</p>
    </div>
  );
}

export function Pipeline({ os, api, c, base, run }) {
  const now = Date.now();
  const [src, setSrc] = useState("");
  const flow = useMemo(() => pipeline(c, now), [c]);
  const count = (k) => [...flow.review, ...flow.claim].filter((x) => x.source === k).length;
  const pick = (xs) => (src ? xs.filter((x) => x.source === src) : xs);
  const review = pick(flow.review), claim = pick(flow.claim);
  const ended = c.invites.filter((i) => (i.name ? seatState(i, now) !== "open" : !linkLive(i, now))).length;
  const inviterOnly = (who) => c.inviters.has(who) && !stewardsOf(c).includes(who);
  return (
    <>
      {/* pol: V0.2's 驻留计划 and 申请链接 are left out until pol has records for them */}
      <Head title={t("入城", { $ctx: "控制台的一区：申请、待领签证、邀请链接" })}>
        <Scan api={api} /><Invite api={api} c={c} />
      </Head>
      <Admission api={api} c={c} run={run} />
      <div className="em-tools"><span className="em-label">{t("来源")}</span><div className="em-chips">{SOURCES().map(([k, label]) => (
        <button key={k || "all"} type="button" className={"em-chip" + (src === k ? " on" : "")} aria-pressed={src === k} onClick={() => setSrc(k)}>{label}{k && count(k) ? <i>{count(k)}</i> : null}</button>))}</div></div>
      <div className="em-lanes">
        <section className="em-lane">
          <h2>{t("待审", { $ctx: "入城管线的一段：申请和驻留申请，等协调者处理" })}<i>{review.length}</i><span className="grow" />{flow.review.some((x) => x.kind === "join") ? <a className="em-b sm primary" href={base + "/review"}>{t("逐个审")}</a> : null}</h2>
          {review.length ? review.map((x) => x.kind === "join" ? (
            <a key={x.id} className="em-k" href={base + "/review/" + x.id}><span className="em-k-top"><Face id={x.who} size={32} /><span className="grow"><b>{os.name(x.who)}</b><span className="m">{t("{date} 申请", { date: when(x.at) })}</span></span></span>
              <span className="em-k-tags"><Known api={api} c={c} who={x.who} /><Allied api={api} c={c} who={x.who} /></span></a>
          ) : (
            <a key={x.id} className="em-k" href={base + "/programs/" + x.p.id + "/" + x.id}><span className="em-k-top"><Face id={x.who} size={32} /><span className="grow"><b>{os.name(x.who)}</b><span className="m">{t("驻留「{program}」· {date}", { program: x.p.title, date: when(x.at) })}</span></span></span></a>
          )) : <p className="em-quiet">{t("暂无新申请")}</p>}
        </section>
        <section className="em-lane">
          <h2>{t("待领取", { $ctx: "入城管线的一段：发出去还没被领走的待领签证、还能用的邀请链接" })}<i>{claim.length}</i></h2>
          {claim.length ? claim.map((x) => x.kind === "seat" ? (
            <div key={x.id} className="em-k"><span className="em-k-top"><span className="em-ico"><Ico name="visa" size={18} /></span><span className="grow"><b>{x.inv.name}</b><span className="m">{(api.forever(x.inv) ? t("长期有效") : t("至 {date}", { date: when(x.inv.until) })) + " · " + t("{who} 签发", { who: os.name(x.inv.by) })}</span></span></span>
              {now - x.inv.at > 30 * DAY ? <span className="em-k-tags"><span className="em-tag warn">{t("{n} 天未领取", { n: daysSince(x.inv.at, now) })}</span></span> : null}
              <span className="em-k-acts"><button type="button" className="em-b sm" onClick={run(() => api.showInvite(c, x.inv))}>{t("链接", { $ctx: "按钮：再看这张邀请的链接" })}</button><button type="button" className={"em-b sm" + (api.hasPage(x.inv) ? "" : " ghost")} onClick={() => api.page(c, x.inv)}>{t("页面", { $ctx: "按钮：给这张待领签证放一个个人页面" })}</button><button type="button" className="em-b sm ghost" onClick={run(() => api.revoke(c, x.inv))}>{t("撤回", { $ctx: "按钮：撤回这张邀请" })}</button></span></div>
          ) : (
            <div key={x.id} className="em-k"><span className="em-k-top"><span className="em-ico"><Ico name="link" size={18} /></span><span className="grow"><b>{t("邀请链接 · {n} 人", { n: x.inv.n })}</b><span className="m">{t("{who} 开设", { who: os.name(x.inv.by) })} · {api.terms(x.inv)} <Unsent pending={x.inv.pending} /></span></span></span>
              <span className="em-bar-n"><i style={{ width: Math.round((100 * x.inv.used.length) / x.inv.n) + "%" }} /></span>
              {inviterOnly(x.inv.by) || x.inv.until - now < DAY ? <span className="em-k-tags">{inviterOnly(x.inv.by) ? <span className="em-tag on">{t("邀请人")}</span> : null}{x.inv.until - now < DAY ? <span className="em-tag warn">{t("一天内过期")}</span> : null}</span> : null}
              <span className="em-k-acts"><button type="button" className="em-b sm" onClick={run(() => api.showInvite(c, x.inv))}>{t("链接", { $ctx: "按钮：再看这张邀请的链接" })}</button><button type="button" className="em-b sm ghost" onClick={run(() => api.revoke(c, x.inv))}>{t("撤回", { $ctx: "按钮：撤回这张邀请" })}</button></span></div>
          )) : <p className="em-quiet">{t("暂无待领取的邀请")}</p>}
          {ended ? <a className="em-fold" href={base + "/invites"}>{t("全部邀请 · 已结束 {n} 个", { n: ended })}<Ico name="right" size={16} /></a> : null}
        </section>
        <section className="em-lane">
          <h2>{t("落脚", { $ctx: "入城管线的一段：入城 30 天以内的新居民" })}<i>{flow.settle.length}</i></h2>
          {flow.settle.length ? flow.settle.slice(0, 12).map(({ p }) => (
            <a key={p.id} className="em-k" href={base + "/people/" + p.id}><span className="em-k-top"><Face id={p.id} size={32} /><span className="grow"><b>{os.name(p.id)}</b><span className="m">{[t("{n} 天", { n: daysSince(p.at, now) }), viaLine(os, p)].filter(Boolean).join(" · ")}</span></span></span></a>
          )) : <p className="em-quiet">{t("暂无新居民")}</p>}
          {flow.settle.length > 12 ? <a className="em-fold" href={base + "/people"}>{t("全部居民")}<Ico name="right" size={16} /></a> : null}
        </section>
      </div>
    </>
  );
}

/* ---------- 逐个审：一次一人，看完准入、拒绝或跳过，自动换下一位 ---------- */
const REASONS = () => [t("资料不足"), t("与本城方向不符"), t("名额已满")];
export function Review({ os, api, c, base, run, item }) {
  const list = useMemo(() => [...c.pending].sort((a, b) => a.at - b.at), [c]);
  const pos = useRef(0);
  let idx = list.findIndex((j) => j.id === item);
  if (idx < 0) idx = Math.min(pos.current, list.length - 1);
  pos.current = Math.max(0, idx);
  const j = list[idx] || null;
  const next = list[idx + 1] || list[0];
  const go = (x) => { if (x && x.id !== j?.id) os.go("embassy/" + c.id + "/review/" + x.id); };
  /* 签着的时候不再签第二条（连按两下 A） */
  const busy = useRef(false);
  const admit = run(async () => { if (busy.current || !j) return; busy.current = true; try { await api.admit(c, j); } finally { busy.current = false; } });
  /* 键盘：A 准入、R 拒绝、J 跳过（输入框里、弹出的纸开着的时候不算） */
  useEffect(() => {
    const on = (e) => {
      if (!j || e.metaKey || e.ctrlKey || e.altKey || e.target.closest?.("input, textarea, select, [contenteditable]") || document.querySelector(".sheet-wrap")) return;
      const k = e.key.toLowerCase();
      if (k === "a") { e.preventDefault(); admit(); } else if (k === "r") { e.preventDefault(); api.decline(c, j, false, REASONS()); } else if (k === "j") { e.preventDefault(); go(next); }
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, [j?.id, next?.id]);
  if (!j) return <>
    <a className="em-back show" href={base + "/gate"}><Raw html={CHEVRON} />{t("入城", { $ctx: "控制台的一区：申请、待领签证、邀请链接" })}</a>
    <p className="em-empty">{t("暂无新申请")}</p>
  </>;
  /* pol: a view does not read profiles; the app hands over no bio */
  const a = applicationOf(j), prof = api.profileOf(j.by);
  const known = api.knownBy(c, j.by), allied = api.alliedOf(c, j.by);
  const day = (ts) => (ts ? fmt.date(ts) : "…");
  return (
    <div className="em-review">
      <header className="em-rhead">
        <a className="em-back show" href={base + "/gate"}><Raw html={CHEVRON} />{t("入城", { $ctx: "控制台的一区：申请、待领签证、邀请链接" })}</a>
        <b>{t("逐个审", { $ctx: "标题：一次看一份入城申请" })}</b>
        <span className="em-sub">{t("{i} / {n}", { i: idx + 1, n: list.length, $ctx: "逐个审：第几份 / 一共几份" })}</span>
        <span className="em-pips" aria-hidden="true">{list.slice(0, 12).map((x, i) => <i key={x.id} className={i <= idx ? "on" : ""} />)}</span>
      </header>
      <div className="em-rbody">
        <section className="em-card em-rmain">
          <div className="em-who-big"><Face id={j.by} size={64} /><span><b>{os.name(j.by)}</b><span className="mono">{acct(j.by)}</span></span></div>
          <p className="em-quiet">{[t("{date} 申请", { date: when(j.at) }), a.from || a.to ? t("到访 {from} – {to}", { from: day(a.from), to: day(a.to) }) : ""].filter(Boolean).join(" · ")}</p>
          {a.intro ? <div><h4 className="em-h4">{t("自我介绍")}</h4><p className="em-bio" dir="auto">{a.intro}</p></div> : prof.bio ? <p className="em-bio" dir="auto">{prof.bio}</p> : null}
          {a.plan ? <div><h4 className="em-h4">{t("来访目的")}</h4><p className="em-bio" dir="auto">{a.plan}</p></div> : null}
          <a className="em-more" href={"/@" + j.by.slice(0, 16)}><Ico name="globe" size={17} />{t("查看园地")}</a>
        </section>
        <aside className="em-card em-rside">
          <h3>{t("依据", { $ctx: "逐个审的右栏：判断准不准入时看的几样" })}</h3>
          {known.length ? <p className="em-known"><span className="em-faces"><Raw html={known.slice(0, 5).map((x) => sigil(x, 26)).join("")} /></span><span className="grow">{t("{who} 认识此人", { who: fmt.list(known.slice(0, 3).map((x) => os.name(x))) })}</span></p> : <p className="em-quiet">{t("暂无认识此人的居民")}</p>}
          {allied.length ? <p className="em-known"><Ico name="globe" size={18} /><span className="grow">{t("{city} 的居民", { city: allied.map((x) => x.name).join("、") })}</span><span className="em-tag on">{t("友城", { $ctx: "控制台的一区：建交了的城、来信、等回应的" })}</span></p> : null}
        </aside>
      </div>
      <footer className="em-rfoot">
        <button type="button" className="em-b primary big" onClick={admit}><Ico name="check" size={18} />{t("准入", { $ctx: "按钮：准入这个人" })}<kbd>A</kbd></button>
        <button type="button" className="em-b ghost big" onClick={() => api.decline(c, j, false, REASONS())}>{t("拒绝", { $ctx: "按钮：不让这个人住进来" })}<kbd>R</kbd></button>
        <button type="button" className="em-b ghost big" onClick={() => api.rekeyFrom(c, j)}>{t("更换身份", { $ctx: "按钮：这份申请的人是本城居民，原来的身份丢了，换到这个新身份上" })}</button>
        <span className="grow" />
        {list.length > 1 ? <button type="button" className="em-b ghost big" onClick={() => go(next)}>{t("跳过", { $ctx: "按钮：先不处理这一份，看下一份" })}<kbd>J</kbd></button> : null}
        <span className="em-to">{t("发送至本城 · 公开")}</span>
      </footer>
    </div>
  );
}

/* ---------- 全部邀请：待领签证、邀请链接，连同用完、过期、撤回的 ---------- */
export function Invites({ os, api, c, base, run, tab }) {
  const at = tab === "links" ? "links" : "visas";
  const now = Date.now();
  const seats = c.invites.filter((i) => i.name), links = c.invites.filter((i) => !i.name);
  return (
    <>
      <a className="em-back show" href={base + "/gate"}><Raw html={CHEVRON} />{t("入城", { $ctx: "控制台的一区：申请、待领签证、邀请链接" })}</a>
      <Head title={t("全部邀请")}><Invite api={api} c={c} /></Head>
      <nav className="em-seg" aria-label={t("全部邀请")}>
        <a href={base + "/invites"} className={at === "visas" ? "on" : ""} aria-current={at === "visas" ? "page" : undefined}>{t("待领签证")}<i>{seats.filter((i) => seatState(i, now) === "open").length}</i></a>
        <a href={base + "/invites/links"} className={at === "links" ? "on" : ""} aria-current={at === "links" ? "page" : undefined}>{t("邀请链接", { $ctx: "标题：发出去的邀请链接列表" })}<i>{links.filter((i) => linkLive(i, now)).length}</i></a>
      </nav>
      {at === "links" ? <Links {...{ os, api, c, run, links }} /> : <Visas {...{ os, api, c, run, seats }} />}
    </>
  );
}

function Visas({ os, api, c, run, seats }) {
  const [f, setF] = useState("open");
  const now = Date.now(), st = (i) => seatState(i, now);
  const groups = { open: seats.filter((i) => st(i) === "open"), taken: seats.filter((i) => st(i) === "taken"), gone: seats.filter((i) => st(i) === "revoked" || st(i) === "expired") };
  const shown = [...groups[f]].sort((a, b) => b.at - a.at);
  const chips = [["open", t("待领取", { $ctx: "待领签证的状态：写了名字的人还没来领" })], ["taken", t("已领取", { $ctx: "待领签证的状态：写了名字的人来领走了" })], ["gone", t("已撤回或过期")]];
  return (
    <>
      <div className="em-tools"><div className="em-chips">{chips.map(([k, label]) => (
        <button key={k} type="button" className={"em-chip" + (f === k ? " on" : "")} aria-pressed={f === k} onClick={() => setF(k)}>{label}<i>{groups[k].length}</i></button>))}</div>
        <span className="grow" /><button type="button" className="em-b sm" onClick={() => api.seat(c)}><Ico name="plus" size={16} />{t("签发", { $ctx: "按钮：办一张待领签证" })}</button></div>
      {shown.length ? <div className="em-card em-flush"><ul className="em-rows em-pad">{shown.map((inv) => {
        const s = st(inv);
        return <li key={inv.id} className={s === "open" || s === "taken" ? "" : "done"}><Face id={inv.claimed || inv.key} size={36} />
          <span className="grow"><b>{inv.name}</b><span className="m">{s === "taken" ? os.name(inv.claimed) + " · " + when(api.admitOf(c, inv.claimed)?.at) : (api.forever(inv) ? t("长期有效") : t("至 {date}", { date: when(inv.until) })) + " · " + t("{who} 签发", { who: os.name(inv.by) })}</span></span>
          <span className={"em-tag" + (s === "taken" ? " on" : "")}>{SEAT()[s]}</span>
          {s === "open" ? <><button type="button" className="em-b sm" onClick={run(() => api.showInvite(c, inv))}>{t("链接", { $ctx: "按钮：再看这张邀请的链接" })}</button><button type="button" className={"em-b sm" + (api.hasPage(inv) ? "" : " ghost")} onClick={() => api.page(c, inv)}>{t("页面", { $ctx: "按钮：给这张待领签证放一个个人页面" })}</button><button type="button" className="em-b sm ghost" onClick={run(() => api.revoke(c, inv))}>{t("撤回", { $ctx: "按钮：撤回这张邀请" })}</button></> : null}</li>;
      })}</ul></div> : <p className="em-empty">{f === "open" ? t("暂无待领签证") : t("暂无")}</p>}
    </>
  );
}

function Links({ os, api, c, run, links }) {
  const [old, setOld] = useState(false);
  const now = Date.now();
  const live = links.filter((i) => linkLive(i, now)).sort((a, b) => b.at - a.at), done = links.filter((i) => !linkLive(i, now)).sort((a, b) => b.at - a.at);
  const row = (inv) => {
    const on = linkLive(inv, now);
    return <li key={inv.id} className={on ? "" : "done"}><span className="em-ico"><Ico name="link" size={19} /></span>
      <span className="grow"><b>{t("{date} · {who} 创建", { date: when(inv.at), who: os.name(inv.by) })}</b><span className="m">{api.terms(inv)} <Unsent pending={inv.pending} /></span>
        {inv.used.length ? <span className="m">{fmt.list(inv.used.slice(0, 6).map((who) => os.name(who)))}{inv.used.length > 6 ? " …" : ""}</span> : null}</span>
      {inv.revoked ? null : <button type="button" className="em-b sm" onClick={run(() => api.showInvite(c, inv))}>{t("链接", { $ctx: "按钮：再看这张邀请的链接" })}</button>}
      {on ? <button type="button" className="em-b sm ghost" onClick={run(() => api.revoke(c, inv))}>{t("撤回", { $ctx: "按钮：撤回这张邀请" })}</button> : null}</li>;
  };
  return (
    <>
      <div className="em-tools"><span className="grow" /><button type="button" className="em-b sm" onClick={() => api.inviteLink(c)}><Ico name="plus" size={16} />{t("新建链接", { $ctx: "按钮：开一张邀请链接" })}</button></div>
      {live.length ? <div className="em-card em-flush"><ul className="em-rows em-pad">{live.map(row)}</ul></div> : <p className="em-empty">{t("暂无有效的邀请链接")}</p>}
      {done.length ? <button type="button" className="em-fold" aria-expanded={old} onClick={() => setOld(!old)}>{t("已用完或过期 {n} 个", { n: done.length })}<Ico name="down" size={16} /></button> : null}
      {old && done.length ? <div className="em-card em-flush"><ul className="em-rows em-pad">{done.map(row)}</ul></div> : null}
    </>
  );
}

/* ---------- 驻留计划：一期一行（开放、关着、截止了、满了、结束了）；点开是这一期的申请，右边是点开的那一份 ---------- */
const PSTATE = () => ({ open: t("开放中", { $ctx: "驻留计划的状态：在收申请" }), closed: t("已关闭", { $ctx: "驻留计划的状态：不收申请" }), late: t("已截止", { $ctx: "驻留计划的状态" }), full: t("已满", { $ctx: "驻留计划的状态：录满了" }), ended: t("已结束", { $ctx: "驻留计划的状态：驻留结束" }) });
const ESTATE = () => ({ wait: t("待录取", { $ctx: "驻留申请的状态" }), cohort: t("已录取", { $ctx: "驻留申请的状态" }), declined: t("未录取", { $ctx: "驻留申请的状态" }) });

export function Programs({ os, api, c, base, run, item, item2 }) {
  const p = c.programs.get(item);
  if (p) return <Program {...{ os, api, c, base, run, p, item: item2 }} />;
  const list = [...c.programs.values()].sort((a, b) => (programState(a) === "ended") - (programState(b) === "ended") || (b.from || b.at) - (a.from || a.at));
  return (
    <>
      <a className="em-back show" href={base + "/gate"}><Raw html={CHEVRON} />{t("入城", { $ctx: "控制台的一区：申请、待领签证、邀请链接" })}</a>
      <Head title={t("驻留计划")}><button type="button" className="em-b primary" onClick={() => api.programSheet(c)}><Ico name="plus" size={18} />{t("新建计划", { $ctx: "按钮：建一期驻留计划" })}</button></Head>
      {list.length ? <div className="em-card em-flush"><ul className="em-rows em-pad">{list.map((x) => {
        const st = programState(x), n = waitingOf(x);
        return <li key={x.id} className={st === "ended" ? "done" : ""}><span className="em-ico"><Ico name="visa" size={19} /></span>
          <a className="grow em-plain" href={base + "/programs/" + x.id}><b>{x.title}</b><span className="m">{programFacts(x)}</span></a>
          {n ? <i className="em-badge">{n}</i> : null}<span className={"em-tag" + (st === "open" ? " on" : "")}>{PSTATE()[st]}</span>
          <button type="button" className="em-b sm" onClick={() => api.programLink(c, x)}>{t("链接", { $ctx: "按钮：这一期驻留计划的申请链接" })}</button></li>;
      })}</ul></div> : <p className="em-empty">{t("暂无驻留计划")}</p>}
    </>
  );
}

function Program({ os, api, c, base, run, p, item }) {
  const st = programState(p), rows = enrollsOf(p);
  const order = { wait: 0, cohort: 1, declined: 2 };
  rows.sort((a, b) => order[a.state] - order[b.state] || a.e.at - b.e.at);
  const sel = rows.find((x) => x.e.id === item) || (rows[0]?.state === "wait" ? rows[0] : null);
  const href = (x) => base + "/programs/" + p.id + "/" + x.e.id;
  return (
    <div className="em-split" data-item={item ? "1" : ""}>
      <div className="em-listcol">
        <div className="em-card em-prog">
          <a className="em-back" href={base + "/programs"}><Raw html={CHEVRON} />{t("驻留", { $ctx: "标题：这座城的驻留计划、每一期的申请和录取" })}</a>
          <h3>{p.title}<span className={"em-tag" + (st === "open" ? " on" : "")}>{PSTATE()[st]}</span></h3>
          <p className="em-quiet">{programFacts(p)}</p>
          {p.about ? <details className="em-intro"><summary>{t("说明")}</summary><p className="em-bio" dir="auto">{p.about}</p></details> : null}
          <div className="em-actions">
            <button type="button" className="em-b sm" onClick={() => api.programSheet(c, p)}>{t("编辑", { $ctx: "按钮：改这一期驻留计划" })}</button>
            <button type="button" className="em-b sm" onClick={() => api.programLink(c, p)}><Ico name="link" size={16} />{t("申请链接")}</button>
            {st === "ended" ? null : <button type="button" className="em-b sm ghost" onClick={run(() => api.openProgram(c, p, !p.open))}>{p.open ? t("关闭申请", { $ctx: "按钮：关上这一期的申请" }) : t("开放申请")}</button>}
          </div>
        </div>
        {rows.length ? <div className="em-card em-flush"><ul className="em-rows em-inbox">{rows.map((x) => (
          <li key={x.e.id} className={sel && sel.e.id === x.e.id ? "on" : ""}>
            <a className="grow em-plain em-who" href={href(x)}><Face id={x.who} size={32} /><span className="grow"><b>{os.name(x.who)}</b><span className="m">{t("{date} 申请", { date: when(x.e.at) })}{c.members.has(x.who) ? " · " + t("居民") : ""}</span></span></a>
            <span className={"em-tag" + (x.state === "cohort" ? " on" : "")}>{ESTATE()[x.state]}</span>
            {x.state === "wait" ? <button type="button" className="em-b sm" onClick={run(() => api.cohort(c, p, x.e, { visa: true }))}>{c.members.has(x.who) ? t("录取", { $ctx: "按钮：这一期驻留收下这个人" }) : t("录取并签发签证")}</button> : null}</li>))}</ul></div>
          : <p className="em-empty">{t("暂无申请")}</p>}
      </div>
      {sel ? <Enrollee {...{ os, api, c, base, run, p, x: sel }} /> : null}
    </div>
  );
}

/* 一份驻留申请：谁、什么时候申请的、哪天来住到哪天、问题的回答。录取（还不是居民的可以一并发签证）、不录取；录取了的可以撤回 */
function Enrollee({ os, api, c, base, run, p, x }) {
  const a = enrollOf(x.e), member = c.members.has(x.who), no = x.state === "declined" ? p.declined.get(x.who) : null;
  const day = (ts) => (ts ? fmt.date(ts) : "…");
  return (
    <aside className="em-card em-detail">
      <a className="em-back" href={base + "/programs/" + p.id}><Raw html={CHEVRON} />{p.title}</a>
      <div className="em-who-big"><Face id={x.who} size={64} /><span><b>{os.name(x.who)}</b><span className="mono">{acct(x.who)}</span></span></div>
      <dl className="em-dl"><dt>{t("申请时间")}</dt><dd>{when(x.e.at)}</dd>
        <dt>{t("签证", { $ctx: "驻留申请人：住没住在这座城" })}</dt><dd>{member ? t("居民") : t("非居民")}</dd>
        {a.from || a.to ? <><dt>{t("到访日期")}</dt><dd>{day(a.from)} – {day(a.to)}</dd></> : null}
        {no ? <><dt>{t("未录取", { $ctx: "驻留申请的状态" })}</dt><dd>{os.name(no.by)} · {when(no.at)}{no.why ? <span className="em-bio" dir="auto">{no.why}</span> : null}</dd></> : null}</dl>
      {a.answers.map((q, i) => <div key={i}><h4 className="em-h4">{q.q}</h4><p className="em-bio" dir="auto">{q.a}</p></div>)}
      <a className="em-more" href={"/@" + x.who.slice(0, 16)}><Ico name="globe" size={17} />{t("查看园地")}</a>
      <div className="em-actions">
        {x.state === "cohort" ? <button type="button" className="em-b ghost" onClick={run(() => api.cohort(c, p, x.e, { on: false }))}>{t("撤回录取")}</button> : <>
          <button type="button" className="em-b primary" onClick={run(() => api.cohort(c, p, x.e, { visa: true }))}><Ico name="check" size={18} />{member ? t("录取", { $ctx: "按钮：这一期驻留收下这个人" }) : t("录取并签发签证")}</button>
          {member ? null : <button type="button" className="em-b" onClick={run(() => api.cohort(c, p, x.e))}>{t("仅录取", { $ctx: "按钮：录取这一期驻留，不发城的签证" })}</button>}
          {x.state === "wait" ? <button type="button" className="em-b ghost" onClick={() => api.decline(c, x.e, true)}>{t("不录取", { $ctx: "按钮：这一期驻留不收这个人" })}</button> : null}</>}
      </div>
    </aside>
  );
}

/* ---------- 居民：搜、筛、排，几千行也只画看得见的那几十行；点开一位看谱系 ---------- */
const ROW = 60;
function useWindow(ref, count) {
  const [range, setRange] = useState([0, Math.min(count, 30)]);
  useLayoutEffect(() => {
    const el = ref.current, box = el && el.closest(".em-scroll");
    if (!box) return;
    const update = () => {
      const top = el.getBoundingClientRect().top - box.getBoundingClientRect().top;
      const first = Math.max(0, Math.floor(-top / ROW) - 10), last = Math.min(count, Math.ceil((box.clientHeight - top) / ROW) + 10);
      setRange((r) => (r[0] === first && r[1] === last ? r : [first, last]));
    };
    update();
    box.addEventListener("scroll", update, { passive: true });
    const ro = new ResizeObserver(update);
    ro.observe(box);
    return () => { box.removeEventListener("scroll", update); ro.disconnect(); };
  }, [count]);
  return range;
}

export function People({ os, api, c, base, run, steward, item }) {
  const [q, setQ] = useState(""), [f, setF] = useState("all"), [sort, setSort] = useState("new");
  const now = Date.now();
  const all = useMemo(() => residents(c).map((p) => ({ ...p, name: os.name(p.id) })), [c]);
  const tree = useMemo(() => lineage(c), [c]);
  const n = { coord: all.filter((p) => p.role === "coord").length, curator: all.filter((p) => p.curator).length, inviter: all.filter((p) => p.inviter).length, settle: all.filter((p) => p.via.kind !== "found" && now - p.at < 30 * DAY).length, visa: all.filter((p) => p.via.kind === "visa").length };
  const needle = q.trim().toLowerCase().replace(/\s+/g, "");
  const shown = all.filter((p) => (f === "coord" ? p.role === "coord" : f === "curator" ? p.curator : f === "inviter" ? p.inviter : f === "settle" ? p.via.kind !== "found" && now - p.at < 30 * DAY : f === "visa" ? p.via.kind === "visa" : true))
    .filter((p) => !needle || p.name.toLowerCase().includes(needle) || p.id.startsWith(needle))
    .sort(sort === "name" ? (a, b) => a.name.localeCompare(b.name) : (a, b) => b.at - a.at);
  const body = useRef(null);
  const [from, to] = useWindow(body, shown.length);
  const sel = all.find((p) => p.id === item) || null;
  const exportCsv = () => {
    const rows = [[t("名字"), t("账号"), t("角色"), t("入城时间"), t("入城方式")], ...shown.map((p) => [p.name, p.id.slice(0, 16), fmt.list(roles(p)), new Date(p.at).toISOString().slice(0, 10), viaLine(os, p)])];
    const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(new Blob([toCsv(rows)], { type: "text/csv;charset=utf-8" })), download: c.name + ".csv" });
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  const chips = [["all", t("全部"), all.length], ["settle", t("落脚", { $ctx: "居民的筛选：入城 30 天以内的" }), n.settle], ["inviter", t("邀请人"), n.inviter], ["curator", t("策展人"), n.curator], ["coord", t("协调者"), n.coord], ["visa", t("经待领签证"), n.visa]];
  return (
    <div className="em-split" data-item={sel ? "1" : ""}>
      <div className="em-listcol">
        <Head title={t("居民")} sub={fmt.number(all.length)}><button type="button" className="em-b ghost" onClick={exportCsv}><Ico name="download" size={18} /><span className="em-hide">{t("导出名单")}</span></button></Head>
        <div className="em-tools">
          <label className="em-search"><Ico name="search" size={18} /><input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("搜索名字或账号")} aria-label={t("搜索名字或账号")} /></label>
          <div className="em-chips">{chips.map(([k, label, count]) => (
            <button key={k} type="button" className={"em-chip" + (f === k ? " on" : "")} aria-pressed={f === k} onClick={() => setF(k)}>{label}<i>{fmt.number(count)}</i></button>))}</div>
          <select className="em-sort" value={sort} onChange={(e) => setSort(e.target.value)} aria-label={t("排序")}><option value="new">{t("最新入城")}</option><option value="name">{t("按名字")}</option></select>
        </div>
        <div className="em-card em-flush em-table">
          <div className="em-th"><span>{t("居民")}</span><span>{t("角色")}</span><span>{t("入城时间")}</span><span>{t("准入人")}</span></div>
          {shown.length ? <div className="em-tbody" ref={body} style={{ height: shown.length * ROW }}>{shown.slice(from, to).map((p, k) => (
            <a key={p.id} href={base + "/people/" + p.id} className={"em-tr" + (sel && sel.id === p.id ? " on" : "")} style={{ top: (from + k) * ROW }} aria-current={sel && sel.id === p.id ? "true" : undefined}>
              <span className="c-name"><Face id={p.id} size={32} /><span className="grow"><b>{p.name}</b><span className="c-acct mono">{acct(p.id)}</span><span className="c-sub">{[when(p.at), viaLine(os, p)].filter(Boolean).join(" · ")}</span></span></span>
              <span className="c-role"><RoleTags p={p} /></span>
              <span className="c-at">{when(p.at)}</span>
              <span className="c-by">{p.via.kind === "found" ? null : <><Face id={p.via.by} size={20} /><span className="grow">{os.name(p.via.by)}</span><span className="em-tag">{viaTag(p.via.kind)}</span></>}</span>
            </a>))}</div> : <p className="em-empty">{t("未找到")}</p>}
        </div>
      </div>
      {sel ? <Resident {...{ os, api, c, base, run, steward, p: sel, tree }} /> : null}
    </div>
  );
}

/* 一位居民：名字（协调者能替 TA 改）、角色（点了去授权、议事里管）、怎么进来的、谱系（谁带进来的、TA 又带进来谁） */
function Resident({ os, api, c, base, steward, p, tree }) {
  const me = p.id === api.me, now = Date.now();
  const stays = [...c.programs.values()].filter((x) => x.cohort.get(p.id)?.on).sort((a, b) => (b.from || b.at) - (a.from || a.at));
  const up = ancestors(tree, p.id), kids = tree.kids.get(p.id) || [], total = branchSize(tree, p.id);
  const coordMotion = motionsOf(c).find((m) => m.kind === "coord" && m.who === p.id), rekeyMotion = motionsOf(c).find((m) => m.kind === "rekey" && m.who === p.id);
  const Node = ({ id, sub, on }) => <a className={"em-node" + (on ? " on" : "")} href={base + "/people/" + id}><Face id={id} size={24} /><span>{os.name(id)}</span>{sub ? <i>{sub}</i> : null}</a>;
  return (
    <aside className="em-card em-detail">
      <div className="em-dtop"><a className="em-back" href={base + "/people"}><Raw html={CHEVRON} />{t("居民")}</a><a className="em-x" href={base + "/people"} aria-label={t("关闭")}><Ico name="x" size={18} /></a></div>
      <div className="em-who-big"><Face id={p.id} size={64} /><span><b>{steward && !me
        ? <Editable value={api.nameOf(p.id)} onSave={(v, node) => api.rename(c, p.id, v, node)} ph={t("名字", { $ctx: "居民的名字：协调者在这里替 TA 改" })} max={40} />
        : p.name}</b><span className="mono">{acct(p.id)}</span></span></div>
      {roles(p).length || coordMotion || rekeyMotion ? <div className="em-rolelinks">
        {p.role === "coord" ? <a className="em-tag dark" href={base + "/coords"}>{t("协调者")}</a> : null}
        {p.inviter ? <a className="em-tag on" href={base + "/grants"}>{t("邀请人")}</a> : null}
        {p.curator ? <a className="em-tag on" href={base + "/grants"}>{t("策展人")}</a> : null}
        {coordMotion ? <a className="em-tag dark" href={base + "/council"}>{coordMotion.on ? t("协调者提名 · 表决中") : t("卸任 · 表决中")}</a> : null}
        {rekeyMotion ? <a className="em-tag dark" href={base + "/council"}>{t("更换身份 · 表决中")}</a> : null}
      </div> : null}
      <dl className="em-dl">
        <dt>{t("入城时间")}</dt><dd>{when(p.at)}{p.via.kind === "found" ? "" : " · " + t("{n} 天", { n: daysSince(p.at, now) })}</dd>
        {p.via.kind === "found" ? null : <><dt>{t("入城方式")}</dt><dd>{viaLine(os, p)}</dd></>}
        {p.via.kind === "rekey" ? <><dt>{t("原身份", { $ctx: "居民详情：更换身份以前的那个身份" })}</dt><dd>{os.name(p.via.from)} · <span className="mono">{acct(p.via.from)}</span></dd></> : null}
        {stays.length ? <><dt>{t("驻留", { $ctx: "居民详情：TA 在这座城参加过的驻留计划" })}</dt><dd>{stays.map((x, i) => <span key={x.id}>{i ? "、" : ""}{steward ? <a href={base + "/programs/" + x.id + "/" + x.cohort.get(p.id).enroll}>{x.title}</a> : x.title}</span>)}</dd></> : null}
      </dl>
      <section className="em-tree">
        <h4 className="em-h4">{t("谱系", { $ctx: "居民详情：谁带此人入城、此人又带进来谁" })}{total ? " · " + t("经其入城 {n} 位", { n: total }) : ""}</h4>
        {up.length ? <div className="em-up">{up.map((id) => <span key={id} className="em-up-step"><Node id={id} /><Ico name="arrow" size={14} /></span>)}<Node id={p.id} on /></div> : <div className="em-up"><Node id={p.id} on sub={p.via.kind === "found" ? t("建城", { $ctx: "谱系：这个人建了这座城" }) : ""} /></div>}
        {kids.length ? <div className="em-kids">{kids.slice(0, 8).map((k) => { const n = branchSize(tree, k.id); return <Node key={k.id} id={k.id} sub={n ? "+" + n : t("{n} 天", { n: daysSince(k.at, now) })} />; })}
          {kids.length > 8 ? <span className="em-more-n">{t("另 {n} 位", { n: kids.length - 8 })}</span> : null}</div> : null}
      </section>
      <a className="em-more" href={"/@" + p.id.slice(0, 16)}><Ico name="globe" size={17} />{me ? t("你的园地") : t("查看园地")}</a>
      {me || (!p.admit && !steward) ? null : <div className="em-actions">
        {p.admit ? <button type="button" className="em-b" onClick={() => api.visa(c, p.id)}>{t("签证码")}</button> : null}
        {steward && !rekeyMotion ? <button type="button" className="em-b ghost" onClick={() => api.rekeyFor(c, p.id)}>{t("更换身份", { $ctx: "按钮：此人的身份丢了，换成新建的身份" })}</button> : null}
      </div>}
    </aside>
  );
}

/* ---------- 授权：邀请人、策展人（一位协调者即可；协调者的任免在议事） ---------- */
export function Grants({ os, api, c, base, run }) {
  const g = useMemo(() => grants(c), [c]);
  const since = (x) => (x.by ? t("{who} 任命 · {date}起", { who: os.name(x.by), date: when(x.at) }) : t("{date}起", { date: when(x.at) }));
  return (
    <>
      <Head title={t("授权", { $ctx: "控制台的一区：任命、卸任邀请人和策展人" })} sub={<span className="em-tag on">{t("一位协调者即可")}</span>}><a className="em-more" href={base + "/coords"}><Ico name="shield" size={16} />{t("协调者的任免在议事")}</a></Head>
      <div className="em-grants">
        <Card className="em-grant" title={<>{t("邀请人")}<span className="em-caps"><i>{t("开设邀请链接")}</i><i>{t("撤回自己开的")}</i></span></>}
          right={<button type="button" className="em-b sm primary" onClick={() => api.grantPicker(c, "inviter")}><Ico name="plus" size={16} />{t("任命邀请人")}</button>}>
          {g.inviters.length ? <ul className="em-rows">{g.inviters.map((x) => (
            <li key={x.who}><Face id={x.who} size={34} /><a className="grow em-plain" href={base + "/people/" + x.who}><b>{os.name(x.who)}</b><span className="m">{since(x)}</span></a>
              <span className="em-gstat"><b>{x.brought}</b><span>{t("经其入城", { $ctx: "授权页的一个数：凭这位邀请人的邀请入城的人数" })}</span></span>
              <span className="em-gstat"><b>{x.live}</b><span>{t("有效链接")}</span></span>
              <button type="button" className="em-b sm ghost" onClick={run(() => api.appointInviter(c, x.who, false))}>{t("卸任", { $ctx: "按钮：策展人、邀请人那一行，让这个人卸任，一位协调者就能决定" })}</button></li>))}</ul>
            : <p className="em-quiet">{t("暂无邀请人")}</p>}
        </Card>
        <Card className="em-grant" title={<>{t("策展人")}<span className="em-caps"><i>{t("审核本城活动")}</i><i>{t("城的日历")}</i><i>{t("常用地点")}</i></span></>}
          right={<button type="button" className="em-b sm primary" onClick={() => api.grantPicker(c, "curator")}><Ico name="plus" size={16} />{t("任命策展人")}</button>}>
          {g.curators.length ? <ul className="em-rows">{g.curators.map((x) => (
            <li key={x.who}><Face id={x.who} size={34} /><a className="grow em-plain" href={base + "/people/" + x.who}><b>{os.name(x.who)}</b><span className="m">{since(x)}</span></a>
              <span className="em-gstat"><b>{x.reviewed}</b><span>{t("近 30 天审核")}</span></span>
              <button type="button" className="em-b sm ghost" onClick={run(() => api.appointCurator(c, x.who, false))}>{t("卸任", { $ctx: "按钮：策展人、邀请人那一行，让这个人卸任，一位协调者就能决定" })}</button></li>))}</ul>
            : <p className="em-quiet">{t("暂无策展人")}</p>}
        </Card>
      </div>
    </>
  );
}

/* ---------- 城的资料：名称、简介、标志，申请说明和申请链接 ---------- */
export function Profile({ api, c, run }) {
  const save = (key) => (value) => api.edit(c, key, value);
  return (
    <>
      <Head title={t("城的资料")} />
      <div className="em-set">
        <Card title={t("外观")}><div className="em-look">
          <button type="button" className="em-logo" aria-label={t("城的标志")} onClick={() => api.logo(c)}><Raw html={cityMark(c, 88)} /></button>
          <div className="grow">
            <Editable as="h2" className="em-cname" value={c.name} onSave={save("name")} ph={t("城的名称")} max={40} />
            <Editable as="p" className="em-about" value={c.about} onSave={save("about")} ph={t("城的简介")} max={200} multi />
            <p className="em-quiet">{t("{date} 建城 · {n} 位居民", { date: when(c.at), n: c.members.size })}</p>
          </div></div></Card>
        {/* pol: V0.2's 地址与公开, its 公开本城 row only: whether the city index lists the city, on the city's card
            (zumind 0153). pol has no short names and no door of its own, so V0.2's short-name row and 主域名 are left out. */}
        <Card title={t("地址与公开")}>
          <ul className="em-rows">
            <li><span className="grow"><b>{t("公开本城", { $ctx: "城的设置：列在服务器门口，谁都能来参观、申请" })}</b></span>
              <span className={"em-tag" + (c.open ? " on" : "")}>{c.open ? t("已公开", { $ctx: "门口的状态：公开" }) : t("未公开", { $ctx: "门口的状态：不公开" })}</span>
              <button type="button" className="em-b sm" onClick={run(() => api.openSheet(c, !c.open))}>{c.open ? t("取消公开", { $ctx: "按钮：不再公开这座城" }) : t("公开", { $ctx: "按钮：公开这座城" })}</button></li>
          </ul></Card>
        {/* pol: V0.2's 申请 card (application link and note) is left out until pol has a record for them; whether
            joins are admitted at once is set under 入城. */}
      </div>
    </>
  );
}

/* ---------- 城志：签过名的操作按时间排 ---------- */
export function Log({ os, api, c, evs }) {
  const [kind, setKind] = useState(""), [q, setQ] = useState(""), [open, setOpen] = useState(""), [limit, setLimit] = useState(200);
  const all = useMemo(() => api.log(c), [c]);
  const needle = q.trim().toLowerCase();
  const shown = all.filter((e) => !kind || e.kind === kind).filter((e) => !needle || os.name(e.by).toLowerCase().includes(needle) || logText(os, e).toLowerCase().includes(needle));
  const kinds = KINDS(), label = Object.fromEntries(kinds);
  const today = new Date().toDateString(), yesterday = new Date(Date.now() - DAY).toDateString();
  const day = (at) => { const d = new Date(at).toDateString(); return d === today ? t("今天") : d === yesterday ? t("昨天") : fmt.date(at); };
  const out = [];
  let last = "";
  for (const e of shown.slice(0, limit)) {
    const d = day(e.at);
    if (d !== last) { out.push(<li key={"d" + e.id} className="em-day">{d}</li>); last = d; }
    const on = open === e.id;
    out.push(<li key={e.id} className={on ? "on" : ""}>
      <button type="button" className="em-logrow" aria-expanded={on} onClick={() => setOpen(on ? "" : e.id)}>
        <span className="em-time">{new Date(e.at).toTimeString().slice(0, 5)}</span>
        <span className="em-what"><Face id={e.by} size={26} /><span><b>{os.name(e.by)}</b> {logText(os, e)}</span></span>
        <span className="em-tag">{label[e.kind]}</span><span className="em-seal" title={t("签名已验证")}><Ico name="seal" size={18} /></span>
      </button>
      {on ? <dl className="em-rec">{e.app ? <><dt>{t("来源应用")}</dt><dd>{APPS()[e.app]}</dd></> : null}<dt>{t("记录")}</dt><dd className="mono">{e.type} · {acct(e.id)}</dd><dt>{t("签名")}</dt><dd className="ok">{t("已验证 · {who} 的签名密钥", { who: os.name(e.by) })}</dd></dl> : null}
    </li>);
  }
  return (
    <>
      <Head title={t("城志", { $ctx: "控制台的一区：这座城里签过名的操作，按时间排" })} sub={fmt.number(all.length)} />
      <div className="em-tools">
        <label className="em-search"><Ico name="search" size={18} /><input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("搜索成员或操作")} aria-label={t("搜索成员或操作")} /></label>
        <div className="em-chips">{kinds.map(([k, l]) => <button key={k || "all"} type="button" className={"em-chip" + (kind === k ? " on" : "")} aria-pressed={kind === k} onClick={() => setKind(k)}>{l}</button>)}</div>
      </div>
      {shown.length ? <div className="em-card em-flush"><ul className="em-log">{out}</ul></div> : <p className="em-empty">{t("暂无记录")}</p>}
      {shown.length > limit ? <button type="button" className="em-fold" onClick={() => setLimit(limit + 200)}>{t("再显示 {n} 条", { n: Math.min(200, shown.length - limit) })}<Ico name="down" size={16} /></button> : null}
    </>
  );
}
