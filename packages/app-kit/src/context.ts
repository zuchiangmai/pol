// The services an app's compartment can be given, as the app sees them: only
// the members each service lists in its appSurface. Types only; the services
// themselves are the kernel's (packages/device).

import type {
  CityService,
  ClockService,
  DataService,
  FileService,
  KeyService,
  NearService,
  RandomService,
  RecordClient,
  ServiceError,
  ViewService,
} from "@pol/device";
import type { ValueMap } from "@pol/zu";

export interface AppServices {
  readonly views: Pick<ViewService, "register" | "refresh" | "show">;
  readonly store: Pick<RecordClient, "query" | "write" | "remove" | "verify" | "watch">;
  readonly city: Pick<CityService, "now" | "refresh">;
  readonly clock: Pick<ClockService, "now" | "zone">;
  readonly data: Pick<DataService, "read" | "write" | "remove">;
  readonly random: Pick<RandomService, "bytes">;
  /**
   * The person's key: signs a record header for the app without writing it (a door ticket, app-kit/ticket.ts). Only
   * the types in the app's `keys.types` grant; no dialog unless the device marks the type sensitive (zumind 0142).
   */
  readonly keys: Pick<KeyService, "sign">;
  /** Files records point at: kept on this device at once, given to the city's host afterwards. */
  readonly files: Pick<FileService, "put" | "read" | "state" | "watch">;
  /**
   * 同网: the devices nearby with the same page open, and bytes handed to them end-to-end encrypted. Only the topics in
   * the app's `near.topics` grant; a session closes when the app unloads.
   */
  readonly near: Pick<NearService, "open">;
  /** A resident's space on the city's host (packages/garden): who holds a name, what a person keeps. */
  readonly garden: {
    find(name: string): Promise<string | undefined>;
    of(did: string): Promise<Space>;
    mine(): Promise<Space | undefined>;
  };
  /**
   * A service of the city's host (ai, stt, link, geo, feed, sola: packages/host/SERVICES.md), or of another
   * source the person chose. `call` answers with the output map, or rejects with a ServiceFailure.
   */
  readonly [service: `svc.${string}`]: ServiceBridge;
}

/** What an app gets for `svc.<name>`: calls, nothing else. */
export interface ServiceBridge {
  call(call: string, input: ValueMap): Promise<ValueMap>;
}

/**
 * Why a call failed. `word` (the same as `err`) is the service's word (`bad`, `deny`, `none`, `big`, `full`,
 * `busy`, or one of the call's own) or the device's (`offline`, `timeout`, `auth`: the person has to sign in).
 * `step` says what happens next; `message` is a sentence for the person.
 */
export type ServiceFailure = Pick<ServiceError, "name" | "message" | "word" | "err" | "step" | "status" | "detail" | "service" | "call">;

/** A person's space, as the city's host answers for it. */
export interface Space {
  readonly did: string;
  readonly name: string | null;
  /** Bytes of records kept. */
  readonly used: number;
  readonly quota: number;
  readonly resident: boolean;
}

/**
 * The ctx an app's `apply` is called with, when it injects the services in `K` and may do without those in `O`
 * (`inject: { required: [...], optional: [...] }`): an optional one is undefined while the device does not have it.
 */
export type AppContext<K extends keyof AppServices = keyof AppServices, O extends keyof AppServices = never> = Pick<AppServices, K> &
  Partial<Pick<AppServices, O>> & {
    /** Runs `fn` now; what it returns runs when the app unloads. */
    effect(fn: () => () => void, label?: string): () => void;
  };

/** What the person grants at install, in the shape of the app's row (`keys.types`, `data.read`, `data.write`, `files.write`, `near.topics`). */
export interface Grants {
  readonly keys?: { readonly types: readonly string[] };
  readonly data?: { readonly read?: readonly string[]; readonly write?: readonly string[] };
  /** Media types the app may keep with ctx.files, as `image/png` or `image/*`. */
  readonly files?: { readonly write?: readonly string[] };
  /** What the app may open with ctx.near, as `local`. */
  readonly near?: { readonly topics: readonly string[] };
}

/** An app's `inject`: the services it needs, or those it needs and those it can do without. */
export type Inject = readonly string[] | { readonly required?: readonly string[]; readonly optional?: readonly string[] };

/** The services every app with a page injects. */
export const PAGE_SERVICES = ["views", "store", "city", "clock"] as const;
