import type { DeskMark } from "@pol/ui-kit/desk-card";
import { Icon } from "@pol/ui-kit/figures";
import { type CSSProperties, type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { DeskQuickOwner, WidgetOffer } from "../model.ts";
import { useQuickEscape } from "./quick-keys.ts";
import "./quick-look.css";

export interface QuickOpen {
  readonly widget: WidgetOffer;
  readonly mark: DeskMark;
  readonly item?: string | undefined;
  readonly openFullTitle?: string | undefined;
  readonly fromRect: DOMRect | undefined;
  readonly readOriginRect?: (() => DOMRect | undefined) | undefined;
  readonly openFull?: (() => void) | undefined;
}

interface QuickLookSheetProps {
  readonly open: QuickOpen | undefined;
  readonly onClosing?: (() => void) | undefined;
  readonly onClosed: () => void;
  readonly go: (href: string) => void;
  readonly renderQuick: (id: string, owner: DeskQuickOwner) => ReactNode;
  readonly openFullLabel: string;
  readonly closeLabel: string;
}

const SPRING_EASING = "cubic-bezier(0.20, 0.92, 0.28, 1.04)";
const CLOSE_EASING = "cubic-bezier(0.22, 1, 0.36, 1)";
const OPEN_MS = 360;
const CLOSE_MS = 220;

const reducedMotion = (): boolean => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

function flipDelta(
  target: DOMRect,
  sheet: DOMRect,
): { readonly dx: number; readonly dy: number; readonly sx: number; readonly sy: number } {
  const dx = target.left + target.width / 2 - (sheet.left + sheet.width / 2);
  const dy = target.top + target.height / 2 - (sheet.top + sheet.height / 2);
  const sx = Math.max(0.18, target.width / sheet.width);
  const sy = Math.max(0.18, target.height / sheet.height);
  return { dx, dy, sx, sy };
}

export function QuickLookSheet({ open, onClosing, onClosed, go, renderQuick, openFullLabel, closeLabel }: QuickLookSheetProps): ReactNode {
  const sheetRef = useRef<HTMLDivElement>(null);
  const closeBtnRef = useRef<HTMLButtonElement>(null);
  const closingRef = useRef(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const animatedIdRef = useRef<string | undefined>(undefined);
  const [closing, setClosing] = useState(false);

  const finishClose = useCallback(() => {
    clearTimeout(timerRef.current);
    closingRef.current = false;
    setClosing(false);
    onClosed();
  }, [onClosed]);

  const dismiss = useCallback(
    (animate: boolean) => {
      if (!open || closingRef.current) return;
      if (!animate || reducedMotion()) {
        onClosing?.();
        finishClose();
        return;
      }
      const sheetEl = sheetRef.current;
      const sheetRect = sheetEl?.getBoundingClientRect();
      const cardRect = open.readOriginRect?.() ?? open.fromRect;
      if (
        !sheetEl ||
        typeof sheetEl.animate !== "function" ||
        !sheetRect ||
        sheetRect.width <= 0 ||
        sheetRect.height <= 0 ||
        !cardRect ||
        cardRect.width <= 0 ||
        cardRect.height <= 0
      ) {
        onClosing?.();
        finishClose();
        return;
      }
      closingRef.current = true;
      setClosing(true);
      onClosing?.();
      const { dx, dy, sx, sy } = flipDelta(cardRect, sheetRect);
      const animation = sheetEl.animate(
        [
          { transform: "translate(0, 0) scale(1, 1)", opacity: 1 },
          { transform: `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})`, opacity: 0 },
        ],
        { duration: CLOSE_MS, easing: CLOSE_EASING, fill: "forwards" },
      );
      timerRef.current = setTimeout(finishClose, CLOSE_MS + 30);
      void animation.finished?.then(finishClose, finishClose);
    },
    [open, onClosing, finishClose],
  );

  useEffect(() => () => clearTimeout(timerRef.current), []);

  useLayoutEffect(() => {
    if (!open) {
      animatedIdRef.current = undefined;
      closingRef.current = false;
      setClosing(false);
      return;
    }
    if (animatedIdRef.current === open.widget.id) return;
    animatedIdRef.current = open.widget.id;
    closeBtnRef.current?.focus({ preventScroll: true });
    if (reducedMotion()) return;
    const sheetEl = sheetRef.current;
    const fromRect = open.fromRect;
    if (!sheetEl || typeof sheetEl.animate !== "function" || !fromRect || fromRect.width <= 0 || fromRect.height <= 0) return;
    const toRect = sheetEl.getBoundingClientRect();
    if (toRect.width <= 0 || toRect.height <= 0) return;
    const { dx, dy, sx, sy } = flipDelta(fromRect, toRect);
    sheetEl.animate(
      [
        { transform: `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})`, opacity: 0.68 },
        { transform: "translate(0, 0) scale(1, 1)", opacity: 1 },
      ],
      { duration: OPEN_MS, easing: SPRING_EASING },
    );
  }, [open]);

  const onEscape = useCallback(() => dismiss(true), [dismiss]);
  useQuickEscape(open !== undefined, onEscape);

  if (!open || typeof document === "undefined") return null;

  const { widget, mark, item, openFull, openFullTitle } = open;
  const ground = mark.colors ? ({ "--c": mark.colors.c, "--l": mark.colors.l } as CSSProperties) : undefined;
  const owner: DeskQuickOwner = {
    mark,
    name: widget.name,
    ...(widget.choice !== undefined ? { choice: widget.choice } : {}),
    ...(item !== undefined ? { item } : {}),
    close: () => dismiss(true),
    go: (href: string) => {
      dismiss(false);
      go(href);
    },
  };

  return createPortal(
    <div className="ql-layer" data-widget={widget.id} data-closing={closing ? "" : undefined}>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: backdrop click dismisses the modal quick-look sheet alongside Escape and Close */}
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: Escape on window handles keyboard dismissal */}
      <div className="ql-backdrop" onClick={() => dismiss(true)} />
      <div ref={sheetRef} className="ql-sheet" role="dialog" aria-modal="true" aria-label={widget.name}>
        <header className="ql-bar">
          <span className={`ql-mark ${mark.ground}`} style={ground} aria-hidden="true">
            <Icon name={mark.icon} />
          </span>
          <h2 className="ql-title">{widget.name}</h2>
          {openFull ? (
            <button
              className="ql-open-app"
              type="button"
              onClick={() => {
                dismiss(false);
                openFull();
              }}
            >
              {openFullTitle ?? openFullLabel}
            </button>
          ) : null}
          <button
            ref={closeBtnRef}
            className="ql-close"
            type="button"
            title={closeLabel}
            aria-label={closeLabel}
            onClick={() => dismiss(true)}
          >
            <span aria-hidden="true">✕</span>
          </button>
        </header>
        <div key={`${widget.id}:${item ?? ""}`} className="ql-body">
          {renderQuick(widget.id, owner)}
        </div>
      </div>
    </div>,
    document.body,
  );
}
