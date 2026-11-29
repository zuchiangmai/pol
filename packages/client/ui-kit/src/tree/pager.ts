import { guard, PAGER_HAND_MS, PAGER_SETTLE_MS, type Pager, pagerAt } from "@pol/contract/view";
import { type KeyboardEvent, type RefObject, useEffect, useLayoutEffect, useRef } from "react";

interface PagerHandlers {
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
  const movedAt = useRef(0);
  const placed = useRef(false);
  const settle = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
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

function whereIs(node: Element): { page: number; per: number } {
  return pagerAt(
    node.getBoundingClientRect(),
    [...node.children].map((child) => child.getBoundingClientRect()),
  );
}
