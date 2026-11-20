// What a folder under views/ says of itself: the views it holds, by the name
// an app shows one under (ctx.views.show). A view is V0.2's, kept as it was;
// its code loads the first time it is drawn.

import type { ReactNode } from "react";
import type { RenderSlot } from "../dsh.ts";
import type { ViewOs } from "../os.ts";

/** What every view is given: the shell's `os`, the app's `api`, and `sub`, where in itself the app is. */
export interface ViewProps<Api = unknown> {
  readonly os: ViewOs;
  readonly api: Api;
  readonly sub: string;
  /** Draws a place this view left for others (`places`). */
  readonly renderSlot: RenderSlot;
}

export type ViewComponent = (props: ViewProps<never>) => ReactNode;

export interface ViewEntry {
  /**
   * Where the view goes. Left out: the app's own page (dsh's keyed slot
   * main, under the app's name). Otherwise a place another view left for
   * others, such as "events.event", or what lies over every page
   * ("shell.overlay").
   */
  readonly slot?: string;
  /** Its place among the others in a shared slot; lower comes first. */
  readonly order?: number;
  /** The places this view leaves for other apps' views, each a list. It draws them with `renderSlot(name, owner)`. */
  readonly places?: readonly string[];
  load(): Promise<ViewComponent>;
}

export type Views = Readonly<Record<string, ViewEntry>>;
