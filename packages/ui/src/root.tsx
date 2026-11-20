// What fills dsh's root slot: the one page the shell is showing, and over it
// the overlays. As in V0.2's desktop (sibian-os src/system/desktop.tsx), the
// root declares the slots it draws, and reads what it shows through a hook
// the renderer made from a source.
//
// An app's page is the entry under its name in `main`, dsh's ui-layout's
// keyed area (an app rewritten after dsh registers there itself); when there
// is none, it is the view that came with pol and was not rewritten yet
// (city.app). Such a view is drawn afresh when the words change, as V0.2 drew
// it; an entry in `main` stays, and is handed its new `t` by the locale face.

import { Fragment, type ReactNode } from "react";
import type { RenderSlotOf, SourceHook } from "./dsh.ts";

/** Which app's page is on the page, and where in itself that app is. No app: an empty name. */
export interface Shown {
  readonly plugin: string;
  readonly path: string;
  /** A resident's public page is on the page instead of an app: their name and the page within their site ("name/page"). None: "". */
  readonly person: string;
  /** Grows when the language packs arrive or the language changes: a view that came with pol is drawn afresh in the new words. */
  readonly words: number;
}

/** The slots the root declares and draws. */
export type RootSlots = "main" | "shell.overlay" | "city.app" | "city.overlay" | "shell.person";

export function Root({ useShown, renderSlot }: { useShown: SourceHook<Shown>; renderSlot: RenderSlotOf<RootSlots> }): ReactNode {
  const shown = useShown((value) => value);
  const owner = { sub: shown.path };
  return (
    <>
      {shown.person !== "" ? (
        <Fragment key={shown.words}>{renderSlot("shell.person", { sub: shown.person }, { fallback: null })}</Fragment>
      ) : shown.plugin === "" ? null : (
        renderSlot("main", owner, {
          entryKey: shown.plugin,
          fallback: <Fragment key={shown.words}>{renderSlot("city.app", owner, { entryKey: shown.plugin, fallback: null })}</Fragment>,
        })
      )}
      {renderSlot("city.overlay", {})}
      {renderSlot("shell.overlay", {})}
    </>
  );
}
