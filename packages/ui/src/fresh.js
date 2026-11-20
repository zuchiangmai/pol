/* 开着的页面换新版（#45）。浏览器只在导航时查 sw.js；手机上加到主屏的城邦从后台切回来只是恢复，不导航，
   新版就一直查不到；新版接手了（controllerchange），开着的页面也照旧跑旧代码。2026-10 有手机停在十月中以前的一版：
   那一版不认建城的人一签就让人卸任，卸任的人还看到协调者的大使馆，服务器不收他签的东西，旧的大使馆又把不收说成「未连接中继」。
   所以：切回前台时请浏览器查一次新版（一分钟最多一次；开着的时候每半小时一次）；新版接手以后，在不打断人的时候重新载入——
   在后台的时候，或者刚切回前台十五秒内、人还没动手（没点、没按键）；十秒内最多载入一次。切回来已经点进了哪里，再载入就是从人手底下
   把页面抽走：等他下一次切走，或者下一次切回来。这些时候也等下一次：纸开着、看得见的输入框里有写到一半的字（搜索框除外）、
   在放录音视频、开着看得见的框（工坊应用、嵌进来的视频：框里的事外面看不见），应用说了正在做的事（hold，比如录音：
   载入会掐掉录音机，最后一段就丢了）。
   第一次装上 service worker 时页面本来就是这一版，不算新版。
   sw、doc、reload、now、timers 都由外面给（src/main.ts），在 Node 里就能测（test/offline.test.mjs） */
// @ts-check

const CHECK_GAP = 60e3, CHECK_EVERY = 30 * 60e3, FRESH = 15e3, RELOAD_GAP = 10e3;
const holds = new Set();
/* 正在做、不能被重新载入打断的事：拿到一个 release，做完了调它（录制在录的时候就 hold 着） */
export function hold() {
  const k = {};
  holds.add(k);
  return () => { holds.delete(k); };
}
/* 会写到一半的地方：多行的、单行的文字框，可编辑的块。搜索框、只读的、看不见的（收起的过程日志里那一格原始记录）不算 */
const FIELDS = 'textarea, input:not([type]), input[type="text"], input[type="email"], input[type="url"], input[type="tel"], input[type="number"], [contenteditable=""], [contenteditable="true"]';

/** @param {{ sw: any, doc: any, reload: () => void, now?: () => number, timers?: { setInterval: (fn: () => void, ms: number) => unknown } }} o */
export function keepFresh({ sw, doc, reload, now = Date.now, timers = globalThis }) {
  let ctl = sw.controller, stale = false, checked = -Infinity, shown = now(), reloaded = -Infinity, touched = false;
  const check = () => {
    if (now() - checked < CHECK_GAP) return;
    checked = now();
    Promise.resolve(sw.getRegistration?.()).then((reg) => reg?.update()).catch(() => {});
  };
  const busy = () => {
    if (holds.size || doc.querySelector(".sheet-wrap, .k-wrap")) return true;
    /* 看得见：display、visibility 都算（收起的应用页是 visibility: hidden，盒子还在）；老浏览器没有 checkVisibility，看有没有盒子 */
    const seen = (/** @type {any} */ x) => (x.checkVisibility ? x.checkVisibility({ visibilityProperty: true }) : x.getClientRects ? x.getClientRects().length > 0 : true);
    if ([...doc.querySelectorAll("audio, video")].some((/** @type {any} */ m) => !m.paused && !m.ended)) return true;
    if ([...doc.querySelectorAll("iframe")].some(seen)) return true;
    return [...doc.querySelectorAll(FIELDS)].some((/** @type {any} */ x) => !x.readOnly && !x.disabled && seen(x) && String(x.isContentEditable ? x.textContent : x.value || "").trim());
  };
  const maybe = () => {
    if (!stale || busy() || now() - reloaded < RELOAD_GAP) return;
    reloaded = now();
    reload();
  };
  /* 这一次在前台，人动过手没有 */
  for (const type of ["pointerdown", "keydown"]) doc.addEventListener(type, () => { touched = true; }, { capture: true, passive: true });
  sw.addEventListener("controllerchange", () => {
    if (ctl) {
      stale = true;
      if (doc.visibilityState === "hidden" || (now() - shown < FRESH && !touched)) maybe();
    }
    ctl = sw.controller;
  });
  doc.addEventListener("visibilitychange", () => {
    if (doc.visibilityState === "hidden") return maybe();
    shown = now();
    touched = false;
    if (stale) return maybe();
    check();
  });
  timers.setInterval(() => { if (doc.visibilityState === "visible") check(); }, CHECK_EVERY);
}
