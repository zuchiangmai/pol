import { cell, type Source } from "@pol/app-kit/source";
import { V02_DEFAULTS } from "@pol/contract/routes";
import type { PanelInfo } from "@pol/ui-layout";

export const APP_WAIT_MS = 12_000;

export interface AppWait {
  readonly name: string | undefined;
  readonly installed: boolean;
  readonly coming: boolean;
  readonly waited: boolean;
}

export interface AppHere {
  readonly id?: string;
  readonly name: string;
  readonly byDefault?: boolean;
}

interface AppWaitEnv {
  readonly at: Source<Pick<PanelInfo, "missing" | "move">>;
  apps(): readonly AppHere[];
  onApps(listener: () => void): () => void;
  readonly waitMs?: number;
}

const NONE: AppWait = { name: undefined, installed: false, coming: false, waited: false };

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
