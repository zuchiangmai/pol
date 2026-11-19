// 设置's 身份 section, the shell's side (@pol/app-kit/views/identity): the
// person on this device and where their recovery key is, for the view that came
// with pol (packages/ui/src/views/identity). The shell holds the keys (keys.ts)
// and hands the view only what it shows and what it may ask for (zumind 0121):
// the recovery key while it is unsaved, checking it filled back, signing out.

import type { IdentityApi, IdentityMe, RecoveryCheck, RecoveryState } from "@pol/app-kit/views/identity";
import { publicKeyOf, toMultikey } from "@pol/zu";
import type { Held } from "../keys.ts";
import { recoveryText, signOut, signOutRefusal, typedBack } from "./recovery.ts";

export interface IdentityEnv {
  readonly load: () => Promise<Held | undefined>;
  readonly save: (held: Held) => Promise<void>;
  readonly forget: () => Promise<void>;
  /** The person's name in the city; null when they have none or it cannot be read. */
  readonly name: (did: string) => Promise<string | null>;
  /** After signing out. */
  readonly left: () => void;
  readonly now?: () => number;
}

export interface Identity extends IdentityApi {
  /** Reads the keys again: after a sign-in, a save, or when a page that shows them opens. */
  refresh(): Promise<void>;
}

export function identityApi(env: IdentityEnv): Identity {
  const now = env.now ?? Date.now;
  let held: Held | undefined;
  let me: IdentityMe | undefined;
  const listeners = new Set<() => void>();
  const changed = (): void => {
    for (const listener of [...listeners]) listener();
  };

  const refresh = async (): Promise<void> => {
    held = await env.load();
    me = held ? { did: held.did, name: me?.did === held.did ? me.name : null, publicKey: toMultikey(publicKeyOf(held.secret)) } : undefined;
    changed();
    const did = held?.did;
    if (did === undefined) return;
    const name = await env.name(did).catch(() => null);
    if (me?.did === did && me.name !== name) {
      me = { ...me, name };
      changed();
    }
  };

  const recovery = (): RecoveryState => (held?.rotation ? "unsaved" : held?.saved !== undefined ? "saved" : "elsewhere");

  return {
    refresh,
    me: () => me,
    recovery,
    recoveryKey: () => (held?.rotation ? recoveryText(held.rotation) : undefined),
    confirm: async (typed): Promise<RecoveryCheck> => {
      const current = await env.load();
      if (!current?.rotation) return "saved";
      if (typed.trim() === "") return "empty";
      if (!typedBack(typed, current.rotation)) return "no-match";
      const { rotation: _dropped, ...rest } = current;
      await env.save({ ...rest, saved: now() });
      await refresh();
      return "saved";
    },
    signOutRefusal: () => (held ? signOutRefusal(held) : undefined),
    signOut: async () => {
      const current = await env.load();
      if (!current) return undefined;
      const refused = await signOut(current, env.forget);
      if (refused !== undefined) return refused;
      held = undefined;
      me = undefined;
      changed();
      env.left();
      return undefined;
    },
    watch: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
