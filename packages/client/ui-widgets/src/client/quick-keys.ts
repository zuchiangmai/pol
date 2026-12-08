import { useEffect, useRef } from "react";

const QUICK_BYPASS = "button, input, select, textarea, audio, video, [data-no-quick]";

export function useQuickEscape(active: boolean, onEscape: () => void): void {
  useEffect(() => {
    if (!active) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onEscape();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [active, onEscape]);
}

export function useQuickCaptureClick(
  enabled: boolean,
  hasQuick: (id: string) => boolean,
  openById: (id: string, el: HTMLElement, item?: string) => void,
): void {
  const handlersRef = useRef({ hasQuick, openById });
  handlersRef.current = { hasQuick, openById };

  useEffect(() => {
    if (!enabled) return;
    const onClick = (event: MouseEvent): void => {
      if (event.defaultPrevented || event.button !== 0) return;
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      if (!(event.target instanceof Element)) return;
      if (document.querySelector('[role="menu"]')) return;
      if (event.target.closest(QUICK_BYPASS)) return;
      const place = event.target.closest<HTMLElement>("#desk:not([data-editing]) .card-place[data-quick]");
      if (!place) return;
      const id = place.dataset.id ?? "";
      if (id === "" || !handlersRef.current.hasQuick(id)) return;
      const itemEl = event.target.closest<HTMLElement>("[data-quick-item]");
      const rawItem = itemEl && place.contains(itemEl) ? itemEl.dataset.quickItem : undefined;
      event.preventDefault();
      handlersRef.current.openById(id, place, rawItem && rawItem !== "" ? rawItem : undefined);
    };
    window.addEventListener("click", onClick, true);
    return () => window.removeEventListener("click", onClick, true);
  }, [enabled]);
}
