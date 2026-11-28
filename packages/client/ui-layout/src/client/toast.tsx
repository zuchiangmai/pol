import type { EntryProps, Source } from "@pol/ui";
import type { ReactNode } from "react";
import type { Said } from "../said.ts";

export interface ToastFace {
  readonly hooks: { readonly said: Source<Said> };
}

export function Toast({ useSaid }: EntryProps<"shell.overlay", ToastFace>): ReactNode {
  const said = useSaid((value) => value);
  return (
    <div className="pol-layer">
      <div id="toast" className={said.show ? (said.bad ? "show bad" : "show") : ""} role="status" aria-live="polite">
        {said.text}
      </div>
    </div>
  );
}
