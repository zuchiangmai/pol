/* 开关：照 shadcn/ui 的 Switch 抄进来，Radix 的 Switch 打底（role="switch"、空格键、读屏都照它的）。
   名字给 aria-label 或外面的 <label>；开着是强调色 */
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
