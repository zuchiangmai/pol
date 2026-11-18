// The services an app's compartment can be given, as the app sees them: only
// the members each service lists in its appSurface. Types only; the services
// themselves are the kernel's (packages/device).

import type { CityService, ClockService, DataService, RandomService, RecordClient, SlotService } from "@pol/device";

export interface AppServices {
  readonly slots: Pick<SlotService, "register" | "refresh">;
  readonly store: Pick<RecordClient, "query" | "write" | "remove" | "verify">;
  readonly city: Pick<CityService, "now" | "refresh">;
  readonly clock: Pick<ClockService, "now" | "zone">;
  readonly data: Pick<DataService, "read" | "write">;
  readonly random: Pick<RandomService, "bytes">;
}

/** The ctx an app's `apply` is called with, when it injects the services in `K`. */
export type AppContext<K extends keyof AppServices = keyof AppServices> = Pick<AppServices, K> & {
  /** Runs `fn` now; what it returns runs when the app unloads. */
  effect(fn: () => () => void, label?: string): () => void;
};

/** What the person grants at install, in the shape of the app's row (`keys.types`, `data.read`, `data.write`). */
export interface Grants {
  readonly keys?: { readonly types: readonly string[] };
  readonly data?: { readonly read?: readonly string[]; readonly write?: readonly string[] };
}

/** The services every app with a page injects. */
export const PAGE_SERVICES = ["slots", "store", "city", "clock"] as const;
