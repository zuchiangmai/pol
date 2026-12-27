import type { Args, CallName, Header, RecordInput, Ret, ServiceClient, ValueMap } from "@pol/zu";
import type { CityView, RefreshOptions } from "./city.ts";
import type { FileState, KeptFile } from "./files.ts";
import type { NextStep } from "./link.ts";
import type { NearOpen, NearRole, NearSession } from "./near.ts";
import type { ActionOutcome, CommandDescriptorMap } from "./outcome.ts";
import type { ProjectionSource, Unit } from "./projection.ts";
import type { HeldRecord, RecordQuery, WriteInput } from "./records.ts";
import type { ServiceDirectorySnapshot } from "./service-readiness.ts";
import type { Model, Source } from "./source.ts";
import type { description as ai } from "./svc/ai.ts";
import type { description as art } from "./svc/art.ts";
import type { description as demos } from "./svc/demos.ts";
import type { description as echo } from "./svc/echo.ts";
import type { description as geo } from "./svc/geo.ts";
import type { description as link } from "./svc/link.ts";
import type { description as live } from "./svc/live.ts";
import type { description as quota } from "./svc/quota.ts";
import type { description as shot } from "./svc/shot.ts";
import type { bsky, farcaster, fb, ins, threads, x } from "./svc/social.ts";
import type { description as sola } from "./svc/sola.ts";
import type { description as stt } from "./svc/stt.ts";
import type { description as switches } from "./svc/switch.ts";
import type { description as workflow } from "./svc/workflow.ts";
import type { AppPod } from "./table.ts";
import type { SlotComponent, View } from "./view.ts";

export type { AppPod } from "./table.ts";

/** The door to declarative data-tree slots (packages/views): third-party Worker trees into granted places. */
export interface AppViews {
  register(slot: string, component: SlotComponent): () => void;
  fill?(slot: string, content: View | Source<View>): () => void;
  refresh(): void;
}

/** The records on this device (packages/device records.ts): read, written, checked. */
export interface AppStore {
  query(q: RecordQuery): Promise<HeldRecord[]>;
  write(input: WriteInput): Promise<Header>;
  remove(input: Pick<WriteInput, "type" | "key" | "to" | "at" | "confirmed">): Promise<Header>;
  verify(header: Header): Promise<boolean>;
}

/** The city this page is in (packages/device city.ts). */
export interface AppCity {
  now(): CityView;
  refresh(options?: RefreshOptions): Promise<CityView>;
  settled(): Promise<CityView>;
  /** Reactive city view: updates whenever the governance chain is folded or keys unlock. */
  readonly source: Source<CityView>;
}

/** The time (packages/device clock.ts). */
export interface AppClock {
  now(): number;
  zone(at?: number): number;
  pause(ms?: number): Promise<void>;
  /** Current local day `[from, to)` in epoch ms; updates once per day at local midnight. */
  readonly day: Source<readonly [from: number, to: number]>;
}

/** Local record projections driven by the device kernel (packages/device projections.ts). */
export interface AppProjections {
  /** Register a pure fold unit; the framework drives it from `store/batch` and removes it on unload. */
  register<S, V = S>(unit: Unit<S, V>): ProjectionSource<V>;
}

/** Data kept only on this device, encrypted (packages/device data.ts). */
export interface AppData {
  read(type: string): Promise<{ key: string; value: ValueMap }[]>;
  write(type: string, key: string, value: ValueMap): Promise<void>;
  remove(type: string, key: string): Promise<void>;
}

/** Bytes no one can guess (packages/device random.ts). */
export interface AppRandom {
  bytes(count: number): Uint8Array;
}

/** The person's key (packages/device keys.ts). */
export interface AppKeys {
  sign(input: RecordInput, body?: ValueMap): Promise<Header>;
}

/** Files records point at (packages/device files.ts). */
export interface AppFiles {
  put(bytes: Uint8Array, type: string): Promise<KeptFile>;
  read(cid: string): Promise<Uint8Array | undefined>;
  state(cid: string): Promise<FileState>;
  watch(changed: (cid: string) => void): () => void;
}

/** The devices nearby (packages/device near.ts). */
export interface AppNear {
  open(role: NearRole, how?: NearOpen): Promise<NearSession>;
}

/** Serializable command catalog summary for one installed or shipped device plugin. */
export interface AppCommandSummary {
  readonly app: string;
  readonly title: string;
  readonly summary: string;
  readonly icon?: string;
  readonly color?: string;
  readonly commands: CommandDescriptorMap;
}

/** Invocation flags for cross-plugin local command execution on this device. */
export interface AppCommandInvokeOptions {
  readonly dryRun?: boolean;
  readonly confirmed?: boolean;
  readonly idempotencyKey?: string;
}

/** In-memory browser and device command bus for discovering and invoking plugin commands locally. */
export interface AppCommandBus {
  listApps(): Promise<readonly AppCommandSummary[]>;
  describeApp(app: string): Promise<AppCommandSummary | undefined>;
  invoke(
    app: string,
    command: string,
    args?: Readonly<Record<string, unknown>>,
    options?: AppCommandInvokeOptions,
  ): Promise<ActionOutcome<unknown>>;
}

type AgentWatchArgs =
  | [
      call: "threads-subscribe",
      input: Args<typeof demos, "threads-subscribe">,
      next: (snapshot: Ret<typeof demos, "threads-subscribe">) => void | Promise<void>,
      end: (error?: Error) => void,
    ]
  | [
      call: "threads-get",
      input: Args<typeof demos, "threads-get">,
      next: (snapshot: Ret<typeof demos, "threads-get">) => void | Promise<void>,
      end: (error?: Error) => void,
    ];

export interface AppServices {
  readonly views: AppViews;
  readonly store: AppStore;
  readonly commandBus: AppCommandBus;
  /** `now` and `settled` answer from this device; `refresh` first asks the host (an opening's first reading, not a reading again). */
  readonly city: AppCity;
  /** The time; and `pause`, a moment for the page to answer a tap in a long reading (left out by some tests' clocks). */
  readonly clock: Pick<AppClock, "now" | "zone"> & Partial<Pick<AppClock, "pause" | "day">>;
  /** Projections: register pure fold units driven by the framework from local records. */
  readonly projections: AppProjections;
  /** Unified Personal Pod table driver (`public`, `self`, and `device` tables with range indexes). */
  readonly pod: AppPod;
  readonly data: AppData;
  readonly random: AppRandom;
  /**
   * The person's key: signs a record header for the app without writing it (a door ticket, app-kit/ticket.ts). Only
   * the types in the app's `keys.types` grant; no dialog unless the device marks the type sensitive (zumind 0142).
   */
  readonly keys: AppKeys;
  /** Files records point at: kept on this device at once, given to the city's host afterwards. */
  readonly files: AppFiles;
  /**
   * Nearby transfer: the devices nearby with the same page open, and bytes handed to them end-to-end encrypted. Only the topics in
   * the app's `near.topics` grant; a session closes when the app unloads.
   */
  readonly near: AppNear;
  /** A resident's space on the city's host (packages/garden): who holds a name, what a person keeps. */
  readonly garden: {
    find(name: string): Promise<string | undefined>;
    of(did: string): Promise<Space>;
    mine(): Promise<Space | undefined>;
  };
  /**
   * The city's services that come with pol (packages/contract/src/services.ts), typed by their descriptions: a call or a
   * field the description does not have does not compile. `call` answers with the output map, or rejects with a
   * ServiceFailure.
   */
  readonly "svc.demos": ServiceClient<CityServices["svc.demos"]> & {
    watch?: (...args: AgentWatchArgs) => () => void;
  };
  readonly "svc.ai": ServiceClient<CityServices["svc.ai"]>;
  readonly "svc.stt": ServiceClient<CityServices["svc.stt"]>;
  readonly "svc.link": ServiceClient<CityServices["svc.link"]>;
  readonly "svc.live": ServiceClient<CityServices["svc.live"]>;
  readonly "svc.geo": ServiceClient<CityServices["svc.geo"]>;
  readonly "svc.workflow": ServiceClient<CityServices["svc.workflow"]>;
  readonly "svc.sola": ServiceClient<CityServices["svc.sola"]>;
  readonly "svc.shot": ServiceClient<CityServices["svc.shot"]>;
  readonly "svc.art": ServiceClient<CityServices["svc.art"]>;
  readonly "svc.echo": ServiceClient<CityServices["svc.echo"]>;
  readonly "svc.bsky": ServiceClient<CityServices["svc.bsky"]>;
  readonly "svc.farcaster": ServiceClient<CityServices["svc.farcaster"]>;
  readonly "svc.x": ServiceClient<CityServices["svc.x"]>;
  readonly "svc.ins": ServiceClient<CityServices["svc.ins"]>;
  readonly "svc.fb": ServiceClient<CityServices["svc.fb"]>;
  readonly "svc.threads": ServiceClient<CityServices["svc.threads"]>;
  readonly "svc.switch": ServiceClient<CityServices["svc.switch"]>;
  readonly "svc.quota": ServiceClient<CityServices["svc.quota"]>;
  /** Any other service, of the city's host or of another source the person chose: untyped. */
  readonly [service: `svc.${string}`]: ServiceBridge;
  /** Reactive snapshot of the device's host service directory (`/.well-known/zu-svc`) and auth state. */
  readonly "domain.services"?: Source<ServiceDirectorySnapshot>;
  /** Read-only reactive sources shared across plugins on the device tree (`domain.<name>`). */
  readonly [domain: `domain.${string}`]: Source<unknown> | Readonly<Record<string, Source<unknown>>>;
}

/** What an app gets for `svc.<name>`: calls, nothing else. */
export interface ServiceBridge {
  call(call: string, input: ValueMap): Promise<ValueMap>;
}

/** The descriptions of the city's services that come with pol, by the name an app injects. */
export interface CityServices {
  readonly "svc.demos": typeof demos;
  readonly "svc.ai": typeof ai;
  readonly "svc.stt": typeof stt;
  readonly "svc.link": typeof link;
  readonly "svc.live": typeof live;
  readonly "svc.geo": typeof geo;
  readonly "svc.workflow": typeof workflow;
  readonly "svc.sola": typeof sola;
  readonly "svc.shot": typeof shot;
  readonly "svc.art": typeof art;
  readonly "svc.echo": typeof echo;
  readonly "svc.bsky": typeof bsky;
  readonly "svc.farcaster": typeof farcaster;
  readonly "svc.x": typeof x;
  readonly "svc.ins": typeof ins;
  readonly "svc.fb": typeof fb;
  readonly "svc.threads": typeof threads;
  readonly "svc.switch": typeof switches;
  readonly "svc.quota": typeof quota;
}

/** One of the six social publishing services (bsky, farcaster, x, ins, fb, threads), sharing one call shape. */
export interface SocialService {
  call<C extends CallName<CityServices["svc.bsky"]>>(call: C, input: CallInput<"svc.bsky", C>): Promise<CallOutput<"svc.bsky", C>>;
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
export interface ServiceFailure {
  readonly name: string;
  readonly message: string;
  readonly word: string;
  readonly err: string;
  readonly step: NextStep;
  /** The HTTP status of the answer; 0 when none came. */
  readonly status: number;
  readonly detail: string;
  readonly service: string;
  readonly call: string;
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

/**
 * The ctx an app's `apply` is called with, when it injects the services in `K` and may do without those in `O`
 * (`inject: { required: [...], optional: [...] }`): an optional one is undefined while the device does not have it.
 */
export type AppContext<K extends keyof AppServices = keyof AppServices, O extends keyof AppServices = never> = Pick<AppServices, K> &
  Partial<Pick<AppServices, O>> & {
    /** Runs `fn` now; what it returns runs when the app unloads. */
    effect(fn: () => () => void, label?: string): () => void;
    /**
     * Hears a device event until the app unloads: `services/changed` names a service (`svc.<name>` without the
     * prefix) that came, went or changed its source, as when the city turns one on or off. Optional on older devices.
     */
    on?(name: "services/changed", listener: (name: string) => void): () => void;
    /** Provides this app's reactive `model.<name>` or read-only `domain.<name>` sources while loaded. */
    provide: {
      (name: `model.${string}`, model: Model): () => void;
      (name: `domain.${string}`, sources: Source<unknown> | Readonly<Record<string, Source<unknown>>>): () => void;
    };
  };

/** What the person grants at install, in the shape of the app's row (`keys.types`, `data.read`, `data.write`, `files.write`, `near.topics`). */
export interface Grants {
  readonly keys?: { readonly types: readonly string[] };
  readonly data?: { readonly read?: readonly string[]; readonly write?: readonly string[] };
  /** Media types the app may keep with ctx.files, as `image/png` or `image/*`. */
  readonly files?: { readonly write?: readonly string[] };
  /** What the app may open with ctx.near, as `local`. */
  readonly near?: { readonly topics: readonly string[] };
  /** Named UI slots a plugin may fill with checked declarative data trees, such as `events.strip`. */
  readonly slots?: readonly string[] | { readonly fill: readonly string[] };
}

/** An app's `inject`: the services it needs, or those it needs and those it can do without. */
export type Inject = readonly string[] | { readonly required?: readonly string[]; readonly optional?: readonly string[] };

/** The services every first-party app object layer injects. */
export const PAGE_SERVICES = ["store", "city", "clock", "projections"] as const;
