/* 浮层：照 shadcn/ui 的 Popover 抄进来，Radix 的 Popover 打底（点外面、Esc 收起，焦点回到按钮）。
   PopoverTrigger 用 asChild 包一个 Button；PopoverAnchor 是不点也要贴着的那个框（日期、钟点那种能打字的框）。
   内容挂在 body 上（container 可以换），默认在下面、左对齐、离 6px，离窗口边至少 8px。
   放在弹出的纸（sheet.tsx）里的浮层挂进那张纸（PortalHost）：纸把焦点关在自己里面，挂在外面的浮层里的框拿不到焦点 */
import { Popover as Radix } from "radix-ui";
import { type ComponentProps, createContext, useContext } from "react";
import "@pol/ui-theme/tokens.css";
import "./popover.css";
import { scopeHost } from "./host.ts";

export const Popover = Radix.Root;
export const PopoverTrigger = Radix.Trigger;
export const PopoverAnchor = Radix.Anchor;
export const PopoverClose = Radix.Close;
/* 浮层默认挂在哪：弹出的纸给的是它自己 */
export const PortalHost = createContext<HTMLElement | null>(null);

export function PopoverContent({
  className,
  align = "start",
  sideOffset = 6,
  collisionPadding = 8,
  container,
  ...props
}: ComponentProps<typeof Radix.Content> & { container?: HTMLElement | null }) {
  const host = useContext(PortalHost);
  return (
    <Radix.Portal container={container ?? host ?? scopeHost()}>
      <Radix.Content
        className={className ? `ui-popover ${className}` : "ui-popover"}
        align={align}
        sideOffset={sideOffset}
        collisionPadding={collisionPadding}
        {...props}
      />
    </Radix.Portal>
  );
}
