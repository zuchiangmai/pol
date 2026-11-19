/* 大使馆的界面（React）。index.js 管记录和动作（签名、发到中继、弹出的纸），model.js 算居民、谱系、管线、城志这几张表，这里只管画。
   分成两半（设计见 EMBASSY.md）：
   - 办事（work.jsx）：一位协调者签了就算的事——今天、入城、居民、授权、城的资料、城志；
   - 议事（council.jsx）：立城之本的事——议案、协调者、城的根基、城规；整块换成深色。
   宽的时候左边一列：回桌面、换城、「办事 · 议事」开关、这一半的几个区；手机上顶上一行（回桌面、换城），底下一排键跟着在哪一半换。
   只是邀请人（不是协调者）的城：只有邀请和城规两页（inviter.jsx）。
   地址：/embassy/<城>/<区>/<一项>。以前的地址照旧打得开：visas、links 到全部邀请，settings、allies 到城的根基（settings/keys 照样滚到密钥那一格），
   gate/<申请> 到逐个审；以前活动一区的 events、listed、returned、places 转到策展。 */
import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { cityMark } from "../../v02/lib/ui.js";
import { isSteward } from "./lib/polis.js";
import { CHEVRON } from "../../v02/lib/frame.js";
import { useFacts, Raw } from "../../v02/lib/live.jsx";
import { fmt } from "../../v02/lib/i18n.js";
import { t, Ico } from "./parts.jsx";
import { Today, Pipeline, Review, Invites, Programs, People, Grants, Profile, Log, myMotions, programWaiting } from "./work.jsx";
import { Motions, Coords, Foundations, Charter } from "./council.jsx";
import { InviterHome } from "./inviter.jsx";

/* 办事的几个区；wide 的只在宽屏左栏列（手机上从今天的底下进） */
const WORK = () => [
  { key: "", icon: "today", label: t("今天") },
  { key: "gate", icon: "gate", label: t("入城", { $ctx: "控制台的一区：申请、待领签证、邀请链接" }) },
  { key: "people", icon: "people", label: t("居民") },
  { key: "grants", icon: "badge", label: t("授权", { $ctx: "控制台的一区：任命、卸任邀请人和策展人" }) },
  { key: "profile", icon: "flag", label: t("城的资料"), wide: true },
  { key: "log", icon: "log", label: t("城志", { $ctx: "控制台的一区：这座城里签过名的操作，按时间排" }), wide: true },
];
const COUNCIL = () => [
  { key: "council", icon: "motion", label: t("议案", { $ctx: "议事的一区：还在等票的任免、下架" }) },
  { key: "coords", icon: "seal", label: t("协调者") },
  { key: "foundations", icon: "pillars", label: t("城的根基") },
  { key: "charter", icon: "charter", label: t("城规") },
];
const INVITER = () => [
  { key: "", icon: "link", label: t("邀请") },
  { key: "charter", icon: "charter", label: t("城规") },
];
/* 议事那一半的区（以前设置、友城的地址也算） */
const SIDE = new Set(["council", "coords", "foundations", "charter", "settings", "allies"]);
/* 入城的几页：管线、逐个审、全部邀请、驻留计划（以前的 visas、links 也是） */
const GATE = new Set(["gate", "review", "invites", "programs", "visas", "links"]);
/* 以前活动一区的几页：搬到策展以后，打开时转到策展的同一页 */
const EVT = { events: "inbox", listed: "calendar", returned: "returned", places: "places" };

export function EmbassyView({ os, sub, api, renderSlot }) {
  /* 数据还没落定（中继没连上、城的记录还在一批批到）：每半秒看一眼，落定了就下结论 */
  const settled = api.settled();
  /* 城、活动、档案馆、身份、名字变了，城的数据变了，中继连上断开，没落定时每半秒：重算、重画。
     地址变了也重算：刚建好的城马上跳过去，这时合批的那一下可能还没到，不算就找不到它。
     城的服务说我当协调者的城（theirs）也在这里算：两边对不上，不下「没有城」的结论（只是策展人的城不算，大使馆本来就不画） */
  const { all, theirs } = useFacts(os, () => ({
    all: api.mine(),
    theirs: os.city.list().filter((v) => (v.manages && v.role === "coord") || (v.inviter && v.member)).map((v) => v.id),
  }), { reads: ["polis/*", "ev/*", "arc/*", "id/*", "name/*"], also: [api.onChange], every: settled ? 0 : 500, deps: [sub] });
  const here = os.city.now();
  const [cid = "", section = "", item = "", item2 = ""] = (sub || "").split("/");
  const c = all.find((x) => x.id === cid) || (!cid && (all.find((x) => x.id === here?.id) || all[0])) || null;
  const differ = !c && (cid ? theirs.includes(cid) : theirs.length > 0);
  const wait = !c && (differ || !settled);
  /* 这座城的活动：城志里写得出是哪一场 */
  const evs = useMemo(() => (c ? api.cityEvents(c) : []), [c]);
  useEffect(() => { if (cid && EVT[section]) os.go("curate/" + cid + "/" + EVT[section] + (item ? "/" + item : "")); }, [cid, section, item]);
  /* 地址指着的城手上没有：先从中继取一次；落定了还不是我管的，才回到大使馆的首页 */
  useEffect(() => { if (cid && !c) api.fetchCity(cid); }, [cid, c]);
  useEffect(() => { if (cid && !c && !wait) os.go("embassy"); }, [cid, c, wait]);
  useEffect(() => { if (differ) api.differ(cid); }, [differ, cid]);
  /* 大使馆看的城就是桌面的城：从别处的链接打开另一座我管的城，桌面也换过去 */
  useEffect(() => { if (c && here?.id !== c.id) { try { os.city.go(c.id); } catch (e) { /* 城的服务还没起来 */ } } }, [c?.id]);
  /* pol: os has no record subscriptions of its own; onBatch tells of every change */
  useEffect(() => os.onBatch("polis/*", api.resubscribe), [os]);
  const scroller = useRef(null);
  useLayoutEffect(() => { if (scroller.current) scroller.current.scrollTop = 0; }, [c?.id, section]);
  const run = (fn) => async () => { try { await fn(); } catch (x) { os.toast(x.message, true); } };

  if (!c) return <NoCity {...{ api, run, wait }} />;
  const steward = isSteward(c, api.me), base = "/embassy/" + c.id, href = (k) => (k ? base + "/" + k : base);
  const props = { os, api, c, base, run, steward, evs, renderSlot };
  const side = steward && SIDE.has(section);
  const letters = steward ? api.alliesOf(c).filter((a) => a.state === "received").length : 0;
  const mine = steward ? myMotions(c, api.me).length : 0;
  let secs, nav, body;
  if (!steward) {
    secs = INVITER();
    nav = section === "charter" ? "charter" : "";
    body = nav === "charter" ? <Charter c={c} /> : <InviterHome {...props} />;
  } else if (side) {
    secs = COUNCIL();
    nav = section === "settings" || section === "allies" ? "foundations" : section;
    body = nav === "council" ? <Motions {...props} /> : nav === "coords" ? <Coords {...props} /> : nav === "charter" ? <Charter c={c} /> : <Foundations {...props} />;
  } else {
    secs = WORK();
    nav = GATE.has(section) ? "gate" : secs.some((s) => s.key === section) ? section : "";
    body = section === "review" || (section === "gate" && item) ? <Review {...props} item={item} />
      : section === "gate" ? <Pipeline {...props} />
      : section === "invites" || section === "visas" || section === "links" ? <Invites {...props} tab={section === "links" ? "links" : item} />
      : section === "programs" ? <Programs {...props} item={item} item2={item2} />
      : nav === "people" ? <People {...props} item={item} />
      : nav === "grants" ? <Grants {...props} />
      : nav === "profile" ? <Profile {...props} />
      : nav === "log" ? <Log {...props} />
      : <Today {...props} />;
  }
  const badge = (k) => (k === "gate" ? c.pending.length + programWaiting(c) : k === "council" ? mine : k === "foundations" ? letters : 0);
  const cur = (k) => (nav === k ? "page" : undefined);
  return (
    <div className="frame">
      <div className={"em" + (side ? " council" : "")}>
        <aside className="em-rail">
          <div className="em-brand"><button type="button" className="home" data-home aria-label={t("返回桌面")}><Raw html={CHEVRON} /></button><b>{os.title()}</b></div>
          <button type="button" className="em-switch" onClick={() => api.citySheet(c.id)} aria-label={t("切换城")}>
            <Raw html={cityMark(c, 36)} /><span className="grow"><b>{c.name}</b><span>{api.roleOf(c)}</span></span><Ico name="down" size={18} /></button>
          {steward ? <div className="em-door" role="group" aria-label={t("办事或议事")}>
            <a href={base} className={side ? "" : "on"} aria-current={side ? undefined : "true"}>{t("办事", { $ctx: "大使馆的两半之一：一位协调者签了就算的事" })}</a>
            <a href={base + "/council"} className={side ? "on" : ""} aria-current={side ? "true" : undefined}><Ico name="shield" size={16} />{t("议事", { $ctx: "大使馆的两半之一：要几位协调者点头的事" })}{!side && mine + letters ? <i className="em-badge">{mine + letters}</i> : null}</a>
          </div> : null}
          <nav className="em-nav" aria-label={os.title()}>{secs.map((s) => (
            <a key={s.key} href={href(s.key)} className={nav === s.key ? "on" : ""} aria-current={cur(s.key)}><Ico name={s.icon} /><span className="grow">{s.label}</span>
              {badge(s.key) ? <i className="em-badge">{badge(s.key)}</i> : s.key === "people" ? <span className="em-cnt">{fmt.number(c.members.size)}</span> : null}</a>))}</nav>
          <span className="grow" />
          <p className={"em-net" + (api.online() ? "" : " off")}><i />{api.online() ? t("已连接中继") : t("离线")}</p>
        </aside>
        <header className="em-phead">
          <button type="button" className="home" data-home aria-label={t("返回桌面")}><Raw html={CHEVRON} /></button>
          <button type="button" className="em-switch" onClick={() => api.citySheet(c.id)} aria-label={t("切换城")}><Raw html={cityMark(c, 30)} /><b>{c.name}</b><Ico name="down" size={16} /></button>
          {api.online() ? null : <span className="em-tag">{t("离线")}</span>}
        </header>
        <main className="em-scroll" ref={scroller}>{body}</main>
        <nav className="em-tabs" aria-label={os.title()}>
          {steward && side ? <a href={base} className="door"><span className="em-ti"><Ico name="today" size={24} /></span><span className="em-tl">{t("办事", { $ctx: "大使馆的两半之一：一位协调者签了就算的事" })}</span></a> : null}
          {secs.filter((s) => !s.wide).map((s) => (
            <a key={s.key} href={href(s.key)} className={nav === s.key ? "on" : ""} aria-current={cur(s.key)}>
              <span className="em-ti"><Ico name={s.icon} size={24} />{badge(s.key) ? <i className="em-badge">{badge(s.key)}</i> : null}</span><span className="em-tl">{s.label}</span></a>))}
          {steward && !side ? <a href={base + "/council"} className="door dark"><span className="em-ti"><Ico name="shield" size={24} />{mine + letters ? <i className="em-badge">{mine + letters}</i> : null}</span><span className="em-tl">{t("议事", { $ctx: "大使馆的两半之一：要几位协调者点头的事" })}</span></a> : null}
        </nav>
      </div>
    </div>
  );
}

/* 没有我管的城：还在等数据时写「正在打开…」；能建城的给「建一座城」；别的人（从地址直接打开的）一句话 */
function NoCity({ api, run, wait }) {
  const can = api.canFound();
  const body = wait ? <p>{t("正在打开…")}</p>
    : can ? <><p>{api.resident() ? t("暂无你担任协调者的城") : t("暂无城")}</p><button type="button" className="em-b primary" onClick={run(api.found)}>{t("建城")}</button></>
    : <p>{t("仅协调者和邀请人可访问")}</p>;
  return (
    <div className="frame"><div className="em-nocity">
      <div className="em-brand"><button type="button" className="home" data-home aria-label={t("返回桌面")}><Raw html={CHEVRON} /></button><b>{t("大使馆")}</b></div>
      <div className="em-empty">{body}</div>
    </div></div>
  );
}
