// Public types, snapshot selectors, and outcome derivation for the device upgrade model.
import type { Found, IdentitySide, Outcome as PageOutcome } from "./continuity.ts";
import type { Line } from "./corpus.ts";
import type { Carried } from "./device.ts";
import type { OldIdentity } from "./identity.ts";
import type { OldEntry } from "./old.ts";
import type { LinkRefusal, Role } from "./records.ts";

// ------------------------------------------------------- what the city says

/** The city's word on an old identity's link (`GET /.well-known/pol-upgrade/link/<id>`, host.ts). */
export type LinkAnswer =
  /** `key`: the Zu key the v02/from that holds was signed with. */
  | { readonly state: "linked"; readonly did: string; readonly key?: string }
  | { readonly state: "refused"; readonly code: LinkRefusal }
  | { readonly state: "none" };

/** What the city knows of an old identity before anything is done (`GET /.well-known/pol-upgrade/person/<id>`, host.ts). */
export interface Preview {
  readonly id: string;
  /** The name V0.2 knew them by: their profile's. Undefined when they gave none. */
  readonly name?: string;
  /** Whether the identity is on the roster the city took from V0.2, and with which roles. */
  readonly member: boolean;
  readonly roles: readonly Role[];
  /** How many of their records there are to sign again. */
  readonly records: number;
  /** Of `records`, those that wait for someone else to upgrade first. */
  readonly waiting: number;
  /** Of `records`, the Social Layer grants and follows that wait for the person to hold an office again. */
  readonly office: number;
  /** The old short name V0.2 gave them (`id/handle`), with the V0.2 claim it comes from. */
  readonly handle?: { readonly name: string; readonly id: string; readonly at: number };
  /** Whether the city holds the old identity as linked already, and to which DID. */
  readonly link: LinkAnswer;
}

/** How the person on this device stands in the city, for the old identity they continue. */
export interface Standing {
  /** False until this device has read the city's chain once. */
  readonly loaded: boolean;
  /** Whether V0.2's roster, as the city signed it, lists the old identity, and with which roles; undefined while this device holds no roster. */
  readonly roster?: { readonly member: boolean; readonly roles: readonly Role[] };
  readonly resident: boolean;
  /** The offices the person holds now. */
  readonly roles: readonly Role[];
  /** Of the roster's roles, those the city has given back (once each, README.md "准入"). */
  readonly given: readonly Role[];
  /** The person's own last word on living here, while they do not: none, a join that waits for the city, or that they left. */
  readonly asked: "no" | "waiting" | "left";
}

// ------------------------------------------------------------- the snapshot

/**
 * Where the old identity goes: a `new` did:zu made on this device; the `same` one another device made with this key;
 * `taken`, the city links it to a DID this device's key does not sign for, so none is made (the person logs in to
 * that one); `wait`, it cannot be said now and nothing is made.
 */
export type OutcomeKind = "new" | "same" | "taken" | "wait";

/**
 * How a step stands: `waiting` for the city, for someone else or for the person (the detail says which); `running`
 * now; `done`; `failed`, with why in the detail; `offline`, it needs the city, which cannot be reached, and goes on
 * by itself when it can.
 */
export type StepState = "waiting" | "running" | "done" | "failed" | "offline";

export interface IdentityDetail {
  /** The did:zu the old identity continues as on this device; with the outcome `taken`, the DID the city links it to. */
  readonly did?: string;
  /** A new did:zu was made here: its recovery key is on this device, to be saved (the identity side's screens). */
  readonly made?: boolean;
  /** While running: a new did:zu's genesis is with the PLC directory, which has not taken it yet. */
  readonly registering?: boolean;
  /**
   * Why it is not done: `offline`, the city cannot be asked; `unchecked`, the city names a link this device has not
   * checked yet; `other-key`, the city links the old identity to `did`, by a key that is not this device's; `moved`,
   * the keys of `did` were changed on another device; `old-key`, the old key is needed again to sign the link (it
   * is never kept); `error`, see `error`.
   */
  readonly why?: "offline" | "unchecked" | "other-key" | "moved" | "old-key" | "error";
  /**
   * The two-way link (v02/from): signed and not delivered, delivered and waiting for the city's word, held by the
   * city, or refused by it with `code`.
   */
  readonly link?: "unsent" | "sent" | "linked" | "refused";
  readonly code?: LinkRefusal;
  readonly error?: string;
}

export interface NameDetail {
  /** The name they hold (done), or the one asked for (running; offline: the city confirms it when it can be reached). */
  readonly name?: string;
  /** The old short name V0.2 gave them. */
  readonly old?: string;
  /**
   * Why the step waits: `link`, the old short name is theirs once the city has taken their link; and for a name the
   * person is to give (`setName`): `none`, they had no short name; `taken`, the name is not theirs to take (it went
   * to someone else, or the city refused their link); `bad`, the city does not take such a name.
   */
  readonly why?: "link" | "none" | "taken" | "bad";
  /** The name the city last turned down. */
  readonly tried?: string;
  readonly error?: string;
}

export interface StandingDetail {
  /** Whether V0.2's roster lists the old identity; absent while that is not known here. */
  readonly member?: boolean;
  /** The roles the roster lists for them. */
  readonly expected?: readonly Role[];
  readonly resident: boolean;
  /** The offices they hold now. */
  readonly roles: readonly Role[];
  /** Of `expected`, those the city has given back. */
  readonly given: readonly Role[];
  /** Their join is signed and waits for the city. */
  readonly asked?: boolean;
  /** They left the city themselves: nothing is asked for them. */
  readonly left?: boolean;
  /** The city refused their link, so it admits no one from the roster by it: they ask in 护照 like anyone. */
  readonly refused?: LinkRefusal;
  readonly error?: string;
}

export interface RecordsDetail {
  /** How many of their V0.2 records are signed again, in all. */
  readonly written: number;
  /** How many there are to sign again: `written`, those the city turned down, and those that wait for others. */
  readonly total: number;
  /** Of `total`, those that wait for someone else to upgrade; each later pass signs the ones that can be by then. */
  readonly waiting: number;
  /** How many the last pass signed. */
  readonly last: number;
  /** How many the city's host turned down. */
  readonly turnedDown?: number;
  /** Signed here and not yet kept by the city: given to it in batches after the step is done (0 or absent: all kept). */
  readonly sending?: number;
  /** The link does not hold by V0.2's evidence on this device: nothing was signed again. */
  readonly refused?: LinkRefusal;
  readonly error?: string;
}

export interface IntakeDetail {
  /** Of the Social Layer grants and follows, how many are signed (or settled by a later word made in V0.3). */
  readonly signed: number;
  readonly total: number;
}

interface StepOf<Id extends string, Detail> {
  readonly id: Id;
  readonly state: StepState;
  readonly detail: Detail;
  /** When it last changed, in milliseconds. */
  readonly at: number;
}

export type IdentityStep = StepOf<"identity", IdentityDetail>;
export type NameStep = StepOf<"name", NameDetail>;
export type StandingStep = StepOf<"standing", StandingDetail>;
export type RecordsStep = StepOf<"records", RecordsDetail>;
export type IntakeStep = StepOf<"intake", IntakeDetail>;
export type Step = IdentityStep | NameStep | StandingStep | RecordsStep | IntakeStep;
export type StepId = Step["id"];

export interface Snapshot {
  /** The old identity being continued, with the name V0.2 knew it by; undefined when nothing has begun on this device. */
  readonly old: { readonly id: string; readonly name?: string } | undefined;
  readonly outcome: OutcomeKind | undefined;
  /** A pass over the steps is running now. */
  readonly busy: boolean;
  /** In order: identity, name, standing, records, and intake for someone with Social Layer grants. Empty before `begin`. */
  readonly steps: readonly Step[];
}

/** One step of a snapshot. */
export function stepOf<Id extends StepId>(snapshot: Snapshot, id: Id): Extract<Step, { readonly id: Id }> | undefined {
  return snapshot.steps.find((s): s is Extract<Step, { readonly id: Id }> => s.id === id);
}

// ---------------------------------------------------------------- the table

type Kept<S extends Step> = Omit<S, "id">;

/** The table as it is kept on the device: plain data, no key of any kind. */
export interface Table {
  readonly v: 1;
  readonly city: string;
  old: { id: string; name?: string };
  outcome?: OutcomeKind;
  /** The did:zu on this device that continues the old identity, and whether it was made here. */
  did?: string;
  made?: boolean;
  /** The name the person gave, until the city has taken it or turned it down. */
  given?: string;
  /** The old short name, once the city turned it down for them: it is not asked for again by itself. */
  lost?: string;
  /** What the city said of the old identity when it was last asked. */
  preview?: Preview;
  /** When the records were last carried over in full: a start or a link coming back does it again only when something is left. */
  carried?: number;
  steps: {
    identity?: Kept<IdentityStep>;
    name?: Kept<NameStep>;
    standing?: Kept<StandingStep>;
    records?: Kept<RecordsStep>;
    intake?: Kept<IntakeStep>;
  };
}

// ------------------------------------------------------------ what it needs

/** The upgrade's own operations in the page's city (device.ts UpgradeService), each safe to run again. */
export interface UpgradeOps {
  find(oldId: string, pub: string): Promise<Found>;
  link(old: OldIdentity): Promise<boolean>;
  ownLink(oldId: string): Promise<"none" | "unsent" | "sent">;
  ownLinks(): Promise<string[]>;
  linkStatus(oldId: string): Promise<LinkAnswer | undefined>;
  preview(oldId: string): Promise<Preview | undefined>;
  standing(oldId: string): Promise<Standing>;
  join(): Promise<"signed" | "resident" | "waiting" | "left">;
  nameOf(): Promise<string | undefined>;
  /** Who holds a name in the city: a DID, a stand-in `did:v02:<id>` the city keeps it for, or no one. Fails with no way to the city. */
  holderOf(name: string): Promise<string | undefined>;
  takeName(name: string, from?: { readonly id: string; readonly at: number }): Promise<boolean>;
  fromHost(oldId: string): Promise<Line[]>;
  /** `carryOver` without the name, which the name step takes; `progress` is told how many are signed of how many. */
  carryOver(oldId: string, lines: readonly Line[], progress?: (signed: number, total: number) => void): Promise<Carried>;
  /** How many records this person wrote here that the city has not kept yet. */
  unsent?(): number;
  /** What the person sealed for themself in V0.2, opened with their old key and kept sealed again (sealed-v02.ts). */
  carryOwn?(old: OldIdentity, lines: readonly Line[]): Promise<{ readonly inner: readonly Line[] }>;
}

/** What the shell may give besides the identity side. */
export interface ModelHooks {
  /** V0.2's keyring on this origin; left out, the browser's (old.ts `listOld`). */
  readonly olds?: () => Promise<readonly OldEntry[]>;
  /** The V0.2 records this browser keeps for an identity; left out, the browser's (device.ts `readOld`). */
  readonly readOld?: (oldId: string) => Promise<Line[]>;
  /** Told the V0.2 records this browser kept, each time they are read: the shell hands the apps the person had installed to its roster. */
  readonly apps?: (oldId: string, lines: readonly Line[]) => void;
}

export interface ModelDeps extends IdentitySide {
  /** The city this page is in. */
  readonly city: string;
  /** The person on this device and the Zu key that signs here; undefined while no identity is unlocked. */
  me(): { readonly did: string; readonly pub: string } | undefined;
  readonly upgrade: UpgradeOps;
  olds(): Promise<readonly OldEntry[]>;
  readOld(oldId: string): Promise<Line[]>;
  readonly apps?: (oldId: string, lines: readonly Line[]) => void;
  /** Where the table is kept between visits; `save(undefined)` forgets it. */
  readonly table: { load(): Promise<Table | undefined>; save(table: Table | undefined): Promise<void> };
  /** Whether the city's host can be reached now. */
  online(): boolean;
  /** Calls `fn` after `ms`; the function it returns calls that off. */
  later(fn: () => void, ms: number): () => void;
  now(): number;
  /**
   * How long after the last carry a start or a link coming back carries the records over again while some wait for
   * others to upgrade first (RecordsDetail.waiting); RECARRY_MS when left out.
   */
  readonly recarryMs?: number;
  readonly debug?: (err: unknown) => void;
}

/** Whether a handle can be taken in the city now: free, held by someone else, not a valid handle, or unknown while offline. */
export type NameCheck = "free" | "taken" | "bad" | "unknown";

export interface UpgradeModel {
  readonly city: string;
  /** The source: the same object until something changes. */
  readonly getSnapshot: () => Snapshot;
  readonly subscribe: (listener: () => void) => () => void;
  /**
   * Begins, or goes on, as an old identity: one of V0.2's keyring (old.ts), or the one an old recovery key gives
   * (oldKey.ts). Resolves when a pass over the steps has ended; how far it came is in the snapshot (an old identity
   * that waits or is taken is an outcome, not a failure). Throws when the identity could not be made or kept, or
   * when this device holds another person's identity.
   */
  begin(old: OldIdentity & { readonly name?: string }): Promise<void>;
  /** Checks whether a name can be taken in the city now; returns "unknown" when offline or when the host cannot be reached. */
  checkName(name: string): Promise<NameCheck>;
  /** Gives the name the name step waits for. Throws when it is not a name, or the city turned it down; with no way to the city it is kept and asked for later. */
  setName(name: string): Promise<void>;
  /**
   * Goes on from where the table stopped; each opening of the page calls it. A device whose person upgraded before
   * there was a table (or on another device) gets one from the v02/from it holds. Does nothing for a visitor.
   */
  resume(): Promise<void>;
  /** What the city knows of an old identity before anything is done; undefined when it cannot be asked now. Needs no identity. */
  preview(oldId: string): Promise<Preview | undefined>;
  /** Looks again, because the city can be reached again (`link`) or its governance records changed (`city`). The service calls it. */
  wake(why: "link" | "city"): void;
  /** Ends the model with its service: nothing runs afterwards, and the actions do nothing. */
  stop(): void;
}

// ---------------------------------------------------------------- the model

export const EMPTY: Snapshot = { old: undefined, outcome: undefined, busy: false, steps: [] };
export const ORDER = ["identity", "name", "standing", "records", "intake"] as const;
/**
 * How long before the city is asked again for a word that was on its way, the longest that wait grows to, and how
 * many times in a row it is asked (some twenty minutes): a city that has not said by then is asked on the next
 * opening of the page, or when the link or its records change.
 */
export const POLL_MS = 1000;
/** How long after the last carry the records are carried again by themselves while some wait for others: 6 hours. */
export const RECARRY_MS = 6 * 3_600_000;
export const POLL_MAX_MS = 30_000;
export const POLL_TIMES = 45;

/** The sentences the actions throw, for the person. */
export const OTHER_PERSON = "这台设备上已经有别的身份。请先退出这个身份，再用旧版的身份升级。";
export const NOT_A_NAME = "2 到 32 位：小写字母、数字、-";
export const NAME_TAKEN = "这个句柄已被使用，请换一个。";
export const NAME_UNUSABLE = "这个句柄不能使用，请换一个。";
export const NO_IDENTITY_YET = "新版的身份还没有建好，暂时不能取句柄。";
export const NAME_HELD = "你已经有句柄了。";

export const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));
/** The word a refused write or request carries (the device's RecordError, LinkError). */
export const wordOf = (err: unknown): string | undefined => {
  const word = (err as { word?: unknown } | null)?.word;
  return typeof word === "string" ? word : undefined;
};
/** Whether a failure is of the waiting kind: the city cannot be reached or cannot say now (link.ts NextStep "wait"). */
export const waits = (err: unknown): boolean => (err as { step?: unknown } | null)?.step === "wait";

/** How the city names a V0.2 person it has not said who continues (records.ts standIn). */
export const STAND_IN = "did:v02:";

export const NO_STANDING: StandingDetail = { resident: false, roles: [], given: [] };
export const NO_RECORDS: RecordsDetail = { written: 0, total: 0, waiting: 0, last: 0 };

export function outcomeOf(snapshot: Snapshot): PageOutcome | undefined {
  const id = stepOf(snapshot, "identity");
  if (!id) return undefined;
  if (snapshot.outcome === "wait") return { state: "wait", why: id.detail.why === "unchecked" ? "unchecked" : "offline" };
  const did = id.detail.did;
  if (did === undefined) return undefined;
  if (snapshot.outcome === "taken") return { state: id.detail.why === "moved" ? "moved" : "taken", did };
  if (id.state !== "done") return undefined;
  const records = stepOf(snapshot, "records");
  const intake = stepOf(snapshot, "intake");
  const name = stepOf(snapshot, "name");
  const d = records?.detail;
  const signed = (d?.written ?? 0) + (intake?.detail.signed ?? 0);
  return {
    state: "done",
    did,
    made: id.detail.made === true,
    ...(d === undefined || d.error !== undefined || records?.state === "waiting" || records?.state === "running"
      ? {}
      : {
          carried: {
            written: d.last,
            same: Math.max(0, signed - d.last),
            waiting: d.waiting,
            ...(d.refused === undefined ? {} : { refused: d.refused }),
          },
        }),
    ...(d?.error === undefined ? {} : { carryError: d.error }),
    ...(name?.state === "waiting" && name.detail.why !== "link" && name.detail.why !== undefined ? { needsName: true } : {}),
  };
}
