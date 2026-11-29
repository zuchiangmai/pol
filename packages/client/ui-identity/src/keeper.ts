interface Unsent {
  readonly persisted: boolean | undefined;
  readonly unsentRecords: number;
  readonly unsentFiles: number;
  readonly atRisk: boolean;
}

type Standing = "kept" | "at-risk" | "fine";

interface Keeper {
  held(has: boolean): void;
  asked(): boolean;
  unsent(state: Unsent): Promise<Standing>;
}

/**
 * The keys and the records live in this origin's storage, which a browser may
 * clear when space runs short. V0.2 asked to keep it when a person's keys were
 * saved on the device; pol asks when the shell first finds an identity here.
 * A browser that says no, or has no such question, changes nothing.
 */
export function storageKeeper(storage: Pick<StorageManager, "persist" | "persisted"> | null | undefined = navigator.storage): Keeper {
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
