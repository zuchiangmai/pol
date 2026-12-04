import { domain } from "@pol/locale/words";
import type { ReactNode } from "react";

const tShell = domain("pol-shell");

export function Unsent({ pending }: { readonly pending: boolean }): ReactNode {
  if (!pending) return null;
  return (
    <span className="unsent">
      <i className="city-way" aria-hidden="true" />
      <span className="off">{tShell("Not sent")}</span>
      <span className="on">{tShell("Sending…")}</span>
    </span>
  );
}
