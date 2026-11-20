// What a page of data trees the React layer registers is given (index.tsx
// treePage).

import type { View } from "@pol/device";
import type { CityBarProps } from "@pol/ui-city/model";
import type { PanelInfo } from "@pol/ui-layout";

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
