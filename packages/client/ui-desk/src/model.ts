import type { CardSize } from "./tiles.ts";

/** What the desktop hands the card an app draws into its place: the size the place has on the grid. */
export interface DeskCardOwner {
  readonly size: CardSize;
}

/**
 * The place the desktop leaves, as dsh's SlotMap names a slot: `desk.card`, keyed by the app's name. The desktop
 * decides where the card stands and how large it is; the app draws what the card says at that size.
 */
export interface DeskPlaces {
  "desk.card": { kind: "keyed"; scope: "root"; owner: DeskCardOwner };
}

declare module "../../../ui/node_modules/@deepseek-ai/dsh-client-ui-slots/lib/types/index.js" {
  interface SlotMap {
    "desk.card": { kind: "keyed"; scope: "root"; owner: DeskCardOwner };
  }
}
