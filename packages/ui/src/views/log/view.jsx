/* 日志的界面（React）。index.js 管导出、导入、当面递和再验，这里只管画：
   记录进来了只重画变了的那几行；同步一大批时 useTick 合成一次再画。
   筛到哪一类、翻到多少条、滚到哪儿记在 index.js 的 kept 里。
   pol: the records come from the plugin's api (@pol/app-kit/views/log, packages/app-log), not V0.2's facts;
   a record is named by its CID, and the list shows the CID's last eight characters (all CIDs begin alike);
   the page is at /settings/log (the shell sends V0.2's /log to pol's notes); a record written here that the
   city has not kept says so on its row (<Unsent>), and one the city refused says 没收下 with the host's word;
   the side's numbers are pol's (pending and refused instead of V0.2's waiting records and gaps).
   pol: the page is 签名记录, not 日志, which is the notes app's name. The list says a kind in people's words (wordOf);
   the type, the fingerprint and the data are on the record's own page, not in the list. */
import { memo, useLayoutEffect, useMemo, useRef, useState } from "react";
import { sigil } from "../../v02/lib/ui.js";
import { CHEVRON } from "../../v02/lib/frame.js";
import { highlight } from "../../v02/lib/json.js";
import { useTick, Raw } from "../../v02/lib/live.jsx";
import { domain, fmt } from "../../v02/lib/i18n.js";
import { kindOf as kindWord } from "../../v02/lib/perm.js";
import { Unsent } from "../../v02/unsent.tsx";
import { appTitle } from "../../words.ts";
import { PAGE } from "./page.js";
import "./log.css";

const t = domain("log");
const tOs = domain("os");
const tHall = domain("hall");

const HOME = "/settings/log";
const when = (at) => (at ? fmt.stamp(at) : t("身份创建", { $ctx: "日志的时间一栏：开户记录没有时间，写这个" }));
const MORE = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="19" cy="12" r="2"/></svg>';
/* A CID in its string form: base32, starting with b */
const ID = /^b[a-z2-7]{20,}$/;

export function LogView({ os, sub, api }) {
  const { kept } = api;
  const tick = useTick(os, ["*"], { also: [api.watch] });
  const at = ID.test(sub || "") ? sub : "";
  /* 写进 kept 再换 state：kept 活得比这个组件久 */
  const [type, setTypeS] = useState(kept.type), [limit, setLimitS] = useState(kept.limit);
  const setType = (v) => { kept.type = v; setTypeS(v); };
  const setLimit = (v) => { kept.limit = v; setLimitS(v); };

  /* pol: a record's kind in people's words (wordOf, asked once per type); a reading of an old one (v02-ev/event) by the kind it stands for */
  const kindOf = useMemo(() => {
    const words = new Map();
    const word = (type) => { if (!words.has(type)) words.set(type, wordOf(api, type)); return words.get(type); };
    return (r) => (r.stands ? OLD + word(r.stands) : word(r.type));
  }, [tick]);
  const { all, counts } = useMemo(() => {
    const all = api.list().map((r) => [r.id, r]);
    const counts = new Map();
    for (const [, r] of all) counts.set(kindOf(r), (counts.get(kindOf(r)) || 0) + 1);
    return { all, counts };
  }, [tick]);
  /* 筛着的那一类没了，回到全部（之后它再出现也不跳回去） */
  if (type && !counts.has(type)) setType("");
  const shown = useMemo(() => all.filter(([, r]) => !type || kindOf(r) === type).reverse(), [all, type]);
  const kinds = useMemo(() => [...counts].sort((a, b) => a[0].localeCompare(b[0])), [counts]);

  /* 换地址组件不重挂：自己把滚动摆回去。点进一条从顶上看起，回来时列表还在原来的地方 */
  const frame = useRef(null), list = useRef(null), rec = useRef(null);
  useLayoutEffect(() => {
    const f = frame.current;
    list.current.scrollTop = kept.list;
    rec.current.scrollTop = 0;
    f.scrollTop = at ? 0 : kept.frame;
    const on = () => { if (!at) kept.frame = f.scrollTop; };
    f.addEventListener("scroll", on, { passive: true });
    return () => f.removeEventListener("scroll", on);
  }, [at]);

  const pick = (ty) => { setType(ty); setLimit(PAGE); list.current.scrollTop = 0; };
  return (
    <div className="frame" ref={frame}>
      <div className="lg" data-at={at}>
        <header className="lg-bar">
          {at ? <a className="home ghost lg-back" href={HOME} aria-label={tOs("返回")}><Raw html={CHEVRON} /></a> : null}
          <button type="button" className={"home" + (at ? " lg-home" : "")} data-home aria-label={t("返回桌面")}><Raw html={CHEVRON} /></button>
          <h1>{t("签名记录", { $ctx: "页面标题：这台设备上全部已签名的记录" })}</h1><span className="lg-sum">{t("{n} 条", { n: all.length })}</span>
          <span className="grow" />
          <button className="lg-check" onClick={api.check}>{t("重新逐条验证")}</button>
          <button className="lg-more" aria-label={t("导出与导入")} onClick={api.more}><Raw html={MORE} /></button>
        </header>
        <div className="lg-cols">
          <nav className="lg-types">
            <button className={"lg-type" + (type ? "" : " on")} onClick={() => pick("")}><span>{t("全部", { $ctx: "日志：按类型筛，全部类型" })}</span><i>{all.length}</i></button>
            {kinds.map(([ty, n]) => <button key={ty} className={"lg-type" + (type === ty ? " on" : "")} onClick={() => pick(ty)}><span><Kind kind={ty} /></span><i>{n}</i></button>)}
          </nav>
          <section className="lg-list" ref={list} onScroll={() => { kept.list = list.current.scrollTop; }}>
            <div className="lg-head" aria-hidden="true"><span>{t("类型")}</span><span>{t("签名者")}</span><span>{t("时间")}</span></div>
            {shown.slice(0, limit).map(([id, r]) => <Row key={id} id={id} type={kindOf(r)} by={r.by} name={os.name(r.by)} at={r.at} pending={r.pending} refused={r.refused} on={id === at} />)}
            {shown.length > limit ? <button className="lg-page" onClick={() => setLimit(limit + PAGE)}>{t("更早的 {n} 条", { n: Math.min(PAGE, shown.length - limit) })}</button> : null}
            {shown.length ? null : <p className="lg-none">{t("暂无记录")}</p>}
          </section>
          <aside className="lg-rec" ref={rec}><Rec {...{ os, api, at, all, tick }} /></aside>
        </div>
      </div>
    </div>
  );
}

/* pol: an entry the city keeps from V0.2 in its author's place (a reading: v02-ev/event, v02-tape/part) is listed as
   the type it stands for, marked 旧版: ev/event 旧版, tape/part 旧版. Its author's device signs that record again once
   they upgrade (kinds/v02.ts). */
const OLD = "v02-:";
const Kind = ({ kind }) => (kind.startsWith(OLD)
  ? <>{kind.slice(OLD.length)} <span className="lg-old">{t("旧版", { $ctx: "日志：本城替还没升级的作者保留的旧版内容" })}</span></>
  : kind);
/* pol: a kind as people say it: V0.2's word for it (v02/lib/perm.js), else the title of the app here that signs it, in
   the person's language (api.signer, appTitle, as 设置's 数据 says it), else 其他; never a type or its prefix */
function wordOf(api, type) {
  const k = kindWord(type);
  if (k !== String(type).split("/")[0]) return k;
  const app = api.signer(type);
  if (app) return app.name ? appTitle(app.name, app.title) : app.title;
  return tHall("其他", { $ctx: "最近签过的一条记录：本机没有哪个应用签这一类" });
}

/* A record the city would not keep: the word, and the host's word for why */
const Refused = ({ word }) => (word === undefined ? null : <span className="unkept" title={word}>{t("没收下")}</span>);

/* 一行。属性没变就不重画：同步进来一批，只多出新的几行 */
const Row = memo(function Row({ id, type, by, name, at, pending, refused, on }) {
  return (
    <a className={"lg-row" + (on ? " on" : "")} href={HOME + "/" + id}>
      <span className="lg-t"><Kind kind={type} /> <Unsent pending={pending} /><Refused word={refused} /></span><span className="lg-by"><Raw html={sigil(by, 16)} />{name}</span><span className="lg-at">{when(at)}</span>
    </a>);
});

/* 右栏：点开的那一条；没点的时候是这本账的几个数 */
function Rec({ os, api, at, all, tick }) {
  const r = at ? api.get(at) : null;
  const json = useMemo(() => (r ? highlight(api.json(at)) : ""), [r, tick]);
  if (r) {
    const refs = (ds, known) => {
      const out = [];
      (ds || []).forEach((d, i) => {
        if (i) out.push(" ");
        out.push(known(d) ? <a key={i} href={HOME + "/" + d}>{d.slice(-12)}</a> : <span key={i}>{String(d).slice(-12)}</span>);
      });
      return out.length ? out : "—";
    };
    return <>
      <div className="lg-rhead"><b>{r.type}</b><span>{os.name(r.by)} · {when(r.at)} <Unsent pending={r.pending} /><Refused word={r.refused} /></span></div>
      <dl className="lg-kv"><dt>{t("指纹")}</dt><dd>{at}</dd><dt>{t("依赖记录", { $note: "这一条依赖的同一作者此前的记录（deps）" })}</dt><dd>{refs(r.prev, (d) => api.get(d))}</dd>
        <dt>{t("指向", { $note: "这一条指向的身份或记录（links）" })}</dt><dd>{refs(r.to ? [r.to] : [], () => false)}</dd>
        {r.refused !== undefined ? <><dt>{t("没收下")}</dt><dd>{r.refused}</dd></> : null}</dl>
      <pre className="lg-json" dangerouslySetInnerHTML={{ __html: json }} />
    </>;
  }
  if (at) return <p className="lg-none">{t("记录不存在")}</p>;
  return <Stats {...{ api, all, tick }} />;
}

function Stats({ api, all, tick }) {
  const s = useMemo(() => api.stats(), [tick]);
  return (
    <div className="lg-stats"><div><b>{all.length}</b><span>{t("{n, plural, other {条记录}}", { n: all.length, $note: "数字在前面单独显示，这里只写单位" })}</span></div><div><b>{s.authors}</b><span>{t("{n, plural, other {个作者}}", { n: s.authors, $note: "数字在前面单独显示，这里只写单位" })}</span></div>
      <div><b>{s.mine}</b><span>{t("{n, plural, other {条为本人签名}}", { n: s.mine, $note: "数字在前面单独显示，这里只写后半句" })}</span></div><div><b>{s.pending}</b><span>{t("{n, plural, other {条未送出}}", { n: s.pending, $note: "数字在前面单独显示，这里只写后半句" })}</span></div><div><b>{s.refused}</b><span>{t("{n, plural, other {条没收下}}", { n: s.refused, $note: "数字在前面单独显示，这里只写后半句" })}</span></div></div>);
}
