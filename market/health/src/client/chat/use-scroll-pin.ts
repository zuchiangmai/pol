import { useCallback, useLayoutEffect, useRef, useState } from "react";

const NEAR = 24;

export function useScrollPin(on: boolean) {
  const page = useRef<HTMLElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const form = useRef<HTMLFormElement>(null);
  const end = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const [pinned, setPinned] = useState(true);
  const scroller = useCallback((): Element | null => page.current?.closest(".h-shell") ?? document.scrollingElement, []);
  const toEnd = useCallback(
    (smooth = false) => {
      const el = scroller();
      if (!el) return;
      if (smooth)
        el.scrollTo?.({
          top: el.scrollHeight,
          behavior: window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
        });
      else el.scrollTop = el.scrollHeight;
    },
    [scroller],
  );
  const pin = useCallback((on: boolean) => {
    follow.current = on;
    setPinned(on);
  }, []);
  const away = (up: boolean) => {
    const shell = scroller();
    if (!follow.current || !up || !shell) return;
    if (shell.scrollHeight - shell.scrollTop - shell.clientHeight > NEAR + 1) pin(false);
  };
  useLayoutEffect(() => {
    const mark = end.current;
    const shell = scroller();
    if (!mark || !on) return;
    const seen =
      typeof IntersectionObserver === "undefined"
        ? null
        : new IntersectionObserver(
            ([e]) => {
              if (e?.isIntersecting) {
                if (!follow.current) pin(true);
              } else if (follow.current) pin(false);
            },
            { root: shell === document.scrollingElement ? null : shell, rootMargin: `0px 0px ${NEAR}px 0px` },
          );
    seen?.observe(mark);
    const grew = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => follow.current && toEnd());
    for (const el of [list.current, page.current, shell]) if (el) grew?.observe(el);
    if (form.current) grew?.observe(form.current, { box: "border-box" });
    return () => {
      seen?.disconnect();
      grew?.disconnect();
    };
  }, [on, scroller, toEnd, pin]);
  return { page, list, form, end, pinned, pin, toEnd, away };
}
