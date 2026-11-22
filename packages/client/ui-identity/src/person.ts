// The person on this device, as the pages show them (zumind 0121): their
// DID, their name in the city, the signing key's public half, and where their
// recovery key is. The keys stay here (keys.ts); the pages are given a source
// of what they show and the actions they may ask for: the recovery key while
// this device keeps it, checking it filled back, asking again later, signing
// out. The device that made the identity keeps the key after it is saved
// (owner 2026-11-21: people forget it), and asks now and then for it to be
// filled back, to show it is still where it was saved (recovery.ts nextCheck).

import { type Cell, cell, type Source } from "@pol/app-kit/source";
import { publicKeyOf, toMultikey } from "@pol/zu";
import type { Held } from "./keys.ts";
import type { Person, RecoveryCheck, RecoveryState } from "./model.ts";
import { nextCheck, recoveryText, signOut, signOutRefusal, typedBack } from "./recovery.ts";

export interface PersonEnv {
  readonly load: () => Promise<Held | undefined>;
  readonly save: (held: Held) => Promise<void>;
  readonly forget: () => Promise<void>;
  /** The person's name in the city; null when they have none or it cannot be read. */
  readonly name: (did: string) => Promise<string | null>;
  /** Their handle in the city, when it issues handles; null when it does not or it cannot be read. */
  readonly handle?: (did: string) => Promise<string | null>;
  /** After signing out. */
  readonly left: () => void;
  readonly now?: () => number;
}

export interface PersonModel {
  /** The person on this device; undefined while none is here. */
  readonly person: Source<Person | undefined>;
  /** Reads the keys again, then the name: after a sign-in, a save, or when a page that shows them opens. */
  refresh(): Promise<void>;
  /** Reads the keys again; resolves once they are read, and the name follows when the city says it. */
  readKeys(): Promise<void>;
  /** The recovery key as the person saves it; while this device keeps it. */
  recoveryKey(): string | undefined;
  /**
   * Checks the whole key filled back from the password manager, pasted or typed (spaces and line breaks ignored);
   * a part of it does not confirm. On a match the key is saved; this device keeps its copy and notes when.
   */
  confirm(typed: string): Promise<RecoveryCheck>;
  /** 稍后再说 on being asked to fill the key back: asked again a week from now, and only once until it is filled back. */
  later(): Promise<void>;
  /** Why signing out is refused now; undefined when it is not. */
  signOutRefusal(): string | undefined;
  /** Signs out of this device, then `left`; the reason when it is refused. */
  signOut(): Promise<string | undefined>;
}

const stateOf = (held: Held): RecoveryState =>
  held.rotation ? (held.saved === undefined ? "unsaved" : "kept") : held.saved !== undefined ? "saved" : "elsewhere";

export function personModel(env: PersonEnv): PersonModel {
  const now = env.now ?? Date.now;
  let held: Held | undefined;
  const person: Cell<Person | undefined> = cell<Person | undefined>(undefined);

  /** The person as the pages show them, the same object while nothing they show changed. */
  const show = (next: Held | undefined, name: string | null, handle: string | null): void => {
    const was = person.getSnapshot();
    if (!next) {
      person.set(undefined);
      return;
    }
    const recovery = stateOf(next);
    const at = nextCheck(next);
    const due = at !== undefined && now() >= at;
    const snooze = next.later === undefined;
    const checked = next.checked ?? next.saved ?? null;
    if (
      was &&
      was.did === next.did &&
      was.name === name &&
      was.handle === handle &&
      was.recovery === recovery &&
      was.due === due &&
      was.snooze === snooze &&
      was.checked === checked
    )
      return;
    const publicKey = was?.did === next.did ? was.publicKey : toMultikey(publicKeyOf(next.secret));
    person.set({ did: next.did, name, handle, publicKey, recovery, due, snooze, checked });
  };

  /** The keys as they are now; what the name is comes after (`named`). */
  const keys = async (): Promise<string | undefined> => {
    held = await env.load();
    const was = person.getSnapshot();
    const same = was?.did === held?.did;
    show(held, same ? (was?.name ?? null) : null, same ? (was?.handle ?? null) : null);
    return held?.did;
  };
  const named = async (did: string | undefined): Promise<void> => {
    if (did === undefined) return;
    const [name, handle] = await Promise.all([
      env.name(did).catch(() => null),
      env.handle ? env.handle(did).catch(() => null) : Promise.resolve(null),
    ]);
    if (held?.did === did) show(held, name, handle);
  };
  const refresh = async (): Promise<void> => named(await keys());

  return {
    person,
    refresh,
    async readKeys() {
      void named(await keys());
    },
    recoveryKey: () => (held?.rotation ? recoveryText(held.rotation) : undefined),
    confirm: async (typed): Promise<RecoveryCheck> => {
      const current = await env.load();
      if (!current?.rotation) return "saved";
      if (typed.trim() === "") return "empty";
      if (!typedBack(typed, current.rotation)) return "no-match";
      const { later: _asked, ...rest } = current;
      const at = now();
      await env.save({ ...rest, saved: current.saved ?? at, checked: at });
      void named(await keys());
      return "saved";
    },
    later: async () => {
      const current = await env.load();
      if (!current?.rotation || current.saved === undefined || current.later !== undefined) return;
      await env.save({ ...current, later: now() });
      void named(await keys());
    },
    signOutRefusal: () => (held ? signOutRefusal(held, now()) : undefined),
    signOut: async () => {
      const current = await env.load();
      if (!current) return undefined;
      const refused = await signOut(current, env.forget, now());
      if (refused !== undefined) return refused;
      held = undefined;
      show(undefined, null, null);
      env.left();
      return undefined;
    },
  };
}
