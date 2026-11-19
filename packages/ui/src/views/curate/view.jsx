/* pol: V0.2's curate view (sibian-os src/apps/curate/view.jsx), kept as it was. Its api is the app's desk (market/curate)
   with the page-side flows of V0.2's index.js on top (flows.js); only the import paths and the stylesheet import changed. */
/* 策展的界面（React）。index.js 管记录和动作，这里只管画。设计见 CURATE.md。
   按「来做什么」分区：待审（等审的像收件箱，旁边两页是驳回、撤回了的和通过了的）、日历（进了城的日历的，按天排）、地点（常用地点和主办们常写的）、记录，
   有删除了的活动时多一区「已删除」（恢复就回到删之前的样子）。
   插件还能往左边一栏多放一区（curate.section：同一个插槽画三处，place 是 nav、tab、pane）。
   宽的时候左边一列：回桌面、换城、几个区；右边这一区自己滚。手机上顶上一行（回桌面、换城），底下一排区的键。
   地址：/curate/<城>/<区>/<一场>——区是 inbox、returned、passed、calendar、places、log、trash，或者插件的区；一场是点开的那一场。
   数字只有等着你的（待审核）是红的，别的是灰的；不在待审那几页时，顶上一条「N 场活动等你审核」。
   待审核、已驳回、已发布、日历、已删除都是同一种一行（Row）、同一个抽屉（Drawer，宽屏靠右，手机上盖满）：顶上关上、复制链接、活动页面、上一场下一场。
   一行是对齐的几列：勾、日子、名字和一行灰字（主办 · 几点 · 在哪）、进行中、已取消这类小标记、最右边的审核状态（本身是下拉，点开就是能走的几步）；别的小标记都在抽屉里（负责人 2026-11-09）。
   一场能走的几步（stepsOf）抽屉、一行的菜单、多选都照这一份；勾了几场，底下浮一条（Bulk，ui/bulk-bar），状态不一样的每一步写着办几场。状态的颜色见 Tags。
   待审核、日历顶上一个搜索框：标题、地点、主办的名字里有这几个字的（lib/ev.js 的 findEvents），几页一起找，页上的数跟着变；
   搜的时候「已发布」不止最近 14 天，通过了的都找。
   pol: an approved event is 已发布 here as its hosts see it in 活动 (one word for one state); 通过 is the step that makes it so.日历的往期按月分组（月份带年），月里照旧按天。 */
import { useEffect, useMemo, useRef, useState } from "react";
import { sigil, cityMark, openMap, MAP_ICON } from "../../v02/lib/ui.js";
import { SCOPES, wall, wallFmt, dayLabel, monthLabel, clock, gmt, phase, over, hueOf, placeCounts, placeKey, mapLinks, findEvents } from "./lib/ev.js";
import { CHEVRON } from "../../v02/lib/frame.js";
import { useTick, Raw } from "../../v02/lib/live.jsx";
import { useFile } from "../../v02/file.tsx";
import { domain, fmt } from "../../v02/lib/i18n.js";
import { Hosts } from "./hosts.tsx";
import { BulkBar } from "../../v02/ui/bulk-bar.tsx";
import { Button } from "../../v02/ui/button.tsx";
import { Menu } from "../../v02/ui/menu.tsx";
import "./curate.css";

const t = domain("curate");
const when = (at) => (at ? fmt.date(at) : "");
const CORE = ["inbox", "returned", "passed", "calendar", "places", "log", "trash"];
/* 「已发布」列还没结束的，和结束不到这么久的 */
const RECENT = 14 * 864e5;

const PATHS = {
  inbox: '<path d="M3.5 13.5h4.5l1.5 2.5h5l1.5-2.5h4.5"/><path d="M5.5 5h13l2 8.5V19a1.5 1.5 0 0 1-1.5 1.5H5A1.5 1.5 0 0 1 3.5 19v-5.5z"/>',
  calendar: '<rect x="3.5" y="5" width="17" height="15.5" rx="2.5"/><path d="M3.5 10h17M8 3v4M16 3v4"/>',
  pin: '<path d="M12 21s7-6.2 7-11a7 7 0 1 0-14 0c0 4.8 7 11 7 11Z"/><circle cx="12" cy="10" r="2.6"/>',
  log: '<path d="M7 4h11a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H7"/><path d="M7 4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2"/><path d="M9 9h7M9 13h7M9 17h4"/>',
  down: '<path d="m6 9 6 6 6-6"/>',
  up: '<path d="m6 15 6-6 6 6"/>',
  link: '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>',
  check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
  x: '<path d="M6 6l12 12M18 6 6 18"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  open: '<path d="M7 17 17 7M9 7h8v8"/>',
  go: '<path d="m9 6 6 6-6 6"/>',
  trash: '<path d="M4.5 7h15M9.5 7V4.5h5V7M6.5 7l1 12.5h9l1-12.5"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.5 4.5"/>',
};
const Ico = ({ name, size = 20 }) => <Raw html={`<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="flex:none">${PATHS[name]}</svg>`} />;

const SECTIONS = () => [
  { key: "inbox", icon: "inbox", label: t("待审核", { $ctx: "策展的一区：交给城里审、还没通过的活动" }) },
  { key: "calendar", icon: "calendar", label: t("日历", { $ctx: "策展的一区：进了城的日历的活动" }) },
  { key: "places", icon: "pin", label: t("地点", { $ctx: "策展的一区：这座城的常用地点" }) },
  { key: "log", icon: "log", label: t("记录", { $ctx: "策展的一区：凭策展的权限签过的记录" }) },
  { key: "trash", icon: "trash", label: t("已删除", { $ctx: "策展的一区：删除了的活动，各个应用都不再显示，可以恢复" }) },
];

const DateTile = ({ e }) => { const w = wall(e.start, e.tz); return <span className="cu-date" aria-hidden="true"><small>{wallFmt(w, { month: "short" })}</small><strong>{w.d}</strong></span>; };
const startOf = (e) => { const w = wall(e.start, e.tz); return dayLabel(w) + " " + clock(w); };
const nameOf = (e) => e.title || t("未命名");
const hostName = (os, e) => (e.src ? e.src.host || e.src.group : os.name(e.host));
/* 搜索框：待审核、日历各一个 */
const Find = ({ q, setQ }) => (
  <label className="cu-find"><Ico name="search" size={17} /><input className="field" type="search" value={q} placeholder={t("搜索活动")} aria-label={t("搜索活动")} onChange={(ev) => setQ(ev.target.value)} /></label>);

/* 放进插槽时给的 props 要一直是同一个对象：不然每次重画，放进来的那几块都跟着重画 */
function useOwners() {
  const cache = useRef(new Map());
  return (key, make) => { if (!cache.current.has(key)) cache.current.set(key, make()); return cache.current.get(key); };
}

export function CurateView({ os, sub, api, renderSlot }) {
  const tick = useTick(os, ["ev/*", "name/*", "polis/*"], { also: [api.onChange] });
  const [cityId, section0 = "", item = ""] = (sub || "").split("/");
  const c = useMemo(() => api.pick(cityId), [tick, cityId]);
  const w = useMemo(() => api.world(), [tick]);
  const evs = useMemo(() => (c ? api.cityEvents(c, w) : []), [tick, c?.id]);
  const bin = useMemo(() => (c ? api.binned(c, w) : []), [tick, c?.id]);
  const owners = useOwners();
  const scroller = useRef(null);
  /* 地址里写着一座城：桌面也换过去（策展看的城就是桌面的城） */
  useEffect(() => { if (c && cityId === c.id) api.follow(c); }, [c?.id]);
  useEffect(() => { if (scroller.current) scroller.current.scrollTop = 0; }, [c?.id, section0]);
  const run = (fn) => async () => { try { await fn(); } catch (x) { os.toast(x.message, true); } };

  /* pol: no office is said until the app has read the city once (api.settled, as the embassy waits) */
  if (!c) return (
    <div className="frame"><div className="cu-nocity">
      <button type="button" className="home" data-home aria-label={t("返回桌面")}><Raw html={CHEVRON} /></button>
      <p className="cu-empty">{os.city.ready() && api.settled() ? t("仅协调者和策展人可访问") : t("正在打开…")}</p>
    </div></div>);

  const wait = evs.filter((e) => e.review === "wait");
  const section = section0 || (wait.length ? "inbox" : "calendar");
  const base = "/curate/" + c.id;
  const nav = section === "returned" || section === "passed" ? "inbox" : section;
  const badge = (k) => (k === "inbox" ? wait.length : 0);
  const navOwner = owners("nav:" + c.id + ":" + nav, () => ({ sub: nav, place: "nav", city: c.id, base }));
  const tabOwner = owners("tab:" + c.id + ":" + nav, () => ({ sub: nav, place: "tab", city: c.id, base }));
  const paneOwner = owners("pane:" + c.id + ":" + nav + ":" + item, () => ({ sub: nav, place: "pane", city: c.id, base, item }));
  const props = { os, api, c, base, run, evs, owners, renderSlot, item };
  const body = nav === "inbox" ? <Inbox {...props} section={section} />
    : nav === "calendar" ? <Calendar {...props} />
    : nav === "places" ? <Places {...props} />
    : nav === "log" ? <Log {...props} w={w} />
    : nav === "trash" ? <Trash {...props} bin={bin} />
    : renderSlot ? renderSlot("curate.section", paneOwner) : null;
  const cur = (k) => (nav === k ? "page" : undefined);
  /* 「已删除」有删除了的才出现（正看着它的时候也留着） */
  const sections = SECTIONS().filter((s) => s.key !== "trash" || bin.length || nav === "trash");
  return (
    <div className="frame">
      <div className="cu">
        <aside className="cu-rail">
          <div className="cu-brand"><button type="button" className="home" data-home aria-label={t("返回桌面")}><Raw html={CHEVRON} /></button><b>{os.title()}</b></div>
          <button type="button" className="cu-switch" onClick={() => api.citySheet(c.id)} aria-label={t("切换城")}>
            <Raw html={cityMark(c, 36)} /><span className="grow"><b>{c.name}</b><span>{api.roleName(c)}</span></span><Ico name="down" size={18} /></button>
          <nav className="cu-nav" aria-label={os.title()}>
            {sections.map((s) => (
              <a key={s.key} href={base + "/" + s.key} className={nav === s.key ? "on" : ""} aria-current={cur(s.key)}><Ico name={s.icon} /><span className="grow">{s.label}</span>
                {badge(s.key) ? <i className="cu-badge">{badge(s.key)}</i> : null}</a>))}
            {renderSlot ? renderSlot("curate.section", navOwner) : null}
          </nav>
          <span className="grow" />
          {/* pol: said only when something is wrong, as the embassy does */}
          {api.online() ? null : <p className="cu-net off"><i />{t("离线")}</p>}
        </aside>
        <header className="cu-phead">
          <button type="button" className="home" data-home aria-label={t("返回桌面")}><Raw html={CHEVRON} /></button>
          <button type="button" className="cu-switch" onClick={() => api.citySheet(c.id)} aria-label={t("切换城")}><Raw html={cityMark(c, 30)} /><b>{c.name}</b><Ico name="down" size={16} /></button>
          {api.online() ? null : <span className="cu-tag">{t("离线")}</span>}
        </header>
        <main className="cu-scroll" ref={scroller}>
          {wait.length && nav !== "inbox" ? <a className="cu-banner" href={base + "/inbox"}><Ico name="inbox" size={19} /><span className="grow">{t("{n} 场活动等你审核", { n: wait.length })}</span><Ico name="go" size={18} /></a> : null}
          {body}</main>
        <nav className="cu-tabs" aria-label={os.title()}>
          {sections.map((s) => (
            <a key={s.key} href={base + "/" + s.key} className={nav === s.key ? "on" : ""} aria-current={cur(s.key)}>
              <span className="cu-ti"><Ico name={s.icon} size={24} />{badge(s.key) ? <i className="cu-badge">{badge(s.key)}</i> : null}</span><span className="cu-tl">{s.label}</span></a>))}
          {renderSlot ? renderSlot("curate.section", tabOwner) : null}
        </nav>
      </div>
    </div>
  );
}

const Head = ({ title, sub, children }) => (
  <header className="cu-head"><h1>{title}</h1>{sub ? <span className="cu-sub">{sub}</span> : null}<span className="grow" />{children}</header>);

/* 等审的先排还没开始的（近的在前），已经过去的放在后面（近的在前） */
const soonest = (now) => (a, b) => Number(over(a, now)) - Number(over(b, now)) || (over(a, now) ? b.start - a.start : a.start - b.start);

/* 多选：只算现在列着的（搜出来的就是那几场）；换一页、改了搜的字就清空（reset 是这两样拼起来的）。策展的列表不分页，列着的就是全部 */
function usePick(list, reset) {
  const [picked, setPicked] = useState(() => new Set());
  useEffect(() => setPicked(new Set()), [reset]);
  const keep = list.filter((e) => picked.has(e.id));
  const all = list.length > 0 && keep.length === list.length;
  return {
    keep, all,
    has: (id) => picked.has(id),
    toggle: (id) => setPicked((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; }),
    toggleAll: () => setPicked(all ? new Set() : new Set(list.map((e) => e.id))),
    drop: (done) => setPicked((s) => { const n = new Set(s); for (const e of done) n.delete(e.id); return n; }),
    clear: () => setPicked(new Set()),
  };
}

/* 一场现在能走的几步，抽屉底下、一行的状态下拉、底下那一条都照这一份（负责人 2026-11-09）：
   待审核 通过、驳回；已发布 撤回；驳回了的 改为通过；撤回了的 恢复发布；删了的 恢复。驳回、撤回是同一张纸（index.js 的 sendBack），没签就关上给回 false。
   run 拿同一步的几场：通过、驳回、撤回一场签一条，按标签合起来发（index.js 的 judge）；恢复一场一场来 */
const ORDER = ["pass", "back", "repass", "relist", "off", "restore"];
function stepsOf(api, c, e) {
  /* pol: an event the city keeps from V0.2 (e.archived) stays as V0.2 left it until its host upgrades: no steps */
  if (e.archived) return [];
  const pass = (l) => api.pass(c, l), back = (l) => api.sendBack(c, l);
  if (e.trash) return [{ key: "restore", main: true, label: t("恢复", { $ctx: "按钮：把删除了的活动放回原来的地方" }), run: async (l) => { for (const x of l) await api.restore(c, x); } }];
  if (e.review === "wait") return [{ key: "pass", main: true, icon: true, label: t("通过", { $ctx: "按钮：让这一场进城的日历" }), run: pass }, { key: "back", label: t("驳回", { $ctx: "按钮：不让这一场进城的日历" }), run: back }];
  if (e.review === "ok") return [{ key: "off", label: t("撤回", { $ctx: "按钮：把通过了的活动从城的日历上撤下来" }), run: back }];
  if (e.review === "no") return [e.everListed ? { key: "relist", main: true, icon: true, label: t("恢复发布", { $ctx: "按钮：把撤回了的活动放回城的日历" }), run: pass }
    : { key: "repass", main: true, icon: true, label: t("改为通过", { $ctx: "按钮：驳回了的活动改为通过，进城的日历" }), run: pass }];
  return [];
}

/* 一行：勾、日子、名字和一行灰字（主办 · 几点 · 在哪）、进行中 / 已取消 / 已结束这类小标记（Tags）、最右边审核状态。
   审核状态本身就是下拉（像 Linear、Notion 的状态格）：点开列这一场能走的几步，没有单独的「改状态」（负责人 2026-11-09）。
   每一行同一套列（curate.css 的 .cu-inbox）；点勾、点菜单以外的地方打开抽屉。
   菜单收起时把焦点还给状态：等焦点回来了再走这一步（万一没回来，过一会儿也走），驳回的纸才拿得到焦点
   pol: `plain` is the state every row of the page has (日历、已发布: pass); a row in it shows no state, and its one step,
   撤回, stays in the drawer and the bar below */
function Row({ os, api, c, run, e, href, on, tags, pick, plain = "" }) {
  const steps = stepsOf(api, c, e), st = stateOf(e), quiet = st[0] === plain;
  const later = useRef(null);
  const go = () => { const f = later.current; later.current = null; f?.(); };
  return (
    <li className={on ? "on" : ""}>
      <input type="checkbox" aria-label={nameOf(e)} checked={pick.has(e.id)} onChange={() => pick.toggle(e.id)} />
      <a className="cu-plain cu-row" href={href}><DateTile e={e} />
        <span className="cu-what"><b dir="auto">{nameOf(e)}</b><span className="m" dir="auto">{hostName(os, e)} · {startOf(e)}{e.place ? " · " + e.place : ""}</span></span>
        <span className="cu-stcol">{tags}</span></a>
      {quiet ? null : steps.length ? <Menu trigger={<button type="button" className={"cu-tag cu-st cu-pill " + st[0]} onFocus={go} aria-label={t("状态：{state}，点开修改", { state: st[1] })}>{st[1]}<Ico name="down" size={14} /></button>}
        items={steps.map((s) => ({ label: s.label, onSelect: () => { later.current = run(() => s.run([e])); setTimeout(go, 300); } }))} /> : <i className={"cu-tag cu-st " + st[0]}>{st[1]}</i>}
    </li>);
}

/* 列表顶上一行：全选（只选列着的）、一共几场
   pol: where the tabs above already say how many (待审核、日历), it says only 全选: each number is said once */
const ListHead = ({ pick, children }) => (
  <label className="cu-lhead">
    <input type="checkbox" aria-label={t("全选")} checked={pick.all} ref={(el) => { if (el) el.indeterminate = !pick.all && pick.keep.length > 0; }} onChange={pick.toggleAll} />
    <span>{children || t("全选")}</span></label>);

/* 勾了几场：底下浮一条（ui/bulk-bar），「已选 N 场」和这几场能走的几步；选的状态不一样时，每一步写着能办几场，只办那几场。
   放在列表那一栏的最后、贴着这一栏的底（curate.css），不压在抽屉、手机底下一排键上，滚到底也不挡最后一行 */
function Bulk({ api, c, run, pick }) {
  const n = pick.keep.length;
  if (!n) return null;
  const by = new Map();
  for (const e of pick.keep) for (const s of stepsOf(api, c, e)) { if (!by.has(s.key)) by.set(s.key, { ...s, list: [] }); by.get(s.key).list.push(e); }
  const steps = [...by.values()].sort((a, b) => ORDER.indexOf(a.key) - ORDER.indexOf(b.key));
  return (
    <BulkBar label={t("已选 {n} 场", { n })} onClear={pick.clear} clearLabel={t("取消选择")}>
      {steps.map((s) => (
        <Button key={s.key} variant={s.main ? "primary" : "secondary"} onClick={run(async () => { if ((await s.run(s.list)) !== false) pick.drop(s.list); })}>
          {s.list.length === n ? s.label : t("{action}（{n}）", { $ctx: "底下那一条的按钮：这一步，和勾了的里面能办的有几场", action: s.label, n: s.list.length })}</Button>))}
    </BulkBar>);
}

/* ---------- 待审：等审的像收件箱；旁边两页：驳回、撤回了的，通过了的（还没结束、刚结束的）。驳回、撤回共用一句理由 ---------- */
function Inbox({ os, api, c, base, run, evs, owners, renderSlot, item, section }) {
  const [q, setQ] = useState("");
  const now = Date.now(), found = findEvents(evs, q, (id) => os.name(id)), finding = q.trim() !== "";
  const wait = found.filter((e) => e.review === "wait").sort(soonest(now));
  const back = found.filter((e) => e.review === "no").sort((a, b) => b.reviewAt - a.reviewAt);
  const ok = found.filter((e) => e.review === "ok" && (finding || !over(e, now) || (e.end || e.start) > now - RECENT)).sort(soonest(now));
  const returned = section === "returned", passed = section === "passed";
  const list = returned ? back : passed ? ok : wait;
  const pick = usePick(list, section + "\n" + q);
  const sel = evs.find((e) => e.id === item) || null;
  const label = { inbox: t("待审核", { $ctx: "标题：交给城里审、还没通过的活动" }), returned: t("已驳回", { $ctx: "标题：审过、没让进城的日历的活动，和从日历上撤回的" }), passed: t("已发布", { $ctx: "标题：通过了、进了城的日历的活动" }) };
  /* 待审核一直在；另外两页没有的不摆（正看着的除外） */
  const tabs = [["inbox", wait.length], ["returned", back.length], ["passed", ok.length]].filter(([k, n]) => k === "inbox" || n || section === k);
  const empty = finding ? t("未找到相关的活动") : returned ? t("暂无已驳回的活动") : passed ? t("暂无已发布的活动") : t("暂无待审核的活动");
  return (
    <>
      <Head title={t("待审核", { $ctx: "策展的一区：交给城里审、还没通过的活动" })} />
      <Find q={q} setQ={setQ} />
      <nav className="cu-seg" aria-label={t("待审核", { $ctx: "策展的一区：交给城里审、还没通过的活动" })}>{tabs.map(([k, n]) => (
        <a key={k} href={base + "/" + k} className={section === k ? "on" : ""} aria-current={section === k ? "page" : undefined}>{label[k]}{n ? <i className={k === "inbox" ? "cu-badge" : undefined}>{fmt.number(n)}</i> : null}</a>))}</nav>
      <div className="cu-split" data-item={sel ? "1" : ""}>
        <div className="cu-listcol">{list.length ? <><div className="cu-card cu-flush">
          <ListHead pick={pick} />
          <ul className="cu-rows cu-inbox">{list.map((e) => <Row key={e.id} {...{ os, api, c, run, e, pick }} href={base + "/" + section + "/" + e.id} on={sel?.id === e.id} tags={<Tags e={e} />} plain={passed ? "pass" : ""} />)}</ul>
        </div><Bulk {...{ api, c, run, pick }} /></> : <p className="cu-empty">{empty}</p>}</div>
        {sel ? <Drawer {...{ os, api, c, run, e: sel, list, base, section, owners, renderSlot }} /> : null}
      </div>
    </>
  );
}

/* ---------- 日历：进了城的日历的，按天排；即将、往期两页。点开能撤回、加减主办 ---------- */
function Calendar({ os, api, c, base, run, evs, owners, renderSlot, item }) {
  const now = Date.now();
  const sel = evs.find((e) => e.id === item) || null;
  /* 地址里点开的是往期的一场：打开就在往期那一页 */
  const [past, setPast] = useState(() => !!sel && over(sel, now));
  const [q, setQ] = useState("");
  const on = findEvents(evs, q, (id) => os.name(id)).filter((e) => e.review === "ok");
  const up = on.filter((e) => !over(e, now)).sort((a, b) => a.start - b.start), old = on.filter((e) => over(e, now)).sort((a, b) => b.start - a.start);
  const list = past ? old : up;
  const pick = usePick(list, past + "\n" + q);
  /* 按天分组；往期再按月分组（一个月一个带年的标题） */
  const days = [];
  for (const e of list) {
    const w0 = wall(e.start, e.tz);
    let d = days[days.length - 1];
    if (!d || d.key !== w0.key) { d = { key: w0.key, w: w0, list: [], month: past && (!d || d.key.slice(0, 7) !== w0.key.slice(0, 7)) }; days.push(d); }
    d.list.push(e);
  }
  return (
    <>
      <Head title={t("日历", { $ctx: "策展的一区：进了城的日历的活动" })} sub={t("{city} 的日历", { city: c.name })} />
      <Find q={q} setQ={setQ} />
      <div className="cu-seg" role="tablist" aria-label={t("日历", { $ctx: "策展的一区：进了城的日历的活动" })}>
        <button type="button" role="tab" aria-selected={!past} className={past ? "" : "on"} onClick={() => setPast(false)}>{t("即将举行")}<i>{up.length}</i></button>
        <button type="button" role="tab" aria-selected={past} className={past ? "on" : ""} onClick={() => setPast(true)}>{t("往期")}<i>{old.length}</i></button>
      </div>
      <div className="cu-split" data-item={sel ? "1" : ""}>
        <div className="cu-listcol">
          {days.length ? <>
            <ListHead pick={pick} />
            {days.map((d) => (
              <section key={d.key} className="cu-day">
                {d.month ? <h2 className="cu-month">{monthLabel(d.w)}</h2> : null}
                <h3>{dayLabel(d.w)}</h3>
                <div className="cu-card cu-flush"><ul className="cu-rows cu-inbox">{d.list.map((e) => (
                  <Row key={e.id} {...{ os, api, c, run, e, pick }} href={base + "/calendar/" + e.id} on={sel?.id === e.id} tags={<Tags e={e} ended={!past} />} plain="pass" />))}</ul></div>
              </section>))}
            <Bulk {...{ api, c, run, pick }} /></> : <p className="cu-empty">{q.trim() ? t("未找到相关的活动") : past ? t("暂无往期活动") : t("暂无即将举行的活动")}</p>}
        </div>
        {sel ? <Drawer {...{ os, api, c, run, e: sel, list, base, section: "calendar", owners, renderSlot }} /> : null}
      </div>
    </>
  );
}

/* 状态的小标记，颜色全应用一套（负责人 2026-11-09）：黄 待审核、绿 已发布、红 已驳回、橙 已撤回；实心蓝 进行中，灰 已取消、已结束。
   列表里只摆和这一页不一样的：日历、待审核、已发布三页的审核状态都一样，不摆；已驳回那页分得出驳回和撤回；往期都结束了，不摆「已结束」 */
/* 一场的审核状态（删了的是已删除）：类名和字。一行最右边那个状态就是它，点开就是能走的几步 */
function stateOf(e) {
  if (e.trash) return ["dim", t("已删除", { $ctx: "活动的状态：策展删除了，各个应用都不再显示" })];
  return e.review === "wait" ? ["wait", t("待审核", { $ctx: "活动的审核状态：交给城里审、还没审" })]
    : e.review === "ok" ? ["pass", t("已发布", { $ctx: "活动的审核状态：进了城的日历" })]
    : e.review === "no" ? (e.everListed ? ["off", t("已撤回", { $ctx: "活动的审核状态：进过城的日历、又撤下来了" })] : ["no", t("已驳回", { $ctx: "活动的审核状态：没让进城的日历" })]) : ["dim", ""];
}
function Tags({ e, review = false, ended = true }) {
  const p = phase(e);
  const st = e.review ? stateOf({ ...e, trash: null }) : null;
  return (
    <>
      {e.archived ? <Old /> : null}
      {review && st ? <i className={"cu-tag cu-st " + st[0]}>{st[1]}</i> : null}
      {p === "cancelled" ? <i className="cu-tag">{t("已取消", { $ctx: "活动的状态" })}</i> : over(e) ? (ended ? <i className="cu-tag">{t("已结束", { $ctx: "活动的状态：结束了" })}</i> : null) : p === "live" ? <i className="cu-tag cu-st live">{t("进行中", { $ctx: "活动的状态" })}</i> : null}
    </>);
}

/* pol: the mark on what the city keeps from V0.2 for a host who has not upgraded yet */
const Old = () => {
  const why = t("本城从旧版保留下来的活动，主办升级后由主办自己接管");
  return <i className="cu-tag" title={why}>{t("旧版", { $ctx: "小标记：本城从旧版保留下来的活动" })}</i>;
};

/* ---------- 抽屉：点开的那一场，每一区都是这一个。宽屏在列表右边，窄屏、手机上盖满。
   顶上一条：关上、复制链接（公开网址）、活动页面（带着 from，活动页的返回键回到这里）、上一场、下一场（照这一页现在列着的顺序）。
   底下：封面、名字和状态（别的应用放进来的小标记 curate.row 也在这里）、主办（能加、减，hosts.tsx）、什么时候、在哪、谁看得到、谁审的、介绍；
   动作是这一场能走的几步（stepsOf），删了的只有恢复。办完这一场就离开这一页了，跳到下一场 ---------- */
function Drawer({ os, api, c, run, e, list, base, section, owners, renderSlot }) {
  const close = base + "/" + section, href = (x) => close + "/" + x.id;
  const at = list.findIndex((x) => x.id === e.id), prev = at > 0 ? list[at - 1] : null, next = at >= 0 ? list[at + 1] || null : null;
  /* os.go 要的是不带开头斜杠的地址（system/route.js 的 go 自己加），带了就成了 //curate/…，浏览器当成别的网站拒掉。翻到下一场换掉这一条，后退回到列表 */
  const onward = () => os.go((next ? href(next) : prev ? href(prev) : close).slice(1), { replace: true });
  const act = (fn) => run(async () => { if ((await fn()) !== false) onward(); });
  const w0 = wall(e.start, e.tz), w1 = e.end ? wall(e.end, e.tz) : null;
  const span = clock(w0) + (w1 ? " – " + (w1.key === w0.key ? "" : dayLabel(w1) + " ") + clock(w1) : "") + " " + gmt(e.start, e.tz);
  const common = c.places.some((p) => placeKey(p) === placeKey(e.place));
  /* pol: the cover is a file the city keeps, shown by the address os.file gives, or a picture's address elsewhere */
  const pic = api.coverOf(e), kept = useFile(os, pic && pic.cid, pic && pic.type), cover = (pic && pic.url) || kept;
  const step = (x, label, icon) => (x ? <a className="cu-ib" href={href(x)} aria-label={label} title={label}><Ico name={icon} size={18} /></a>
    : <button type="button" className="cu-ib" disabled aria-label={label}><Ico name={icon} size={18} /></button>);
  return (
    <aside className="cu-drawer" aria-label={nameOf(e)}>
      <div className="cu-dbar">
        <a className="cu-ib" href={close} aria-label={t("关闭")} title={t("关闭")}><Ico name="x" size={18} /></a>
        {e.trash ? null : <>
          <button type="button" className="cu-b sm ghost" onClick={() => api.copyLink(e)}><Ico name="link" size={16} />{t("复制链接")}</button>
          <a className="cu-b sm ghost" href={"/events/" + e.id + "?from=" + encodeURIComponent((close + "/" + e.id).slice(1))}>{t("活动页面")}<Ico name="open" size={16} /></a>
        </>}
        <span className="grow" />
        {step(prev, t("上一场"), "up")}{step(next, t("下一场"), "down")}
      </div>
      <div className="cu-dbody">
        {cover ? <img className="cu-cover" src={cover} alt="" draggable={false} /> : <span className="cu-cover" style={{ "--h": hueOf(e) }} aria-hidden="true" />}
        <div><h2 className="cu-dtitle" dir="auto">{nameOf(e)}</h2><div className="cu-marks"><Tags e={e} review />{renderSlot ? renderSlot("curate.row", owners("row:" + e.id, () => ({ sub: e.id }))) : null}</div></div>
        {e.src ? <p className="cu-note src">{t("来自 {from} · {group}", { from: e.src.from, group: e.src.group })}{e.src.url ? <> <a href={e.src.url} target="_blank" rel="noopener">{t("在来源处查看")}</a></> : null}</p> : null}
        <dl className="cu-dl cu-dhosts">
          <dt>{t("主办")}</dt>{e.trash || e.archived ? <dd className="cu-inline">{e.src ? null : <Raw html={sigil(e.host, 20)} />}{hostName(os, e)}</dd>
            /* 收进来的一场：上面一行是那边的主办，下面能审的人加、减本城的主办（ev/hosts；名单空着时由能审的人代管，#456） */
            : <dd>{e.src ? <span className="cu-inline">{hostName(os, e)}</span> : null}<Hosts {...{ os, api, c, e, run }} /></dd>}
        </dl>
        <div className="cu-facts">
          <div className="cu-fact"><DateTile e={e} /><span><b>{dayLabel(w0)}</b><span className="m">{span}</span></span></div>
          {e.place ? <div className="cu-fact"><span className="cu-ico"><Ico name="pin" size={19} /></span><span className="cu-inline" dir="auto"><b>{e.place}</b>{common ? <i className="cu-tag">{t("常用地点")}</i> : null}</span></div> : null}
        </div>
        <dl className="cu-dl">
          {e.src ? <><dt>{t("收入", { $ctx: "标题：谁、什么时候把这一场从外面收进城的日历" })}</dt><dd>{e.autoBy ? t("自动收入 · {name} 开启", { name: os.name(e.autoBy) }) : os.name(e.by)} · {when(e.at)}</dd></> : null}
          <dt>{t("日历范围")}</dt><dd>{SCOPES()[e.scope]}</dd>
          {e.reviewBy && !e.src ? <><dt>{e.review === "ok" ? t("通过", { $ctx: "标题：谁、什么时候让这一场进了城的日历" }) : e.everListed ? t("撤回", { $ctx: "标题：谁、什么时候把这一场从城的日历上撤回" }) : t("驳回", { $ctx: "标题：谁、什么时候驳回了这一场" })}</dt><dd>{os.name(e.reviewBy)} · {when(e.reviewAt)}</dd></> : null}
          {e.review === "no" && e.why ? <><dt>{t("理由")}</dt><dd dir="auto">{e.why}</dd></> : null}
          {e.trash ? <><dt>{t("删除", { $ctx: "标题：谁、什么时候删除了这一场" })}</dt><dd>{os.name(e.trash.by)} · {when(e.trash.at)}</dd></> : null}
        </dl>
        {e.archived ? <p className="cu-note src">{t("这场活动来自旧版，主办还没有升级，保持旧版的审核结果。")}</p> : null}
        {renderSlot ? <div className="cu-slot">{renderSlot("curate.review", owners("review:" + e.id + ":" + c.id, () => ({ sub: e.id, city: c.id })))}</div> : null}
        {e.about ? <section className="cu-about"><h3>{t("介绍")}</h3><p className="cu-bio" dir="auto">{e.about}</p></section> : null}
        <div className="cu-actions">
          {stepsOf(api, c, e).map((s) => <button key={s.key} type="button" className={"cu-b " + (s.main ? "primary" : "ghost")} onClick={act(() => s.run([e]))}>{s.icon ? <Ico name="check" size={18} /> : null}{s.label}</button>)}
          {e.trash || e.archived ? null : <><span className="grow" />
            <button type="button" className="cu-b danger" onClick={() => api.trash(c, e)}>{t("删除", { $ctx: "按钮：删除这一场活动，各个应用都不再显示，可以在「已删除」里恢复" })}</button></>}
        </div>
        {/* pol: no 「发送至本城」 under the actions: a review only ever goes to the city it is made in, so the line told nothing (as 活动 dropped its own) */}
      </div>
    </aside>
  );
}

/* ---------- 已删除：删除了的活动各个应用都不再显示，只列在这里，删得近的在前；恢复就回到删之前的样子（待审、日历、已驳回） ---------- */
function Trash({ os, api, c, base, run, owners, item, bin }) {
  const sel = bin.find((e) => e.id === item) || null;
  const pick = usePick(bin, "trash");
  const title = t("已删除", { $ctx: "策展的一区：删除了的活动，各个应用都不再显示，可以恢复" });
  return (
    <>
      <Head title={title} />
      <div className="cu-split" data-item={sel ? "1" : ""}>
        <div className="cu-listcol">{bin.length ? <><div className="cu-card cu-flush">
          <ListHead pick={pick}>{t("{n} 场已删除", { n: bin.length })}</ListHead>
          <ul className="cu-rows cu-inbox">{bin.map((e) => <Row key={e.id} {...{ os, api, c, run, e, pick }} href={base + "/trash/" + e.id} on={sel?.id === e.id} tags={<Tags e={e} />} />)}</ul>
        </div><Bulk {...{ api, c, run, pick }} /></> : <p className="cu-empty">{t("暂无已删除的活动")}</p>}</div>
        {sel ? <Drawer {...{ os, api, c, run, e: sel, list: bin, base, section: "trash", owners, renderSlot: null }} /> : null}
      </div>
    </>
  );
}

/* ---------- 地点：常用地点写着用过几次；主办们写过、还不是常用地点的列出来，一键加进来。每个地点都能去地图上找 ---------- */
function Places({ os, api, c, run, evs, owners, renderSlot }) {
  const [text, setText] = useState("");
  const counts = useMemo(() => placeCounts(evs), [evs]);
  const used = (p) => counts.find((x) => x.key === placeKey(p))?.n || 0;
  const more = counts.filter((x) => !c.places.some((p) => placeKey(p) === x.key)).slice(0, 8);
  const add = run(async () => { const v = text.trim(); if (!v) return; await api.addPlace(c, v); setText(""); });
  return (
    <>
      <Head title={t("地点", { $ctx: "策展的一区：这座城的常用地点" })} sub={t("新建活动时可从中选择")} />
      <div className="cu-card cu-flush">
        {c.places.length ? <ul className="cu-rows cu-pad">{c.places.map((p) => (
          <li key={p}><span className="cu-ico"><Ico name="pin" size={19} /></span><span className="grow" dir="auto"><b>{p}</b><span className="m">{used(p) ? t("已使用 {n} 次", { n: used(p) }) : t("尚未使用")}</span></span>
            {renderSlot ? renderSlot("curate.place", owners("place:" + c.id + ":" + p, () => ({ sub: p, city: c.id }))) : null}
            {mapLinks(p).length ? <button type="button" className="cu-b sm ghost" onClick={() => openMap(os, p, mapLinks(p))}><Raw html={MAP_ICON} />{t("地图")}</button> : null}
            <button type="button" className="cu-b sm ghost" aria-label={t("移除「{place}」", { place: p })} onClick={run(() => api.removePlace(c, p))}><Ico name="x" size={16} /></button></li>))}</ul>
          : <p className="cu-empty">{t("暂无常用地点")}</p>}
        <form className="cu-bar cu-add" onSubmit={(ev) => { ev.preventDefault(); add(); }}>
          <input className="field grow" value={text} maxLength={80} placeholder={t("添加地点")} aria-label={t("添加地点")} onChange={(ev) => setText(ev.target.value)} />
          <button type="submit" className="cu-b sm primary" disabled={!text.trim()}><Ico name="plus" size={16} />{t("添加", { $ctx: "按钮：加一个常用地点" })}</button>
        </form>
      </div>
      {more.length ? <div className="cu-card">
        <h3>{t("主办填写过的地点")}</h3>
        <ul className="cu-rows">{more.map((x) => (
          <li key={x.key}><span className="grow" dir="auto"><b>{x.name}</b><span className="m">{t("已填写 {n} 次", { n: x.n })}</span></span>
            {mapLinks(x.name).length ? <button type="button" className="cu-b sm ghost" onClick={() => openMap(os, x.name, mapLinks(x.name))}><Raw html={MAP_ICON} />{t("地图")}</button> : null}
            <button type="button" className="cu-b sm" onClick={run(() => api.addPlace(c, x.name))}>{t("添加")}</button></li>))}</ul>
      </div> : null}
    </>
  );
}

/* ---------- 记录：凭策展的权限签过的，按类别筛 ---------- */
const KINDS = () => ({ review: t("审核", { $ctx: "记录的类别：通过、驳回、撤回活动" }), lead: t("指派", { $ctx: "记录的类别：指派活动管理者" }), place: t("地点", { $ctx: "记录的类别：常用地点" }), src: t("收入的活动", { $ctx: "记录的类别：从外面收进城的日历的活动" }), trash: t("删除与恢复") });
function Log({ os, api, c, w }) {
  const [f, setF] = useState("all");
  const all = useMemo(() => api.logOf(c, w), [c, w]);
  const [limit, setLimit] = useState(200);
  const text = (x) => x.kind === "review" ? (x.ok ? t("通过「{title}」", { title: x.title })
      : x.off ? (x.why ? t("撤回「{title}」：{why}", { title: x.title, why: x.why }) : t("撤回「{title}」", { title: x.title }))
      : x.why ? t("驳回「{title}」：{why}", { title: x.title, why: x.why }) : t("驳回「{title}」", { title: x.title }))
    : x.kind === "lead" ? (x.who ? t("指派 {name} 管理「{title}」", { name: os.name(x.who), title: x.title }) : t("取消「{title}」的活动管理者", { title: x.title }))
    : x.kind === "place" ? t("修改常用地点，现有 {n} 个", { n: x.n })
    : x.kind === "trash" ? (x.on ? t("删除「{title}」", { title: x.title }) : t("恢复「{title}」", { title: x.title }))
    : t("从 {from} 收入「{title}」", { from: [x.from, x.group].filter(Boolean).join(" · "), title: x.title });
  const kinds = Object.entries(KINDS()).map(([k, label]) => [k, label, all.filter((x) => x.kind === k).length]).filter(([, , n]) => n);
  /* pol: each number once. With one kind there is nothing to pick between: no chips, the count by the title, no kind on each row */
  const many = kinds.length > 1;
  const shown = all.filter((x) => !many || f === "all" || x.kind === f);
  const chips = [["all", t("全部"), all.length], ...kinds];
  return (
    <>
      <Head title={t("记录", { $ctx: "策展的一区：凭策展的权限签过的记录" })} sub={many || !all.length ? null : t("{n} 条", { n: all.length })} />
      {many ? <div className="cu-chips">{chips.map(([k, label, n]) => (
        <button key={k} type="button" className={"cu-chip" + (f === k ? " on" : "")} aria-pressed={f === k} onClick={() => setF(k)}>{label}<i>{fmt.number(n)}</i></button>))}</div> : null}
      {shown.length ? <div className="cu-card cu-flush"><ul className="cu-rows cu-pad">{shown.slice(0, limit).map((x) => (
        <li key={x.id}><Raw html={sigil(x.by, 28)} /><span className="grow"><b>{os.name(x.by)}</b><span className="m cu-wrap" dir="auto">{text(x)}</span></span>
          <span className="cu-logwhen">{fmt.ago(x.at)}</span>{many && f === "all" ? <i className="cu-tag">{KINDS()[x.kind]}</i> : null}
          <span className="cu-ok" title={t("签名已验证")} aria-label={t("签名已验证")}><Ico name="check" size={16} /></span></li>))}</ul></div>
        : <p className="cu-empty">{t("暂无记录")}</p>}
      {shown.length > limit ? <button type="button" className="cu-fold" onClick={() => setLimit(limit + 200)}>{t("再显示 {n} 条", { n: Math.min(200, shown.length - limit) })}<Ico name="down" size={16} /></button> : null}
    </>
  );
}
