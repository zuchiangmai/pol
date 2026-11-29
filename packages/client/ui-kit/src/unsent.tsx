import type { ReactNode } from "react";

export function Unsent({ pending }: { readonly pending: boolean }): ReactNode {
  if (!pending) return null;
  return (
    <span className="unsent">
      <i className="city-way" aria-hidden="true" />
      <span className="off">未发送</span>
      <span className="on">正在发送</span>
    </span>
  );
}
