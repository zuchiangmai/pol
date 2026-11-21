// The one thing pol adds to V0.2's views. V0.2 said "尚未发送" in a line at the
// foot of the page when a record could not be sent. pol writes first on the
// device and sends after, so a view says it on the record itself, with the
// words the rest of pol uses (packages/app-kit ui.ts `unsent`; the shell's
// city.css shows 未发送 while the city cannot be reached and 正在发送 while it can),
// after the city's small road sign: this device's pixel, the road, the city.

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
