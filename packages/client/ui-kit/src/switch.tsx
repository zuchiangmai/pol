import { Switch as Radix } from "radix-ui";
import type { ComponentProps } from "react";
import "@pol/ui-theme/tokens.css";
import "./switch.css";

export function Switch({ className, ...props }: ComponentProps<typeof Radix.Root>) {
  return (
    <Radix.Root className={className ? `ui-switch ${className}` : "ui-switch"} {...props}>
      <Radix.Thumb className="ui-switch-thumb" />
    </Radix.Root>
  );
}
