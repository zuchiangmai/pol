// The one thing pol adds to V0.2's views. V0.2 said "尚未发送" in a line at the
// foot of the page when a record could not be sent. pol writes first on the
// device and sends after, so a view says it on the record itself, with the
// words the rest of pol uses (packages/app-kit ui.ts `unsent`; the shell's
// city.css shows 未送出 while the city cannot be reached and 送出中 while it can).

import type { ReactNode } from "react";

export function Unsent({ pending }: { readonly pending: boolean }): ReactNode {
  if (!pending) return null;
  return (
    <span className="unsent">
      <span className="off">未送出</span>
      <span className="on">送出中</span>
    </span>
  );
}
