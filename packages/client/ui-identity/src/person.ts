// The person on this device, as the pages show them (zumind 0121): their
// DID, their name in the city, the signing key's public half, where their
// recovery key is, and the list of accounts kept in this device's keyring.
//
// Signing out (`signOut`) clears only who is active now and returns the page
// to a brand-new visitor view; every held account and its recovery key stay in
// the keyring so the person can sign back in with one tap and is never asked
// to re-enter the recovery key. Removing an account from this device
// (`removeAccount`) deletes that account's keys and purges its local stores:
// refused unless forced only while this device holds the sole unsaved copy of
// its recovery key, and never asking to re-enter an already-saved recovery key.

import { type Cell, cell, type Source } from "@pol/app-kit/source";
import { broadcastPodAccountChange } from "@pol/contract/pod";
import { publicKeyOf, toMultikey } from "@pol/zu";
import type { Held } from "./keys.ts";
import type { AccountItem, Person, RecoveryCheck, RecoveryState } from "./model.ts";
import { nextCheck, recoveryText, removeFromDevice, removeRefusal, typedBack } from "./recovery.ts";

export interface PersonEnv {
  readonly load: () => Promise<Held | undefined>;
  readonly get?: (did: string) => Promise<Held | undefined>;
  readonly list?: () => Promise<Held[]>;
  readonly save: (held: Held, activate?: boolean) => Promise<void>;
  readonly note?: (did: string, info: { readonly name?: string | null; readonly handle?: string | null }) => Promise<void>;
  readonly activate?: (did: string) => Promise<boolean>;
  readonly deactivate?: () => Promise<void>;
  readonly forget: (did?: string) => Promise<void>;
  readonly purge?: (did: string) => Promise<void>;
  /** The person's name in the city; null when they have none or it cannot be read. */
  readonly name: (did: string) => Promise<string | null>;
  /** Their handle in the city, when it issues handles; null when it does not or it cannot be read. */
  readonly handle?: (did: string) => Promise<string | null>;
  /** After signing out (`to` undefined), switching accounts (`to` is the target DID), or removing the active account. */
  readonly left: (to?: string) => void;
  readonly now?: () => number;
}

export interface PersonModel {
  /** The active person on this device; undefined while signed out or with no identity here. */
  readonly person: Source<Person | undefined>;
  /** Every account kept in this device's keyring, active and most recently used first. */
  readonly accounts: Source<readonly AccountItem[]>;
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
  /** Signs out to a brand-new visitor view while keeping the account in this device's keyring; never refused. */
  signOut(): Promise<undefined>;
  /** Switches the active account to another one held in this device's keyring; false when `did` is not held here. */
  switchAccount(did: string): Promise<boolean>;
  /** Why removing an account from this device is warned against now (`unsaved` recovery key); undefined otherwise. */
  removeRefusal(did?: string): string | undefined;
  /**
   * Permanently removes an account (the active one when `did` is omitted) and its local stores from this device.
   * Returns a refusal sentence only when `force` is false and the account's recovery key has never been saved.
   */
  removeAccount(did?: string, force?: boolean): Promise<string | undefined>;
}

export const stateOf = (held: Pick<Held, "rotation" | "saved">): RecoveryState =>
  held.rotation ? (held.saved === undefined ? "unsaved" : "kept") : held.saved !== undefined ? "saved" : "elsewhere";

function sameAccounts(a: readonly AccountItem[], b: readonly AccountItem[]): boolean {
  return (
    a.length === b.length &&
    a.every(
      (item, i) =>
        item.did === b[i]?.did &&
        item.name === b[i]?.name &&
        item.handle === b[i]?.handle &&
        item.recovery === b[i]?.recovery &&
        item.current === b[i]?.current,
    )
  );
}

export function personModel(env: PersonEnv): PersonModel {
  const now = env.now ?? Date.now;
  let held: Held | undefined;
  let allHeld: Held[] = [];
  const person: Cell<Person | undefined> = cell<Person | undefined>(undefined);
  const accounts: Cell<readonly AccountItem[]> = cell<readonly AccountItem[]>([]);

  const showAccounts = (items: readonly Held[], activeDid: string | undefined): void => {
    const active = person.getSnapshot();
    const next: AccountItem[] = items.map((item) => ({
      did: item.did,
      name: (item.did === active?.did ? active.name : undefined) ?? item.name ?? null,
      handle: (item.did === active?.did ? active.handle : undefined) ?? item.handle ?? null,
      recovery: stateOf(item),
      current: item.did === activeDid,
    }));
    if (!sameAccounts(accounts.getSnapshot(), next)) accounts.set(next);
  };

  /** The person as the pages show them, the same object while nothing they show changed. */
  const show = (next: Held | undefined, name: string | null, handle: string | null): void => {
    const was = person.getSnapshot();
    if (!next) {
      person.set(undefined);
      showAccounts(allHeld, undefined);
      return;
    }
    const recovery = stateOf(next);
    const at = nextCheck(next);
    const due = at !== undefined && now() >= at;
    const snooze = next.later === undefined;
    const checked = next.checked ?? next.saved ?? null;
    const shownName = name ?? next.name ?? null;
    const shownHandle = handle ?? next.handle ?? null;
    if (
      !was ||
      was.did !== next.did ||
      was.name !== shownName ||
      was.handle !== shownHandle ||
      was.recovery !== recovery ||
      was.due !== due ||
      was.snooze !== snooze ||
      was.checked !== checked
    ) {
      const publicKey = was?.did === next.did ? was.publicKey : toMultikey(publicKeyOf(next.secret));
      person.set({ did: next.did, name: shownName, handle: shownHandle, publicKey, recovery, due, snooze, checked });
    }
    showAccounts(allHeld, next.did);
  };

  /** Reads the active account and the full keyring; the city's name for the accounts follows (`named`). */
  const keys = async (): Promise<string | undefined> => {
    const [active, listed] = await Promise.all([env.load(), env.list ? env.list() : Promise.resolve<Held[] | undefined>(undefined)]);
    held = active;
    allHeld = listed ?? (active ? [active] : []);
    const was = person.getSnapshot();
    const same = was?.did === held?.did;
    show(
      held,
      same ? (was?.name ?? held?.name ?? null) : (held?.name ?? null),
      same ? (was?.handle ?? held?.handle ?? null) : (held?.handle ?? null),
    );
    return held?.did;
  };

  const named = async (did: string | undefined): Promise<void> => {
    // Also fill any held account whose name has not been cached yet, when the city knows it.
    const missing = allHeld.filter((item) => item.did !== did && !item.name);
    if (missing.length > 0) {
      void Promise.all(
        missing.map(async (item) => {
          const found = await env.name(item.did).catch(() => null);
          if (!found) return;
          item.name = found;
          await env.note?.(item.did, { name: found });
        }),
      ).then(() => showAccounts(allHeld, held?.did));
    }
    if (did === undefined) return;
    const [name, handle] = await Promise.all([
      env.name(did).catch(() => null),
      env.handle ? env.handle(did).catch(() => null) : Promise.resolve(null),
    ]);
    if (name !== null || handle !== null) {
      await env.note?.(did, { name, handle });
      allHeld = allHeld.map((item) =>
        item.did === did ? { ...item, ...(name !== null ? { name } : {}), ...(handle !== null ? { handle } : {}) } : item,
      );
      if (held?.did === did) {
        held = { ...held, ...(name !== null ? { name } : {}), ...(handle !== null ? { handle } : {}) };
      }
    }
    if (held?.did === did) show(held, name ?? held.name ?? null, handle ?? held.handle ?? null);
  };
  const refresh = async (): Promise<void> => named(await keys());

  return {
    person,
    accounts,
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
    signOut: async () => {
      if (env.deactivate) await env.deactivate();
      else await env.forget();
      held = undefined;
      allHeld = env.list ? await env.list() : [];
      show(undefined, null, null);
      broadcastPodAccountChange({ activeDid: null });
      env.left(undefined);
      return undefined;
    },
    switchAccount: async (did) => {
      if (held?.did === did) {
        env.left(did);
        return true;
      }
      if (!env.activate) return false;
      const ok = await env.activate(did);
      if (!ok) return false;
      await keys();
      void named(did);
      broadcastPodAccountChange({ activeDid: did });
      env.left(did);
      return true;
    },
    removeRefusal: (did) => {
      const target = did === undefined ? held : allHeld.find((item) => item.did === did);
      return target ? removeRefusal(target) : undefined;
    },
    removeAccount: async (did, force = false) => {
      const active = await env.load();
      const targetDid = did ?? active?.did;
      if (!targetDid) return undefined;
      const target =
        targetDid === active?.did
          ? active
          : ((env.get ? await env.get(targetDid) : undefined) ?? allHeld.find((item) => item.did === targetDid));
      if (!target) return undefined;
      const wasActive = active?.did === targetDid;
      const refused = await removeFromDevice(target, () => env.forget(targetDid), force);
      if (refused !== undefined) return refused;
      broadcastPodAccountChange({ activeDid: wasActive ? null : (active?.did ?? null), purgedDid: targetDid });
      await env.purge?.(targetDid);
      await keys();
      if (wasActive) env.left(undefined);
      return undefined;
    },
  };
}
