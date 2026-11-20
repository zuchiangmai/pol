/* 菜单：Radix 的 DropdownMenu 打底，方向键、Esc、读屏都照它的。
   trigger 是点开菜单的那个按钮（一般是 Button），items 一行一项；danger 标成危险色，disabled 选不了。
   defaultOpen、modal 照 Radix：组件目录（ui.html）用它摆一张开着、不挡页面的菜单。
   选中一项，等菜单收完再叫它的 onSelect（排到这一次点击之后）：菜单开着时把 body 设成 pointer-events: none，收起时还原。
   选的那一项要是当场弹出一张纸（sheet.tsx），纸用的 Radix 浮层和菜单的不是同一份，它记下的「原来的样子」就是菜单关掉点击的那个样子，
   纸一收，整个页面就留在点不动的状态，只能重新载入（menu.test.tsx 钉着）。这里的菜单没有收起的动画，过了这一次点击菜单就收完了；
   以后给菜单加收起的动画，这里要改成等动画结束 */
import { DropdownMenu } from "radix-ui";
import type { ReactElement, ReactNode } from "react";
import "@pol/ui-theme/tokens.css";
import "./menu.css";
import { given } from "./given.ts";
import { scopeHost } from "./host.ts";

export type MenuItem = {
  label: string;
  onSelect: () => void;
  icon?: ReactNode;
  danger?: boolean;
  disabled?: boolean;
};

export type MenuProps = {
  trigger: ReactElement;
  items: MenuItem[];
  align?: "start" | "center" | "end";
  defaultOpen?: boolean;
  modal?: boolean;
};

export function Menu({ trigger, items, align = "end", defaultOpen, modal }: MenuProps) {
  return (
    <DropdownMenu.Root {...given({ defaultOpen, modal })}>
      <DropdownMenu.Trigger asChild>{trigger}</DropdownMenu.Trigger>
      <DropdownMenu.Portal container={scopeHost()}>
        <DropdownMenu.Content className="ui-menu" align={align} sideOffset={6}>
          {items.map((item) => (
            <DropdownMenu.Item
              key={item.label}
              className="ui-menu-item"
              {...given({ disabled: item.disabled, "data-danger": item.danger ? "" : undefined })}
              onSelect={() => {
                setTimeout(item.onSelect, 0);
              }}
            >
              {item.icon}
              {item.label}
            </DropdownMenu.Item>
          ))}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
