/* 市政厅的界面（React）。index.js 管体检、历史和各种动作，这里只管画：
   左边名片和分区列表，右边点开的那一个；手机上一次一层，靠 data-at 和 hall.css 切换。
   pol: 设置 is this frame, at /settings (a section at /settings/hall/<section>). As in V0.2, the name card leads to
   身份 and the place hall.section holds what others bring: 身份 from the shell, which holds the keys
   (packages/ui/src/views/identity), and 服务 from packages/app-services (packages/ui/src/views/services), which
   stands where V0.2's 连接 stood. 语言 is V0.2's, minus what needed V0.2's language service (packs others
   published, machine translation by the city's AI): 上传语言包 signs the translations as records, which pol has no
   kind for yet, so it says so. 数据 is what the device keeps, said after Apple's settings: the space the city gives,
   whether everything reached the city (records and files), reading again from it, keeping it when the browser clears
   space, and the newest signed records.
   应用 leads to the workshop. 高级 is not carried over yet. The plugin is packages/app-hall; its api
   (@pol/app-kit/views/hall) answers what the device keeps.
   城 (zumind 0157) lists the cities the page keeps, as the city's sheet does and in its order; a city's page turns
   its dot off, says how much of it this device holds, and leaves it (pressed twice; the passport signs it) or, for a
   city only visited, takes it off the list. */
import { useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from "react";
import { CHEVRON } from "../../v02/lib/frame.js";
import { useTick } from "../../v02/lib/live.jsx";
import { domain, fmt, lang, chain, PSEUDO, SOURCE } from "../../v02/lib/i18n.js";
import { download, esc } from "../../v02/lib/ui.js";
import { sigil } from "../../v02/lib/sigil.js";
import { kindOf } from "../../v02/lib/perm.js";
import { catalog, builtinPack } from "../../v02/l10n/load.js";
import { langChoices, chooseLang } from "../../v02/l10n/pick.js";
import { coverage, pct } from "../../v02/l10n/coverage.js";
import { appTitle } from "../../words.ts";
import "./hall.css";

const t = domain("hall");
const tKiln = domain("kiln");
const tServices = domain("pol-services");
const tOs = domain("os");

/* 分区：图标是一块有颜色的小方砖，像手机设置里那样一眼分得开 */
const GLYPH = {
  cities: '<path d="M4 20V9.5l5-3V20M9 20V4l6 3.5V20M15 20v-8.5l5 2V20M3 20h18"/>',
  data: '<path d="M5 6.5c0-1.4 3.1-2.5 7-2.5s7 1.1 7 2.5-3.1 2.5-7 2.5-7-1.1-7-2.5Z"/><path d="M5 6.5v11c0 1.4 3.1 2.5 7 2.5s7-1.1 7-2.5v-11M5 12c0 1.4 3.1 2.5 7 2.5s7-1.1 7-2.5"/>',
  lang: '<circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c2.4 2.4 3.6 5.2 3.6 8.5s-1.2 6.1-3.6 8.5M12 3.5C9.6 5.9 8.4 8.7 8.4 12s1.2 6.1 3.6 8.5"/>',
  apps: '<rect x="4" y="4" width="6.5" height="6.5" rx="1.6"/><rect x="13.5" y="4" width="6.5" height="6.5" rx="1.6"/><rect x="4" y="13.5" width="6.5" height="6.5" rx="1.6"/><rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.6"/>',
};
/* 语言、数据在 hall.section 带来的「服务」之前，应用在它之后（V0.2：语言、数据、连接、应用） */
const BEFORE = () => [["cities", tOs("城"), "#3E7B3B"], ["lang", t("语言"), "#7B4FA3"], ["data", t("数据"), "#2E6FA6"]];
const AFTER = () => [["apps", t("应用"), "#C8643C"]];
const NAMES = () => Object.fromEntries([["me", t("身份")], ["services", tServices("服务")], ...BEFORE(), ...AFTER()].map(([k, n]) => [k, n]));
const HOME = "/settings/hall";
const Glyph = ({ k, c }) => (
  <i className="hl-ico" style={{ "--k": c }}>
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" dangerouslySetInnerHTML={{ __html: GLYPH[k] }} />
  </i>
);

/* 放进 hall.section 的东西拿到的 owner：同一个对象，重画时不让它白白跟着变 */
function useOwners() {
  const cache = useRef(new Map());
  return (key, make) => { if (!cache.current.has(key)) cache.current.set(key, make()); return cache.current.get(key); };
}

export function HallView({ os, sub, api, renderSlot }) {
  const tick = useTick(os, ["os/*"], { also: [api.watch] });
  const [first = "", ...rest] = (sub || "").split("/");
  const at = NAMES()[first] ? first : "";
  const shown = at || "me";
  const inner = rest.join("/");
  const owners = useOwners();

  /* 换分区不重挂，滚动自己回顶 */
  const frame = useRef(null), main = useRef(null);
  useLayoutEffect(() => { frame.current.scrollTop = 0; }, [at]);
  useLayoutEffect(() => { main.current.scrollTop = 0; }, [shown, inner]);

  const meOwner = owners("me:" + (shown === "me" ? inner : ""), () => ({ section: "me", place: "pane", sub: shown === "me" ? inner : "", home: HOME }));
  const navOwner = owners("nav:" + shown, () => ({ section: shown, place: "nav", home: HOME }));
  const paneOwner = owners("pane:" + shown + ":" + inner, () => ({ section: shown, place: "pane", sub: inner, home: HOME }));
  const body = shown === "lang" ? <Lang os={os} />
    : shown === "data" ? <Data os={os} api={api} tick={tick} />
    : shown === "apps" ? <Apps api={api} tick={tick} />
    : shown === "cities" ? <Cities api={api} tick={tick} inner={inner} />
    : shown === "services" && renderSlot ? renderSlot("hall.section", paneOwner)
    : null;
  return (
    <div className="frame" ref={frame}>
      <div className="hl" data-at={at}>
        <aside className="hl-side">
          <div className="hl-top"><button type="button" className="home" data-home="" aria-label={t("返回桌面")} dangerouslySetInnerHTML={{ __html: CHEVRON }} /><h1>{tKiln("设置")}</h1></div>
          <Nav {...{ os, api, tick, shown, renderSlot, navOwner }} />
        </aside>
        <main className="hl-main" ref={main}>
          {/* 分区里的一页（身份的恢复密钥）：返回到这个分区，宽的时候也露出来 */}
          <header className={"hl-head" + (inner ? " deep" : "")}><a className="home ghost" href={inner ? HOME + "/" + shown : HOME} aria-label={inner ? NAMES()[shown] : t("返回市政厅")} dangerouslySetInnerHTML={{ __html: CHEVRON }} /><h2>{NAMES()[shown]}</h2></header>
          {/* 身份那一块一直挂着，只在不看它时藏起来：换分区不冲掉它 */}
          <section className={"hl-sec" + (shown === "me" ? " on" : "")}>{renderSlot ? renderSlot("hall.section", meOwner) : null}</section>
          {body ? <section className="hl-sec on">{body}</section> : null}
        </main>
      </div>
    </div>
  );
}

/* ---------- 左边：名片和分区列表，右边那一小格一眼看到值 ---------- */
function Nav({ os, api, tick, shown, renderSlot, navOwner }) {
  const me = useMemo(() => os.me(), [tick]);
  const size = useMemo(() => api.data().records, [tick]);
  const apps = useMemo(() => api.apps(), [tick]);
  /* pol: until the records are counted once the number is not known; nothing is said rather than 0 条 */
  const kept = useMemo(() => api.cities().length, [tick]);
  const peek = { cities: kept ? t("{n} 座", { n: kept }) : "", lang: fmt.language(lang(), lang()), data: api.settled() ? t("{n} 条", { n: size }) : "", apps: t("{n} 个", { n: apps }) };
  const item = ([k, n, c]) => (
    <a key={k} className={"hl-item" + (shown === k ? " on" : "")} href={HOME + "/" + k}><Glyph k={k} c={c} /><span className="grow">{n}</span><span className="hl-peek">{peek[k]}</span><i className="hl-go">›</i></a>);
  return (
    <nav className="hl-nav">
      <a className={"hl-me" + (shown === "me" ? " on" : "")} href={HOME + "/me"}><span dangerouslySetInnerHTML={{ __html: sigil(me.id, 48) }} /><span className="grow"><b>{me.name}</b><span>{t("找回方式、设备")}</span></span><i className="hl-go">›</i></a>
      <div className="hl-group">
        {BEFORE().map(item)}
        {renderSlot ? renderSlot("hall.section", navOwner) : null}
        {AFTER().map(item)}
      </div>
    </nav>
  );
}

/* ---------- 数据：城给的空间、送到了没有、浏览器清理时留不留、最近签过的 ---------- */
/* The browser's word on whether it keeps this origin's data when space runs short */
function useKept() {
  const [s, set] = useState(null);
  const [n, again] = useReducer((x) => x + 1, 0);
  useEffect(() => {
    let on = true;
    (async () => {
      const st = globalThis.navigator?.storage;
      let persisted = null;
      try { if (st?.persisted) persisted = await st.persisted(); } catch (e) { /* 读不到就不写 */ }
      if (on) set({ persisted, can: !!st?.persist });
    })();
    return () => { on = false; };
  }, [n]);
  return [s, again];
}

function Data({ os, api, tick }) {
  const d = useMemo(() => api.data(), [tick]);
  const signed = useMemo(() => api.signed(3), [tick]);
  const city = api.city();
  const [space, setSpace] = useState(null);
  useEffect(() => { let on = true; api.space().then((s) => { if (on) setSpace(s || null); }, () => {}); return () => { on = false; }; }, [tick]);
  const [files, setFiles] = useState(null);
  useEffect(() => { let on = true; api.files().then((f) => { if (on) setFiles(f); }, () => {}); return () => { on = false; }; }, [tick]);
  const [kept, again] = useKept();
  const keep = async () => {
    try {
      const ok = await globalThis.navigator?.storage?.persist?.();
      if (!ok) os.toast(t("浏览器没有答应，空间不够时它可能清掉这些数据"), true);
    } catch (e) { os.toast(e.message, true); }
    again();
  };
  /* pol: the whole line goes to translation, so each language orders it its own way; the amount used stays bold,
     found in the translated line and wrapped there */
  const spaceLine = (used, quota) => {
    const line = t("已用 {used}，共 {quota}", { used, quota }), at = line.indexOf(used);
    if (at < 0) return <span className="meta">{line}</span>;
    return <><span className="meta">{line.slice(0, at)}</span><b>{used}</b><span className="meta">{line.slice(at + used.length)}</span></>;
  };
  const share = space && space.quota > 0 ? Math.min(100, (space.used / space.quota) * 100) : 0;
  const waiting = [
    d.pending ? t("{n} 条未发送", { n: d.pending }) : "",
    files?.pending ? t("{n} 个文件未发送", { n: files.pending }) : "",
    d.refused ? t("{n} 条被拒绝", { n: d.refused }) : "",
  ].filter(Boolean);
  const sync = waiting.length ? waiting.join(" · ") : t("已是最新");
  /* pol: before the first count, the rows that depend on it say … (as 语言 does while it reads), not 0 条 or 已是最新 */
  const known = api.settled();
  /* pol: a signed record is named by the app that signs its kind, in the person's language as the workshop says it
     (appTitle); V0.2's word for the kind otherwise; never the type's prefix */
  const app = (r) => (r.app && r.appName ? appTitle(r.appName, r.app) : r.app);
  const kind = (r) => { const k = kindOf(r.type); return app(r) || (k === String(r.type).split("/")[0] ? t("其他", { $ctx: "最近签过的一条记录：本机没有哪个应用签这一类" }) : k); };
  return (
    <>
      {space ? <>
        <div className="hl-space">
          <p>{spaceLine(fmt.bytes(space.used), fmt.bytes(space.quota))}</p>
          <span className="hl-meter" role="img" aria-label={Math.round(share) + "%"}><i style={{ width: share + "%" }} /></span>
        </div>
        <p className="hl-foot">{t("{city} 为每位居民提供 {quota}。", { city, quota: fmt.bytes(space.quota) })}</p>
      </> : null}
      <ul className="plain set hl-rows">
        <li><span>{t("记录")}</span><a className="link" href="/settings/log">{known ? t("{n} 条", { n: d.records }) : "…"} ›</a></li>
        <li><span>{t("同步")}</span><span className={"meta" + (d.refused ? " bad" : "")}>{known ? sync : "…"}</span></li>
        <li><span>{t("从城的服务器找回")}</span><button type="button" className="link" onClick={() => recoverSheet(os, api)}>{t("找回")} ›</button></li>
        <li><span>{t("防止浏览器清除")}</span>
          <button type="button" role="switch" className={"hl-switch" + (kept?.persisted ? " on" : "")} aria-checked={!!kept?.persisted} aria-label={t("防止浏览器清除")}
            disabled={!kept || kept.persisted || !kept.can} onClick={keep}><i /></button></li>
      </ul>
      {signed.length ? <>
        <h3 className="hl-sub">{t("最近签过的")}</h3>
        <ul className="plain set hl-rows">
          {signed.map((r) => <li key={r.type + r.at}><span>{kind(r)}</span><span className="meta">{fmt.date(r.at)}</span></li>)}
          <li><a className="link" href="/settings/log">{t("全部签名记录…")}</a></li>
        </ul>
      </> : null}
    </>
  );
}

/* 从城的服务器找回：pol's device talks to its city's host, so the sheet names it instead of asking for an address */
function recoverSheet(os, api) {
  const host = api.host();
  os.sheet(`<h2>${t("从城的服务器找回")}</h2>
    <p class="meta">${t("将从此服务器获取你的记录")}</p>
    <p class="mono">${esc(host)}</p>
    <p class="meta">${t("和本城的主机再对一遍：本机缺的记录取回来，本机写的、主机还没有的送出去。不删除这台设备上的任何东西。")}</p>
    <p class="say bad" data-err></p>
    <div class="links" style="margin-top:12px"><button class="btn primary" data-yes>${t("找回")}</button><button class="link" data-close>${t("取消")}</button></div>`,
    (box, close) => {
      const err = box.querySelector("[data-err]"), go = box.querySelector("[data-yes]");
      go.onclick = async () => {
        go.disabled = true; err.textContent = "";
        try {
          const r = await api.recover();
          close();
          const n = r.after - r.before;
          os.toast(n > 0 ? t("已找回 {n} 条记录", { n }) : t("本机已有这台服务器上的全部记录"));
        } catch (e) { err.textContent = e.message || t("找回失败"); go.disabled = false; }
      };
    });
}

/* ---------- 城：这个网页记着的城（zumind 0157），和城的面板同一张列表、同一个顺序；点进去是那一座 ---------- */
const STANDING = () => ({ coordinator: tOs("协调者"), curator: tOs("策展人"), resident: tOs("居民"), waiting: tOs("待准入"), visitor: tOs("参观") });

function Cities({ api, tick, inner }) {
  const list = useMemo(() => api.cities(), [tick]);
  const one = inner ? list.find((c) => c.did === decodeURIComponent(inner)) : undefined;
  if (one) return <City api={api} c={one} />;
  return (
    <ul className="plain set hl-rows hl-cities">
      {list.map((c) => (
        <li key={c.did}>
          <a className="hl-city" href={HOME + "/cities/" + encodeURIComponent(c.did)}>
            <span className="hl-sig" dangerouslySetInnerHTML={{ __html: sigil(c.did, 28) }} />
            <span className="grow">{c.name}</span>
            {c.standing ? <span className="chip sm">{STANDING()[c.standing]}</span> : null}
            <i className="hl-go">›</i>
          </a>
        </li>))}
    </ul>
  );
}

/* One city: its dot, what this device holds of it, and leaving it (pressed twice) or taking it off the list. */
function City({ api, c }) {
  const [sure, setSure] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const lives = c.standing === "resident" || c.standing === "coordinator" || c.standing === "curator";
  const leave = async () => {
    if (!sure) { setSure(true); return; }
    setBusy(true); setErr("");
    try { await api.leave(c.did); setSure(false); } catch (e) { setErr(e.message || String(e)); } finally { setBusy(false); }
  };
  const again = c.lastCoordinator ? t("再点一次：离开{name}，这座城将没有协调者", { name: c.name }) : t("再点一次：离开{name}", { name: c.name });
  return (
    <>
      <div className="hl-cityhead">
        <span dangerouslySetInnerHTML={{ __html: sigil(c.did, 48) }} />
        <b>{c.name}</b>
        {c.about ? <span className="meta">{c.about}</span> : null}
        {c.host ? <a className="link" href={c.host} target="_blank" rel="noopener">{new URL(c.host).host} ↗</a> : null}
      </div>
      <ul className="plain set hl-rows">
        <li><span>{t("新动静提示")}</span>
          <button type="button" role="switch" className={"hl-switch" + (c.quiet ? "" : " on")} aria-checked={!c.quiet} aria-label={t("新动静提示")}
            disabled={c.shown} onClick={() => api.quiet(c.did, !c.quiet)}><i /></button></li>
        <li><span>{t("本机数据")}</span><a className="link" href="/settings/log">{api.settled() ? t("{n} 条", { n: c.records }) : "…"} ›</a></li>
      </ul>
      {lives ? (
        <ul className="plain set hl-rows">
          <li><button type="button" className="link bad" disabled={busy} onClick={leave}>{sure ? again : t("离开这座城…")}</button></li>
        </ul>
      ) : !c.own && !c.shown && c.standing !== "waiting" ? (
        <ul className="plain set hl-rows">
          <li><button type="button" className="link bad" onClick={() => api.forgetCity(c.did)}>{tOs("从列表中移除 {name}", { name: c.name })}</button></li>
        </ul>
      ) : null}
      {err ? <p className="say bad">{err}</p> : null}
    </>
  );
}

/* ---------- 应用：装和卸在工坊里 ---------- */
function Apps({ api, tick }) {
  const n = useMemo(() => api.apps(), [tick]);
  return (
    <ul className="plain set hl-rows">
      <li><span>{t("已装 {n} 个应用", { n })}</span><a className="link" href="/workshop">{t("打开工坊")} ›</a></li>
    </ul>
  );
}

/* ---------- 语言：界面用哪门，各门语言翻到哪儿了 ----------
   界面语言默认跟着浏览器；选一门就记在这台设备上。下面每门语言一行：用它自己的话写的名字、覆盖度、机翻的标一下。
   点开：每个应用的覆盖度；下载待译、上传语言包。 */
function Lang({ os }) {
  const { cur, list, auto } = langChoices();
  const [cov, setCov] = useState(null);
  const [open, setOpen] = useState("");
  useEffect(() => {
    let on = true;
    coverage([]).then((c) => { if (on) setCov(c); }, () => { if (on) setCov([]); });
    return () => { on = false; };
  }, []);
  const here = lang();
  const order = chain().filter((l) => l !== PSEUDO || here === PSEUDO).map((l) => fmt.language(l, here === PSEUDO ? "en" : here)).join(" → ");
  const rows = cov ? [{ locale: SOURCE, source: "source" }, ...cov]
    .sort((a, b) => fmt.language(a.locale, a.locale).localeCompare(fmt.language(b.locale, b.locale))) : [];
  return (
    <>
      <ul className="plain set hl-rows">
        <li><span>{t("界面语言")}</span>
          <select className="lang-pick" value={cur} aria-label={t("界面语言")} onChange={(e) => chooseLang(e.target.value)}>
            <option value="">{auto}</option>
            {list.map(([tag, name]) => <option key={tag} value={tag} lang={tag}>{name}</option>)}
          </select></li>
        <li><span>{t("语言顺序")}</span><span className="meta">{order}</span></li>
      </ul>
      <h3 className="hl-sub">{t("全部语言")}</h3>
      {cov ? <ul className="plain set hl-rows hl-langs">{rows.map((c) => (
        <li key={c.locale} className={open === c.locale ? "open" : ""}>
          <button type="button" className="hl-lang" onClick={() => setOpen(open === c.locale ? "" : c.locale)} aria-expanded={open === c.locale}>
            <span className="grow"><b lang={c.locale}>{fmt.language(c.locale, c.locale)}</b>{c.locale === here || here.startsWith(c.locale + "-") ? null : <span className="meta"> · {fmt.language(c.locale, here === PSEUDO ? "en" : here)}</span>}</span>
            {c.source === "source" ? <span className="chip sm">{t("原文")}</span> : <>
              {c.source === "machine" ? <span className="chip sm warn">{t("机翻")}</span> : null}
              {c.total ? <><Bar c={c} /><span className="hl-pct">{pct(c)}%</span></> : null}</>}
          </button>
          {open === c.locale && c.source !== "source" ? <LangMore {...{ os, c }} /> : null}
        </li>))}</ul> : <p className="meta">…</p>}
    </>
  );
}

const UPLOAD_LATER = () => t("上传语言包要把译文签成记录发给本城，pol 还没有这种记录。现在请把译好的文件交给 pol 的维护者。");

function LangMore({ os, c }) {
  const run = (fn) => async () => { try { await fn(); } catch (e) { os.toast(e.message, true); } };
  /* 待译：每句带原文、英文、说明、现在的译文，翻好了原样传回来 */
  const exportIt = async () => {
    const [cat, en, mine] = await Promise.all([catalog(), builtinPack("en"), builtinPack(c.locale)]);
    const entries = [];
    for (const [d, m] of Object.entries(cat)) for (const [id, e] of Object.entries(m)) {
      entries.push({ domain: d, id, s: e.s, en: en?.[d]?.[id] || "", ...(e.ctx ? { ctx: e.ctx } : {}), ...(e.note ? { note: e.note } : {}), ...(e.max ? { max: e.max } : {}), ...(e.key ? { key: true } : {}), text: mine?.[d]?.[id] || "" });
    }
    download(os, `sibian-${c.locale}.json`, JSON.stringify({ locale: c.locale, name: "", entries }, null, 1));
  };
  return (
    <div className="hl-more">
      {c.domains?.length ? <ul className="plain hl-doms">{c.domains.filter((d) => d.total).map((d) => (
        <li key={d.domain}><span>{d.domain}</span><Bar c={d} /><span className="hl-pct">{pct(d)}%</span></li>))}</ul> : null}
      <div className="links">
        <button type="button" className="link" onClick={run(exportIt)}>{t("下载待译文本")}</button>
        <button type="button" className="link" onClick={() => os.toast(UPLOAD_LATER(), true)}>{t("上传语言包")}</button>
      </div>
    </div>
  );
}
const Bar = ({ c }) => (
  <span className="hl-bar" aria-hidden="true">
    <i className="h" style={{ width: (c.human / c.total) * 100 + "%" }} />
    <i className="m" style={{ width: (c.machine / c.total) * 100 + "%" }} />
    <i className="s" style={{ width: (c.stale / c.total) * 100 + "%" }} />
  </span>);
