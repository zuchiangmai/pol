/* 一份 HTML 的字：导出的文件、阅读副本、复制到剪贴板的几块，和页面上画的是同一套组件（site.tsx），
   在一个不挂在页面上的元素里画一遍，取它的 HTML。 */
import type { ReactNode } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";

/** The HTML `node` draws. */
export function markup(node: ReactNode): string {
  const box = document.createElement("div");
  const root = createRoot(box);
  flushSync(() => root.render(node));
  const html = box.innerHTML;
  root.unmount();
  return html;
}
