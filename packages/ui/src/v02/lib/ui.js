/* What 健康 still takes from V0.2's small helpers (views/health/deps.ts, view.tsx): the sheet that scans or takes a
   pasted code (scan, which opens its sheet through the os it is given), writing to the clipboard (writeClip), and the
   QR code (qr, ../../qr). Only 健康 uses this file; it goes with 健康's old view (../../legacy-health). */
import { domain } from "../../locale/i18n.js";
import { lens } from "../../qr/index.js";

export { qr } from "../../qr/index.js";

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
