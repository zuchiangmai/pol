import { type RefObject, useCallback, useRef } from "react";

/** A row of pages that snap: the page shown, the box's ref and scroll handler, and a way to turn to a page. */
export interface Pager {
  readonly page: number;
  readonly hold: (el: HTMLDivElement | null) => void;
  readonly turned: () => void;
  readonly turn: (at: number) => void;
  readonly box: RefObject<HTMLDivElement | null>;
}

/**
 * Keeps `page` in step as a row of snapping pages scrolls (told through `setPage`), opens on the page it was left
 * at, and turns to a page on request.
 */
export function usePager(page: number, setPage: (at: number) => void): Pager {
  const box = useRef<HTMLDivElement | null>(null);
  const left = useRef(page);
  const hold = useCallback((el: HTMLDivElement | null) => {
    box.current = el;
    if (left.current > 0) el?.children[left.current]?.scrollIntoView?.({ behavior: "instant", inline: "start", block: "nearest" });
  }, []);
  const turned = (): void => {
    const el = box.current;
    if (!el || el.clientWidth === 0) return;
    const at = Math.round(Math.abs(el.scrollLeft) / el.clientWidth);
    if (at !== page) setPage(at);
  };
  const turn = useCallback((at: number): void => box.current?.children[at]?.scrollIntoView?.({ inline: "start", block: "nearest" }), []);
  return { page, hold, turned, turn, box };
}
