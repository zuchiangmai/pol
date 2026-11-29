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
