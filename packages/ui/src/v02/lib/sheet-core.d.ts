// What strict code needs of sheet-core.js.
/** Closes the sheet when the person presses outside it, by V0.2's rules. */
export function backdrop(wrap: HTMLElement, close: () => void, opts?: { keep?: boolean }): void;
