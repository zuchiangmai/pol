// What the shell's pages registered by the React layer share (index.tsx
// registerPages hands it to the pages that live in a file of their own, so
// each can go with its file once its plugin draws its own page).

import type { View } from "@pol/device";
import type { BarPicture, CityBarProps } from "@pol/ui-city/model";
import type { LayoutService, PageSpec, PanelInfo } from "@pol/ui-layout";
import type { Context } from "cordis";

/** A page of data trees in `main` (TreePage). */
export interface TreePageOptions {
  /** The slot the trees are drawn from, which also names what they report. */
  readonly slot: string;
  /** The trees at an address. */
  readonly trees: (at: PanelInfo) => readonly View[];
  /** When they are drawn: by default while the page at the address is this entry's key. */
  readonly shown?: (at: PanelInfo) => boolean;
  /** The page's bar above them, at an address (ui-city's city.bar, with the city's line under it); none by default. */
  readonly head?: (at: PanelInfo) => CityBarProps;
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
  headOf(title: () => string, picture: BarPicture): (at: PanelInfo) => CityBarProps;
  /** The trees apps put into `slot`, given `props`. */
  drawn(slot: string, props?: Readonly<Record<string, unknown>>): View[];
}
