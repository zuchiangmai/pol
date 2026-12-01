import { DropdownMenu } from "radix-ui";
import { type ReactElement, type ReactNode, useRef } from "react";
import "@pol/ui-theme/tokens.css";
import "./menu.css";
import { given } from "./given.ts";
import { scopeHost } from "./host.ts";
import { surfaceClass, type Tone } from "./tone.ts";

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
  className?: string;
  /** A palette laid over the open menu. */
  tone?: Tone | undefined;
};

export function Menu({ trigger, items, align = "end", defaultOpen, modal, className, tone }: MenuProps) {
  const opener = useRef<HTMLButtonElement>(null);
  return (
    <DropdownMenu.Root {...given({ defaultOpen, modal })}>
      <DropdownMenu.Trigger asChild ref={opener}>
        {trigger}
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal container={scopeHost()}>
        <DropdownMenu.Content className={surfaceClass("ui-menu", tone, className)} align={align} sideOffset={6}>
          {items.map((item) => (
            <DropdownMenu.Item
              key={item.label}
              className="ui-menu-item"
              {...given({ disabled: item.disabled, "data-danger": item.danger ? "" : undefined })}
              onSelect={() => {
                setTimeout(() => {
                  opener.current?.focus();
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
