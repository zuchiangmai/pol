/** Tells each watched element, once, that it has come within reach of the view. */
export interface Near {
  /** Calls `near` once `el` is within a screen and a half of what is shown; returns the way to stop watching it. */
  track(el: Element, near: () => void): () => void;
  /** Stops watching everything; a later `track` starts again. */
  stop(): void;
}

const scrollerOf = (el: Element): Element | null => {
  for (let at = el.parentElement; at; at = at.parentElement) {
    const { overflowY } = getComputedStyle(at);
    if (overflowY === "auto" || overflowY === "scroll") return at;
  }
  return null;
};

/**
 * One IntersectionObserver for many elements, rooted at the box that scrolls them (the page's frame, not the window,
 * which would clip what lies below and see it only once shown). Without IntersectionObserver every element is near.
 */
export function nearWatch(reach = "150% 0px"): Near {
  const told = new Map<Element, () => void>();
  let io: IntersectionObserver | undefined;
  const seen = (xs: readonly IntersectionObserverEntry[]): void => {
    for (const x of xs) {
      if (!x.isIntersecting) continue;
      const near = told.get(x.target);
      told.delete(x.target);
      io?.unobserve(x.target);
      near?.();
    }
  };
  return {
    track(el, near) {
      if (typeof IntersectionObserver === "undefined") {
        near();
        return () => {};
      }
      io ??= new IntersectionObserver(seen, { root: scrollerOf(el), rootMargin: reach });
      told.set(el, near);
      io.observe(el);
      return () => {
        told.delete(el);
        io?.unobserve(el);
      };
    },
    stop() {
      told.clear();
      io?.disconnect();
      io = undefined;
    },
  };
}
