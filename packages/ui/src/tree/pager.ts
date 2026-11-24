// A scroll-snap row of pages an app made a pager (view.ts `pager`): the
// arrow keys turn its pages; when the person has scrolled it, the app is told
// where it is; after each render it goes to the page the app asks for, or
// tells the app how many pages fit now. React keeps the element across a
// redraw, so where it is scrolled and when the person last moved it by hand
// stay with it; the DOM renderer carries both over to a new element instead.

import { guard, PAGER_HAND_MS, PAGER_SETTLE_MS, type Pager, pagerAt } from "@pol/contract/view";
import { type KeyboardEvent, type RefObject, useEffect, useLayoutEffect, useRef } from "react";

export interface PagerHandlers {
  readonly onWheel?: () => void;
  readonly onTouchStart?: () => void;
  readonly onPointerDown?: () => void;
  readonly onScroll?: () => void;
  readonly onKeyDown?: (event: KeyboardEvent<HTMLElement>) => void;
}

export function usePager(
  ref: RefObject<HTMLElement | null>,
  pager: Pager | undefined,
  report: (err: unknown) => void,
  after: () => void,
): { readonly handlers: PagerHandlers } {
  /** When the person last moved it by hand; a redraw then does not pull it back. */
  const movedAt = useRef(0);
  /** It has been placed once: from then on it moves to a page smoothly. */
  const placed = useRef(false);
  const settle = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  /** The pager of the last render, for a scroll that settles after it. */
  const latest = useRef(pager);

  useLayoutEffect(() => {
    latest.current = pager;
    const node = ref.current;
    if (!pager || !node) return;
    const at = whereIs(node);
    if (pager.page !== at.page && Date.now() - movedAt.current >= PAGER_HAND_MS) {
      node.children[pager.page]?.scrollIntoView({ behavior: placed.current ? "smooth" : "instant", block: "nearest", inline: "start" });
    } else if (pager.page === at.page && pager.per !== at.per) {
      guard(pager.onPage, report, after)(at.page, at.per);
    }
    placed.current = true;
  });
  useEffect(() => () => clearTimeout(settle.current), []);

  if (!pager) return { handlers: {} };
  const moved = (): void => {
    movedAt.current = Date.now();
  };
  return {
    handlers: {
      onWheel: moved,
      onTouchStart: moved,
      onPointerDown: moved,
      onScroll: () => {
        clearTimeout(settle.current);
        settle.current = setTimeout(() => {
          const node = ref.current;
          const now = latest.current;
          if (!node?.isConnected || !now) return;
          const at = whereIs(node);
          if (at.page !== now.page || at.per !== now.per) guard(now.onPage, report, after)(at.page, at.per);
        }, PAGER_SETTLE_MS);
      },
      onKeyDown: (event) => {
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        event.preventDefault();
        moved();
        const node = event.currentTarget;
        node.scrollBy({ left: (event.key === "ArrowRight" ? 1 : -1) * node.clientWidth, behavior: "smooth" });
      },
    },
  };
}

/** Where a pager element is: view.ts's pagerAt, measured. */
function whereIs(node: Element): { page: number; per: number } {
  return pagerAt(
    node.getBoundingClientRect(),
    [...node.children].map((child) => child.getBoundingClientRect()),
  );
}
