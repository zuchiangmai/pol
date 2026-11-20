/* 选择器：照 shadcn/ui 的 Select 抄进来，Radix 的 Select 打底（方向键、打字跳到那一项、读屏都照它的）。
   SelectTrigger 是框（右边一个向下的箭头），名字给 aria-label；SelectValue 写现在选的那一项（也可以自己写 children）；
   SelectContent 是点开的那张单子，SelectItem 一项一行、选中的打勾，hint 是名字底下灰的一句（只在单子里，框里只写名字）；SelectNote 是单子顶上一句说明，选不到。
   放在弹出的纸里时，单子和浮层一样挂进那张纸（popover.tsx 的 PortalHost） */
import { Check, ChevronDown } from "lucide-react";
import { Select as Radix } from "radix-ui";
import { type ComponentProps, type ReactNode, useContext } from "react";
import { PortalHost } from "./popover.tsx";
import "@pol/ui-theme/tokens.css";
import "./select.css";
import { scopeHost } from "./host.ts";

const cls = (base: string, extra?: string) => (extra ? `${base} ${extra}` : base);

export const Select = Radix.Root;
export const SelectValue = Radix.Value;
export const SelectGroup = Radix.Group;

export function SelectTrigger({ className, children, ...props }: ComponentProps<typeof Radix.Trigger>) {
  return (
    <Radix.Trigger className={cls("ui-select", className)} {...props}>
      {children}
      <Radix.Icon asChild>
        <ChevronDown className="ui-select-chevron" aria-hidden />
      </Radix.Icon>
    </Radix.Trigger>
  );
}

export function SelectContent({
  className,
  children,
  position = "popper",
  container,
  ...props
}: ComponentProps<typeof Radix.Content> & { container?: HTMLElement | null }) {
  const host = useContext(PortalHost);
  return (
    <Radix.Portal container={container ?? host ?? scopeHost()}>
      <Radix.Content className={cls("ui-select-content", className)} position={position} sideOffset={6} collisionPadding={8} {...props}>
        <Radix.Viewport className="ui-select-viewport">{children}</Radix.Viewport>
      </Radix.Content>
    </Radix.Portal>
  );
}

export function SelectItem({ className, children, hint, ...props }: ComponentProps<typeof Radix.Item> & { hint?: ReactNode }) {
  return (
    <Radix.Item className={cls("ui-select-item", className)} {...props}>
      {hint ? (
        <span className="ui-select-text">
          <Radix.ItemText>{children}</Radix.ItemText>
          <span className="ui-select-hint">{hint}</span>
        </span>
      ) : (
        <Radix.ItemText>{children}</Radix.ItemText>
      )}
      <Radix.ItemIndicator className="ui-select-check">
        <Check aria-hidden />
      </Radix.ItemIndicator>
    </Radix.Item>
  );
}

export function SelectNote({ className, ...props }: ComponentProps<"div">) {
  return <div className={cls("ui-select-note", className)} {...props} />;
}

export function SelectSeparator({ className, ...props }: ComponentProps<typeof Radix.Separator>) {
  return <Radix.Separator className={cls("ui-select-sep", className)} {...props} />;
}
