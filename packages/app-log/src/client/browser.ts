// What 日志's page reaches of the browser, in the interface plugin and not in
// a component (dsh's interface adapter; zumind 0160): writing a file to
// download (or, in a frame, where a browser does not let the page download,
// handing it back to be shown), and the clipboard.

import type { Dump } from "./face.ts";

/** Whether the page is in a frame, where a browser does not let it download. */
const framed = (): boolean => {
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
};

/** Downloads `text` as a JSON file named `name`; in a frame, answers it to be shown and copied instead. */
export function save(name: string, text: string): Dump | undefined {
  if (framed()) return { name, text };
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type: "application/json" }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  return undefined;
}

/* 写剪贴板。浏览器的剪贴板接口不让写时（App 里的 WebView 常这样），同一下点击里改用老办法：
   一格看不见的只读文本框，选中、execCommand("copy")。两样都不行才回 false，由页面选中那一段字，请本人自己复制 */
export async function copy(text: string): Promise<boolean> {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      /* 换老办法 */
    }
  }
  const ta = Object.assign(document.createElement("textarea"), { value: text, readOnly: true });
  ta.setAttribute("aria-hidden", "true");
  ta.style.cssText = "position:fixed;inset:0 auto auto 0;width:1px;height:1px;opacity:0;font-size:16px";
  const was = document.activeElement;
  document.body.append(ta);
  let ok = false;
  try {
    ta.select();
    ta.setSelectionRange(0, text.length);
    ok = document.execCommand("copy");
  } catch {
    ok = false;
  }
  ta.remove();
  if (was instanceof HTMLElement) was.focus({ preventScroll: true });
  return ok;
}
