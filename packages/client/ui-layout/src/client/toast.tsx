// The line said at the foot of the page (the standard action `toast`,
// said.ts): one entry in `shell.overlay`, as V0.2's overlay drew it. Its
// look is V0.2's #toast (packages/ui v02/style.css, held inside .v02), so it
// stands in a layer of that name that takes no box of its own.

import type { EntryProps, Source } from "@pol/ui";
import type { ReactNode } from "react";
import type { Said } from "../said.ts";

export interface ToastFace {
  readonly hooks: { readonly said: Source<Said> };
}

export function Toast({ useSaid }: EntryProps<"shell.overlay", ToastFace>): ReactNode {
  const said = useSaid((value) => value);
  return (
    <div className="pol-layer v02">
      {/* biome-ignore lint/a11y/useSemanticElements: V0.2's markup, kept; its styles go by this id */}
      <div id="toast" className={said.show ? (said.bad ? "show bad" : "show") : ""} role="status" aria-live="polite">
        {said.text}
      </div>
    </div>
  );
}
