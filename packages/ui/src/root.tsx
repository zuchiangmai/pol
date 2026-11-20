// What fills dsh's root slot: the one app's view the shell is showing, and
// over it the overlay (overlay.tsx). As in V0.2's desktop (sibian-os
// src/system/desktop.tsx), the root declares the slots it draws, and reads
// what it shows through a hook the renderer made from a source.

import { Fragment, type ReactNode } from "react";
import type { RenderSlotOf, SourceHook } from "./dsh.ts";

/** Which app's view is on the page, and where in itself that app is. No app: an empty name. */
export interface Shown {
  readonly plugin: string;
  readonly path: string;
  /** A resident's public page is on the page instead of an app: their name and the page within their site ("name/page"). None: "". */
  readonly person: string;
  /** Grows when the language packs arrive or the language changes: the view is drawn afresh in the new words. */
  readonly words: number;
}

/** The slots the root declares and draws. */
export type RootSlots = "city.app" | "city.overlay" | "shell.person";

export function Root({ useShown, renderSlot }: { useShown: SourceHook<Shown>; renderSlot: RenderSlotOf<RootSlots> }): ReactNode {
  const shown = useShown((value) => value);
  return (
    <>
      <Fragment key={shown.words}>
        {shown.person !== ""
          ? renderSlot("shell.person", { sub: shown.person }, { fallback: null })
          : shown.plugin === ""
            ? null
            : renderSlot("city.app", { sub: shown.path }, { entryKey: shown.plugin, fallback: null })}
      </Fragment>
      {renderSlot("city.overlay", {})}
    </>
  );
}
