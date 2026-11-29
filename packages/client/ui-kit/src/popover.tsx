import { Popover as Radix } from "radix-ui";
import { type ComponentProps, createContext, useContext } from "react";
import "@pol/ui-theme/tokens.css";
import "./popover.css";
import { scopeHost } from "./host.ts";

export const Popover = Radix.Root;
export const PopoverTrigger = Radix.Trigger;
export const PopoverAnchor = Radix.Anchor;
export const PopoverClose = Radix.Close;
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
