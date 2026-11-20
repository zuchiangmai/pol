/* 几个到处用的小东西：转义、下载、二维码、扫码、行内编辑。
   提示条和弹出的纸不在这里画：它们是 shell.overlay 插槽里的东西（提示条在 packages/client/ui-layout，弹纸在 src/sheet-host.tsx），
   经应用自己的 os.toast、os.sheet 出来。下面要弹纸的几个函数都把 os 当第一个参数传进来。 */
import { toString as qrSvg } from "../vendor/qrcode.js";
import { domain } from "./i18n.js";
import { sigil } from "./sigil.js";
import { ours } from "./address.js";

const t = domain("os");

export const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
export const short = (did) => did.length > 28 ? did.slice(0, 16) + "…" + did.slice(-6) : did;
export const when = (iso) => { const d = new Date(iso); return isNaN(d) ? "" : d.toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }); };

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

export function download(os, name, text, type = "application/json") {
  let framed = false; try { framed = window.self !== window.top; } catch (e) { framed = true; }
  if (!framed) {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([text], { type }));
    a.download = name; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    return;
  }
  /* 被嵌在别处时浏览器不让下载：把内容摆出来复制 */
  os.sheet(`<h2>${esc(name)}</h2>
    <pre class="dump" tabindex="0">${esc(text)}</pre><div class="links"><button class="btn primary" data-copy>${t("复制")}</button><button class="link" data-close>${t("关闭")}</button></div>`,
    (el) => { el.querySelector("[data-copy]").onclick = async () => { if (await writeClip(text)) { os.toast(t("已复制")); return; } const r = document.createRange(); r.selectNodeContents(el.querySelector(".dump")); getSelection().removeAllRanges(); getSelection().addRange(r); os.toast(t("已选中，请手动复制")); }; });
}

/* 应用自己的样式表：装上时挂到页面上，卸下时跟着应用的其它副作用一起撤掉。等它加载完再画，免得先闪一下没样式的页面。 */
export const stylesheet = (ctx, href) => new Promise((done) => ctx.effect(() => {
  const link = Object.assign(document.createElement("link"), { rel: "stylesheet", href });
  link.onload = link.onerror = () => done();
  document.head.appendChild(link);
  return () => link.remove();
}));

export const qr = (text) => qrSvg(text, { type: "svg", margin: 1, errorCorrectionLevel: "M", color: { dark: "#0A1D15", light: "#FFFFFF" } });

/* 认二维码的那份脚本：只用本机这一份（离线缓存里也有）——钥匙就在这个页面里，不把别的网站的脚本请进来 */
async function jsQR() {
  if (!window.jsQR) await new Promise((ok, no) => { const s = document.createElement("script"); s.src = new URL("../vendor/jsQR.js", import.meta.url).href; s.onload = ok; s.onerror = no; document.head.appendChild(s); });
  return window.jsQR;
}
/* 从一张图里读二维码（把恢复单那张图选回来、和手上的恢复密钥比：#471 存账号时用过，#485 起留给之后「请本人确认」那一步）：只在本机认，图不离开这台设备。
   认不出给空串；读不了的图（格式不认得）抛错。长边超过 1600 的先缩小——手机截图认起来慢，恢复单本身是 1080 宽 */
/** @param {Blob} file @returns {Promise<string>} */
export async function qrIn(file) {
  const scan = await jsQR(), bmp = await createImageBitmap(file);
  const k = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
  const canvas = Object.assign(document.createElement("canvas"), { width: Math.round(bmp.width * k), height: Math.round(bmp.height * k) });
  const g = canvas.getContext("2d", { willReadFrequently: true });
  g.drawImage(bmp, 0, 0, canvas.width, canvas.height);
  bmp.close?.();
  return scan(g.getImageData(0, 0, canvas.width, canvas.height).data, canvas.width, canvas.height)?.data || "";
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

/* 扫到的是城邦自己的链接（活动、现场、档案馆……）：在这台设备、这个身份里直接打开。用手机自带的相机扫，
   链接会在另一个浏览器（或主屏幕外的 Safari、微信）里打开，那里没有这个身份，就又要登录一遍。
   同一个网站的在应用里换地址（? 后面带的原样留着）；别的城邦网站（城自己的域名）开新标签页，那一场的记录在那边。
   认出来就打开、返回 true；不是城邦的链接返回 false */
const APP_LINK = /^\/(events|live|archive|passport|kiln|agora|garden|friends|embassy|clock|tape|health)(\/[^\s]*)?$/;
export function openLink(os, code) {
  let u;
  try { u = new URL(String(code).trim()); } catch (e) { return false; }
  const path = u.pathname.replace(/\/+$/, ""), join = /^\/(?:passport\/)?join\/([0-9a-f]{16})$/.exec(path);
  if (!/^https?:$/.test(u.protocol) || !(join || APP_LINK.test(path))) return false;
  /* 邀请链接：钥匙在 # 后面，交给护照（/passport/join/<城>） */
  if (ours(u.href)) os.go(join ? "passport/join/" + join[1] + u.hash : path.slice(1) + u.search);
  else window.open(u.href, "_blank", "noopener");
  return true;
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

/* 行内编辑：全站只有这一种改字的方式。有权限的字带 data-edit，点了就改，停手或离开就自动保存，不需要保存按钮。
   onSave(key, value, node) 返回 false 表示没保存上；返回一句话，就把这句话显示在旁边。 */
const pending = new Set();
/* 点任何地方之前，先把还没存的字存掉，免得页面一重画就丢了 */
document.addEventListener("pointerdown", (e) => { pending.forEach((commit) => { if (!e.target.closest || e.target.closest("[data-edit]") !== commit.node) commit(); }); }, true);

export function bindEdits(root, onSave) {
  root.querySelectorAll("[data-edit]").forEach((n) => bindEdit(n, onSave));
}

/* 一个字段。存上的值记在 n._saved：外面（React 的 Editable）换了值，改它就行，不会被当成改动再存一次 */
export function bindEdit(n, onSave) {
    if (n.isContentEditable) return;
    n.contentEditable = "plaintext-only";
    if (!n.isContentEditable) n.contentEditable = "true";
    n.spellcheck = false;
    n._saved = n.textContent;
    let timer = null;
    /* pol: one save per value. The pause and the blur both commit; while a save is on its way a commit only notes
       that it came, and runs once the save is done if the text is no longer the value just saved or tried. */
    let saving = false, again = false;
    const flag = (t, bad) => { n.dataset.flag = t; n.classList.toggle("bad", !!bad); clearTimeout(n._f); n._f = setTimeout(() => { delete n.dataset.flag; }, 1400); };
    const text = () => n.textContent.replace(/ /g, " ").trim();
    const commit = async () => {
      clearTimeout(timer); pending.delete(commit);
      if (!n.isConnected) return;
      if (saving) { again = true; return; }
      const v = text();
      if (!v) n.innerHTML = "";
      if (v === n._saved) return;
      saving = true;
      let r;
      try { r = await onSave(n.dataset.edit, v, n); } catch (e) { r = e?.message || false; } finally { saving = false; }
      const ok = r !== false && typeof r !== "string";
      if (ok) n._saved = v;
      flag(ok ? t("已保存") : typeof r === "string" ? r : t("保存失败"), !ok);
      if (again) { again = false; if (n.isConnected && text() !== v) commit(); }
    };
    n.addEventListener("input", () => {
      const max = +n.dataset.max || 0;
      if (max && n.textContent.length > max) { n.textContent = n.textContent.slice(0, max); getSelection().selectAllChildren(n); getSelection().collapseToEnd(); }
      clearTimeout(timer); timer = setTimeout(commit, 700); pending.add(commit);
    });
    commit.node = n;
    n.addEventListener("blur", commit);
    n.addEventListener("keydown", (e) => { if (e.key === "Enter" && !n.hasAttribute("data-multi")) { e.preventDefault(); n.blur(); } e.stopPropagation(); });
    n.addEventListener("paste", (e) => { e.preventDefault(); document.execCommand("insertText", false, (e.clipboardData.getData("text/plain") || "").replace(n.hasAttribute("data-multi") ? /$^/ : /\s*\n\s*/g, " ")); });
}

/* 一行就提交的输入：写完按回车。用于提问、提观点这种「说一句」的地方。 */
export function bindSay(node, onSay) {
  node.contentEditable = "plaintext-only"; if (!node.isContentEditable) node.contentEditable = "true";
  node.addEventListener("keydown", async (e) => {
    e.stopPropagation();
    if (e.key !== "Enter" || e.shiftKey) return;
    e.preventDefault();
    const v = node.textContent.trim(), r = await onSay(v);
    if (r === true) node.innerHTML = ""; else { node.dataset.flag = r || t("提交失败"); node.classList.add("bad"); setTimeout(() => { delete node.dataset.flag; node.classList.remove("bad"); }, 1800); }
  });
}

/* 递过去 / 接一个（beamOut、beamIn）在 V0.2 里走 services/beam；pol 里等同网服务（@pol/near）有了再接，这里先不带。 */

/* 在地图上找一个地点：一张纸，开源的 OpenStreetMap 在前，再是 Google 地图，最后能把这句地点复制走（贴进别的导航软件）。
   地点只是一句字、没有坐标，地图那边拿它去搜；链接都新开一页。活动页、策展的地点都用它 */
export const MAP_ICON = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 4.5 3.5 6.5v13l5.5-2 6 2 5.5-2v-13l-5.5 2-6-2Z"/><path d="M9 4.5v13M15 6.5v13"/></svg>';
const OUT = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 17 17 7M9 7h8v8"/></svg>';
const COPY = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="8.5" y="8.5" width="11" height="11" rx="2"/><path d="M15.5 8.5V6a1.5 1.5 0 0 0-1.5-1.5H6A1.5 1.5 0 0 0 4.5 6v8A1.5 1.5 0 0 0 6 15.5h2.5"/></svg>';
export function openMap(os, place, links) {
  const name = String(place || "").trim().replace(/\s+/g, " ");
  const [osm, g] = links;
  const row = (href, mark, cls, title, sub) => `<li><a class="map-go" href="${esc(href)}" target="_blank" rel="noopener noreferrer" data-close><span class="map-mark ${cls}">${mark}</span><span class="map-t"><b>${title}</b>${sub ? `<span>${sub}</span>` : ""}</span>${OUT}</a></li>`;
  os.sheet(`<h2 class="map-h" dir="auto">${esc(name)}</h2>
    <ul class="plain map-pick">
      ${row(osm.href, "OSM", "osm", "OpenStreetMap", esc(t("开源地图")))}
      ${row(g.href, "G", "g", esc(t("Google 地图")), "")}
      <li><button type="button" class="map-go" data-copy><span class="map-mark">${COPY}</span><span class="map-t"><b>${esc(t("复制地点"))}</b></span></button></li>
    </ul>`,
  (box, close) => {
    box.querySelector("[data-copy]").onclick = async () => {
      try { await navigator.clipboard.writeText(name); os.toast(t("已复制")); close(); } catch (e) { os.toast(t("复制失败"), true); }
    };
  });
}

export { sigil, cityMark } from "./sigil.js";
