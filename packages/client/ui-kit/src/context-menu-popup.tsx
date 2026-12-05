import { DropdownMenu as Menu, Portal } from "radix-ui";
import type { ReactNode, RefObject } from "react";
import "@pol/ui-theme/tokens.css";
import "./menu.css";
import "./context-menu.css";
import type { ContextMenuEntry, MenuPoint } from "./context-menu.tsx";
import { given } from "./given.ts";
import { scopeHost } from "./host.ts";
import { surfaceClass, type Tone } from "./tone.ts";

/** What the open menu of an element is handed by `ContextMenu`. */
export interface ContextMenuPopupProps {
  readonly at: MenuPoint;
  readonly entries: readonly ContextMenuEntry[];
  readonly className?: string | undefined;
  readonly tone?: Tone | undefined;
  /** The element the menu belongs to, which has the focus back once the menu closes. */
  readonly owner: RefObject<HTMLElement | null>;
  readonly onClose: () => void;
}

const later = (run: () => void): void => {
  setTimeout(run, 0);
};

const keyOf = (entry: ContextMenuEntry | undefined): string => (entry === undefined || entry.kind === "separator" ? "" : entry.label);

/**
 * The open menu of an element, standing at the point `at` it was asked for: its entries, a checked choice among
 * options, and lines between groups. What is chosen runs once the menu has closed, so a dialog it opens keeps the focus.
 */
export function ContextMenuPopup({ at, entries, className, tone, owner, onClose }: ContextMenuPopupProps): ReactNode {
  const host = scopeHost() ?? document.body;
  return (
    <Menu.Root open modal={false} onOpenChange={(open) => (open ? undefined : onClose())}>
      <Portal.Root container={host}>
        <Menu.Trigger asChild>
          <span className="ui-context-anchor" aria-hidden="true" tabIndex={-1} style={{ left: at.x, top: at.y }} />
        </Menu.Trigger>
      </Portal.Root>
      <Menu.Portal container={host}>
        <Menu.Content
          className={surfaceClass("ui-menu ui-context-menu", tone, className)}
          side="bottom"
          align="start"
          collisionPadding={8}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            owner.current?.focus({ preventScroll: true });
          }}
        >
          {entries.map((entry, n) => {
            if (entry.kind === "separator") return <Menu.Separator key={`after:${keyOf(entries[n - 1])}`} className="ui-menu-separator" />;
            if (entry.kind === "choice")
              return (
                <Menu.RadioGroup
                  key={entry.label}
                  aria-label={entry.label}
                  value={entry.value}
                  onValueChange={(value) => later(() => entry.onChange(value))}
                >
                  {entry.options.map((option) => (
                    <Menu.RadioItem key={option.value} value={option.value} className="ui-menu-item">
                      <span className="ui-menu-check" aria-hidden="true">
                        <Menu.ItemIndicator>✓</Menu.ItemIndicator>
                      </span>
                      {option.icon}
                      {option.label}
                    </Menu.RadioItem>
                  ))}
                </Menu.RadioGroup>
              );
            return (
              <Menu.Item
                key={entry.label}
                className="ui-menu-item"
                {...given({ disabled: entry.disabled, "data-danger": entry.danger ? "" : undefined })}
                onSelect={() => later(entry.onSelect)}
              >
                {entry.icon}
                {entry.label}
              </Menu.Item>
            );
          })}
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  );
}
