// What 护照's booklet reaches of the browser, in the interface plugin and not
// in a component (dsh's interface adapter; zumind 0160): how wide the
// booklet's box is and how high the window, the arrow keys pressed anywhere
// on the page, a wheel over the page names, whether the person asked for less
// motion, and the camera's viewfinder (@pol/qr lens).
// Each answers the way to stop.

import type { PassportBrowser } from "./booklet.tsx";

export const browser: PassportBrowser = {
  measure(box, fit) {
    const run = (): void => fit(box.clientWidth, window.innerHeight);
    run();
    window.addEventListener("resize", run);
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(run);
    observer?.observe(box);
    return () => {
      window.removeEventListener("resize", run);
      observer?.disconnect();
    };
  },
  arrows(turn) {
    const key = (e: KeyboardEvent): void => {
      if ((e.key !== "ArrowRight" && e.key !== "ArrowLeft") || e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
      const from = e.target instanceof Element ? e.target : null;
      if (from?.closest("input, textarea, select, [contenteditable]")) return;
      turn(e.key, from);
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  },
  sideways(row) {
    const wheel = (e: WheelEvent): void => {
      if (row.scrollWidth <= row.clientWidth || Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
      row.scrollLeft += e.deltaY;
      e.preventDefault();
    };
    row.addEventListener("wheel", wheel, { passive: false });
    return () => row.removeEventListener("wheel", wheel);
  },
  calm: () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion:reduce)").matches,
  embedded: () =>
    /MicroMessenger|Weibo|\bQQ\/|DingTalk|LarkLocale|Feishu|BytedanceWebview|FBAN|FBAV|Instagram|\bLine\//i.test(
      globalThis.navigator?.userAgent ?? "",
    ),
  lens(box, onCode) {
    let stop: (() => void) | undefined;
    let gone = false;
    void import("@pol/qr").then(
      (ui) => {
        if (!gone) stop = ui.lens(box, onCode);
      },
      // No viewfinder: the code is pasted.
      () => undefined,
    );
    return () => {
      gone = true;
      stop?.();
    };
  },
};
