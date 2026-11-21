/* What 健康 still takes from V0.2's small helpers (views/health/deps.ts, view.tsx): writing to the clipboard
   (writeClip) and the QR code (qr, ../../qr). Scanning is 健康's own scan sheet now (views/health/scan-sheet.tsx).
   Only 健康 uses this file; it goes with 健康's old view (../../legacy-health). */
export { qr } from "../../qr/index.js";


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
