// The services an app's compartment can be given, as the app sees them: only
// the members each service lists in its appSurface. Types only; the services
// themselves are the kernel's (packages/device); the city's services' descriptions are the contract's.

import type { description as ai } from "@pol/contract/svc/ai";
import type { description as art } from "@pol/contract/svc/art";
import type { description as feed } from "@pol/contract/svc/feed";
import type { description as geo } from "@pol/contract/svc/geo";
import type { description as link } from "@pol/contract/svc/link";
import type { description as shot } from "@pol/contract/svc/shot";
import type { description as sola } from "@pol/contract/svc/sola";
import type { description as stt } from "@pol/contract/svc/stt";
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
import type { Args, CallName, Ret, ServiceClient, ValueMap } from "@pol/zu";

export interface AppServices {
  readonly views: Pick<ViewService, "register" | "refresh" | "show">;
  readonly store: Pick<RecordClient, "query" | "write" | "remove" | "verify" | "watch">;
  /** `now` and `settled` answer from this device; `refresh` first asks the host (an opening's first reading, not a reading again). */
  readonly city: Pick<CityService, "now" | "refresh" | "settled">;
  /** The time; and `pause`, a moment for the page to answer a tap in a long reading (left out by some tests' clocks). */
  readonly clock: Pick<ClockService, "now" | "zone"> & Partial<Pick<ClockService, "pause">>;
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
   * The city's services that come with pol (packages/host/SERVICES.md), typed by their descriptions: a call or a
   * field the description does not have does not compile. `call` answers with the output map, or rejects with a
   * ServiceFailure.
   */
  readonly "svc.ai": ServiceClient<CityServices["svc.ai"]>;
  readonly "svc.stt": ServiceClient<CityServices["svc.stt"]>;
  readonly "svc.link": ServiceClient<CityServices["svc.link"]>;
  readonly "svc.geo": ServiceClient<CityServices["svc.geo"]>;
  readonly "svc.feed": ServiceClient<CityServices["svc.feed"]>;
  readonly "svc.sola": ServiceClient<CityServices["svc.sola"]>;
  readonly "svc.shot": ServiceClient<CityServices["svc.shot"]>;
  readonly "svc.art": ServiceClient<CityServices["svc.art"]>;
  /** Any other service, of the city's host or of another source the person chose: untyped. */
  readonly [service: `svc.${string}`]: ServiceBridge;
}

/** What an app gets for `svc.<name>`: calls, nothing else. */
export interface ServiceBridge {
  call(call: string, input: ValueMap): Promise<ValueMap>;
}

/** The descriptions of the city's services that come with pol, by the name an app injects. */
export interface CityServices {
  readonly "svc.ai": typeof ai;
  readonly "svc.stt": typeof stt;
  readonly "svc.link": typeof link;
  readonly "svc.geo": typeof geo;
  readonly "svc.feed": typeof feed;
  readonly "svc.sola": typeof sola;
  readonly "svc.shot": typeof shot;
  readonly "svc.art": typeof art;
}

/** The input of a call of one of these services, as `ctx[service].call(call, input)` takes it. */
export type CallInput<K extends keyof CityServices, C extends CallName<CityServices[K]>> = Args<CityServices[K], C>;

/** The output of a call of one of these services. */
export type CallOutput<K extends keyof CityServices, C extends CallName<CityServices[K]>> = Ret<CityServices[K], C>;

/**
 * A service with a provider key (ai, stt): the `state` and `key` calls all of them have (packages/host svc-kit.ts),
 * so that one piece of code can ask any of them.
 */
export interface KeyedService {
  call(call: "state", input: CallInput<"svc.ai", "state">): Promise<CallOutput<"svc.ai", "state">>;
  call(call: "key", input: CallInput<"svc.ai", "key">): Promise<CallOutput<"svc.ai", "key">>;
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
