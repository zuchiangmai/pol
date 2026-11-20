// The line said at the foot of the page (the standard action `toast`), as
// V0.2's overlay said it (sibian-os src/system/overlay.tsx): what it says,
// whether it is bad news, and how long it stays. It is the layout's, because
// a move to another page takes a confirmation down; the line itself is an
// entry in `shell.overlay` (client/toast.tsx).

/** The line at the foot of the page: what it says, whether it is bad news, and whether it is up. */
export interface Said {
  readonly text: string;
  readonly bad: boolean;
  readonly show: boolean;
}

/** How long a confirmation stays up. */
export const SAID_MS = 2400;
/** How long bad news stays up: longer, so that a sentence about what went wrong can be read. */
export const BAD_MS = 6000;
/** A confirmation said this shortly before the person is moved belongs to that move (said, then taken to the next page), and goes along. */
export const CARRIED_MS = 1000;

/** Where the line lives: the store the Toast component reads. */
export interface SaidStore {
  getSnapshot(): Said;
  set(value: Said): void;
}

/** What says the line: `say` puts it up, `moved` tells it the person is on another page, `stop` ends its timer. */
export interface Sayer {
  say(text: string, bad: boolean): void;
  moved(): void;
  stop(): void;
}

/**
 * The line's timing. A confirmation goes after SAID_MS and when the person moves to another page; bad news stays
 * BAD_MS, across pages. A move also takes down a line whose time is past: a timer in a page in the background can
 * run late.
 */
export function sayer(said: SaidStore, now: () => number = () => Date.now()): Sayer {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let since = 0;
  const hide = (): void => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    const was = said.getSnapshot();
    if (was.show) said.set({ ...was, show: false });
  };
  return {
    say(text, bad) {
      said.set({ text, bad, show: true });
      since = now();
      if (timer !== undefined) clearTimeout(timer);
      timer = setTimeout(hide, bad ? BAD_MS : SAID_MS);
    },
    moved() {
      const was = said.getSnapshot();
      if (!was.show) return;
      const up = now() - since;
      if (up >= (was.bad ? BAD_MS : SAID_MS) || (!was.bad && up >= CARRIED_MS)) hide();
    },
    stop() {
      if (timer !== undefined) clearTimeout(timer);
      timer = undefined;
    },
  };
}
