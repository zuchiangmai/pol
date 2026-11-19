// The first thing the device page runs (zumind 0132): freeze the language's
// shared objects, then keep the browser's powers for the kernel. `lockdown()`
// leaves fetch, indexedDB and crypto on the page's global object; app plugins
// never see them because their compartments do not have them.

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
  // `overrideTaming: "severe"`: once the shared objects are frozen, plain JavaScript that gives its own object a
  // property of the same name as an inherited one (`MyDate.prototype.getDate = …`) would throw. The trusted views
  // that came with pol use libraries written that way (the calendar's dates). With "severe" such an assignment
  // works as it did before the freeze, for every property; the shared objects themselves stay frozen, and what a
  // compartment can reach does not change.
  lockdown({ overrideTaming: "severe" });
  return Object.freeze({
    fetch: globalThis.fetch.bind(globalThis),
    subtle: globalThis.crypto.subtle,
    indexedDB: globalThis.indexedDB,
  });
}
