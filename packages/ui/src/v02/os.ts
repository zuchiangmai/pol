// The part of V0.2's `os` that its views use. A view never signs or reads
// records itself: that is the app's side (the `api` it is given). What is
// here only names things, moves between pages and says a line.

export interface ViewOs {
  /** The app's name, as the city calls it. */
  title(): string;
  /** A person's name; until pol has names, the end of their DID. */
  name(did: string, fallback?: string): string;
  /** Says one line at the foot of the page. */
  toast(text: string, bad?: boolean): void;
  /** Moves within the app. */
  go(path: string): void;
  /** Calls `changed` when records of these types change; what it returns stops it. */
  onBatch(patterns: readonly string[], changed: () => void): () => void;
  readonly city: {
    /** Whether the city has been read. */
    ready(): boolean;
    on(changed: () => void): () => void;
  };
}

/** How a person is shown before pol has names: the last six characters of their DID. */
export const shortName = (did: string): string => (did.length > 10 ? `…${did.slice(-6)}` : did);
