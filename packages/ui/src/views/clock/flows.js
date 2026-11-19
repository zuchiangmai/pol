/* 水钟 on the page's side: what V0.2's src/apps/clock/index.js did with the page, kept as it was.
   The app (market/clock) keeps the measurements on this device and hands over a log (ClockLog,
   @pol/app-kit/views/clock); here the page is measured, the network probed, the list exported, and
   clearing asked on a sheet. V0.2's api (list, probing, subscribe, probe, exportJson, exportCsv, clear)
   is built on the log, and the view (view.jsx) is given it as before.

   What is pol's, not V0.2's:
   - The opening is measured when the view is first drawn, not when the app is loaded: the page's code
     runs only when a view is drawn. The browser keeps what it measured since the page opened, so the
     measurement is of the opening all the same; an opening in which 水钟 is never drawn is not counted.
     One page is counted once: the app knows which openings it was given (log.has).
   - The build: pol's page has no build revision; it is the version of the page's views (@pol/ui's package.json,
     the revision its language packs are cached by). The view shows it as 版本.
   - The network probe asks pol's page and host: the round trip is /.well-known/pol-city (the host's
     smallest answer; pol's page has no /manifest.webmanifest), the bulletin board is the city's
     notice/post records from /.well-known/zu-recs (V0.2: /hub/ev:board). */
import { createElement, useEffect, useMemo } from "react";
import { download } from "../../v02/lib/ui.js";
import { rawFromPage, summarize, groupOf } from "../../v02/lib/perf.js";
import { domain } from "../../v02/lib/i18n.js";
import { hereOrigin } from "../../v02/lib/address.js";
import { VERSION } from "../../version.ts";
import { ClockView } from "./view.jsx";

const t = domain("clock");
const SETTLE = 5000;       // 加载页让开以后再等这么久：中继的第一批、各应用的代码都到了才记
const ROUND = "/.well-known/pol-city";
const board = (city) => "/.well-known/zu-recs?type=notice%2Fpost" + (city ? "&to=" + encodeURIComponent(city) : "");

/* 页面上已经知道的几样：第几次打开（加载页记的）、本机存储用了多少。pol: build is the version of the page's views */
async function extras() {
  let visits = 0, usage = null, quota = null;
  try { visits = Number(localStorage.getItem("sibian-os:visits")) || 0; } catch (e) { /* 读不到就不写 */ }
  try { const est = await navigator.storage?.estimate?.(); if (est) { usage = est.usage ?? null; quota = est.quota ?? null; } } catch (e) { /* 同上 */ }
  return { visits, build: VERSION, usage, quota };
}

/* 这一次打开：加载页让开、再等一会儿才记；这一页已经记过就不记。返回取消 */
export function takeOnce(log) {
  const at = Math.round(performance.timeOrigin);
  if (log.has(at)) return () => {};
  let alive = true, timer = 0;
  const began = performance.now();
  const landed = () => performance.getEntriesByName("sibian:landed").length > 0;
  const take = async () => {
    if (!alive || log.has(at)) return;
    try { await log.add(summarize(await rawFromPage(await extras()))); } catch (e) { console.error(e); }
  };
  const wait = () => {
    if (!alive) return;
    /* 加载页半分钟还没让开也照样记，只是没有「落地」 */
    if (landed() || performance.now() - began > 30000) timer = setTimeout(take, SETTLE);
    else timer = setTimeout(wait, 300);
  };
  wait();
  return () => { alive = false; clearTimeout(timer); };
}

/* V0.2 的 api，建在应用交来的 log 上 */
export function clockApi(os, log) {
  const subs = new Set();
  const changed = () => { for (const fn of [...subs]) { try { fn(); } catch (e) { console.error(e); } } };

  /* 测一次网络：往返（三次很小的请求取最快的）、首页、第一波（这一页 head 里预载的那几个文件，一起取）、公告栏。
     连接已经建好了，量的是往返和带宽，不含建连；建连要多久看「这一次」的连接那一段 */
  let probing = false;
  async function probe() {
    if (probing) return null;
    probing = true;
    changed();
    try {
      const nonce = Date.now().toString(36);
      const tag = (p) => p + (p.includes("?") ? "&" : "?") + "probe=" + nonce;
      const entry = (url) => performance.getEntriesByName(new URL(url, hereOrigin()).href).pop();
      const get = async (p) => {
        const url = tag(p), t0 = performance.now();
        const r = await fetch(url, { cache: "no-store", credentials: "same-origin" });
        const body = await r.arrayBuffer();
        const ms = performance.now() - t0, e = entry(url);
        return { path: p, ok: r.ok, ms, bytes: e?.transferSize || e?.encodedBodySize || body.byteLength, wait: e && e.responseStart > 0 ? e.responseStart - e.requestStart : null };
      };
      const rtts = [];
      for (let i = 0; i < 3; i++) { const x = await get(ROUND); rtts.push(x.wait ?? x.ms); }
      const html = await get("/");
      const wave = [...new Set([...document.querySelectorAll('link[rel="modulepreload"], link[rel="preload"][as="script"], link[rel="stylesheet"], script[src]')]
        .map((n) => n.getAttribute("href") || n.getAttribute("src") || "").filter((h) => h.startsWith("/assets/")))];
      const t0 = performance.now();
      const parts = await Promise.all(wave.map(get));
      const waveMs = performance.now() - t0, waveBytes = parts.reduce((s, x) => s + x.bytes, 0);
      const notices = await get(board(os.city.now()?.id));
      const conn = navigator.connection;
      const rec = {
        v: 1, kind: "probe", at: Date.now(),
        rtt: Math.round(Math.min(...rtts)),
        html: { ms: Math.round(html.ms), bytes: html.bytes },
        wave: { ms: Math.round(waveMs), bytes: waveBytes, n: parts.length, groups: Object.fromEntries([...new Set(parts.map((x) => groupOf(x.path)))].map((g) => [g, parts.filter((x) => groupOf(x.path) === g).reduce((s, x) => s + x.bytes, 0)])) },
        board: { ms: Math.round(notices.ms), bytes: notices.bytes },
        rate: waveMs > 0 ? Math.round(waveBytes / 1024 / (waveMs / 1000)) : null,
        env: { net: conn ? { type: conn.effectiveType || "", rtt: conn.rtt ?? null, down: conn.downlink ?? null, save: !!conn.saveData } : null, ...(await extras()) },
      };
      await log.add(rec);
      return rec;
    } catch (e) {
      os.toast(t("测试失败：{why}", { why: e.message }), true);
      return null;
    } finally {
      probing = false;
      changed();
    }
  }

  /* 导出：JSON 是原样的每一笔；CSV 每笔一行，打开、测网络的列合在一张表里 */
  const stamp = () => new Date().toISOString().slice(0, 16).replace(/[-:T]/g, "");
  const CSV = [
    ["at", (r) => new Date(r.at).toISOString()], ["kind", (r) => r.kind], ["cold", (r) => (r.kind === "boot" ? (r.cold ? 1 : 0) : "")], ["sw", (r) => (r.kind === "boot" ? (r.sw ? 1 : 0) : "")],
    ["connect_ms", (r) => r.nav?.connect], ["ttfb_ms", (r) => r.nav?.ttfb], ["html_ms", (r) => r.nav?.html], ["paint_ms", (r) => r.t?.paint], ["boot_ms", (r) => r.t?.boot],
    ["desk_ms", (r) => r.t?.desk], ["landed_ms", (r) => r.t?.landed], ["crit_requests", (r) => r.crit?.n], ["crit_network", (r) => r.crit?.net], ["crit_kb", (r) => (r.crit ? Math.round(r.crit.bytes / 1024) : "")],
    ["relay_kb", (r) => (r.api ? Math.round(r.api.bytes / 1024) : "")], ["longtask_ms", (r) => r.tasks?.beforeDesk], ["over_budget", (r) => (r.budget ? r.budget.filter((b) => b.ok === false).map((b) => b.key).join(" ") : "")],
    ["rtt_ms", (r) => r.rtt], ["wave_ms", (r) => r.wave?.ms], ["wave_kb", (r) => (r.wave ? Math.round(r.wave.bytes / 1024) : "")], ["rate_kbps", (r) => r.rate], ["board_kb", (r) => (r.board ? Math.round(r.board.bytes / 1024) : "")],
    ["net_type", (r) => r.env?.net?.type], ["net_rtt", (r) => r.env?.net?.rtt], ["net_down", (r) => r.env?.net?.down], ["build", (r) => r.env?.build],
  ];
  const cell = (v) => (v == null ? "" : /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
  return {
    list: () => log.list(),
    probing: () => probing,
    subscribe(fn) {
      subs.add(fn);
      const off = log.subscribe(fn);
      return () => { subs.delete(fn); off(); };
    },
    probe,
    exportJson: () => download(os, `sibian-clock-${stamp()}.json`, JSON.stringify(log.list(), null, 1), "application/json"),
    exportCsv: () => download(os, `sibian-clock-${stamp()}.csv`, [CSV.map(([k]) => k).join(","), ...log.list().map((r) => CSV.map(([, f]) => cell(f(r))).join(","))].join("\n") + "\n", "text/csv"),
    clear: () => os.sheet(`<h2>${t("清空本机记录？")}</h2><p class="say">${t("删除后无法恢复", { $key: true })}</p>
      <div class="links"><button class="btn danger" data-yes>${t("清空")}</button><button class="link" data-close>${t("取消")}</button></div>`,
      (box, close) => { box.querySelector("[data-yes]").onclick = async () => { await log.clear(); close(); }; }),
  };
}

/* 水钟的整页：V0.2 的界面，拿到建在 log 上的 api；画出来时记下这一次打开 */
export function ClockPage(props) {
  const { os, api: log } = props;
  const api = useMemo(() => clockApi(os, log), [os, log]);
  useEffect(() => takeOnce(log), [log]);
  return createElement(ClockView, { ...props, api });
}
