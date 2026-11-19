// The page as an installed app: a new release taken at a calm moment, and
// the browser asked to keep this origin's storage. The manifest and the icons
// are in public/, the tags in index.html; the service worker is public/sw.js.

import { keepFresh } from "@pol/ui/fresh";

/**
 * A page left open, or an app on a phone's home screen brought back from the
 * background, keeps running the release it opened with. As V0.2 did
 * (packages/ui/src/v02/lib/fresh.js): when the page comes to the front the
 * browser is asked for a new release, and once one has taken over, the page
 * reloads into it when that interrupts no one.
 */
export function keepPageFresh(dev: boolean): void {
  if (dev || !("serviceWorker" in navigator)) return;
  keepFresh({ sw: navigator.serviceWorker, doc: document, reload: () => location.reload() });
}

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
