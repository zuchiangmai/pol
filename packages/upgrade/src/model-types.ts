import type { Found, IdentitySide, Outcome as PageOutcome } from "./continuity.ts";
import type { Line } from "./corpus.ts";
import type { Carried } from "./device.ts";
import type { OldIdentity } from "./identity.ts";
import type { OldEntry } from "./old.ts";
import type { LinkRefusal, Role } from "./records.ts";

export type LinkAnswer =
  | { readonly state: "linked"; readonly did: string; readonly key?: string }
  | { readonly state: "refused"; readonly code: LinkRefusal }
  | { readonly state: "none" };

export interface Preview {
  readonly id: string;
  readonly name?: string;
  readonly member: boolean;
  readonly roles: readonly Role[];
  readonly records: number;
  readonly waiting: number;
  readonly office: number;
  readonly handle?: { readonly name: string; readonly id: string; readonly at: number };
  readonly link: LinkAnswer;
}

export interface Standing {
  readonly loaded: boolean;
  readonly roster?: { readonly member: boolean; readonly roles: readonly Role[] };
  readonly resident: boolean;
  readonly roles: readonly Role[];
  readonly given: readonly Role[];
  readonly asked: "no" | "waiting" | "left";
}

export type OutcomeKind = "new" | "same" | "taken" | "wait";

export type StepState = "waiting" | "running" | "done" | "failed" | "offline";

export interface IdentityDetail {
  readonly did?: string;
  readonly made?: boolean;
  readonly registering?: boolean;
  readonly why?: "offline" | "unchecked" | "other-key" | "moved" | "old-key" | "error";
  readonly link?: "unsent" | "sent" | "linked" | "refused";
  readonly code?: LinkRefusal;
  readonly error?: string;
}

export interface NameDetail {
  readonly name?: string;
  readonly old?: string;
  readonly why?: "link" | "none" | "taken" | "bad";
  readonly tried?: string;
  readonly error?: string;
}

export interface StandingDetail {
  readonly member?: boolean;
  readonly expected?: readonly Role[];
  readonly resident: boolean;
  readonly roles: readonly Role[];
  readonly given: readonly Role[];
  readonly asked?: boolean;
  readonly left?: boolean;
  readonly refused?: LinkRefusal;
  readonly error?: string;
}

export interface RecordsDetail {
  readonly written: number;
  readonly total: number;
  readonly waiting: number;
  readonly last: number;
  readonly turnedDown?: number;
  readonly sending?: number;
  readonly refused?: LinkRefusal;
  readonly error?: string;
}

export interface IntakeDetail {
  readonly signed: number;
  readonly total: number;
}

interface StepOf<Id extends string, Detail> {
  readonly id: Id;
  readonly state: StepState;
  readonly detail: Detail;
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
  readonly old: { readonly id: string; readonly name?: string } | undefined;
  readonly outcome: OutcomeKind | undefined;
  readonly busy: boolean;
  readonly steps: readonly Step[];
}

export function stepOf<Id extends StepId>(snapshot: Snapshot, id: Id): Extract<Step, { readonly id: Id }> | undefined {
  return snapshot.steps.find((s): s is Extract<Step, { readonly id: Id }> => s.id === id);
}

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
  holderOf(name: string): Promise<string | undefined>;
  takeName(name: string, from?: { readonly id: string; readonly at: number }): Promise<boolean>;
  fromHost(oldId: string): Promise<Line[]>;
  carryOver(oldId: string, lines: readonly Line[], progress?: (signed: number, total: number) => void): Promise<Carried>;
  unsent?(): number;
  carryOwn?(old: OldIdentity, lines: readonly Line[]): Promise<{ readonly inner: readonly Line[] }>;
}

export interface ModelHooks {
  readonly olds?: () => Promise<readonly OldEntry[]>;
  readonly readOld?: (oldId: string) => Promise<Line[]>;
  readonly apps?: (oldId: string, lines: readonly Line[]) => void;
}

export interface ModelDeps extends IdentitySide {
  readonly city: string;
  me(): { readonly did: string; readonly pub: string } | undefined;
  readonly upgrade: UpgradeOps;
  olds(): Promise<readonly OldEntry[]>;
  readOld(oldId: string): Promise<Line[]>;
  readonly apps?: (oldId: string, lines: readonly Line[]) => void;
  readonly table: { load(): Promise<Table | undefined>; save(table: Table | undefined): Promise<void> };
  online(): boolean;
  later(fn: () => void, ms: number): () => void;
  now(): number;
  readonly recarryMs?: number;
  readonly debug?: (err: unknown) => void;
}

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

export const EMPTY: Snapshot = { old: undefined, outcome: undefined, busy: false, steps: [] };
export const ORDER = ["identity", "name", "standing", "records", "intake"] as const;
export const POLL_MS = 1000;
export const RECARRY_MS = 6 * 3_600_000;
export const POLL_MAX_MS = 30_000;
export const POLL_TIMES = 45;

export const OTHER_PERSON =
  "This device already has another identity. Sign out of it first, then upgrade with your identity from the old version.";
export const NOT_A_NAME = "2 to 32 characters: lowercase letters, numbers and hyphens";
export const NAME_TAKEN = "This handle is taken. Choose another one.";
export const NAME_UNUSABLE = "This handle can’t be used. Choose another one.";
export const NO_IDENTITY_YET = "Your new identity isn’t ready yet, so you can’t get a handle yet.";
export const NAME_HELD = "You already have a handle.";

export const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));
export const wordOf = (err: unknown): string | undefined => {
  const word = (err as { word?: unknown } | null)?.word;
  return typeof word === "string" ? word : undefined;
};
export const waits = (err: unknown): boolean => (err as { step?: unknown } | null)?.step === "wait";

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
