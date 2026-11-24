/* 弹出的纸：Radix 的 Dialog 打底，焦点关在纸里、Esc 和点外面收起、读屏按标题念。
   开关由用的人管（open、onOpenChange）；closeLabel 是右上角关闭按钮念的字，error 有字就写在纸上、念给读屏；actions 排在最下面 */
import { X } from "lucide-react";
import { Dialog } from "radix-ui";
import { type ReactNode, useState } from "react";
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
  /* 纸挂在哪个元素里（默认 body）：挂进一个应用自己的那一格，纸就跟着那一格的配色（比如花园的主题） */
  container?: HTMLElement | null;
  /* 加在纸上的类名：应用自己定纸的宽度、手机上是不是整屏（比如档案馆的「添加素材」） */
  className?: string;
  /* 点纸外面收不收（默认收）。纸上已经放了东西、一碰就丢的（档案馆「添加素材」的托盘）传 false：Esc 和关闭按钮照旧 */
  dismissOutside?: boolean;
  /* 放不放右上角的关闭键（默认放）。正在做、不能关的时候传 false，免得按了没反应 */
  closable?: boolean;
  /* 打开时由调用方决定焦点去哪（比如落在当前账户卡片上，不落到后面的操作按钮） */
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
  /* 纸里的浮层（日期、钟点、时区……）挂进纸里，焦点才进得去（popover.tsx 的 PortalHost）：
     浮层和纸用的 Radix 不是同一份（radix-ui 里的 Dialog 自带一份 DismissableLayer、FocusScope），纸把焦点关在自己里面时不知道浮层也算 */
  const [box, setBox] = useState<HTMLDivElement | null>(null);
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal container={container ?? scopeHost()}>
        <Dialog.Overlay className="ui-sheet-overlay" />
        {/* 没有说明时明说没有，Radix 才不去找 */}
        <Dialog.Content
          ref={setBox}
          className={className ? `ui-sheet ${className}` : "ui-sheet"}
          /* 在纸里的浮层上按 Esc：纸不收，浮层自己收（combobox.tsx） */
          onEscapeKeyDown={(e) => {
            if ((e.target as Element | null)?.closest?.("[data-radix-popper-content-wrapper]")) e.preventDefault();
          }}
          onInteractOutside={(e) => {
            if (!dismissOutside) e.preventDefault();
          }}
          onOpenAutoFocus={onOpenAutoFocus}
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
