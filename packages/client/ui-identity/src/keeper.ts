interface Unsent {
  readonly persisted: boolean | undefined;
  readonly unsentRecords: number;
  readonly unsentFiles: number;
  readonly atRisk: boolean;
}

type Standing = "kept" | "at-risk" | "fine";

/** What asks the browser to keep this origin's storage. */
export interface Keeper {
  /** Asks once, the first time this device holds an identity: from then on the keys and the records are here to lose. */
  held(has: boolean): void;
  /** Whether it has asked already, so there is nothing left to look for. */
  asked(): boolean;
  /**
   * Told what is unsent (`ctx.store.keeping()`): while something is and the storage is not kept, the browser is asked
   * once more to keep it (a browser may say yes later than at first, as Chrome does once a site is used), and the
   * answer says how the storage stands now. The words and where the page shows them are the page's.
   */
  unsent(state: Unsent): Promise<Standing>;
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
  let askedForUnsent = !storage;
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
    async unsent(state) {
      if (state.persisted === true) return "kept";
      if (!state.atRisk) return "fine";
      if (!askedForUnsent && storage) {
        askedForUnsent = true;
        asked = true;
        const kept = await storage.persist().catch(() => false);
        if (kept) return "kept";
      }
      return "at-risk";
    },
  };
}
