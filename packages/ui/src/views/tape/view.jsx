/* 录制的界面（React）。没在录：选今天那一场、红键、录过的几段。在录：计时、电平、实时字幕，标重点、停下、拍照。
   样子见 tape.css。 */
import { useMemo, useRef, useState } from "react";
import { CHEVRON } from "../../v02/lib/frame.js";
import { useTick, Raw } from "../../v02/lib/live.jsx";
import { Off, goLabel } from "../../v02/lib/city-off.js";
import { phase, wall, clock as timeOf, isHost, nowIn } from "./lib/ev.js";
import { clock, TR_LANGS } from "./lib/tape.js";
import { domain, fmt, locale } from "../../v02/lib/i18n.js";
import "./tape.css";

const t = domain("tape");

const FLAG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 21V4M6 4h11l-2 4 2 4H6"/></svg>';
const CAM = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round" aria-hidden="true"><path d="M4 8h3l2-2.5h6L17 8h3v11H4z"/><circle cx="12" cy="13" r="3.5"/></svg>';
const ROW_COLORS = ["#8FC1EA", "#E09A5F", "#B9A6F0", "#8CC98A", "#F0A6C8"];
const colorOf = (sp) => ROW_COLORS[(parseInt(sp, 10) || 0) % ROW_COLORS.length];
/* 计时一直写成 00:41:07 */
const timer = (ms) => { const s = Math.floor(ms / 1000), two = (n) => String(n).padStart(2, "0"); return `${two(Math.floor(s / 3600))}:${two(Math.floor((s % 3600) / 60))}:${two(s % 60)}`; };

export function TapeView({ os, api, sub }) {
  const r0 = api.rec();
  const tick = useTick(os, ["ev/*", "tape/*", "arc/block"], { every: r0 ? 1000 : 60000, also: [api.onChange] });
  const rec = api.rec();
  const run = (fn) => async () => { try { await fn(); } catch (x) { os.toast(x.message, true); } };
  return <div className="frame tp-frame">{rec ? <Recording {...{ os, api, rec, run }} /> : <Home {...{ os, api, run, tick, sub }} />}</div>;
}

/* 语言的名字按看的人的语言写（Intl），认不得的写语言码 */
const langName = (code) => { try { return new Intl.DisplayNames([locale()], { type: "language" }).of(code) || code; } catch (e) { return code; } };
/* keep：这一场存得到城的服务器（属于一座城、我住在那里）。存不到的，录音只在这台设备上，开录之前就写明 */
const destination = (on, tr, keep = true) => (!keep ? (on ? (tr ? t("声音将发送至 Soniox 转写并译为{lang} · 录音仅存于本机", { lang: langName(tr), $key: true }) : t("声音将发送至 Soniox 转写 · 录音仅存于本机", { $key: true })) : t("录音仅存于本机", { $key: true }))
  : on ? (tr ? t("声音将发送至 Soniox 转写并译为{lang} · 录音保存至城的服务器", { lang: langName(tr), $key: true }) : t("声音将发送至 Soniox 转写 · 录音保存至城的服务器", { $key: true }))
  : t("录音保存至城的服务器", { $key: true }));
/* 字幕译成：开录之前选，这台设备记着；转写没开就不出这一格 */
function TrPick({ api }) {
  const v = api.trTo();
  return (
    <label className="tp-tr"><span>{t("字幕翻译为")}</span>
      <select value={v} onChange={(ev) => api.setTr(ev.target.value)}>
        <option value="">{t("不翻译")}</option>
        {TR_LANGS.map((c) => <option key={c} value={c}>{langName(c)}</option>)}
      </select></label>);
}

/* ---------- 没在录：选一场、红键、录过的 ---------- */
function Home({ os, api, run, tick, sub }) {
  const list = useMemo(() => api.candidates(), [tick]), takes = useMemo(() => api.takes(), [tick]);
  /* 从活动里点「录制」进来的：地址上带着那一场（pol: the event's ref, <host>~<key>, in place of V0.2's fingerprint） */
  const from = /^did:[^/~]+~[^/]+$/.test((sub || "").split("/")[0]) ? sub.split("/")[0] : "";
  const [pick, setPick] = useState(from);
  const e = list.find((x) => x.id === pick) || list[0] || null;
  const w = useMemo(() => api.world(), [tick]);
  const choose = () => {
    if (list.length < 2) return;
    const i = list.indexOf(e);
    setPick(list[(i + 1) % list.length].id);
  };
  return (
    <div className="tp tp-home">
      <aside className="tp-side">
        <header className="tp-top">{from ? <a className="tp-home-b" href={"/events/" + from} aria-label={t("返回活动")}><Raw html={CHEVRON} /></a>
          : <button type="button" className="tp-home-b" data-home="" aria-label={t("返回桌面")}><Raw html={CHEVRON} /></button>}<h1>{os.title()}</h1></header>
        {e ? <button type="button" className="tp-ev on" onClick={choose} aria-label={list.length > 1 ? t("切换活动") : e.title}>
          <span className="tp-ev-t"><b>{e.title || t("未命名")}</b><span>{timeOf(wall(e.start, e.tz))}{e.place ? " · " + e.place : ""} · {isHost(e, api.me) ? t("主办") : e.crew.includes(api.me) ? t("记录员") : t("居民", { $ctx: "录制的活动列表里我和这一场的关系：住在它所属的城里（不是主办、记录员），单数" })}</span></span>
          {["live", "due"].includes(phase(e)) ? <span className="tp-chip live">{t("进行中")}</span> : null}
          {list.length > 1 ? <span className="tp-more">{t("切换活动")}</span> : null}
        </button> : <p className="tp-empty">{t("暂无可录制的活动")}</p>}
        {takes.length ? <section className="tp-takes"><h4>{t("已录制")}</h4>{takes.map((tk) => {
          const ev = w.get(tk.event), row = <><span className="tp-take-t"><b>{ev?.title || t("一段录音")}</b><span>{fmt.dateTime(tk.at, { month: "short", day: "numeric" }) + " · " + clock(tk.dur)}</span></span>
            <span className={"tp-chip " + (tk.left ? "warn" : "ok")}>{tk.left ? t("{n} 段未上传", { n: tk.left }) : tk.block ? t("已添加至本场活动") : t("已上传")}</span></>;
          return tk.block ? <a key={tk.id} className="tp-take" href={"/archive/b/" + tk.block}>{row}</a> : <div key={tk.id} className="tp-take">{row}</div>;
        })}</section> : null}
      </aside>
      <main className="tp-main">
        {e ? <span className="tp-for">{e.title}</span> : null}
        <button type="button" className="tp-rec" disabled={!e} aria-label={t("开始录制")} onClick={run(() => api.start(e))}><i /></button>
        <Off off={api.sttOff(e)} className="tp-off" />
        {/* pol: the city's speech-to-text does not translate, so there is no language to pick */}
        {e && api.sttOn(e) && api.translates() ? <TrPick api={api} /> : null}
        <span className="tp-to">{destination(api.sttOn(e), e && api.sttOn(e) && api.translates() ? api.trTo() : "", !e || api.storable(e))}</span>
      </main>
    </div>);
}

/* ---------- 在录 ---------- */
function Recording({ os, api, rec, run }) {
  const file = useRef(null);
  const now = Date.now(), el = now - rec.started;
  /* 流程单讲到哪一段（主持按「下一环节」就跟着变）：录的人看得到，录音在档案馆里也按它分章 */
  const ev = api.world().get(rec.e.id) || rec.e, i = nowIn(ev, now), seg = i >= 0 ? ev.agenda[i] : null;
  const shot = async (ev) => { const f = ev.target.files[0]; ev.target.value = ""; if (f) try { await api.photo(f); } catch (x) { os.toast(x.message, true); } };
  return (
    <div className="tp tp-live">
      <aside className="tp-side">
        <span className="tp-for">{rec.e.title}{api.moderates(ev) ? <a className="tp-go" href={"/live/" + rec.e.id}>{t("进入现场", { $ctx: "录制时的链接：去这一场的现场，录制在后台照录" })}</a> : null}</span>
        {seg ? <span className="tp-seg"><b>{t("现在", { $ctx: "录制时：流程单正在讲的这一段" })}</b>{seg.title || t("未命名")}{seg.who ? " · " + seg.who : ""}</span> : null}
        <div className="tp-chips">
          <span className="tp-chip rec"><i />{rec.closing ? t("正在保存") : t("录制中")}</span>
          <span className="tp-chip">{t("已上传至 {time}", { time: clock(rec.sent) })}</span>
          {api.online() ? null : <span className="tp-chip warn">{t("离线")}</span>}
          {rec.stt === "failed" ? <span className="tp-chip warn">{t("转写已停止")}</span> : rec.stt === "retry" ? <span className="tp-chip warn">{t("转写重连中")}</span> : null}
          {rec.tr ? <span className="tp-chip">{t("译为{lang}", { lang: langName(rec.tr) })}</span> : null}
        </div>
        {/* 转写停了、在等着重连：原因一行（城的 Soniox 余额不足这类，录的人好去找协调者），停了的后面跟「重试」 */}
        {(rec.stt === "failed" || rec.stt === "retry") && (rec.why || rec.stt === "failed") ? <p className="tp-why">{rec.why}{rec.whyHref ? <a className="tp-why-a" href={rec.whyHref} target="_blank" rel="noopener">{goLabel()}</a> : null}{rec.stt === "failed" && !rec.closing
          ? <button type="button" className="tp-why-b" onClick={() => api.retrySTT()}>{t("重试")}</button> : null}</p> : null}
        <span className="tp-clock">{timer(el)}</span>
        <div className="tp-level" aria-hidden="true">{Array.from({ length: 48 }, (_, i) => { const v = rec.levels[rec.levels.length - 48 + i] ?? 0; return <span key={i} style={{ height: Math.round(10 + v * 90) + "%" }} />; })}</div>
        <div className="tp-ctl">
          <button type="button" className="tp-round" aria-label={t("标记重点")} disabled={rec.closing} onClick={run(api.mark)}><Raw html={FLAG} /><span>{rec.marks}</span></button>
          <button type="button" className="tp-rec stop" aria-label={t("停止")} disabled={rec.closing} onClick={run(api.stop)}><i /></button>
          <button type="button" className="tp-round" aria-label={t("拍照")} disabled={rec.closing} onClick={() => file.current.click()}><Raw html={CAM} /></button>
          <input ref={file} type="file" accept="image/*" capture="environment" hidden onChange={shot} />
        </div>
        {rec.photos.length ? <div className="tp-photos">{rec.photos.map((s, i) => <img key={i} src={s} alt="" />)}</div> : null}
        <span className="tp-to">{destination(api.sttOn(rec.e), rec.tr, api.storable(rec.e))}</span>
      </aside>
      <main className="tp-text" aria-live="polite">
        {rec.shown.length || rec.partial ? <>
          {rec.shown.map((s, i) => <p key={s.t} className={i < rec.shown.length - 2 ? "old" : ""}><b style={{ color: colorOf(s.sp) }}>{s.sp ? t("说话人 {sp}", { sp: s.sp }) : ""} {clock(s.t)}</b>{s.text}</p>)}
          {rec.partial ? <p className="now">{rec.partial}</p> : null}
          {rec.trLines.length ? <div className="tp-trs" lang={rec.tr}>{rec.trLines.map((l, i) => <p key={i} className={i === rec.trLines.length - 1 ? "now" : ""}>{l}</p>)}</div> : null}
        </> : api.sttOff(rec.e) ? <Off off={api.sttOff(rec.e)} className="tp-quiet" /> : <p className="tp-quiet">{api.sttOn(rec.e) && rec.stt !== "failed" ? t("开始说话后显示文字") : ""}</p>}
      </main>
    </div>);
}
