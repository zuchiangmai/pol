export interface Said {
  readonly text: string;
  readonly bad: boolean;
  readonly show: boolean;
}

export const SAID_MS = 2400;
export const BAD_MS = 6000;
export const CARRIED_MS = 1000;

export interface SaidStore {
  getSnapshot(): Said;
  set(value: Said): void;
}

export interface Sayer {
  say(text: string, bad: boolean): void;
  moved(): void;
  stop(): void;
}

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
