/* V0.2's small helpers that pol still uses: the QR code (qr), the viewfinder (lens), the sheet that scans or takes
   a pasted code (scan, which opens its sheet through the os it is given) and writing to the clipboard (writeClip).
   Popovers, toasts and sheets of the rewritten pages are the parts library's (@pol/ui-kit), not these. */
import { toString as qrSvg } from "../vendor/qrcode.js";
import { domain } from "./i18n.js";

const t = domain("os");

const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

/* 写剪贴板（#471）。浏览器的剪贴板接口不让写时（App 里的 WebView 常这样，文档没拿到焦点时也会），同一下点击里改用老办法：
   一格看不见的只读文本框，选中、execCommand("copy")。只读：手机上不弹键盘；16px：iPhone 不为它放大页面。
   两样都不行才回 false，由调用的地方选中那一段字，请本人自己复制 */
function oldCopy(text) {
  const ta = Object.assign(document.createElement("textarea"), { value: text, readOnly: true });
  ta.setAttribute("aria-hidden", "true");
  ta.style.cssText = "position:fixed;inset:0 auto auto 0;width:1px;height:1px;opacity:0;font-size:16px";
  const was = document.activeElement;
  document.body.append(ta);
  let ok = false;
  try { ta.select(); ta.setSelectionRange(0, text.length); ok = document.execCommand("copy"); } catch (e) { ok = false; }
  ta.remove();
  if (was instanceof HTMLElement) was.focus({ preventScroll: true });
  return ok;
}
/** @param {string} text @returns {Promise<boolean>} */
export async function writeClip(text) {
  if (navigator.clipboard?.writeText) try { await navigator.clipboard.writeText(text); return true; } catch (e) { /* 换老办法 */ }
  return oldCopy(text);
}

export const qr = (text) => qrSvg(text, { type: "svg", margin: 1, errorCorrectionLevel: "M", color: { dark: "#0A1D15", light: "#FFFFFF" } });

/* 认二维码的那份脚本：只用本机这一份（离线缓存里也有）——钥匙就在这个页面里，不把别的网站的脚本请进来 */
async function jsQR() {
  if (!window.jsQR) await new Promise((ok, no) => { const s = document.createElement("script"); s.src = new URL("../vendor/jsQR.js", import.meta.url).href; s.onload = ok; s.onerror = no; document.head.appendChild(s); });
  return window.jsQR;
}
/* 相机：对着 video 元素开相机（给了 device 就开那一个镜头，不然是后置的），每 300ms 认一次二维码，认出来就交给 onHit。
   say(一句话) 报告相机的状况（打开了就传空串），fail() 是没打开，up(镜头的 id) 是开好了。返回关掉相机的函数。
   只经下面的 lens 用：谁都不直接开相机。 */
function camera(video, onHit, say, fail, device = "", up = () => {}) {
  let stream = null, timer = null, stopped = false;
  say(t("正在打开相机…"));
  (async () => {
    try {
      if (!navigator.mediaDevices) throw new Error("no camera");
      const want = (v) => navigator.mediaDevices.getUserMedia({ video: v });
      /* 记着的那个镜头拔掉了、换了设备：退回后置的 */
      stream = device ? await want({ deviceId: { exact: device } }).catch(() => want({ facingMode: "environment" })) : await want({ facingMode: "environment" });
      if (stopped) { stream.getTracks().forEach((t) => t.stop()); return; }
      video.srcObject = stream; await video.play(); say("");
      up(stream.getVideoTracks()[0]?.getSettings?.().deviceId || "");
      const scan = await jsQR();
      const canvas = document.createElement("canvas"), g = canvas.getContext("2d", { willReadFrequently: true });
      timer = setInterval(() => {
        if (!video.videoWidth) return;
        canvas.width = video.videoWidth; canvas.height = video.videoHeight; g.drawImage(video, 0, 0);
        const hit = scan(g.getImageData(0, 0, canvas.width, canvas.height).data, canvas.width, canvas.height);
        if (hit && hit.data) onHit(hit.data);
      }, 300);
    } catch (e) { if (!stopped) fail(); }
  })();
  return () => { stopped = true; clearInterval(timer); if (stream) stream.getTracks().forEach((t) => t.stop()); video.srcObject = null; };
}

/* 这个网站已经被允许用相机了吗。没问过、问不了（有的浏览器不支持这样问）一律当没有 */
async function cameraGranted() {
  try { return (await navigator.permissions.query({ name: "camera" })).state === "granted"; } catch (e) { return false; }
}

/* 上次用的镜头：只记在这台设备上（镜头的 id 按网站分，别的网站看不到） */
const LENS = "sibian-os:camera";
const FLIP = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 8.5A1.5 1.5 0 0 1 5.5 7h2.2l1.5-2h5.6l1.5 2h2.2A1.5 1.5 0 0 1 20 8.5v9a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 17.5z"/><path d="M9 12.5a3 3 0 0 1 5.2-2M15 13.5a3 3 0 0 1-5.2 2"/><path d="M14.5 8.8v1.9h-1.9M9.5 17.2v-1.9h1.9"/></svg>';
const CAM = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="M4 8.5A1.5 1.5 0 0 1 5.5 7h2.2l1.5-2h5.6l1.5 2h2.2A1.5 1.5 0 0 1 20 8.5v9a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 17.5z"/><circle cx="12" cy="13" r="3.4"/></svg>';
const X = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>';

/* 取景框：相机只在人点了「打开相机」以后才开，浏览器也是这时才问许可。
   例外只有一个：这个网站已经被允许用相机、人又是点「扫码」进来的（auto），就直接开。
   开着的时候角上一个「关掉」；页面切到后台就关，回来要再点一下。返回收起的函数（关相机、拆掉监听）。 */
export function lens(box, onHit, { auto = true } = {}) {
  box.classList.add("cam");
  box.innerHTML = `<video playsinline muted></video>
    <div class="cam-idle"><button type="button" class="cam-go">${CAM}${t("打开相机")}</button><p class="cam-note">${t("画面仅在本机识别，不会上传")}</p></div>
    <p class="cam-say" hidden></p>
    <button type="button" class="cam-flip" aria-label="${t("切换摄像头")}" hidden>${FLIP}</button>
    <button type="button" class="cam-off" aria-label="${t("关闭相机")}">${X}</button>`;
  const video = box.querySelector("video"), say = box.querySelector(".cam-say"), note = box.querySelector(".cam-note"), flip = box.querySelector(".cam-flip");
  let stop = null, gone = false, using = "";
  const set = (s) => { box.dataset.state = s; };
  const close = () => { if (stop) { stop(); stop = null; } say.hidden = true; set("idle"); };
  const NOTE = note.textContent;
  let device = "";
  try { device = localStorage.getItem(LENS) || ""; } catch (e) { /* 读不到就用后置的 */ }
  /* 开好了才知道有几个镜头（没给许可以前浏览器不说）：两个以上，角上多一个「换一个镜头」 */
  const opened = async (id) => {
    using = id;
    try { flip.hidden = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === "videoinput").length < 2; } catch (e) { flip.hidden = true; }
  };
  const open = () => {
    if (stop || gone) return;
    set("on");
    note.textContent = NOTE;
    stop = camera(video, onHit, (t) => { say.textContent = t; say.hidden = !t; }, () => { close(); note.textContent = t("无法打开相机：浏览器未授权，或相机正被其他应用占用"); }, device, opened);
  };
  flip.onclick = async () => {
    let cams = [];
    try { cams = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === "videoinput" && d.deviceId); } catch (e) { return; }
    if (cams.length < 2) return;
    device = cams[(cams.findIndex((d) => d.deviceId === using) + 1) % cams.length].deviceId;
    try { localStorage.setItem(LENS, device); } catch (e) { /* 存不下，下次还是后置的 */ }
    close();
    open();
  };
  box.querySelector(".cam-go").onclick = open;
  box.querySelector(".cam-off").onclick = close;
  const onVis = () => { if (document.hidden) close(); };
  document.addEventListener("visibilitychange", onVis);
  set("idle");
  if (auto) cameraGranted().then((ok) => { if (ok && !document.hidden) open(); });
  return () => { gone = true; close(); document.removeEventListener("visibilitychange", onVis); };
}

/* 扫码：有相机就用相机（照 lens 的规矩开）；没有，或者不想开，就把码粘进来。onCode 返回 true 表示收下了。
   纸是 os 所属的那个应用的：应用停了，纸收起，相机也关掉。 */
export function scan(os, title, hint, onCode, more) {
  return os.sheet(
    `<h2>${esc(title)}</h2>${hint ? `<p class="meta">${esc(hint)}</p>` : ""}
     <div class="cam"></div>
     <div class="row" style="margin-top:14px"><input class="field grow" id="scanCode" placeholder="${t("粘贴码")}" autocomplete="off"><button class="btn primary" data-ok>${t("确定")}</button></div>
     <p class="say bad" data-err></p>`,
    (el, close) => {
      const err = el.querySelector("[data-err]"), input = el.querySelector("input");
      let done = false;
      const take = async (code) => { if (done) return; const r = await onCode(code.trim()); if (r === true) { done = true; close(); } else err.textContent = r || t("此码无效"); };
      el.querySelector("[data-ok]").onclick = () => input.value.trim() ? take(input.value) : (err.textContent = t("请先粘贴"));
      input.oninput = () => { err.textContent = ""; };
      input.onkeydown = (e) => { if (e.key === "Enter") el.querySelector("[data-ok]").click(); };
      const off = lens(el.querySelector(".cam"), take), also = more && more(el, close);
      return () => { if (typeof off === "function") off(); if (typeof also === "function") also(); };
    }
  );
}
