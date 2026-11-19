/* 项目页上的一份文稿（PDF、PPTX）：一页一页翻，「演示」铺满整屏，← → 翻页、Esc 退出，点左半边上一页、右半边下一页。
   怎么画在 lib/deck.js：PDF 画进 canvas，PPTX 拼成小页面放进 sandbox="" 的框。字节从城的服务器按指纹取、先验指纹（api.bytes），
   再交给阅读器（api.open）；画不出来的也照样能下载原文件。 */
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { domain } from "../../v02/lib/i18n.js";
import { useFile } from "../../v02/file.tsx";

const t = domain("hack");
const PREV = <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 6l-6 6 6 6" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" /></svg>;
const NEXT = <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 6l6 6-6 6" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" /></svg>;
const CLOSE = <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" /></svg>;
const sizeOf = (n) => (n >= 1048576 ? (n / 1048576).toFixed(1) + " MB" : Math.max(1, Math.round(n / 1024)) + " KB");

/* 一页：宽度跟着外面的框走（ResizeObserver），换页、换宽都重画 */
function Page({ d, i, fit }) {
  const box = useRef(null), canvas = useRef(null), frame = useRef(null);
  const [bad, setBad] = useState(false);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    let last = 0;
    const draw = () => {
      const r = d.ratio(i), w = fit ? Math.min(el.clientWidth, el.clientHeight / r) : el.clientWidth;
      if (!w || Math.abs(w - last) < 1) return;
      last = w;
      Promise.resolve(d.draw(i, d.kind === "pdf" ? canvas.current : frame.current, Math.floor(w))).catch(() => setBad(true));
      if (frame.current) { frame.current.style.width = Math.floor(w) + "px"; frame.current.style.height = Math.floor(w * r) + "px"; }
    };
    draw();
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(draw) : null;
    ro?.observe(el);
    return () => ro?.disconnect();
  }, [d, i, fit]);
  if (bad) return <p className="hk-deck-bad">{t("无法预览此文件")}</p>;
  return (
    <div ref={box} className={"hk-deck-page" + (fit ? " fit" : "")} style={fit ? undefined : { aspectRatio: `1 / ${d.ratio(i)}` }}>
      {d.kind === "pdf" ? <canvas ref={canvas} /> : <iframe ref={frame} sandbox="" referrerPolicy="no-referrer" title={t("第 {n} 页", { n: i + 1 })} tabIndex={-1} />}
    </div>);
}

/* 铺满整屏：能进系统全屏就进（手机上的 Safari 不行，也照样铺满） */
function Show({ d, i, go, close, name }) {
  const root = useRef(null);
  useEffect(() => {
    const key = (ev) => {
      if (["ArrowRight", "PageDown", " ", "Enter"].includes(ev.key)) { ev.preventDefault(); go(1); }
      else if (["ArrowLeft", "PageUp"].includes(ev.key)) { ev.preventDefault(); go(-1); }
      /* 用掉了这一下 Esc：桌面看到 defaultPrevented 就不回桌面（system/desktop.tsx） */
      else if (ev.key === "Escape") { ev.preventDefault(); close(); }
    };
    document.addEventListener("keydown", key);
    const el = root.current;
    try { el?.requestFullscreen?.().catch(() => {}); } catch (x) { /* 不支持就只铺满 */ }
    const left = () => { if (!document.fullscreenElement) close(); };
    document.addEventListener("fullscreenchange", left);
    el?.focus();
    return () => {
      document.removeEventListener("keydown", key);
      document.removeEventListener("fullscreenchange", left);
      if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
    };
  }, []);
  const tap = (ev) => { const r = ev.currentTarget.getBoundingClientRect(); go(ev.clientX - r.left < r.width / 3 ? -1 : 1); };
  return createPortal(
    <div ref={root} className="hk-show" role="dialog" aria-label={name} tabIndex={-1}>
      <div className="hk-show-stage" onClick={tap}><Page d={d} i={i} fit /></div>
      <div className="hk-show-bar">
        <button type="button" onClick={() => go(-1)} disabled={i === 0} aria-label={t("上一页")}>{PREV}</button>
        <span>{t("{n} / {total}", { n: i + 1, total: d.count })}</span>
        <button type="button" onClick={() => go(1)} disabled={i >= d.count - 1} aria-label={t("下一页")}>{NEXT}</button>
        <button type="button" className="hk-show-x" onClick={close} aria-label={t("退出演示")}>{CLOSE}</button>
      </div>
    </div>, document.body);
}

export function Deck({ os, api, f }) {
  const [d, setD] = useState(null), [bytes, setBytes] = useState(null), [bad, setBad] = useState(false);
  const [i, setI] = useState(0), [show, setShow] = useState(false);
  useEffect(() => {
    let off = false, opened = null;
    setD(null); setBad(false); setI(0); setBytes(null);
    api.bytes(f).then(async (b) => {
      if (off) return;
      setBytes(b);
      try { const x = await api.open(b, f.type); if (off) return x.close(); opened = x; setD(x); } catch (err) { if (!off) setBad(true); }
    }).catch(() => { if (!off) setBad(true); });
    return () => { off = true; opened?.close(); };
  }, [f.file]);
  /* 下载原文件：一开始就有，指着城的那份（pol: os.file, by its CID）；字节取到、验过指纹以后换成本机的 */
  const kept = useFile(os, f.file, f.type);
  const [href, setHref] = useState("");
  useEffect(() => {
    if (!bytes) { setHref(""); return; }
    const u = URL.createObjectURL(new Blob([bytes], { type: f.type }));
    setHref(u);
    return () => URL.revokeObjectURL(u);
  }, [bytes, f.file]);
  const go = (k) => setI((x) => Math.max(0, Math.min((d?.count || 1) - 1, x + k)));
  const kind = api.kind(f.type).toUpperCase();
  return (
    <figure className="hk-deck">
      {bad ? <p className="hk-deck-bad">{t("无法预览此文件")}</p> : !d ? <div className="hk-deck-page wait" aria-busy="true" /> : show ? <div className="hk-deck-page wait" /> : <Page d={d} i={i} />}
      <figcaption className="hk-deck-bar">
        {d && d.count > 1 ? <>
          <button type="button" className="hk-ib" onClick={() => go(-1)} disabled={i === 0} aria-label={t("上一页")}>{PREV}</button>
          <span className="hk-deck-n">{t("{n} / {total}", { n: i + 1, total: d.count })}</span>
          <button type="button" className="hk-ib" onClick={() => go(1)} disabled={i >= d.count - 1} aria-label={t("下一页")}>{NEXT}</button>
        </> : null}
        <span className="hk-deck-name grow"><b>{f.name || kind}</b><span className="m">{kind} · {sizeOf(f.size)}</span></span>
        {d ? <button type="button" className="btn sm" onClick={() => setShow(true)}>{t("演示")}</button> : null}
        <a className="btn sm ghost" href={href || kept || undefined} download={f.name || "slides." + api.kind(f.type)}>{t("下载")}</a>
      </figcaption>
      {show && d ? <Show d={d} i={i} go={go} close={() => setShow(false)} name={f.name || kind} /> : null}
    </figure>);
}
