/* 大使馆的界面（React）。index.js 管记录和动作（签名、发到中继、弹出的纸），model.js 算居民、谱系、管线、城志这几张表，这里只管画。
   pol: the city's admin workbench (owner 2026-11-20: 「类似于一个后台配置的工作台，分门别类的处理逐个事务」). V0.2's two
   halves (办事, 议事) are one list in groups: 概览 (what waits), 人 (入城, 居民, 授权, 协调者, 议案), 城 (城的资料, 城规),
   主机 (服务与密钥), 记录 (城志). Wide: the groups down the left. Phone: 概览, 入城, 居民 and 全部 at the foot; 全部 lists every
   section in its group. What pol cannot do yet (a server of the city's own, a short name, allies) is not shown; V0.2's
   公开本城 is under 城的资料.
   只是邀请人（不是协调者）的城：只有邀请和城规两页（inviter.jsx）。
   地址：/embassy/<城>/<区>/<一项>。以前的地址照旧打得开：visas、links 到全部邀请，settings、allies 到城的根基（settings/keys 照样滚到密钥那一格），
   gate/<申请> 到逐个审；以前活动一区的 events、listed、returned、places 转到策展。 */
import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { cityMark } from "../../v02/lib/ui.js";
import { isSteward } from "./lib/polis.js";
import { CHEVRON } from "../../v02/lib/frame.js";
import { useFacts, Raw } from "../../v02/lib/live.jsx";
import { fmt } from "../../v02/lib/i18n.js";
import { t, Ico, Head, Card } from "./parts.jsx";
import { Today, Pipeline, Review, Invites, Programs, People, Grants, Profile, Log, myMotions, programWaiting } from "./work.jsx";
import { Motions, Coords, Foundations, Charter } from "./council.jsx";
import { InviterHome } from "./inviter.jsx";

/* pol: the workbench's groups; `tab` marks the few at the foot of a phone's screen, after which 全部 lists them all */
const GROUPS = () => [
  { items: [{ key: "", icon: "today", label: t("概览", { $ctx: "大使馆的一区：要处理的事，一件一行" }), tab: true }] },
  { title: t("人", { $ctx: "大使馆导航的分组：入城、居民、职务" }), items: [
    { key: "gate", icon: "gate", label: t("入城", { $ctx: "控制台的一区：申请、待领签证、邀请链接" }), tab: true },
    { key: "people", icon: "people", label: t("居民"), tab: true },
    { key: "grants", icon: "badge", label: t("授权", { $ctx: "控制台的一区：任命、卸任邀请人和策展人" }) },
    { key: "coords", icon: "seal", label: t("协调者") },
    { key: "council", icon: "motion", label: t("议案", { $ctx: "议事的一区：还在等票的任免、下架" }) },
  ] },
  { title: t("城", { $ctx: "大使馆导航的分组：城的资料、城规" }), items: [
    { key: "profile", icon: "flag", label: t("城的资料") },
    { key: "apps", icon: "app", label: t("本城的应用", { $ctx: "大使馆的一区：本城给每个人装上哪些应用、下架了哪些" }) },
    { key: "charter", icon: "charter", label: t("城规") },
  ] },
  { title: t("主机", { $ctx: "大使馆导航的分组：本城主机上的服务和密钥" }), items: [
    { key: "foundations", icon: "key", label: t("服务与密钥", { $ctx: "大使馆的一区：本城主机上的 AI、转写服务和它们的密钥" }) },
  ] },
  { title: t("记录", { $ctx: "大使馆导航的分组：城志" }), items: [
    { key: "log", icon: "log", label: t("城志", { $ctx: "控制台的一区：这座城里签过名的操作，按时间排" }) },
  ] },
];
const INVITER = () => [
  { key: "", icon: "link", label: t("邀请") },
  { key: "charter", icon: "charter", label: t("城规") },
];
/* What used to be 议事 (and the addresses of its old settings and allies) */
const SIDE = new Set(["council", "coords", "foundations", "charter", "settings", "allies"]);
const ALL = "all";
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
  const mine = steward ? myMotions(c, api.me).length : 0;
  const badgeOf = (k) => (k === "gate" ? c.pending.length + programWaiting(c) : k === "council" ? mine : 0);
  let groups, nav, body;
  if (!steward) {
    groups = [{ items: INVITER().map((s) => ({ ...s, tab: true })) }];
    nav = section === "charter" ? "charter" : "";
    body = nav === "charter" ? <Charter c={c} /> : <InviterHome {...props} />;
  } else if (section === ALL) {
    groups = GROUPS();
    nav = ALL;
    body = <AllSections groups={groups} href={href} badge={badgeOf} people={c.members.size} />;
  } else if (side) {
    groups = GROUPS();
    nav = section === "settings" || section === "allies" ? "foundations" : section;
    body = nav === "council" ? <Motions {...props} /> : nav === "coords" ? <Coords {...props} /> : nav === "charter" ? <Charter c={c} /> : <Foundations {...props} />;
  } else {
    groups = GROUPS();
    nav = GATE.has(section) ? "gate" : groups.some((g) => g.items.some((s) => s.key === section)) ? section : "";
    body = section === "review" || (section === "gate" && item) ? <Review {...props} item={item} />
      : section === "gate" ? <Pipeline {...props} />
      : section === "invites" || section === "visas" || section === "links" ? <Invites {...props} tab={section === "links" ? "links" : item} />
      : section === "programs" ? <Programs {...props} item={item} item2={item2} />
      : nav === "apps" ? <CityAppsPage renderSlot={renderSlot} />
      : nav === "people" ? <People {...props} item={item} />
      : nav === "grants" ? <Grants {...props} />
      : nav === "profile" ? <Profile {...props} />
      : nav === "log" ? <Log {...props} />
      : <Today {...props} />;
  }
  const cur = (k) => (nav === k ? "page" : undefined);
  const items = groups.flatMap((g) => g.items);
  const tabs = items.filter((s) => s.tab);
  return (
    <div className="frame">
      <div className="em">
        <aside className="em-rail">
          <div className="em-brand"><button type="button" className="home" data-home aria-label={t("返回桌面")}><Raw html={CHEVRON} /></button><b>{os.title()}</b></div>
          <button type="button" className="em-switch" onClick={() => api.citySheet(c.id)} aria-label={t("切换城")}>
            <Raw html={cityMark(c, 36)} /><span className="grow"><b>{c.name}</b><span>{api.roleOf(c)}</span></span><Ico name="down" size={18} /></button>
          <nav className="em-nav" aria-label={os.title()}>{groups.map((g, i) => (
            <div key={i} className="em-group">
              {g.title ? <p className="em-group-t">{g.title}</p> : null}
              {g.items.map((s) => (
                <a key={s.key} href={href(s.key)} className={nav === s.key ? "on" : ""} aria-current={cur(s.key)}><Ico name={s.icon} /><span className="grow">{s.label}</span>
                  {badgeOf(s.key) ? <i className="em-badge">{badgeOf(s.key)}</i> : s.key === "people" ? <span className="em-cnt">{fmt.number(c.members.size)}</span> : null}</a>))}
            </div>))}</nav>
          <span className="grow" />
          {/* pol: said only when something is wrong, as the city's sheet does */}
          {api.online() ? null : <p className="em-net off"><i />{t("离线")}</p>}
        </aside>
        <header className="em-phead">
          <button type="button" className="home" data-home aria-label={t("返回桌面")}><Raw html={CHEVRON} /></button>
          <button type="button" className="em-switch" onClick={() => api.citySheet(c.id)} aria-label={t("切换城")}><Raw html={cityMark(c, 30)} /><b>{c.name}</b><Ico name="down" size={16} /></button>
          {api.online() ? null : <span className="em-tag">{t("离线")}</span>}
        </header>
        <main className="em-scroll" ref={scroller}>{body}</main>
        <nav className="em-tabs" aria-label={os.title()}>
          {tabs.map((s) => (
            <a key={s.key} href={href(s.key)} className={nav === s.key ? "on" : ""} aria-current={cur(s.key)}>
              <span className="em-ti"><Ico name={s.icon} size={24} />{badgeOf(s.key) ? <i className="em-badge">{badgeOf(s.key)}</i> : null}</span><span className="em-tl">{s.label}</span></a>))}
          {steward ? <a href={href(ALL)} className={nav === ALL || (nav !== "" && !tabs.some((s) => s.key === nav)) ? "on" : ""} aria-current={cur(ALL)}>
            <span className="em-ti"><Ico name="grid" size={24} />{tabs.some((s) => s.key === "council") || !mine ? null : <i className="em-badge">{mine}</i>}</span><span className="em-tl">{t("全部", { $ctx: "大使馆手机底栏：列出全部分区" })}</span></a> : null}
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

/* pol: 本城的应用 is the workshop's (packages/ui views/city-apps, shown by packages/app-workshop) in the place left here */
const APPS_OWNER = { sub: "apps" };
function CityAppsPage({ renderSlot }) {
  return (
    <>
      <Head title={t("本城的应用", { $ctx: "大使馆的一区：本城给每个人装上哪些应用、下架了哪些" })} />
      <div className="em-set"><div className="em-stack"><Card>{renderSlot ? renderSlot("embassy.apps", APPS_OWNER) : null}</Card></div></div>
    </>
  );
}

/* pol: on a phone, every section in its group, as the wide screen's left column lists them */
function AllSections({ groups, href, badge, people }) {
  return (
    <div className="em-all">{groups.map((g, i) => (
      <section key={i}>
        {g.title ? <h2 className="em-group-t">{g.title}</h2> : null}
        <ul className="em-rows">{g.items.map((s) => (
          <li key={s.key}><a href={href(s.key)}><Ico name={s.icon} /><span className="grow"><b>{s.label}</b></span>
            {badge(s.key) ? <i className="em-badge">{badge(s.key)}</i> : s.key === "people" ? <span className="em-cnt">{fmt.number(people)}</span> : null}
            <Raw html={CHEVRON} /></a></li>))}</ul>
      </section>))}</div>
  );
}
