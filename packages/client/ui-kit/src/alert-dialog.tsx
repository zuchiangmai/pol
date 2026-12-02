import { AlertDialog as Dialog } from "radix-ui";
import type { ReactNode } from "react";
import "@pol/ui-theme/tokens.css";
import "./button.css";
import "./alert-dialog.css";
import { given } from "./given.ts";
import { scopeHost } from "./host.ts";
import { surfaceClass, type Tone } from "./tone.ts";

export type AlertDialogProps = {
  trigger?: ReactNode;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  title: string;
  description?: string;
  cancelLabel: string;
  actionLabel: string;
  danger?: boolean;
  onAction: () => void;
  container?: HTMLElement | null;
  className?: string;
  /** A palette laid over the dialog. */
  tone?: Tone | undefined;
};

export function AlertDialog({
  trigger,
  open,
  onOpenChange,
  title,
  description,
  cancelLabel,
  actionLabel,
  danger,
  onAction,
  container,
  className,
  tone,
}: AlertDialogProps) {
  return (
    <Dialog.Root {...given({ open, onOpenChange })}>
      {trigger ? <Dialog.Trigger asChild>{trigger}</Dialog.Trigger> : null}
      <Dialog.Portal container={container ?? scopeHost()}>
        <Dialog.Overlay className="ui-alert-overlay" />
        <Dialog.Content className={surfaceClass("ui-alert", tone, className)} {...(description ? {} : { "aria-describedby": undefined })}>
          <Dialog.Title className="ui-alert-title">{title}</Dialog.Title>
          {description ? <Dialog.Description className="ui-alert-description">{description}</Dialog.Description> : null}
          <div className="ui-alert-actions">
            <Dialog.Cancel className="ui-button" data-variant="ghost">
              {cancelLabel}
            </Dialog.Cancel>
            <Dialog.Action className="ui-button" data-variant={danger ? "danger" : "primary"} onClick={onAction}>
              {actionLabel}
            </Dialog.Action>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
