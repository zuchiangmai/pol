// The keys and the records live in this origin's storage, which a browser may
// clear when space runs short: the browser is asked to keep it once the page
// first finds an identity here (moved out of apps/web shell/installed.ts).

/** What asks the browser to keep this origin's storage. */
export interface Keeper {
  /** Asks once, the first time this device holds an identity: from then on the keys and the records are here to lose. */
  held(has: boolean): void;
  /** Whether it has asked already, so there is nothing left to look for. */
  asked(): boolean;
}

/**
 * The keys and the records live in this origin's storage, which a browser may
 * clear when space runs short. V0.2 asked to keep it when a person's keys were
 * saved on the device; pol asks when the shell first finds an identity here.
 * A browser that says no, or has no such question, changes nothing.
 */
export function storageKeeper(storage: Pick<StorageManager, "persist" | "persisted"> | null | undefined = navigator.storage): Keeper {
  // A browser with no such question has nothing to be asked.
  let asked = !storage;
  return {
    held(has) {
      if (!has || asked || !storage) return;
      asked = true;
      void storage
        .persisted()
        .then((kept) => (kept ? true : storage.persist()))
        .catch(() => false);
    },
    asked: () => asked,
  };
}
