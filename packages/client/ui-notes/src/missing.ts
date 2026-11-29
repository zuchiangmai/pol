import { cell, type Source } from "@pol/app-kit/source";
import { V02_DEFAULTS } from "@pol/contract/routes";
import type { PanelInfo } from "@pol/ui-layout";

/** How long a V0.2 app's address waits for an app that may still come by itself (the city's default installs come a moment after the start). */
export const APP_WAIT_MS = 12_000;

export interface AppWait {
  /** The V0.2 app the page's address names and this device does not have; undefined at any other address. */
  readonly name: string | undefined;
  /** An app of that name is on this device now: the layout draws it in this page's place. */
  readonly installed: boolean;
  /** It may still come by itself: a city default, on a device that had taken none of the city's defaults when the page came to the address. */
  readonly coming: boolean;
  /** It has been waited for APP_WAIT_MS since the page came to the address. */
  readonly waited: boolean;
}

/** An app on this device, as far as the wait asks. */
export interface AppHere {
  readonly id?: string;
  readonly name: string;
  /** It came as one of the city's defaults. */
  readonly byDefault?: boolean;
}

interface AppWaitEnv {
  readonly at: Source<Pick<PanelInfo, "missing" | "move">>;
  apps(): readonly AppHere[];
  onApps(listener: () => void): () => void;
  readonly waitMs?: number;
}

const NONE: AppWait = { name: undefined, installed: false, coming: false, waited: false };

/** The wait, from now until `stop`. */
export function appWait(env: AppWaitEnv): { readonly source: Source<AppWait>; stop(): void } {
  const wait = cell<AppWait>(NONE);
  const waitMs = env.waitMs ?? APP_WAIT_MS;
  let move = -1;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const has = (key: string): boolean => env.apps().some((a) => a.name === key || a.id === key);
  const update = (patch: Partial<AppWait>): void => {
    const was = wait.getSnapshot();
    if ((Object.keys(patch) as (keyof AppWait)[]).some((k) => patch[k] !== was[k])) wait.set({ ...was, ...patch });
  };

  const arrived = (): void => {
    const { missing, move: now } = env.at.getSnapshot();
    const name = missing?.kind === "app" ? missing.name || missing.id : undefined;
    if (name === wait.getSnapshot().name && (name === undefined || now === move)) return;
    clearTimeout(timer);
    timer = undefined;
    move = now;
    if (name === undefined) {
      wait.set(NONE);
      return;
    }
    const coming = V02_DEFAULTS.has(name) && !env.apps().some((a) => a.byDefault === true);
    wait.set({ name, installed: has(name), coming, waited: false });
    if (coming) timer = setTimeout(() => update({ waited: true }), waitMs);
  };

  const stopAt = env.at.subscribe(arrived);
  const stopApps = env.onApps(() => {
    const { name } = wait.getSnapshot();
    if (name !== undefined) update({ installed: has(name) });
  });
  arrived();
  return {
    source: { getSnapshot: wait.getSnapshot, subscribe: wait.subscribe },
    stop() {
      clearTimeout(timer);
      stopAt();
      stopApps();
    },
  };
}
