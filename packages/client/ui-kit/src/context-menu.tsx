import { Slot } from "radix-ui";
import { type MouseEvent, type PointerEvent, type ReactElement, type ReactNode, useEffect, useRef, useState } from "react";
import "./context-menu.css";
import type { ContextMenuPopup } from "./context-menu-popup.tsx";
import type { Tone } from "./tone.ts";

/** One choice the menu offers, run once the menu has closed. */
export interface ContextMenuAction {
  readonly kind: "action";
  readonly label: string;
  readonly onSelect: () => void;
  readonly icon?: ReactNode;
  readonly danger?: boolean;
  readonly disabled?: boolean;
}

/** A set of options of which one is chosen, such as a size: the one chosen is checked, and choosing another changes it. */
export interface ContextMenuChoice {
  readonly kind: "choice";
  /** What the options choose, said to assistive technology. */
  readonly label: string;
  readonly value: string;
  readonly options: readonly { readonly value: string; readonly label: string; readonly icon?: ReactNode }[];
  readonly onChange: (value: string) => void;
}

/** A line between groups of entries. */
export interface ContextMenuSeparator {
  readonly kind: "separator";
}

export type ContextMenuEntry = ContextMenuAction | ContextMenuChoice | ContextMenuSeparator;

/** Where on the screen a menu was asked for, in CSS pixels from the viewport's top left. */
export interface MenuPoint {
  readonly x: number;
  readonly y: number;
}

export type ContextMenuProps = {
  /** What the menu belongs to: the element pressed and held, or clicked with the mouse's other button. */
  readonly children: ReactElement;
  readonly entries: readonly ContextMenuEntry[];
  /** While true the element opens no menu, and the press goes on to what is around it. */
  readonly disabled?: boolean | undefined;
  readonly className?: string | undefined;
  /** A palette laid over the open menu. */
  readonly tone?: Tone | undefined;
};

const HOLD_MS = 700;
const SLOP = 10;

/**
 * The menu of an element, opened where it is pressed: by the mouse's other button, by the keyboard's menu key, or by a
 * finger or pen held on it without moving. It opens only its own menu: a menu of an element around it stays shut. The
 * menu itself is fetched in the background once the element is drawn, so a page that has one does not wait for it.
 */
export function ContextMenu({ children, entries, disabled, className, tone }: ContextMenuProps): ReactNode {
  const [at, setAt] = useState<MenuPoint | undefined>(undefined);
  const [Popup, setPopup] = useState<typeof ContextMenuPopup | undefined>(undefined);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const from = useRef<MenuPoint | undefined>(undefined);
  const held = useRef(false);
  const owner = useRef<HTMLElement>(null);
  useEffect(() => {
    let alive = true;
    void import("./context-menu-popup.tsx").then(
      (popup) => {
        if (alive) setPopup(() => popup.ContextMenuPopup);
      },
      () => undefined,
    );
    return () => {
      alive = false;
      clearTimeout(timer.current);
    };
  }, []);
  const stop = (): void => {
    clearTimeout(timer.current);
    from.current = undefined;
  };
  const open = (point: MenuPoint): void => {
    stop();
    setAt(point);
  };
  const mine = (event: { readonly target: EventTarget; readonly currentTarget: EventTarget }): boolean =>
    !disabled && (!(event.target instanceof Element) || event.target.closest("[data-context-menu]") === event.currentTarget);
  return (
    <>
      <Slot.Root
        ref={owner}
        className="ui-context-trigger"
        {...(disabled ? {} : { "data-context-menu": "" })}
        onContextMenu={(event: MouseEvent<HTMLElement>) => {
          if (disabled) return;
          event.preventDefault();
          event.stopPropagation();
          held.current = false;
          if (event.clientX !== 0 || event.clientY !== 0) return open({ x: event.clientX, y: event.clientY });
          const box = event.currentTarget.getBoundingClientRect();
          open({ x: box.left, y: box.bottom });
        }}
        onPointerDown={(event: PointerEvent<HTMLElement>) => {
          held.current = false;
          if (event.pointerType === "mouse" || !mine(event)) return;
          stop();
          const point = { x: event.clientX, y: event.clientY };
          from.current = point;
          timer.current = setTimeout(() => {
            held.current = true;
            open(point);
          }, HOLD_MS);
        }}
        onPointerMove={(event: PointerEvent<HTMLElement>) => {
          const start = from.current;
          if (start && Math.hypot(event.clientX - start.x, event.clientY - start.y) > SLOP) stop();
        }}
        onPointerUp={stop}
        onPointerCancel={stop}
        onClickCapture={(event: MouseEvent<HTMLElement>) => {
          if (!held.current) return;
          held.current = false;
          event.preventDefault();
          event.stopPropagation();
        }}
      >
        {children}
      </Slot.Root>
      {at && Popup ? (
        <Popup
          key={`${at.x}:${at.y}`}
          at={at}
          entries={entries}
          className={className}
          tone={tone}
          owner={owner}
          onClose={() => setAt(undefined)}
        />
      ) : null}
    </>
  );
}
