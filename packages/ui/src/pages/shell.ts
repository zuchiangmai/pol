// What the shell's pages registered by the React layer share (index.tsx
// registerPages hands it to the pages that live in a file of their own, so
// each can go with its file once its plugin draws its own page).

import type { View } from "@pol/device";
import type { UiCityService } from "@pol/ui-city";
import type { LayoutService, PageSpec, PanelInfo } from "@pol/ui-layout";
import type { Context } from "cordis";
import type { Child } from "../dom-page.tsx";

/** A page of data trees in `main` (TreePage). */
export interface TreePageOptions {
  /** The slot the trees are drawn from, which also names what they report. */
  readonly slot: string;
  /** The trees at an address. */
  readonly trees: (at: PanelInfo) => readonly View[];
  /** When they are drawn: by default while the page at the address is this entry's key. */
  readonly shown?: (at: PanelInfo) => boolean;
  /** What is drawn above them by hand: the shell's bar and the city's line; none by default. */
  readonly head?: () => readonly Child[];
  /** The box around the trees carries the kit's class (an app's page). */
  readonly kit?: boolean;
}

export interface ShellPages {
  /** The React layer's context: the pages' registrations go with it. */
  readonly ctx: Context;
  readonly layout: LayoutService;
  /** Registers a page's addresses. */
  page(spec: PageSpec): void;
  /** Registers a page of data trees in `main` under `key`. */
  treePage(key: string, options: TreePageOptions): void;
  /** The shell's bar over a page that says its own name under it, the city's line beneath. */
  headOf(title: () => string, dot: (city: UiCityService) => HTMLElement): () => readonly Child[];
  /** The trees apps put into `slot`, given `props`. */
  drawn(slot: string, props?: Readonly<Record<string, unknown>>): View[];
}
