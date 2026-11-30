import { X } from "lucide-react";
import { Dialog } from "radix-ui";
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { PortalHost } from "./popover.tsx";
import "@pol/ui-theme/tokens.css";
import "./sheet.css";
import { scopeHost } from "./host.ts";

export type SheetProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  closeLabel: string;
  error?: string;
  actions?: ReactNode;
  children?: ReactNode;
  container?: HTMLElement | null;
  className?: string;
  dismissOutside?: boolean;
  closable?: boolean;
  onOpenAutoFocus?: (event: Event) => void;
};

export function Sheet({
  open,
  onOpenChange,
  title,
  description,
  closeLabel,
  error,
  actions,
  children,
  container,
  className,
  dismissOutside = true,
  closable = true,
  onOpenAutoFocus,
}: SheetProps) {
  const [box, setBox] = useState<HTMLDivElement | null>(null);
  const back = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (open && document.activeElement instanceof HTMLElement && document.activeElement !== document.body)
      back.current = document.activeElement;
  }, [open]);
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal container={container ?? scopeHost()}>
        <Dialog.Overlay className="ui-sheet-overlay" />
        <Dialog.Content
          ref={setBox}
          className={className ? `ui-sheet ${className}` : "ui-sheet"}
          onEscapeKeyDown={(e) => {
            if ((e.target as Element | null)?.closest?.("[data-radix-popper-content-wrapper]")) e.preventDefault();
          }}
          onInteractOutside={(e) => {
            if (!dismissOutside) e.preventDefault();
          }}
          onOpenAutoFocus={onOpenAutoFocus}
          onCloseAutoFocus={(e) => {
            const to = back.current;
            back.current = null;
            if (!to?.isConnected) return;
            e.preventDefault();
            to.focus();
          }}
          {...(description ? {} : { "aria-describedby": undefined })}
        >
          <Dialog.Title className="ui-sheet-title">{title}</Dialog.Title>
          {description && <Dialog.Description className="ui-sheet-description">{description}</Dialog.Description>}
          <PortalHost.Provider value={box}>{children}</PortalHost.Provider>
          {error && (
            <p className="ui-sheet-error" role="alert">
              {error}
            </p>
          )}
          {actions && <div className="ui-sheet-actions">{actions}</div>}
          {closable && (
            <Dialog.Close className="ui-sheet-close" aria-label={closeLabel}>
              <X aria-hidden />
            </Dialog.Close>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
