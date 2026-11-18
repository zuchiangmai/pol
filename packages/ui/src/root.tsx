// What fills dsh's root slot: the one app's view the shell is showing, and
// over it the line said at the foot of the page. As in V0.2's desktop
// (sibian-os src/system/desktop.tsx), the root declares the slots it draws,
// and each component reads what it shows through a hook the renderer made
// from a source. Neither subscribes to anything itself.

import type { ReactNode } from "react";
import type { RenderSlot, SourceHook } from "./dsh.ts";

/** Which app's view is on the page, and where in itself that app is. No app: an empty name. */
export interface Shown {
  readonly plugin: string;
  readonly path: string;
}

export function Root({ useShown, renderSlot }: { useShown: SourceHook<Shown>; renderSlot: RenderSlot }): ReactNode {
  const shown = useShown((value) => value);
  return (
    <>
      {shown.plugin === "" ? null : renderSlot("city.app", { sub: shown.path }, { entryKey: shown.plugin, fallback: null })}
      {renderSlot("city.overlay", {})}
    </>
  );
}

/** The line at the foot of the page: what it says, whether it is bad news, and whether it is up. */
export interface Said {
  readonly text: string;
  readonly bad: boolean;
  readonly show: boolean;
}

/** V0.2's toast (sibian-os src/system/overlay.tsx). */
export function Toast({ useSaid }: { useSaid: SourceHook<Said> }): ReactNode {
  const said = useSaid((value) => value);
  return (
    // biome-ignore lint/a11y/useSemanticElements: V0.2's markup, kept; its styles go by this id
    <div id="toast" className={said.show ? (said.bad ? "show bad" : "show") : ""} role="status" aria-live="polite">
      {said.text}
    </div>
  );
}
