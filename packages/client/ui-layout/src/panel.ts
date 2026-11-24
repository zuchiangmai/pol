// Where the page is, as ctx.layout says it (index.ts): types only. The
// layout adds the standard hook usePanelInfo to every component's kit here
// (@pol/ui's ShellKit), so that the React layer need not know the layout.

import type { SourceHook } from "@pol/ui";

declare module "@pol/ui" {
  interface ShellKit {
    /** Where the page is: the address, the page it is, the move it came by (dsh's usePanelInfo). Given by ui-layout. */
    usePanelInfo: SourceHook<PanelInfo>;
  }
}

/** Why no page answers an address. */
export type Missing =
  /** An app not on this device yet, by its short name or /app/<ID>/…: opened on demand or from its card. */
  | { readonly kind: "app"; readonly name: string; readonly title: string; readonly id?: string }
  /** It carried something only V0.2 could read: an old invitation, a proof, the garden square. */
  | { readonly kind: "gone" }
  /** Nothing answers to it. */
  | { readonly kind: "none" };

/** Where the page is. The same object until the address, the pages or the apps change. Named after dsh's PanelInfo. */
export interface PanelInfo {
  /** The page the address is: a registered page's key, or an installed app's short name; null when nothing here answers it. */
  readonly activePanelId: string | null;
  /** The installed app whose own page the address is, by its ID; null for any other page. */
  readonly app: string | null;
  /** What follows the page's own address: the rest after a page's prefix or an app's base; "" at an exact page. */
  readonly rest: string;
  /** Why no page answers, when none does. */
  readonly missing: Missing | null;
  /** The path as the pages read it: without the shown city's prefix. */
  readonly path: string;
  readonly search: string;
  readonly hash: string;
  /** Where this page was opened from (a path of the shell's, with its search); undefined when it was opened from outside. */
  readonly from: string | undefined;
  /** One more for each move to a page: going to an address, back or forward. An address replaced in place is the same move. */
  readonly move: number;
  /** Whether that move came from another page of the shell; false for the page's first drawing. */
  readonly moved: boolean;
  /** Where the page is to be scrolled to once drawn: where it was left, going back to it; else the top. */
  readonly y: number;
}
