/* 档案馆的界面（React）。index.js 管记录和动作（算现状、签名、贴到城、弹出的纸），这里只管画：
   记录变了、换了城，只重画变了的那几块；添加框里写了一半的字、评论、搜索框里的字、正在改的标题都留着。
   首页是一张列表（shelf.tsx）：有素材的活动和这座城的专题同一种行，按月分组，顶上搜索素材和转写稿。
   一场活动、一个专题是同一种页面（这里的 Channel 画页头，sections.tsx 按种类分节）。一件素材、一个人的页面照旧。
   样子照这座城别的应用：同一条顶栏、同一套按钮和分段、同一种卡片。 */
import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { bindSay, sigil, cityMark } from "../../v02/lib/ui.js";
import { CHEVRON } from "../../v02/lib/frame.js";
import { useTick, Editable, Raw } from "../../v02/lib/live.jsx";
import { wall, weekday, clock as hourOf, zoneOk } from "./lib/ev.js";
import { zoneSuffix } from "../../v02/ui/zone-picker";
import { hostOf, linkParts } from "./lib/arc.js";
import { bars, clock, locate, speaker, trLines, langFor } from "./lib/tape.js";
import { paragraphs, gapOf } from "./lib/flip.js";
import { domain, fmt, locale } from "../../v02/lib/i18n.js";
import { goLabel } from "../../v02/lib/city-off.js";
import { useFile, useFileState } from "../../v02/file.tsx";
import { Pic } from "./pic.tsx";
import { Home, KindIcon, nameOf } from "./shelf.tsx";
import { ChanBody } from "./sections.tsx";
import { AddSheet } from "./add.tsx";
import { TidyFooter } from "./tidy-footer.tsx";
import { DeckEdit } from "./deck-edit.tsx";
import { SharerName, SharerPick } from "./sharer.tsx";
import { Unsent } from "../../v02/unsent.tsx";

const t = domain("archive");

const ICON = {
  arrow: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2 8h11M9 4l4 4-4 4" fill="none" stroke="currentColor" stroke-width="1.4"/></svg>',
  link: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M6.5 9.5l3-3M7.2 4.8l1.1-1.1a2.6 2.6 0 0 1 3.7 3.7l-1.1 1.1M8.8 11.2l-1.1 1.1a2.6 2.6 0 0 1-3.7-3.7l1.1-1.1" fill="none" stroke="currentColor" stroke-width="1.3"/></svg>',
  lock: '<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="3.5" y="7" width="9" height="6.5" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M5.5 7V5.2a2.5 2.5 0 0 1 5 0V7" fill="none" stroke="currentColor" stroke-width="1.4"/></svg>',
  plus: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>',
};

/* 别人的钟快一点，也不说「几分钟后」 */
const ago = (at) => fmt.ago(Math.min(at, Date.now()));
/* 句子里的数字加粗：排好的句子里找到那个数，包进 <b> */
const Bold = ({ text, n }) => {
  const x = [fmt.number(n), String(n)].find((v) => text.includes(v));
  if (!x) return text;
  const i = text.indexOf(x);
  return <>{text.slice(0, i)}<b>{x}</b>{text.slice(i + x.length)}</>;
};

/* 侧栏、一个人的页面上，频道的颜色跟它是哪一种、谁能放 */
const visOf = (c) => (c.kind === "channel" ? c.status : c.kind);
const ID = /^[0-9a-f]{64}$/;
/* 文字素材行内改的上限：添加时不限长，一场讲座的转录稿就有几万字。上限太小，改一个字就会被截断再自动存上 */
const TEXT_MAX = 200000;
/* 每一条历史滚到了哪（按 route 给每一条的编号记）：后退回来接着看，不从顶上重新找 */
const seenY = new Map();
/* 一件素材的地址：从频道里点开的带着这个频道（/archive/c/<频道>/b/<素材>），返回、上一件下一件都按它 */
const blockHref = (id, chan) => (chan ? "/archive/c/" + chan + "/b/" + id : "/archive/b/" + id);
/* 日期小方块：活动的页头（月份一条窄带，下面是几号）；专题是一个记号 */
function DateTile({ e }) {
  const w = wall(e.start, e.tz), day = Date.UTC(w.y, w.mo - 1, w.d);
  const f = (o) => new Intl.DateTimeFormat(locale(), { ...o, timeZone: "UTC" }).format(day);
  return <span className="ar-datetile" aria-label={f({ month: "long", day: "numeric" })}><span>{f({ month: "short" })}</span><b>{w.d}</b></span>;
}
const TopicTile = () => <span className="ar-datetile topic"><KindIcon k="shelf" /></span>;

export function ArchiveView({ os, sub, api }) {
  const tick = useTick(os, ["arc/*", "ev/*", "id/*", "name/*", "tape/flip"], { also: [api.onChange] });
  const parts = (sub || "").split("/");
  /* 像 Are.na：从一场活动、一个专题里点开一件素材，是在那一页里看它 */
  const inChan = parts[0] === "c" && parts[2] === "b" && ID.test(parts[1]) ? parts[1] : "";
  const [kind, id] = inChan ? ["b", parts[3]] : parts;
  /* 最上一层是首页：左上角回桌面。再往里一层（一场、一件、一个人），左上角是返回 */
  const root = !kind;
  const [pref, setPrefState] = useState(api.pref);
  const setPref = (k, v) => { api.setPref(k, v); setPrefState({ ...api.pref }); };
  const w = useMemo(() => api.world(), [tick]);
  /* 换了一页：点进来的从顶上看起，后退回来的回到原来滚到的地方 */
  const frame = useRef(null);
  useLayoutEffect(() => {
    const f = frame.current, k = history.state?.key;
    f.scrollTop = (k && seenY.get(k)) || 0;
    const on = () => { if (k) seenY.set(k, f.scrollTop); };
    f.addEventListener("scroll", on, { passive: true });
    return () => f.removeEventListener("scroll", on);
  }, [sub]);
  /* 看一个活动频道（或者在它里面看一件素材）时订这一场（见 index.js 的 relook） */
  const lookAt = kind === "c" && ID.test(id || "") ? id : inChan;
  useLayoutEffect(() => { api.look(lookAt); return () => api.look(""); }, [lookAt]);

  /* 返回：点进来的，退一步回到原处（滚到的地方还在）；直接打开的（分享来的链接），换成上一级，
     不新开一页：新开的话上一级的返回又会退回这一页，来回打转出不去 */
  const back = () => {
    if (history.state?.from) { history.back(); return; }
    const first = kind === "b" ? w.blocks.get(id)?.in[0]?.chan : "";
    os.go(inChan ? "archive/c/" + inChan : first ? "archive/c/" + first : "archive", { replace: true });
  };
  const backRef = useRef(back);
  backRef.current = back;
  /* Esc：在输入框里不交给桌面（不然一按就回了桌面，写了一半的字也没了）：搜索框里有字照常清空，别的停下不写；
     里面一层退一步，像 Are.na 关掉一件素材；最上一层才交给桌面回桌面。弹出的纸开着时由纸自己管 */
  useEffect(() => {
    const onKey = (e) => {
      if (e.key !== "Escape" || e.defaultPrevented || document.querySelector(".sheet-wrap, .k-wrap")) return;
      const field = e.target.closest?.("input, textarea, select, [contenteditable]");
      if (field) { e.stopPropagation(); if (!(field.type === "search" && field.value)) field.blur(); return; }
      if (root) return;
      e.preventDefault();
      backRef.current();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [root]);
  /* 点的正是刚才来的那一页（素材页上那个频道、频道页上的作者）：当成返回，回到原处，历史也不越叠越长 */
  const toFrom = (e) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const a = e.target.closest?.("a[href]");
    if (a && !a.target && history.state?.from && a.getAttribute("href") === history.state.from) { e.preventDefault(); history.back(); }
  };

  const run = (fn) => async () => { try { await fn(); } catch (x) { os.toast(x.message, true); } };
  /* 「选择」的时候底边是选择那一条，「添加素材」那个粘在底边的键让开 */
  const [picking, setPicking] = useState(false);
  const p = { os, api, w, pref, setPref, run, back, setPicking };
  /* 每一页按地址起 key：换到别的活动、专题、素材，整页重来，不把上一页正在改的字段带过去 */
  const c = api.here();
  const page = kind === "c" ? <Channel key={"c/" + id} {...p} id={id} />
    : kind === "b" ? <Block key={"b/" + id} {...p} id={id} inChan={inChan} />
    : kind === "u" ? <Person key={"u/" + id} {...p} id={id} />
    : <Home key="home" os={os} api={api} w={w} canNew={!c || !!c.member} />;
  /* 「添加素材」（#489 的那张纸，api.openAdd）：首页、活动页、专题页上都有，能往某处添加的人才有；
     在一场、一个专题里点的，去处就是这里（能往这里添加的话）。电脑上在顶栏右边，手机上粘在底边。一件素材的页上没有 */
  const chan = kind === "c" ? w.chans.get(id) : null;
  const addHere = chan && api.canAdd(chan, w) ? chan.id : undefined;
  const canAddSome = useMemo(() => api.canAddSome(w), [w]);
  const add = kind !== "b" && kind !== "u" && (addHere || canAddSome) ? () => api.openAdd(addHere) : null;
  /* 开着的那张纸记在 index.js（api.adding）：换页、记录进来重画都不丢托盘 */
  const adding = api.adding();
  /* 顶栏和别的应用一样：左上角、应用名、在哪座城，右边是这里最常做的事。应用名不是链接：点标题不会把人送回首页 */
  /* 顶栏放不下（窄屏、长的语言）时，「添加素材」只留加号：量实际宽度，不按语言猜 */
  const bar = useRef(null);
  useLayoutEffect(() => {
    const b = bar.current;
    /* 先让每一样都按本来的宽度排（measure），放不下才收起「添加素材」的字；应用名和城名宁可不截断 */
    const fit = () => { b.classList.remove("tight"); b.classList.add("measure"); const over = b.scrollWidth > b.clientWidth + 1; b.classList.remove("measure"); b.classList.toggle("tight", over); };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(b);
    return () => ro.disconnect();
  }, [c?.id, c?.name, root, !!add]);
  return (
    <div className="frame ar-frame" ref={frame} onClick={toFrom}>
      <header className="ar-bar" ref={bar}>
        {root ? <button type="button" className="home" data-home="" aria-label={t("返回桌面")}><Raw html={CHEVRON} /></button>
          : <button type="button" className="home ghost" aria-label={t("返回", { $ctx: "按钮：回到上一页" })} onClick={back}><Raw html={CHEVRON} /></button>}
        <h1>{os.title()}</h1>
        {c ? <span className="ar-city"><Raw html={cityMark(c, 18)} />{c.name}</span> : null}
        <span className="grow" />
        {add ? <button type="button" className="ar-add-b" data-add={addHere || ""} onClick={add}><Raw html={ICON.plus} /><span>{t("添加素材")}</span></button> : null}
      </header>
      <div className={add && !picking ? "ar has-fab" : "ar"}>
        {page}
        {add && !picking ? <div className="ar-fab"><button type="button" className="btn primary" data-add={addHere || ""} onClick={add}><Raw html={ICON.plus} />{t("添加素材")}</button></div> : null}
      </div>
      {adding ? <AddSheet key={adding.n} api={api} w={w} dest={adding.dest} onClose={api.closeAdd} onSee={(to) => { api.closeAdd(); os.go("archive/c/" + to); }}
        footer={(tray) => <TidyFooter api={api} w={w} {...tray} />} /> : null}
    </div>
  );
}

/* ---------- 零件 ---------- */
/* 页头：上一级是一行小字链接；标题；标题下一行是谁能放的小标记和几项数；介绍；右边（手机上是下面）是这一页能做的事 */
function Head({ up, title, date, meta, about, children }) {
  return (
    <header className="ar-head">
      <div className="ar-head-main">
        {up && up.length ? <nav className="ar-up">{up.map((u, i) => <Fragment key={i}>{i ? <span aria-hidden="true">/</span> : null}<a href={u.href}>{u.label}</a></Fragment>)}</nav> : null}
        <div className="ar-title-row">{date}<h2 className="ar-title">{title}</h2></div>
        {meta ? <div className="ar-meta">{meta}</div> : null}
        {about}
      </div>
      {children ? <div className="ar-act">{children}</div> : null}
    </header>);
}
/* 一行里的几项数，中间用圆点隔开。圆点跟着后面那一项走：折行时不会把圆点留在上一行末尾 */
const Meta = ({ items }) => items.filter((x) => x !== null && x !== false && x !== undefined && x !== "").map((x, i) => <span key={i} className="ar-mi">{i ? <span className="ar-dot-sep" aria-hidden="true">·</span> : null}{x}</span>);
const Kv = ({ rows }) => <dl className="ar-kv">{rows.filter(Boolean).map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>;
/* 几个里挑一个：和活动的「即将 / 过去 / 月历」同一种分段 */
const Seg = ({ items, on, pick, label }) => (
  <div className="ar-seg" role="group" aria-label={label}>{items.map(([k, n]) => <button type="button" key={k} className={k === on ? "on" : ""} aria-pressed={k === on} onClick={() => pick(k)}>{n}</button>)}</div>);

/* 说一句：回车提交。bindSay 只绑一次，提交时拿最新的 onSay */
function Say({ onSay }) {
  const ref = useRef(null), say = useRef(onSay);
  say.current = onSay;
  useLayoutEffect(() => { const n = ref.current; if (!n.isContentEditable) bindSay(n, (x) => say.current(x)); }, []);
  return <div ref={ref} className="ar-say" data-say="" data-ph={t("输入内容，按回车发送")} />;
}

/* ---------- 格子（一个人的页面上） ---------- */
/* pick：在「选」的时候点一下是选中、不是打开；on：选中了 */
function BlockCell({ os, api, b, pick, on, chan }) {
  const lp = b.kind === "link" ? linkParts(b) : null;
  const box = b.kind === "image" && b.pic ? <Pic api={api} b={b} alt={b.title} loading="lazy" draggable={false} />
    : b.kind === "link" ? <div className={"ar-link" + (b.pic ? " pic" : "")}>{b.pic ? <Pic api={api} b={b} className="ar-link-i" alt="" loading="lazy" draggable={false} /> : null}<span className="ar-link-h"><Raw html={ICON.link} />{b.site || lp.host}</span><span className="ar-link-t">{lp.main}</span></div>
    : b.kind === "qa" ? <div className="ar-qa"><span className="ar-qa-t">{b.body || b.title}</span><span className="ar-qa-m">{"▲ " + b.ups + (b.done ? " · " + t("已答") : "")}</span></div>
    : b.kind === "audio" ? <AudioCell api={api} b={b} />
    : b.kind === "file" ? <div className="ar-deck ar-file">{b.pic ? <Pic api={api} b={b} alt={b.title} loading="lazy" draggable={false} /> : <span className="ar-deck-t">{b.title}</span>}<span className="ar-deck-n">{[api.docLabel(b), t("{n} 页", { n: b.pages })].join(" · ")}</span></div>
    : b.kind === "deck" ? <div className="ar-deck">{b.pic ? <Pic api={api} b={b} alt={b.title} loading="lazy" draggable={false} /> : <span className="ar-deck-t">{b.title}</span>}<span className="ar-deck-n">{[t("{n} 页", { n: b.pages }), api.deckDur(b) ? clock(api.deckDur(b)) : ""].filter(Boolean).join(" · ")}</span></div>
    : <div className="ar-text">{b.body || b.title}</div>;
  const toggle = pick ? (e) => { e.preventDefault(); pick(b.id); } : undefined;
  /* 格子下面两行：名字（文字素材的名字就是它的第一行，已经在格子里了，不再写一遍），分享者（#515，不写添加者）、什么时候 */
  const name = b.kind === "text" ? "" : b.kind === "link" ? "" : b.title || (b.kind === "image" ? t("图片") : "");
  return (
    <a className={"ar-cell ar-block k-" + b.kind + (pick ? " picking" : "") + (on ? " on" : "") + (b.state === "hide" ? " hid" : "")} href={blockHref(b.id, chan)} onClick={toggle} aria-pressed={pick ? !!on : undefined}>
      <div className="ar-box">{box}{b.state === "hide" ? <span className="ar-hid">{t("已隐藏")}</span> : null}{pick ? <span className="ar-check" aria-hidden="true" /> : null}</div>
      <div className="ar-cap">{name ? <span className="t">{name}</span> : null}<span className="h">{b.private ? <Mine /> : null}{b.archived ? <Old /> : null}{api.sharerName(b.sharer) + " · " + ago(b.at)}<Unsent pending={!!b.pending} /></span></div>
    </a>);
}

/* pol: the mark on what the city keeps from V0.2 for an author who has not upgraded yet (b.archived) */
const Old = () => { const why = t("本城从旧版保留下来的内容，作者升级后由作者自己接管"); return <small className="ar-tag" title={why}>{t("旧版", { $ctx: "小标记：本城从旧版保留下来的素材、评论" })}</small>; };

/* 不公开的小记号 */
const Mine = () => <span className="ar-mine" title={t("不公开")}><Raw html={ICON.lock} /><span className="sr">{t("不公开")}</span></span>;

function ChanCell({ os, c }) {
  return (
    <a className={"ar-cell ar-chan vis-" + visOf(c)} href={"/archive/c/" + c.id}><div className="ar-box">
      <div className="ar-chan-t">{c.title || t("未命名")}</div>
      <div className="ar-chan-f"><Meta items={[<b className="ar-chan-by">{c.byName || os.name(c.by)}</b>, t("{n} 件", { n: c.list.length }), ago(c.updated)]} /></div>
    </div></a>);
}

const NewCell = ({ label, onClick }) => <button type="button" className="ar-cell ar-new" onClick={onClick}><div className="ar-box"><Raw html={ICON.plus} /><span>{label}</span></div></button>;
/* 仅协调者可添加的专题里能放整场活动、整个专题：手上有这样的专题时，页上多一个「收入专题」 */
const setsOf = (api, w) => [...w.chans.values()].filter((x) => x.kind === "set" && api.canAdd(x, w));

/* ---------- 页面 ---------- */
/* 一场活动、一个专题（同一种页面）。页头：日期小块（专题是记号）、名称、一行（活动：周几、时刻、地点；专题：「专题」、谁能添加、主人）；
   活动的长简介不摆在这里（去「活动页面」看），专题的简介照旧，主人能改。下面按种类分节（sections.tsx）。
   「选择」（制作海报、生成纪要）、已隐藏、不公开的锁、主人改名改简介、改谁能添加、「收入专题」都在 */
function Channel({ os, api, w, id, run, setPicking }) {
  /* 选：选几件素材做成海报、纪要。null 是没在选 */
  const [sel, setSelState] = useState(null);
  const setSel = (v) => { setSelState(v); setPicking(!!v); };
  useEffect(() => () => setPicking(false), []);
  const c = w.chans.get(id);
  if (!c) return <p className="ar-none">{ID.test(id) ? t("正在载入…") : t("活动或专题不存在")}</p>;
  const e = c.kind === "event" ? c.ev : null;
  const mine = c.by === api.me && !e, add = api.canAdd(c, w);
  const save = (key) => async (v) => { try { await api.edit("c", c.id, key, v); return true; } catch (x) { return x.message; } };
  const inSets = c.in.map((x) => w.chans.get(x.chan)).filter(Boolean);
  const pick = sel ? (bid) => setSel(((cur) => { const n = new Set(cur); n.has(bid) ? n.delete(bid) : n.add(bid); return n; })(sel)) : undefined;
  const blocks = c.list.filter((x) => x.block).map((x) => w.blocks.get(x.block)).filter((b) => api.seen(w, b));
  const hidden = blocks.filter((b) => b.state === "hide").length;
  const who = c.kind === "set" ? t("仅协调者可添加") : c.status === "open" ? t("所有人可添加") : t("仅创建者可添加");
  const title = mine ? <Editable as="span" className="ar-title-in" data-edit="title" value={c.title} onSave={save("title")} ph={t("专题名称")} max={80} /> : c.title || t("未命名");
  /* 活动：周几、时刻（活动所在地的）、地点. The time is in the event's zone, followed by (GMT…) when the device's differs, as 活动 writes it */
  const at = e ? wall(e.start, e.tz) : null;
  const meta = <Meta items={e ? [weekday(at.wd) + " " + hourOf(at) + (zoneOk(e.tz) ? zoneSuffix(e.tz, e.start) : ""), e.place || null, hidden ? <span className="ar-hid-n">{t("已隐藏 {n}", { n: hidden })}</span> : null]
    : [t("专题"), who, <a href={"/archive/u/" + c.by}>{os.name(c.by)}</a>, mine && api.localOnly(c.id) ? <span className="chip sm">{t("仅存于本机")}</span> : null,
      hidden ? <span className="ar-hid-n">{t("已隐藏 {n}", { n: hidden })}</span> : null]} />;
  const about = e ? null : mine ? <Editable as="p" className="ar-about" data-edit="about" value={c.about} onSave={save("about")} ph={t("专题简介")} max={400} multi />
    : c.about ? <p className="ar-about">{c.about}</p> : null;
  const has = blocks.length || c.list.some((x) => x.sub);
  return <>
    <header className="ar-ev-head">
      {e ? <DateTile e={e} /> : <TopicTile />}
      <div className="ar-ev-main">
        <h2 className="ar-title">{title}</h2>
        <div className="ar-ev-meta">{meta}</div>
        {inSets.length ? <div className="ar-ev-meta">{t("收入于")} {inSets.map((s, i) => <Fragment key={s.id}>{i ? t("、", { $ctx: "并列的几个名字之间的分隔号" }) : ""}<a href={"/archive/c/" + s.id}>{s.title}</a></Fragment>)}</div> : null}
        {about}
      </div>
      <div className="ar-ev-act">
        {e ? <a className="btn" href={"/events/" + c.id}>{t("活动页面")}</a> : null}
        {c.kind === "channel" && mine ? <button className="btn" onClick={run(() => api.setStatus(c.id, c.status === "open" ? "closed" : "open"))}>{c.status === "open" ? t("改为仅本人可添加") : t("改为所有人可添加")}</button> : null}
        {c.kind !== "set" && setsOf(api, w).length ? <button className="btn" onClick={() => api.connect(c.id)}>{t("收入专题")}</button> : null}
        {add && blocks.length ? <button className={"btn" + (sel ? " on" : "")} aria-pressed={!!sel} onClick={() => setSel(sel ? null : new Set())}>{t("选择", { $ctx: "按钮：挑几件素材做成海报、纪要" })}</button> : null}
      </div>
    </header>
    <ChanBody api={api} w={w} c={c} pick={pick} sel={sel} />
    {has ? null : <p className="ar-none">{e ? t("本场活动暂无内容") : t("此专题暂无内容")}</p>}
    {sel ? <div className="ar-selbar"><span>{t("已选 {n}", { n: sel.size })}</span>
      <button type="button" className="ar-selgo" disabled={!sel.size} onClick={() => { api.makePoster(c.id, [...sel]); setSel(null); }}>{t("制作海报")}</button>
      {api.aiOn(w, c.id) || api.aiOff(w, c.id) ? <button type="button" className="ar-selgo" disabled={!sel.size} onClick={() => { api.makeMinutes(c.id, [...sel]); setSel(null); }}>{t("生成纪要")}</button> : null}
      <button type="button" className="ar-selno" onClick={() => setSel(null)}>{t("取消")}</button></div> : null}
  </>;
}

function Block({ os, api, w, id, inChan, back }) {
  const b = w.blocks.get(id);
  /* 在哪个频道里看它：上一件、下一件（换掉这一条历史，返回还是回到频道），左右方向键也行 */
  const ctx = inChan ? w.chans.get(inChan) : null;
  const seq = ctx ? ctx.list.filter((x) => x.block && api.seen(w, w.blocks.get(x.block))).map((x) => x.block) : [];
  const at = seq.indexOf(id);
  /* 图文稿的「编辑翻页」开着时不换素材（#506）：「上一件」「下一件」不可点，方向键也不动作，关掉编辑以后照旧 */
  const [locked, setLocked] = useState(false);
  const step = (d) => { const n = seq[at + d]; if (!locked && at >= 0 && n) os.go("archive/c/" + ctx.id + "/b/" + n, { replace: true }); };
  const stepRef = useRef(step);
  stepRef.current = step;
  useEffect(() => {
    const onKey = (e) => {
      if ((e.key !== "ArrowLeft" && e.key !== "ArrowRight") || e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
      /* 编辑翻页开着（.ar-ed）也不换：没保存的改动不能不问就丢（#506） */
      if (document.querySelector(".sheet-wrap, .k-wrap, .ar-ed") || e.target.closest?.("input, textarea, select, [contenteditable], [role=slider], audio")) return;
      e.preventDefault();
      stepRef.current(e.key === "ArrowLeft" ? -1 : 1);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);
  /* 早先放的链接还没有那一页的卡片：作者打开时补一次。
     钩子都放在下面几个提前返回之前：素材被删、还没取到时少调一个钩子，React 会把整个应用画成「页面无法显示」 */
  useEffect(() => { if (b && b.kind === "link" && b.by === api.me && b.state !== "drop" && api.seen(w, b)) api.fillCard(b); }, [b?.id]);
  if (!b) return <p className="ar-none">{t("素材不存在")}</p>;
  if (b.state === "drop") return <p className="ar-none">{t("此素材已删除")}</p>;
  if (!api.seen(w, b)) return <p className="ar-none">{t("素材不存在")}</p>;
  const me = api.me, mine = b.by === me, talk = w.comments.get(b.id) || [];
  /* 城里的素材，评论也贴到城里：只有居民能说；活动频道里的，能往里放的人也能说 */
  const canTalk = api.canTalk(w, b);
  const save = (key) => async (v) => { try { await api.edit("b", b.id, key, v); return true; } catch (x) { return x.message; } };
  const say = async (text) => {
    if (!text) return t("请先输入内容");
    try { await api.comment(b.id, text); return true; } catch (x) { return x.message; }
  };
  /* 分享者（#515）：居民点了去他的档案馆页面，写的名字带链接的点了打开链接；作者和协调者名字旁边多一个「编辑」，挑城里的人或者写一个名字 */
  const sharer = <span className="ar-sharer-v"><SharerName s={b.sharer} name={api.sharerName(b.sharer)} />
    {api.canShare(w, b) ? <SharerPick edit value={b.sharer} name={api.sharerName(b.sharer)} people={api.peopleOf(w, b)}
      onPick={async (s) => { try { await api.edit("b", b.id, "sharer", s); } catch (x) { os.toast(x.message, true); } }} /> : null}</span>;
  const lp = b.kind === "link" ? linkParts(b) : null;
  const pager = at >= 0 && seq.length > 1 ? <span className="ar-pager">
    <button type="button" aria-label={t("上一件", { $ctx: "按钮：频道里的上一件素材" })} disabled={locked || at === 0} onClick={() => step(-1)}><Raw html={CHEVRON} /></button>
    <span className="ar-pager-n">{fmt.number(at + 1) + " / " + fmt.number(seq.length)}</span>
    <button type="button" className="nx" aria-label={t("下一件", { $ctx: "按钮：频道里的下一件素材" })} disabled={locked || at === seq.length - 1} onClick={() => step(1)}><Raw html={CHEVRON} /></button></span> : null;
  const content = b.kind === "image" && b.pic ? <Pic api={api} b={b} alt={b.title} />
    : b.kind === "link" ? <div className={"ar-link big" + (b.pic ? " pic" : "")}>{b.pic ? <Pic api={api} b={b} className="ar-link-i" alt="" /> : null}<span className="ar-link-h"><Raw html={ICON.link} />{b.site ? b.site + " · " + lp.host : lp.host}</span><span className="ar-link-t">{lp.main}</span>{b.desc ? <span className="ar-link-d">{b.desc}</span> : null}<span className="ar-link-u">{b.url}</span><a className="btn primary" href={b.url} target="_blank" rel="noopener noreferrer">{t("打开 {host}", { host: lp.host })} <Raw html={ICON.arrow} /></a></div>
    : b.kind === "qa" ? <div className="ar-qa big"><span className="ar-qa-t">{b.body}</span><span className="ar-qa-m">{"▲ " + b.ups + (b.done ? " · " + t("已答") : "")}</span></div>
    : b.kind === "audio" ? <Player {...{ api, b, w }} />
    : b.kind === "deck" ? <DeckRead {...{ api, b, w }} onEditing={setLocked} />
    : b.kind === "file" ? <FileRead {...{ api, b }} />
    : mine ? <Editable as="div" className="ar-text big" data-edit="body" value={b.body} onSave={save("body")} ph={t("输入内容")} max={TEXT_MAX} multi />
    : <div className="ar-text big">{b.body}</div>;
  /* 在哪个频道里：侧栏顶上一行小字。从频道点进来的就是那个频道；直接打开的，是它所在的第一个 */
  const home = ctx || b.in.map((x) => w.chans.get(x.chan)).find(Boolean);
  /* 录音做成纪要放进哪个频道：活动的那个，没有就是第一个；设计助手用那个频道所在的城 */
  const minutesIn = (b.in.find((x) => w.chans.get(x.chan)?.kind === "event") || b.in[0])?.chan;
  return (
    <div className={"ar-bpage k-" + b.kind}><div className="ar-bview">{content}</div><aside className="ar-bside">
      {home || pager ? <nav className="ar-up ar-bnav">{home ? <a href={"/archive/c/" + home.id} className={"vis-" + visOf(home)}><Raw html={CHEVRON} />{home.title || t("未命名")}</a> : <span />}{pager}</nav> : null}
      {mine ? <Editable as="h2" className="ar-btitle" data-edit="title" value={lp ? lp.main : b.title} onSave={save("title")} ph={t("标题")} max={120} /> : b.title ? <h2 className="ar-btitle">{lp ? lp.main : nameOf(b, home)}</h2> : null}
      {b.kind === "text" || b.kind === "qa" || b.kind === "audio" || b.kind === "deck" ? null
        : mine ? <Editable as="p" className="ar-about" data-edit="body" value={b.body} onSave={save("body")} ph={t("说明")} max={1000} multi />
        : b.body ? <p className="ar-about">{b.body}</p> : null}
      {api.canMark(w, b) ? <div className="ar-seg ar-state" role="group" aria-label={t("可见范围")}>
        {b.private && !mine ? null : <Vis os={os} on={b.state === "open" && !b.private} run={() => api.mark(b.id, "open")}>{t("公开")}</Vis>}
        {b.private ? null : <Vis os={os} on={b.state === "hide"} run={() => api.mark(b.id, "hide")}>{t("隐藏")}</Vis>}
        {mine && ["text", "link", "image", "file"].includes(b.kind) ? <Vis os={os} on={!!b.private} run={() => api.mark(b.id, "mine")}>{t("不公开")}</Vis> : null}
        {api.canMark(w, b, "drop") ? <button type="button" className="ar-drop" onClick={() => api.askDrop(b.id, back)}>{t("删除…")}</button> : null}
      </div> : null}
      {b.private ? <p className="ar-who"><Mine />{mine ? t("仅本人和协调者可见") : t("仅作者和协调者可见")}</p> : null}
      {b.archived ? <p className="ar-who"><Old />{t("这件素材来自旧版，作者还没有升级，暂时不能修改、隐藏或删除。")}</p> : null}
      <div className="ar-btns"><button className="btn" onClick={() => api.connect(b.id)}>{t("添加到…", { $ctx: "按钮：把这件素材添加到别的活动或专题" })}</button>
        {b.kind === "audio" && minutesIn && (api.aiOn(w, minutesIn) || api.aiOff(w, minutesIn)) ? <button className="btn" onClick={() => api.makeMinutes(minutesIn, [b.id])}>{t("生成纪要")}</button> : null}</div>
      {b.kind === "audio" ? <DeckList {...{ api, b, w }} /> : null}
      <Kv rows={[[t("分享者"), sharer], [t("添加于"), <>{ago(b.at)}<Unsent pending={!!b.pending} /></>],
        b.url ? [t("来源"), <a href={b.url} target="_blank" rel="noopener noreferrer">{lp ? lp.host : hostOf(b.url)}</a>] : null]} />
      {b.from.length ? <details className="ar-score"><summary><Bold text={t("所用素材 {n} 件", { n: b.from.length })} n={b.from.length} /></summary>
        <div className="ar-from">{b.from.map((f) => { const x = w.blocks.get(f); return x && api.seen(w, x) ? <a key={f} href={"/archive/b/" + f}>{x.title || (x.kind === "image" ? t("图片") : (x.body || "").slice(0, 30))}</a> : null; })}</div></details> : null}
      <h3 className="ar-side-h">{t("所在活动和专题")}<span className="ar-sec-n">{b.in.length ? fmt.number(b.in.length) : ""}</span></h3>
      {b.in.length ? <div className="ar-ins">{b.in.map((x) => {
        const c = w.chans.get(x.chan);
        return c ? <a key={c.id} className={"ar-in vis-" + visOf(c)} href={"/archive/c/" + c.id}><b>{c.title || t("未命名")}</b><span>{c.byName || os.name(c.by)}</span></a> : null;
      })}</div> : <p className="ar-none-s">{t("未添加到活动或专题")}</p>}
      <h3 className="ar-side-h">{t("评论")}<span className="ar-sec-n">{talk.length ? fmt.number(talk.length) : ""}</span></h3>
      {talk.map((r) => <div key={r.id} className="ar-comment"><Raw html={sigil(r.by, 28)} /><div><div className="ar-comment-h"><a href={"/archive/u/" + r.by}>{os.name(r.by)}</a><span>{ago(r.at)}</span>{r.archived ? <Old /> : null}</div><p>{r.body.text}</p><Unsent pending={!!r.pending} /></div></div>)}
      {canTalk ? <Say onSay={say} /> : null}
    </aside></div>);
}

/* 「可见范围」里的一格：按着的不用再点；签名、发出去的时候不能再点 */
function Vis({ os, on, run, children }) {
  const [busy, setBusy] = useState(false);
  const go = async () => { if (on || busy) return; setBusy(true); try { await run(); } catch (x) { os.toast(x.message, true); } finally { setBusy(false); } };
  return <button type="button" className={on ? "on" : ""} aria-pressed={on} disabled={busy} onClick={go}>{children}</button>;
}

function Person({ os, api, w, id, pref, setPref }) {
  const chans = [...w.chans.values()].filter((c) => (c.kind === "channel" || c.kind === "set") && c.by === id).sort((a, b) => b.updated - a.updated);
  const mine = id === api.me, bio = api.bioOf(id);
  /* 这个人分享的素材（#515：按分享者，不按添加者） */
  const blocks = [...w.blocks.values()].filter((b) => b.sharer.by === id && api.seen(w, b)).sort((a, b) => b.at - a.at);
  const look = pref.person || "chans";
  return <>
    <Head title={os.name(id)} date={<span className="ar-avatar"><Raw html={sigil(id, 44)} /></span>}
      meta={<Meta items={[<span>{t("专题")} {t("{n} 个", { n: chans.length, $ctx: "信息栏：专题数" })}</span>, <span>{t("素材")} {t("{n} 件", { n: blocks.length })}</span>]} />}
      about={bio ? <p className="ar-about">{bio}</p> : null}>
      <a className="btn" href={"/@" + id.slice(0, 16)}>{mine ? t("你的园地") : t("园地", { $ctx: "按钮：去这个人的园地（个人主页）" })}</a>
    </Head>
    <div className="ar-tools"><Seg label={t("查看")} items={[["chans", t("专题")], ["blocks", t("素材")]]} on={look} pick={(v) => setPref("person", v)} /></div>
    <div className="ar-grid">{look === "blocks"
      ? blocks.map((b) => <BlockCell key={"b" + b.id} os={os} api={api} b={b} />)
      : [...(mine ? [<NewCell key="new" label={t("新建专题")} onClick={() => api.askChannel()} />] : []), ...chans.map((c) => <ChanCell key={"c" + c.id} os={os} c={c} />)]}</div>
    {look === "chans" && !chans.length && !mine ? <p className="ar-none">{t("暂无专题")}</p> : null}
    {look === "blocks" && !blocks.length ? <p className="ar-none">{t("暂无内容")}</p> : null}
  </>;
}

/* ---------- 录音 ---------- */
/* 格子：一条小波形和时长 */
function AudioCell({ api, b }) {
  const tp = api.tapeOf(b.take), w = tp ? bars(tp, 36) : [];
  return (
    <div className="ar-aud">
      <span className="ar-aud-w">{w.length ? w.map((v, i) => <i key={i} style={{ height: Math.round(10 + v * 90) + "%" }} />) : <em />}</span>
      <span className="ar-aud-d">{clock(b.dur || tp?.dur || 0)}</span>
    </div>);
}

/* 素材页：几段文件接着播；波形上是标的重点（红旗）和现场提的问题（琥珀点）；下面是转写稿，点一句就跳到那一秒。
   录的人能就地改字、给说话人起名字 */
function Player({ api, b, w }) {
  const tp = useMemo(() => api.tapeOf(b.take, w), [w]);
  const audio = useRef(null), after = useRef(null);
  const [n, setN] = useState(-1), [cur, setCur] = useState(0), [playing, setPlaying] = useState(false), [rate, setRate] = useState(1);
  /* pol: the part's file by its CID (os.file), and whether no one has it (a file V0.2 did not keep) */
  const shown = tp ? tp.parts.find((p) => p.n === n) || tp.parts[0] : null;
  const file = useFileState(api.os, shown?.file, shown?.mime || undefined);
  /* 从搜索结果里点的一句（地址上的 ?t=秒，不签名、不进记录）：停在那一句（对准、标出来、滚到眼前），不自己放。
     录音的记录还没到时等它到了再对准，只对准一次 */
  const want = useRef(Number(new URLSearchParams(location.search).get("t")) * 1000 || 0);
  const jump = useRef(0);
  useEffect(() => {
    const ms = want.current;
    if (!tp || !ms) return;
    want.current = 0;
    setCur(ms);
    /* 文件还没到这台设备上（没有段）也标出那一句；有段的把播放器对准它 */
    const L = locate(tp, ms);
    if (L) {
      after.current = { at: L.at, play: false };
      if (L.part.n !== (tp.parts.find((p) => p.n === n) || tp.parts[0])?.n) setN(L.part.n);
      else if (audio.current?.readyState >= 1) { audio.current.currentTime = L.at / 1000; after.current = null; }
    }
    jump.current = ms;
  }, [tp]);
  /* 标出来的那一句画好以后滚到眼前（只滚一次） */
  useEffect(() => {
    const el = jump.current && cur === jump.current && document.querySelector(".ar-script li.on");
    if (el) { jump.current = 0; el.scrollIntoView({ block: "center" }); }
  }, [cur]);
  if (!tp) return <p className="ar-none">{t("录音尚未同步")}</p>;
  const part = tp.parts.find((p) => p.n === n) || tp.parts[0], total = Math.max(tp.dur, b.dur), mine = tp.by === api.me;
  const wave = bars(tp, 140), asks = api.asksIn(tp), chapters = api.chaptersOf(tp), at = total ? cur / total : 0;
  /* 这条录音的图文稿各讲了哪一段：波形上方一条条深色的带，点了进那份图文稿 */
  const decks = api.decksOf(tp.id, w).map((d) => ({ d, f: api.flipFor(d, w) })).filter((x) => x.f && total);
  const seek = (ms, play = true) => {
    const L = locate(tp, ms);
    if (!L) return;
    setCur(ms);
    if (L.part.n !== part.n) { after.current = { at: L.at, play }; setN(L.part.n); return; }
    audio.current.currentTime = L.at / 1000;
    if (play) audio.current.play().catch(() => {});
  };
  const loaded = () => {
    const a = audio.current, go = after.current;
    a.playbackRate = rate;
    if (go) { after.current = null; a.currentTime = go.at / 1000; if (go.play) a.play().catch(() => {}); }
  };
  const ended = () => { const nx = tp.parts.find((p) => p.n > part.n); if (nx) { after.current = { at: 0, play: true }; setN(nx.n); } else setPlaying(false); };
  const toggle = () => { const a = audio.current; a.paused ? a.play().catch(() => {}) : a.pause(); };
  const speed = () => { const r = rate === 1 ? 1.5 : rate === 1.5 ? 2 : 1; setRate(r); audio.current.playbackRate = r; };
  const now = tp.segs.reduce((k, s, i) => (s.t <= cur ? i : k), -1);
  const fill = api.fillOf(tp, w);
  /* 转写稿的语言：原文和已有的几种译文；名单上的人多一个「添加译文」、进度、补译、改一句译文 */
  const lang = api.trLangOf(tp), canTr = api.trOn(tp, w), canFix = api.trFixOn(tp, w), tr = lang ? api.trOf(tp.id, lang) : null;
  const langs = [...new Set([...tp.langs.keys(), ...api.trPending(tp.id), ...(lang ? [lang] : [])])];
  const lines = trLines(tp, lang), todo = lang && canTr && !tr?.busy && !tr?.queued ? lines.filter((s) => s.state === "none" || s.state === "stale").length : 0;
  return (
    <div className="ar-tape">
      {decks.length ? <div className="ar-dbands">{decks.map(({ d, f }) => <a key={d.id} className="ar-dband" href={"/archive/b/" + d.id}
        style={{ left: (f.flips[0][0] / total) * 100 + "%", width: Math.max(1.5, ((Math.min(f.end, total) - f.flips[0][0]) / total) * 100) + "%" }}>{d.title}</a>)}</div> : null}
      <div className="ar-wave-top">
        {tp.marks.map((m, i) => <span key={"m" + i} className="ar-flag" style={{ left: (m / total) * 100 + "%" }} title={clock(m)} />)}
        {chapters.map((c, i) => <span key={"c" + i} className="ar-chap" style={{ left: (c.t / total) * 100 + "%" }} title={clock(c.t) + " · " + c.title} />)}
        {asks.map((q, i) => <button type="button" key={"q" + i} className="ar-dot" style={{ left: (q.t / total) * 100 + "%" }} title={clock(q.t) + " · " + q.text} aria-label={t("{at} 的发言", { at: clock(q.t) })} onClick={() => seek(q.t)} />)}
      </div>
      <div className="ar-wave" role="slider" aria-label={t("播放进度")} aria-valuemin={0} aria-valuemax={Math.round(total / 1000)} aria-valuenow={Math.round(cur / 1000)} tabIndex={0}
        onClick={(ev) => { const r = ev.currentTarget.getBoundingClientRect(); seek(((ev.clientX - r.left) / r.width) * total); }}>
        {wave.map((v, i) => <i key={i} className={i / wave.length < at ? "on" : ""} style={{ height: Math.round(8 + v * 92) + "%" }} />)}
        <span className="ar-playhead" style={{ left: at * 100 + "%" }} />
      </div>
      <div className="ar-player">
        <button type="button" className="ar-play" aria-label={playing ? t("暂停", { $ctx: "按钮：暂停录音" }) : t("播放")} onClick={toggle}>{playing ? "❚❚" : "▶"}</button>
        <span className="ar-time"><b>{clock(cur)}</b> / {clock(total)}</span>
        <button type="button" className="ar-rate" onClick={speed}>{rate + "×"}</button>
      </div>
      {part ? <audio ref={audio} src={file.url || undefined} preload="metadata" onLoadedMetadata={loaded} onEnded={ended}
        onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onTimeUpdate={(ev) => setCur(part.t0 + ev.currentTarget.currentTime * 1000)} /> : null}
      {part && file.missing ? <p className="ar-none-s">{t("这段录音的文件没有保留下来，转写稿照常可读。")}</p> : null}
      {chapters.length > 1 ? <><h3 className="ar-side-h">{t("议程")}</h3>
        <ol className="ar-chaps">{chapters.map((c, i) => (
          <li key={i} className={cur >= c.t && (i === chapters.length - 1 || cur < chapters[i + 1].t) ? "on" : ""}>
            <button type="button" className="ar-at" onClick={() => seek(c.t)}>{clock(c.t)}</button><b>{c.title || t("未命名")}</b>{c.who ? <span>{c.who}</span> : null}
          </li>))}</ol></> : null}
      {tp.segs.length || fillShown(fill) ? <div className="ar-script-h"><h3 className="ar-side-h">{t("转写稿")}</h3>
        {tp.segs.length && (langs.length || canTr) ? <div className="ar-langs">
          {langs.length ? <div className="ar-seg" role="group" aria-label={t("转写稿的语言")}>
            {["", ...langs].map((l) => <button type="button" key={l || "-"} lang={l || undefined} aria-pressed={l === lang} onClick={() => api.setTrLang(l)}>{l ? endonym(l) : t("原文")}</button>)}
          </div> : null}
          {canTr ? <button type="button" className="link" onClick={() => api.pickTr(tp.id)}>{t("添加译文")}</button> : null}
        </div> : null}</div> : null}
      <Fill api={api} tp={tp} f={fill} />
      {tr?.busy ? <p className="ar-tr-st">{t("翻译中 {done}/{total}", { done: fmt.number(tr.done), total: fmt.number(tr.total) })}</p>
        : tr?.queued ? <p className="ar-tr-st">{t("等待翻译")}</p>
        : tr?.why ? <p className="ar-fill-why">{tr.why}{tr.href ? <a href={tr.href} target="_blank" rel="noopener">{goLabel()}</a> : null}</p> : null}
      {todo ? <p className="ar-tr-st"><button type="button" className="btn" onClick={() => api.translate(tp.id, lang)}>{t("补译 {n} 句", { n: fmt.number(todo) })}</button></p> : null}
      {tp.segs.length ? <>
        <ol className="ar-script">{lines.map((s, i) => (
          <li key={s.t} className={i === now ? "on" : ""}>
            <button type="button" className="ar-at" onClick={() => seek(s.t)}>{clock(s.t)}</button>
            {s.sp ? (mine ? <button type="button" className="ar-sp" onClick={() => api.rename(tp, s.sp)}>{speaker(tp, s.sp)}</button> : <b className="ar-sp">{speaker(tp, s.sp)}</b>) : <span />}
            {lang ? <Line api={api} tp={tp} lang={lang} s={s} can={canFix} />
              : mine ? <Editable as="span" className="ar-line" value={s.text} onSave={async (v) => { try { await api.fix(tp, s.t, v); return true; } catch (x) { return x.message; } }} ph="" max={2000} multi />
              : <span className="ar-line">{s.text}</span>}
          </li>))}</ol></> : null}
      {/* 录的时候选了「字幕译成」：译文折起来，点开按段看（译文没有时刻，跟着那几分钟的转写）。同一种语言有了逐句译文就不再给这一栏 */}
      {tp.trText?.length && !tp.langs.has(tp.tr) ? <details className="ar-trs"><summary>{t("译文 · {lang}", { lang: langName(tp.tr) })}</summary>
        {tp.trText.map((x, i) => <p key={i} lang={tp.tr}><button type="button" className="ar-at" onClick={() => seek(x.t)}>{clock(x.t)}</button>{x.text}</p>)}</details> : null}
    </div>);
}
const langName = (code) => { try { return new Intl.DisplayNames([locale()], { type: "language" }).of(code) || code; } catch (x) { return code; } };
/* 语言用它自己的写法（日本語、한국어），看的人认得自己的那一种 */
const endonym = (code) => { try { return new Intl.DisplayNames([code], { type: "language" }).of(code) || code; } catch (x) { return code; } };

/* 译文的一行：译过的给译文（原文后来改过的带「原文已改」），没译的给原文、颜色淡一级带「未译」；名单上的人能改译过的那一句 */
function Line({ api, tp, lang, s, can }) {
  const tag = s.state === "stale" ? <small className="ar-tag warn">{t("原文已改")}</small> : s.state === "none" ? <small className="ar-tag">{t("未译")}</small> : null;
  if (s.state === "none") return <span className="ar-line dim" lang="">{s.text} {tag}</span>;
  return <span className="ar-line-w">
    {can ? <Editable as="span" className="ar-line" lang={lang} value={s.tr} onSave={async (v) => { try { await api.fixTr(tp.id, lang, s.t, v); return true; } catch (x) { return x.message; } }} ph="" max={4000} multi />
      : <span className="ar-line" lang={lang}>{s.tr}</span>}
    {tag ? <> {tag}</> : null}
  </span>;
}

/* 补转写（录的人，或这一场的主办、记录员、城的协调者，城开着转写才有）：没字的写「暂无转写」；缺字的段有一个「补转写」和一行去向；补的时候是进度；
   停了（余额用完、密钥无效）一行原因，协调者多一个去配的链接；有几段没转成的写个数，按钮换成「重试」 */
const fillShown = (f) => f.on && !!(f.todo || f.busy || f.why || f.bad);
function Fill({ api, tp, f }) {
  if (!fillShown(f)) return null;
  /* 没有要交的段了（文件不在服务器上的那几段已记着不交）：只留原因那一行，不给按钮 */
  const can = !f.busy && f.todo > 0;
  return (
    <div className="ar-fill">
      <div className="ar-fill-row">
        {f.busy ? <span className="ar-fill-st">{f.total ? t("转写中 {done}/{total}", { done: fmt.number(f.done), total: fmt.number(f.total) }) : t("转写中")}</span>
          : <>{tp.segs.length ? null : <span className="ar-none-s">{t("暂无转写")}</span>}
            {can ? <button type="button" className="btn" onClick={() => api.fill(tp.id)}>{f.why || f.bad ? t("重试") : t("补转写")}</button> : null}</>}
      </div>
      {f.why && !f.busy ? <p className="ar-fill-why">{f.why}{f.href ? <a href={f.href} target="_blank" rel="noopener">{goLabel()}</a> : null}</p>
        : f.bad && !f.busy ? <p className="ar-fill-why">{t("{n} 段转写失败", { n: f.bad })}</p> : null}
      {can ? <span className="ar-fill-to">{t("录音将发送至 Soniox 转写", { $key: true })}</span> : null}
    </div>);
}

/* ---------- 图文稿（lib/flip.js）：一页一段，左边幻灯片粘住、右边这一页讲的话 ----------
   顶上一条播放：播放键、时间、按页分格的进度（一格一页，宽窄是讲了多久），点哪一格、哪张幻灯片、哪一句都从那一刻放。
   放的时候当前这句有底色、换页自动滚过去；自己滚开了（滚轮、手指、翻页键）就不再跟，底下一个「回到播放位置」。
   无幻灯片的一段（问答、换人）左边一个虚线框；翻回来又讲一次的页标「再次讲到」；没讲到的页插在前后两页之间、不占一屏 */
const pageName = (n) => (n ? t("第 {n} 页", { n }) : t("无幻灯片"));
/* 一张幻灯片：宽度跟着框走（ResizeObserver），滚到附近才画（IntersectionObserver）。能点的是一个按钮，点了从这一页开始放 */
function Slide({ d, i, label, onPick }) {
  const box = useRef(null), canvas = useRef(null), frame = useRef(null);
  const [bad, setBad] = useState(false);
  useEffect(() => {
    const el = box.current;
    if (!el || !d) return;
    let last = 0, near = typeof IntersectionObserver === "undefined";
    const draw = () => {
      const width = Math.floor(el.clientWidth);
      if (!near || !width || Math.abs(width - last) < 2) return;
      last = width;
      if (frame.current) { frame.current.style.width = width + "px"; frame.current.style.height = Math.floor(width * d.ratio(i)) + "px"; }
      Promise.resolve(d.draw(i, d.kind === "pdf" ? canvas.current : frame.current, width)).catch(() => setBad(true));
    };
    const io = near ? null : new IntersectionObserver((xs) => { if (xs.some((x) => x.isIntersecting)) { near = true; io.disconnect(); draw(); } }, { rootMargin: "900px 0px" });
    io?.observe(el);
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(draw) : null;
    ro?.observe(el);
    draw();
    return () => { io?.disconnect(); ro?.disconnect(); };
  }, [d, i]);
  const inner = !d ? null : bad ? <span className="ar-dbad">{t("无法预览此文件")}</span>
    : d.kind === "pdf" ? <canvas ref={canvas} /> : <iframe ref={frame} sandbox="" referrerPolicy="no-referrer" title={label} tabIndex={-1} />;
  const style = { aspectRatio: d ? `1 / ${d.ratio(i)}` : "16 / 9" }, cls = "ar-dslide" + (d ? "" : " wait");
  return onPick ? <button type="button" ref={box} className={cls} style={style} onClick={onPick} aria-label={label} aria-busy={!d}>{inner}</button>
    : <div ref={box} className={cls} style={style} role="img" aria-label={label} aria-busy={!d}>{inner}</div>;
}
/* 文件素材（#163，上传的 PDF、PPTX）：顶上一行格式、大小、页数和「下载」，下面一页一屏往下排，滚到才画（同图文稿的 Slide） */
const sizeOf = (n) => (n >= 1048576 ? fmt.number(Math.round(n / 104857.6) / 10) + " MB" : fmt.number(Math.max(1, Math.round(n / 1024))) + " KB");
function FileRead({ api, b }) {
  const f = b.files?.[0];
  const [d, setD] = useState(null), [bad, setBad] = useState(false);
  useEffect(() => {
    let off = false, opened = null;
    setD(null); setBad(false);
    if (f) api.openDeckOf(b).then((dd) => { if (off) return dd.close(); opened = dd; setD(dd); }).catch(() => { if (!off) setBad(true); });
    return () => { off = true; opened?.close(); };
  }, [f?.file]);
  /* pol: the file's address on this device, by its CID (os.file) */
  const href = useFile(api.os, f?.file, f?.type);
  if (!f) return null;
  const n = d ? d.count : b.pages;
  return (
    <div className="ar-fread">
      <div className="ar-ftop"><span className="ar-fmeta">{[api.docLabel(b), sizeOf(f.size), n ? t("{n} 页", { n: fmt.number(n) }) : ""].filter(Boolean).join(" · ")}</span>
        <a className="btn" href={href || undefined} download={f.name || b.title || api.docLabel(b).toLowerCase()}>{t("下载", { $ctx: "按钮：下载原文件" })}</a></div>
      {bad ? <p className="ar-fill-why">{t("无法预览此文件")}</p>
        : Array.from({ length: Math.max(1, n || 1) }, (_, i) => <Slide key={i} d={d} i={i} label={pageName(i + 1)} />)}
    </div>);
}
function DeckRead({ api, b, w, onEditing }) {
  const x = useMemo(() => api.deckOf(b, w), [w, b]);
  const { tp, flip, secs, missing, joins } = x;
  const [d, setD] = useState(null);
  useEffect(() => {
    let off = false, opened = null;
    setD(null);
    api.openDeckOf(b).then((dd) => { if (off) return dd.close(); opened = dd; setD(dd); }).catch(() => {});
    return () => { off = true; opened?.close(); };
  }, [b.files?.[0]?.file]);
  const start = flip ? flip.flips[0][0] : 0, end = flip ? flip.end : tp?.dur || 0;
  const audio = useRef(null), after = useRef(null), autoAt = useRef(0), lastK = useRef(-1), live = useRef({});
  const [n, setN] = useState(-1), [cur, setCur] = useState(start), [playing, setPlaying] = useState(false), [rate, setRate] = useState(1);
  const [follow, setFollow] = useState(true), [editing, setEditing] = useState(() => api.takeEdit(b.id) && !!x.tp?.segs.length);
  /* 一打开先对准这一份的开头（录音的第几段文件、段里的第几秒），不自己放 */
  const ready = !!(tp && flip);
  /* 换了一条翻页记录（别人调过、别的设备上调过）：没在放的话重新对准新的开头 */
  useEffect(() => { if (!ready || playing) return; const L = locate(tp, start); if (L) { after.current = { at: L.at, play: false }; setN(L.part.n); setCur(start); } }, [ready, flip?.id]);
  const secAt = (ms) => { let k = 0; secs.forEach((s, i) => { if (ms >= s.t0) k = i; }); return k; };
  const toSec = (k) => { const el = document.querySelector(`.ar-dsec[data-dk="${k}"]`); if (!el) return; autoAt.current = Date.now(); el.scrollIntoView({ block: "start", behavior: "smooth" }); };
  useEffect(() => { live.current = { playing, follow }; });
  useEffect(() => { if (!playing || !follow || !secs.length) return; const k = secAt(cur); if (k !== lastK.current) { lastK.current = k; toSec(k); } }, [cur, playing, follow]);
  /* 自己往别处看了：不再跟着放的地方滚 */
  useEffect(() => {
    const stop = () => { if (live.current.playing && live.current.follow && Date.now() - autoAt.current > 700) setFollow(false); };
    const keys = (e) => { if (["ArrowDown", "ArrowUp", "PageDown", "PageUp", "Home", "End"].includes(e.key)) stop(); };
    window.addEventListener("wheel", stop, { passive: true }); window.addEventListener("touchmove", stop, { passive: true }); window.addEventListener("keydown", keys);
    return () => { window.removeEventListener("wheel", stop); window.removeEventListener("touchmove", stop); window.removeEventListener("keydown", keys); };
  }, []);
  /* 编辑开着时告诉外面（Block 的「上一件」「下一件」）：关掉、离开这一页时放开 */
  const editingNow = editing && !!tp?.segs.length && api.canDeck(tp, w);
  useEffect(() => { onEditing?.(editingNow); return () => onEditing?.(false); }, [editingNow]);
  /* 钩子都在提前返回之前：直接打开时录音还没同步，同步到了钩子的个数不能变 */
  const linesOf = useMemo(() => { const m = new Map(); return (l) => { if (!m.has(l)) m.set(l, trLines(tp, l)); return m.get(l); }; }, [tp]);
  /* 还没有算数的翻页记录（以前添加的、记录签坏了的）：编辑从整条录音开始（#502） */
  const whole = useMemo(() => ({ flips: [[0, 0]], end: Math.max(1, tp?.dur || 0) }), [tp?.dur]);
  if (!tp) return <p className="ar-none">{t("录音尚未同步")}</p>;
  const part = tp.parts.find((p) => p.n === n) || tp.parts[0];
  /* 编辑翻页要有句子：录音还没有转写时不进编辑（刚添加的也一样），照没有字的图文稿只排页 */
  const ed = editingNow;
  /* 播放条的起止：阅读时是这一份讲的时段；编辑时是整条录音（时段外的几句、刚挪进来的句子都要放得了） */
  const pS = ed ? 0 : start, pE = ed ? Math.max(tp.dur, end) : end;
  const nowK = flip ? secAt(cur) : -1;
  let nowSeg = -1;
  if (playing) for (let i = 0; i < tp.segs.length && tp.segs[i].t <= cur; i++) nowSeg = i;
  const seek = (ms) => {
    const L = locate(tp, ms);
    if (!L || !audio.current) return;
    setCur(ms); setFollow(true); lastK.current = secAt(ms); toSec(lastK.current);
    if (L.part.n !== part.n) { after.current = { at: L.at, play: true }; setN(L.part.n); return; }
    audio.current.currentTime = L.at / 1000;
    audio.current.play().catch(() => {});
  };
  const loaded = () => { const a = audio.current, go = after.current; a.playbackRate = rate; if (go) { after.current = null; a.currentTime = go.at / 1000; if (go.play) a.play().catch(() => {}); } };
  const ended = () => { const nx = tp.parts.find((p) => p.n > part.n); if (nx && (ed || nx.t0 < end)) { after.current = { at: 0, play: true }; setN(nx.n); } else setPlaying(false); };
  const time = (ev) => { const ms = part.t0 + ev.currentTarget.currentTime * 1000; setCur(ms); if (!ed && ms >= end && !ev.currentTarget.paused) ev.currentTarget.pause(); };
  const toggle = () => {
    const a = audio.current;
    if (!a) return;
    if (!a.paused) return a.pause();
    if (cur >= pE - 500) return seek(pS);
    setFollow(true); lastK.current = -1; a.play().catch(() => {});
  };
  const speed = () => { const r = rate === 1 ? 1.5 : rate === 1.5 ? 2 : 1; setRate(r); if (audio.current) audio.current.playbackRate = r; };
  /* 讲稿的语言（和录音页的转写稿同一套，lib/tape.js 的 trLines）：译过的给译文，原文后来改过的带「原文已改」，没译的给原文、颜色淡一级 */
  /* 每种语言逐句的状态（trLines 每句要算一次指纹）：跟着录音的记录变，播放时不重算 */
  /* 列哪几种：这条录音在这一份讲的时段里有译文的，加上正在译、刚译失败的；选过的那种在这一段没有，就看界面语言的，再没有看原文 */
  const span = flip ? { t0: start, t1: end } : null, inSpan = (x) => !!span && x.t >= span.t0 && x.t < span.t1;
  const want = flip ? api.trLangOf(tp) : "";
  const langs = flip ? [...new Set([...tp.langs.keys(), ...api.trPending(tp.id), ...(want ? [want] : [])])].filter((l) => { const st = api.trOf(tp.id, l); return st?.busy || st?.queued || st?.why || linesOf(l).some((x) => inSpan(x) && x.state !== "none"); }) : [];
  const lang = langs.includes(want) ? want : want ? langFor(langs, locale()) : "", lines = lang ? linesOf(lang) : null;
  const sayOf = (i, j, list) => {
    const x = lines?.[i];
    if (!x || x.state === "none") return { text: (j ? (lines && lines[list[j - 1]]?.state !== "none" ? gapOf(lines[list[j - 1]].tr, tp.segs[i].text) : joins[i]) : "") + tp.segs[i].text, dim: !!lines, lang: lines ? "" : undefined };
    const prev = j ? lines[list[j - 1]] : null, before = !prev ? "" : prev.state === "none" ? tp.segs[list[j - 1]].text : prev.tr;
    return { text: (j ? gapOf(before, x.tr) : "") + x.tr, lang, stale: x.state === "stale" };
  };
  /* 一段的讲稿：按停顿接成段落，全部显示（负责人 2026-10-17：打开就能看到全部，不折叠） */
  const speech = (s) => paragraphs(tp.segs, s.idx).map((p) => (
    <p key={p.t} className="ar-dp">{p.list.map((i, j) => { const x = sayOf(i, j, p.list); return <a key={i} href="#" lang={x.lang} className={"ar-ds" + (i === nowSeg ? " on" : "") + (x.dim ? " dim" : "")} onClick={(e) => { e.preventDefault(); seek(tp.segs[i].t); }}>{x.text}{x.stale ? <small className="ar-tag warn" lang={locale()}>{t("原文已改")}</small> : null}</a>; })}</p>));
  /* 没放的页收到一处（#501）：讲稿照翻页记录排完以后一排「其余 {n} 页」；一页都没放（只有无幻灯片的段）时排在讲稿前面 */
  const bare = flip ? [] : Array.from({ length: b.pages }, (_, i) => ({ k: "p" + i, n: i + 1 }));
  const rest = flip && missing.length ? <div className="ar-drest">
    <h3>{t("其余 {n} 页", { n: fmt.number(missing.length), $ctx: "图文稿里还没放进讲稿的页" })}</h3>
    <div className="ar-drest-g">{missing.map((n) => <figure key={n}><Slide d={d} i={n - 1} label={pageName(n)} /><figcaption>{pageName(n)}</figcaption></figure>)}</div>
  </div> : null;
  const restFirst = !!rest && secs.every((s) => !s.n);
  /* 换语言：原文和这条录音已有的几种译文（用各自的写法），没译完的写这一份里还缺几句；名单上的人「添加译文」「补译」只交这一份讲的那一段 */
  const leftOf = (l) => linesOf(l).filter((x) => inSpan(x) && x.state !== "ok").length;
  const canTr = !!flip && !ed && api.trOn(tp, w), tr = lang ? api.trOf(tp.id, lang) : null, todo = lang && canTr && !tr?.busy && !tr?.queued ? leftOf(lang) : 0;
  return (
    <div className={"ar-dread" + (ed ? " editing" : "")}>
      <div className="ar-dtop"><h2 className="ar-dtitle">{b.title}</h2>
        <span className="ar-dmeta">{t("{n} 页", { n: fmt.number(b.pages) }) + (flip ? " · " + clock(end - start) : "")}</span>
        {!ed && tp.segs.length > 0 && api.canDeck(tp, w) ? <button type="button" className="link ar-dre" onClick={() => { audio.current?.pause(); setEditing(true); }}>{t("编辑翻页")}</button> : null}</div>
      {!ed && tp.segs.length > 0 && (langs.length || canTr) ? <div className="ar-langs ar-dlangs">
        {langs.length ? <div className="ar-seg" role="group" aria-label={t("转写稿的语言")}>
          {["", ...langs].map((l) => { const left = l ? leftOf(l) : 0; return <button type="button" key={l || "-"} lang={l || undefined} aria-pressed={l === lang} onClick={() => api.setTrLang(l)}>{l ? endonym(l) : t("原文")}{left ? <span className="ar-dleft" lang={locale()}><span aria-hidden="true">{fmt.number(left)}</span><span className="sr">{t("{n} 句未译", { n: fmt.number(left), $ctx: "语言标签旁：这一种语言在这一份讲的时段里还有几句没译" })}</span></span> : null}</button>; })}
        </div> : null}
        {canTr ? <button type="button" className="link" onClick={() => api.pickTr(tp.id, span)}>{t("添加译文")}</button> : null}
      </div> : null}
      {!ed && tr?.busy ? <p className="ar-tr-st">{t("翻译中 {done}/{total}", { done: fmt.number(tr.done), total: fmt.number(tr.total) })}</p>
        : !ed && tr?.queued ? <p className="ar-tr-st">{t("等待翻译")}</p>
        : !ed && tr?.why ? <p className="ar-fill-why">{tr.why}{tr.href ? <a href={tr.href} target="_blank" rel="noopener">{goLabel()}</a> : null}</p> : null}
      {!ed && todo ? <p className="ar-tr-st"><button type="button" className="btn" onClick={() => api.translate(tp.id, lang, span)}>{t("补译 {n} 句", { n: fmt.number(todo) })}</button></p> : null}
      {flip || ed ? <div className="ar-dplay">
        <button type="button" className="ar-play" aria-label={playing ? t("暂停", { $ctx: "按钮：暂停录音" }) : t("播放")} onClick={toggle}>{playing ? "❚❚" : "▶"}</button>
        <span className="ar-time"><b>{clock(cur)}</b> / {clock(pE)}</span>
        <div className="ar-dmap">{ed ? <i className="ar-dseg" style={{ flexGrow: 1 }} /> : secs.map((s) => <button type="button" key={s.k} className={"ar-dseg" + (s.n ? "" : " nos") + (s.k < nowK ? " past" : s.k === nowK ? " cur" : "")}
          style={{ flexGrow: Math.max(1, Math.round((s.t1 - s.t0) / 1000)) }} aria-label={pageName(s.n) + " · " + clock(s.t0)} onClick={() => seek(s.t0)} />)}
          <i className="ar-dhead" style={{ left: Math.max(0, Math.min(100, ((cur - pS) / Math.max(1, pE - pS)) * 100)) + "%" }} /></div>
        <button type="button" className="ar-rate" onClick={speed}>{rate + "×"}</button>
      </div> : null}
      {ed ? <DeckEdit {...{ b, d, Slide, seek, playing, cur }} segs={tp.segs} flip={flip || whole}
        save={(f) => api.saveFlip(b, f)} done={() => setEditing(false)} versions={api.versionsOf(b, w)} /> : null}
      {ed ? null : bare.map((s) => (
        <section key={s.k} className="ar-dsec bare">
          <div className="ar-dl"><Slide d={d} i={s.n - 1} label={pageName(s.n)} /></div>
          <div className="ar-dr"><div className="ar-dh"><b>{pageName(s.n)}</b></div></div>
        </section>))}
      {ed || !restFirst ? null : rest}
      {ed || !flip ? null : secs.map((s) => (
        <section key={s.k} data-dk={s.k} className={"ar-dsec" + (s.n ? "" : " nos") + (playing && s.k === nowK ? " now" : "")}>
          <div className="ar-dl">{s.n ? <Slide d={d} i={s.n - 1} label={pageName(s.n) + " · " + clock(s.t0)} onPick={() => seek(s.t0)} /> : <div className="ar-dnos" />}</div>
          <div className="ar-dr">
            <div className="ar-dh"><button type="button" className="ar-dt" onClick={() => seek(s.t0)}><b>{pageName(s.n)}</b><span>{clock(s.t0) + "–" + clock(s.t1)}</span></button>
              {s.again ? <span className="ar-tag">{t("再次讲到")}</span> : null}</div>
            {speech(s)}
          </div>
        </section>))}
      {ed || restFirst ? null : rest}
      {playing && !follow ? <button type="button" className="ar-dback" onClick={() => { lastK.current = -1; setFollow(true); }}>{t("回到播放位置")}</button> : null}
      {(flip || ed) && part ? <audio ref={audio} src={api.fileUrl(part.file)} preload="metadata" onLoadedMetadata={loaded} onEnded={ended}
        onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onTimeUpdate={time} /> : null}
    </div>);
}
/* 录音素材页侧栏的「图文稿」一节：这条录音的每份图文稿（封面、页数、讲的时段、标记），名单上的人多一个「添加演示文稿」 */
function DeckList({ api, b, w }) {
  const tp = api.tapeOf(b.take, w);
  if (!tp) return null;
  const decks = api.decksOf(b.take, w), can = api.canDeck(tp, w);
  if (!decks.length && !can) return null;
  return <>
    <h3 className="ar-side-h">{t("图文稿")}<span className="ar-sec-n">{decks.length ? fmt.number(decks.length) : ""}</span></h3>
    {decks.length ? <div className="ar-dlist">{decks.map((d) => {
      const f = api.flipFor(d, w);
      return <a key={d.id} className="ar-dcard" href={"/archive/b/" + d.id}>
        {d.pic ? <Pic api={api} b={d} alt="" loading="lazy" draggable={false} /> : <span className="ar-dcover">{d.title}</span>}
        <span className="ar-dcard-t"><b>{nameOf(d, w.chans.get(tp.event))}</b><span className="m">{[t("{n} 页", { n: fmt.number(d.pages) }), f ? clock(f.flips[0][0]) + "–" + clock(f.end) : ""].filter(Boolean).join(" · ")}</span></span></a>;
    })}</div> : null}
    {can ? <button type="button" className="btn ar-dadd-b" onClick={() => api.askDeck(b.take)}>{t("添加演示文稿")}</button> : null}
  </>;
}
