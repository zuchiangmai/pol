// The `os` a V0.2 view is given: the part of V0.2's handle (sibian-os
// src/lib/os.d.ts, OsHandle) the views that are not rewritten yet still ask
// for. Member names and answers are V0.2's, so a view carried over reads them
// as it did. What V0.2's handle did with records is not here: in pol a view
// never reads or signs records itself, that is the app's side, the `api` it is
// given.

export interface ViewOs {
  /** The person on this device; no identity unlocked: an empty id. */
  me(): { id: string; name: string };
  /** Says one line at the foot of the page. */
  toast(text: string, bad?: boolean): void;
  /**
   * Moves to a V0.2 address without its first slash: "events/abc" is the
   * installed app named events at abc. An app that is not installed leads to
   * the workshop.
   */
  go(path: string, opts?: { replace?: boolean }): void;
}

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

/** How a person is shown when no name is known: the last six characters of their DID. */
export const shortName = (did: string): string => (did.length > 10 ? `…${did.slice(-6)}` : did);
