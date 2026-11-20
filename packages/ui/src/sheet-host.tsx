// A sheet a view that came with pol opened with HTML (os.sheet, os.ts), as
// V0.2's overlay held it (sibian-os src/system/overlay.tsx): one entry in
// `shell.overlay` each. The sheet's DOM is made by whoever opens it and kept
// by them; the component only puts that node on the page and takes it off,
// so a redraw loses nothing typed into it. Its look is V0.2's (.sheet-wrap,
// held inside .v02; and how it rises, sheet-host.css), so it stands in a
// layer of that name that takes no box.

import { type ReactNode, useLayoutEffect, useRef } from "react";
import "./sheet-host.css";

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
  return <div ref={ref} className="dom-view v02" style={{ display: "contents" }} />;
}
