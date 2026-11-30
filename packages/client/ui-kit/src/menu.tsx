import { DropdownMenu } from "radix-ui";
import type { ReactElement, ReactNode } from "react";
import "@pol/ui-theme/tokens.css";
import "./menu.css";
import { given } from "./given.ts";
import { scopeHost } from "./host.ts";
import { menuTrigger } from "./trigger.ts";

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
              onSelect={(event) => {
                const back = event.target instanceof Element ? menuTrigger(event.target) : null;
                setTimeout(() => {
                  back?.focus();
                  item.onSelect();
                }, 0);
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
