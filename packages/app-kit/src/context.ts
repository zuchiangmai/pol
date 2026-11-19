// The services an app's compartment can be given, as the app sees them: only
// the members each service lists in its appSurface. Types only; the services
// themselves are the kernel's (packages/device).

import type { CityService, ClockService, DataService, FileService, RandomService, RecordClient, SlotService } from "@pol/device";

export interface AppServices {
  readonly slots: Pick<SlotService, "register" | "refresh" | "show">;
  readonly store: Pick<RecordClient, "query" | "write" | "remove" | "verify" | "watch">;
  readonly city: Pick<CityService, "now" | "refresh">;
  readonly clock: Pick<ClockService, "now" | "zone">;
  readonly data: Pick<DataService, "read" | "write" | "remove">;
  readonly random: Pick<RandomService, "bytes">;
  /** Files records point at: kept on this device at once, given to the city's host afterwards. */
  readonly files: Pick<FileService, "put" | "read" | "state" | "watch">;
  /** A resident's space on the city's host (packages/garden): who holds a name, what a person keeps. */
  readonly garden: {
    find(name: string): Promise<string | undefined>;
    of(did: string): Promise<Space>;
    mine(): Promise<Space | undefined>;
  };
}

/** A person's space, as the city's host answers for it. */
export interface Space {
  readonly did: string;
  readonly name: string | null;
  /** Bytes of records kept. */
  readonly used: number;
  readonly quota: number;
  readonly resident: boolean;
}

/** The ctx an app's `apply` is called with, when it injects the services in `K`. */
export type AppContext<K extends keyof AppServices = keyof AppServices> = Pick<AppServices, K> & {
  /** Runs `fn` now; what it returns runs when the app unloads. */
  effect(fn: () => () => void, label?: string): () => void;
};

/** What the person grants at install, in the shape of the app's row (`keys.types`, `data.read`, `data.write`, `files.write`). */
export interface Grants {
  readonly keys?: { readonly types: readonly string[] };
  readonly data?: { readonly read?: readonly string[]; readonly write?: readonly string[] };
  /** Media types the app may keep with ctx.files, as `image/png` or `image/*`. */
  readonly files?: { readonly write?: readonly string[] };
}

/** The services every app with a page injects. */
export const PAGE_SERVICES = ["slots", "store", "city", "clock"] as const;
