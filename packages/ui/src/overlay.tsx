// What lies over the app's view (dsh's list slot city.overlay), as in V0.2
// (sibian-os src/system/overlay.tsx): the line said at the foot of the page,
// and the sheets that slide up from it. A sheet's DOM is made by whoever
// opens it and kept by them; the component here only puts that node on the
// page and takes it off, so a redraw loses nothing typed into it.

import { type ReactNode, useLayoutEffect, useRef } from "react";
import type { SourceHook } from "./dsh.ts";

/** The line at the foot of the page: what it says, whether it is bad news, and whether it is up. */
export interface Said {
  readonly text: string;
  readonly bad: boolean;
  readonly show: boolean;
}

/** V0.2's toast. */
export function Toast({ useSaid }: { useSaid: SourceHook<Said> }): ReactNode {
  const said = useSaid((value) => value);
  return (
    // biome-ignore lint/a11y/useSemanticElements: V0.2's markup, kept; its styles go by this id
    <div id="toast" className={said.show ? (said.bad ? "show bad" : "show") : ""} role="status" aria-live="polite">
      {said.text}
    </div>
  );
}

/** One sheet: its node, and what to do the first time the node is on the page. */
export interface SheetFace {
  readonly node: HTMLElement;
  readonly first: () => void;
}

export function SheetHost({ node, first }: SheetFace): ReactNode {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    ref.current?.append(node);
    first();
    return () => node.remove();
  }, [node, first]);
  return <div ref={ref} className="dom-view" />;
}
