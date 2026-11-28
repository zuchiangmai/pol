// What an app says on its desktop tile (the root's useTile): what its model's
// tile says (app-kit Model.tile), as the desktop draws it.

import type { Tile } from "@pol/app-kit";

/** What an app says on its desktop tile: how many things wait for the person, the tile's small line, whether something is unseen. */
export interface AppSignal {
  readonly waiting: number;
  readonly label: string;
  readonly unread: boolean;
}

/** The longest line a tile shows (V0.2's). */
const WAIT_LABEL_MAX = 20;

/** An app's signal after it said `waiting(n, label)` or `unread(on)`; numbers that are not counts are 0. */
export function signalled(
  was: AppSignal | undefined,
  said: { readonly waiting: number; readonly label?: string } | { readonly unread: boolean },
): AppSignal {
  const base: AppSignal = was ?? { waiting: 0, label: "", unread: false };
  if ("unread" in said) return { ...base, unread: said.unread === true };
  const n = Number.isFinite(said.waiting) && said.waiting > 0 ? Math.floor(said.waiting) : 0;
  return { ...base, waiting: n, label: n > 0 ? [...String(said.label ?? "")].slice(0, WAIT_LABEL_MAX).join("") : "" };
}

/** Computes an app's desktop tile signal from its model's `Tile` in a single pass. */
export function tileSignalOf(said: Tile): AppSignal {
  const waiting = typeof said.waiting === "number" && Number.isFinite(said.waiting) && said.waiting > 0 ? Math.floor(said.waiting) : 0;
  return {
    waiting,
    label: waiting > 0 ? [...String(said.label ?? "")].slice(0, WAIT_LABEL_MAX).join("") : "",
    unread: said.unread === true,
  };
}
