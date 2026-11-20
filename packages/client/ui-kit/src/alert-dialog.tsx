/* 确认一件收不回或者要想一下的事：照 shadcn/ui 的 AlertDialog，Radix 的 AlertDialog 打底。焦点先落在「取消」上，点外面不收起，Esc 和取消收起。
   标题是动宾加问号（删除「读书会」？），说明一行写后果；动作按钮重复标题里的那个动词，danger 时是危险的样子。
   给 trigger 就由它打开（asChild）；也可以由用的人管开关（open、onOpenChange）。按下动作就收起，再叫 onAction */
import { AlertDialog as Dialog } from "radix-ui";
import type { ReactNode } from "react";
import "@pol/ui-theme/tokens.css";
import "./button.css";
import "./alert-dialog.css";
import { given } from "./given.ts";
import { scopeHost } from "./host.ts";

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
  /* 挂在哪个元素里（默认 pol 的浮层盒子）：挂进应用自己的那一格，就跟着那一格的配色和层级（和 Sheet 一样） */
  container?: HTMLElement | null;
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
}: AlertDialogProps) {
  return (
    <Dialog.Root {...given({ open, onOpenChange })}>
      {trigger ? <Dialog.Trigger asChild>{trigger}</Dialog.Trigger> : null}
      <Dialog.Portal container={container ?? scopeHost()}>
        <Dialog.Overlay className="ui-alert-overlay" />
        <Dialog.Content className="ui-alert" {...(description ? {} : { "aria-describedby": undefined })}>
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
