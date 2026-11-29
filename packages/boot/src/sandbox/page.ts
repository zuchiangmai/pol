import "./foreign-temporal.ts";
import "ses";

/** The browser's powers the kernel keeps. Plugins never receive this object. */
export interface PagePowers {
  readonly fetch: typeof fetch;
  readonly subtle: SubtleCrypto;
  readonly indexedDB: IDBFactory;
}

/** Locks the page down and returns what the kernel keeps. Call once, before any plugin code; SES refuses a second lockdown. */
export function hardenPage(): PagePowers {
  lockdown({ overrideTaming: "severe" });
  return Object.freeze({
    fetch: globalThis.fetch.bind(globalThis),
    subtle: globalThis.crypto.subtle,
    indexedDB: globalThis.indexedDB,
  });
}
