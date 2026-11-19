/* 市政厅的界面（React）。index.js 管体检、历史和各种动作，这里只管画：
   左边分区列表，右边点开的那一个；手机上一次一层，靠 data-at 和 hall.css 切换。
   pol: only the two sections pol lacked, 语言 and 数据 (身份 is pol's /me, 连接 and 应用 are 设置's 服务 and the
   workshop, 高级 is not carried over). The plugin is packages/app-hall; its api (@pol/app-kit/views/hall) answers
   what the device keeps. The page is at /settings/hall/<section> (the shell sends V0.2's /hall to its own 设置).
   语言 is V0.2's, minus what needed V0.2's language service (packs others published, machine translation by the
   city's AI): 上传语言包 signs the translations as records, which pol has no kind for yet, so it says so.
   数据 adds what pol knows: records not sent or refused, files, the browser's storage, and asking it to keep
   them; 从城的服务器找回 reads again from this city's host (pol talks to one host), with no address to type. */
import { useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from "react";
import { CHEVRON } from "../../v02/lib/frame.js";
import { useTick } from "../../v02/lib/live.jsx";
import { domain, fmt, lang, chain, PSEUDO, SOURCE } from "../../v02/lib/i18n.js";
import { esc, download } from "../../v02/lib/ui.js";
import { catalog, builtinPack } from "../../v02/l10n/load.js";
import { langChoices, chooseLang } from "../../v02/l10n/pick.js";
import { coverage, pct } from "../../v02/l10n/coverage.js";
import "./hall.css";

const t = domain("hall");

/* 分区：图标是一块有颜色的小方砖，像手机设置里那样一眼分得开 */
const GLYPH = {
  data: '<path d="M5 6.5c0-1.4 3.1-2.5 7-2.5s7 1.1 7 2.5-3.1 2.5-7 2.5-7-1.1-7-2.5Z"/><path d="M5 6.5v11c0 1.4 3.1 2.5 7 2.5s7-1.1 7-2.5v-11M5 12c0 1.4 3.1 2.5 7 2.5s7-1.1 7-2.5"/>',
  lang: '<circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c2.4 2.4 3.6 5.2 3.6 8.5s-1.2 6.1-3.6 8.5M12 3.5C9.6 5.9 8.4 8.7 8.4 12s1.2 6.1 3.6 8.5"/>',
};
/* 语言单独一格：换语言、看各门语言翻到哪儿了 */
const SECTIONS = () => [["lang", t("语言"), "#7B4FA3"], ["data", t("数据"), "#2E6FA6"]];
const NAMES = () => Object.fromEntries(SECTIONS().map(([k, n]) => [k, n]));
const HOME = "/settings/hall";
const Glyph = ({ k, c }) => (
  <i className="hl-ico" style={{ "--k": c }}>
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" dangerouslySetInnerHTML={{ __html: GLYPH[k] }} />
  </i>
);

export function HallView({ os, sub, api }) {
  const tick = useTick(os, ["os/*"], { also: [api.watch] });
  const at = NAMES()[sub] ? sub : "";
  const shown = at || "lang";

  /* 换分区不重挂，滚动自己回顶 */
  const frame = useRef(null), main = useRef(null);
  useLayoutEffect(() => { frame.current.scrollTop = 0; }, [at]);
  useLayoutEffect(() => { main.current.scrollTop = 0; }, [shown]);

  const body = shown === "lang" ? <Lang os={os} /> : <Data os={os} api={api} tick={tick} />;
  return (
    <div className="frame" ref={frame}>
      <div className="hl" data-at={at}>
        <aside className="hl-side">
          <div className="hl-top"><button type="button" className="home" data-home="" aria-label={t("返回桌面")} dangerouslySetInnerHTML={{ __html: CHEVRON }} /><h1>{t("市政厅")}</h1></div>
          <Nav {...{ api, tick, shown }} />
        </aside>
        <main className="hl-main" ref={main}>
          <header className="hl-head"><a className="home ghost" href={HOME} aria-label={t("返回市政厅")} dangerouslySetInnerHTML={{ __html: CHEVRON }} /><h2>{NAMES()[shown]}</h2></header>
          <section className="hl-sec on">{body}</section>
        </main>
      </div>
    </div>
  );
}

/* ---------- 左边：分区列表，右边那一小格一眼看到值 ---------- */
function Nav({ api, tick, shown }) {
  const size = useMemo(() => api.data().records, [tick]);
  const peek = { lang: fmt.language(lang(), lang()), data: t("{n} 条", { n: size }) };
  return (
    <nav className="hl-nav">
      <div className="hl-group">{SECTIONS().map(([k, n, c]) => (
        <a key={k} className={"hl-item" + (shown === k ? " on" : "")} href={HOME + "/" + k}><Glyph k={k} c={c} /><span className="grow">{n}</span><span className="hl-peek">{peek[k]}</span><i className="hl-go">›</i></a>))}
      </div>
    </nav>
  );
}

/* ---------- 数据 ---------- */
/* The browser's word on this origin's storage: how much is used, of how much, and whether it is kept when space runs short */
function useStorage() {
  const [s, set] = useState(null);
  const [n, again] = useReducer((x) => x + 1, 0);
  useEffect(() => {
    let on = true;
    (async () => {
      const st = globalThis.navigator?.storage;
      let used = null, quota = null, persisted = null;
      try { const est = await st?.estimate?.(); if (est) { used = est.usage ?? null; quota = est.quota ?? null; } } catch (e) { /* 读不到就不写 */ }
      try { if (st?.persisted) persisted = await st.persisted(); } catch (e) { /* 同上 */ }
      if (on) set({ used, quota, persisted, can: !!st?.persist });
    })();
    return () => { on = false; };
  }, [n]);
  return [s, again];
}

function Data({ os, api, tick }) {
  const d = useMemo(() => api.data(), [tick]);
  const [files, setFiles] = useState(null);
  useEffect(() => { let on = true; api.files().then((f) => { if (on) setFiles(f); }, () => {}); return () => { on = false; }; }, [tick]);
  const [s, again] = useStorage();
  const persist = async () => {
    try {
      const ok = await globalThis.navigator?.storage?.persist?.();
      os.toast(ok ? t("这台设备会一直保存这些数据") : t("浏览器没有答应，空间不够时它可能清掉这些数据"), !ok);
    } catch (e) { os.toast(e.message, true); }
    again();
  };
  const recover = () => recoverSheet(os, api);
  return (
    <ul className="plain set hl-rows">
      <li><span>{t("记录")}</span><a className="link" href="/settings/log">{t("{n} 条", { n: d.records })} ›</a></li>
      <li><span>{t("本人签名")}</span><span className="meta">{t("{n} 条", { n: d.mine })}</span></li>
      <li><span>{t("未送出")}</span><span className="meta">{t("{n} 条", { n: d.pending })}</span></li>
      <li><span>{t("没收下")}</span><span className="meta">{t("{n} 条", { n: d.refused })}</span></li>
      <li><span>{t("文件")}</span><span className="meta">{files ? t("{n} 个", { n: files.kept }) + (files.pending ? " · " + t("{n} 个未送出", { n: files.pending }) : "") : "…"}</span></li>
      <li><span>{t("存储位置")}</span><span className="meta">{t("本机")}</span></li>
      <li><span>{t("已用空间")}</span><span className="meta">{s ? (s.used == null ? "—" : s.quota == null ? fmt.bytes(s.used) : t("{used}，共 {quota}", { used: fmt.bytes(s.used), quota: fmt.bytes(s.quota) })) : "…"}</span></li>
      <li><span>{t("一直保存")}</span>{s?.persisted ? <span className="meta">{t("是")}</span> : s?.can ? <button className="link" onClick={persist}>{t("申请一直保存")} ›</button> : <span className="meta">{s ? t("浏览器不支持") : "…"}</span>}</li>
      <li><span>{t("从城的服务器找回")}</span><button className="link" onClick={recover}>{t("找回")} ›</button></li>
    </ul>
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
