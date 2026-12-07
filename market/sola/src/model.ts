import type { Source } from "@pol/app-kit";
import type { SolaCommands } from "./commands.ts";
import type { Group, MemberGroup, Peeked } from "./pull.ts";

declare module "cordis" {
  interface Context {
    "model.sola": SolaModel;
  }
}

export const NOT_IN_OFFICE = "Only coordinators and curators can choose what’s posted.";

export const FROM = "Social Layer";

export const SERVICE_MISSING = "This server doesn’t have Social Layer Outbox turned on.";

export const SPACE_FIRST = "This event can’t go to Social Layer until its space booking is approved.";

export const NO_EVENT = "Can’t find this event.";

export const KINDS = [
  "talk",
  "panel",
  "workshop",
  "activity",
  "seminar",
  "conference",
  "meetup",
  "networking",
  "training",
  "exhibition",
  "other",
  "hackathon",
  "demoday",
  "social",
  "openmic",
  "wellness",
] as const;

type SolaPolicy = "auto" | "pick" | "off";

export interface SolaCity {
  readonly id: string;
  readonly name?: string;
}

export interface SolaGroupRef {
  readonly id: string;
  readonly name: string;
  readonly nickname: string;
}

export interface SolaAccount {
  readonly id: string;
  readonly name: string;
  readonly address?: string;
}

export interface SolaBind {
  readonly rec: string;
  readonly by: string;
  readonly at: number;
  readonly group: SolaGroupRef;
  readonly account: SolaAccount | null;
  readonly via: string;
}

export interface SolaRule {
  readonly rec: string;
  readonly policy: SolaPolicy;
  readonly kind: string;
  readonly venues: Readonly<Record<string, string>>;
  readonly names: Readonly<Record<string, string>>;
}

export interface SolaPicks {
  readonly host: boolean | null;
  readonly city: boolean | null;
  readonly venue: string | null;
  readonly kind: string | null;
  readonly pending: boolean;
}

export interface SolaSource {
  readonly from: string;
  readonly id: string;
  readonly url: string;
  readonly group: string;
  readonly host: string;
  readonly seen: number;
  readonly gid: string;
  readonly series: string;
  readonly venueId?: string;
}

export interface SolaHost {
  readonly id: string;
  readonly name: string;
  readonly image: string;
  readonly url: string;
  readonly own?: boolean;
}

export type SolaScope = "public" | "polis" | "link";

export interface SolaSpace {
  readonly name: string;
  readonly standing: "ok" | "wait" | "no";
  readonly why: string;
  readonly lost?: true;
}

export interface SolaEvent {
  readonly id: string;
  readonly polis: string;
  readonly host: string;
  readonly title: string;
  readonly about: string;
  readonly start: number;
  readonly end: number | null;
  readonly tz: string;
  readonly place: string;
  readonly spaceId?: string;
  readonly link?: string;
  readonly agenda?: readonly { readonly at: number; readonly title: string; readonly who: string }[];
  readonly scope: SolaScope;
  readonly review: "ok" | "" | "no";
  readonly state: "upcoming" | "cancelled";
  readonly stateFrom: string;
  readonly src: SolaSource | null;
  readonly srcHosts: readonly SolaHost[];
  readonly trash: boolean;
  readonly plan: number | null;
  readonly image: string;
  readonly pending: boolean;
  readonly space: SolaSpace | null;
}

type SolaSendState = "sent" | "queued" | "pending" | "unlisted" | "cancelled" | "failed";

export interface SolaSent {
  readonly state: SolaSendState;
  readonly url?: string;
  readonly at?: number;
  readonly why?: string;
  readonly said?: string;
  readonly due?: number;
  readonly id?: string;
}

interface SolaAutoStatus {
  readonly key: string;
  readonly at?: number;
  readonly ok?: boolean;
  readonly said?: string;
  readonly next?: number;
}

export interface SolaStatus {
  readonly on: boolean;
  readonly here: boolean;
  readonly broken: boolean;
  readonly account: SolaAccount | null;
  readonly host: string;
  readonly events: Readonly<Record<string, SolaSent>>;
  readonly auto: SolaAutoStatus | null;
}

export interface SolaFollow {
  readonly group: SolaGroupRef;
  readonly on: boolean;
  readonly tags: readonly string[];
  readonly rec: string;
  readonly at: number;
}

export interface SolaGrant {
  readonly id: string;
  readonly by: string;
  readonly at: number;
  readonly on: boolean;
  readonly auto: { readonly key: string; readonly since: string; readonly weekly: boolean } | null;
  readonly tags: readonly string[];
  readonly host: string;
  readonly group: SolaGroupRef;
}

export interface SolaAccountRow {
  readonly id: string;
  readonly name: string;
  readonly image: string;
  readonly url: string;
  readonly n: number;
  readonly who: string;
}

export interface SolaRemote {
  readonly id: string;
  readonly title: string;
  readonly about: string;
  readonly start: number;
  readonly end: number | null;
  readonly tz: string;
  readonly place: string;
  readonly venueId?: string;
  readonly url: string;
  readonly external: string;
  readonly host: string;
  readonly group: SolaGroupRef;
  readonly series: string;
  readonly cancelled: boolean;
  readonly image: string;
  readonly plan: number | null;
  readonly hosts: readonly SolaHost[];
  readonly full: boolean;
}

export interface SolaDrift {
  readonly title?: string;
  readonly start?: number;
  readonly end?: number | null;
  readonly place?: string;
  readonly tz?: string;
  readonly plan?: number | null;
  readonly image?: string;
  readonly srcHosts?: readonly SolaHost[];
  readonly cancelled?: boolean;
  readonly restore?: boolean;
}

interface SolaAutoSettings {
  readonly since: string;
  readonly tags: readonly string[];
  readonly weekly: boolean;
}

export interface SolaLayer {
  readonly city: { readonly id: string; readonly name: string } | null;
  readonly me: string;
  readonly reviewer: boolean;
  readonly coordinator: boolean;
  readonly reviewers: ReadonlySet<string>;
  readonly residents: readonly string[];
  readonly served: boolean;
  readonly events: ReadonlyMap<string, SolaEvent>;
  readonly bind: SolaBind | null;
  readonly rule: SolaRule;
  readonly picks: ReadonlyMap<string, SolaPicks>;
  readonly follows: readonly SolaFollow[];
  readonly skips: ReadonlySet<string>;
  readonly autos: ReadonlyMap<string, SolaGrant>;
  readonly accounts: readonly SolaAccountRow[];
  readonly status: SolaStatus | null;
  readonly spaces?: readonly { readonly id: string; readonly name: string }[];
}

export interface SolaBoardEvent {
  readonly id: string;
  readonly title: string;
  readonly start: number;
  readonly tz: string;
  readonly send: boolean;
}

export interface SolaBoardRead {
  readonly group: string;
  readonly on: boolean;
  readonly events: readonly SolaBoardEvent[];
}

export interface SolaBoard {
  readonly may: boolean;
  readonly served: boolean;
  readonly read: SolaBoardRead | null;
}

export interface SolaModel {
  readonly sources: {
    readonly layer: Source<SolaLayer>;
    readonly board: Source<SolaBoard>;
  };
  readonly commands: SolaCommands;

  save(group: string, on: boolean): Promise<void>;
  choose(id: string, send: boolean): Promise<void>;

  setRule(c: SolaCity, patch: Partial<Pick<SolaRule, "policy" | "kind" | "venues" | "names">>): Promise<void>;
  pick(e: SolaEvent, on: boolean, extra?: { readonly venue?: string; readonly kind?: string }): Promise<boolean>;
  bindGroup(c: SolaCity, group: SolaGroupRef, account: SolaAccount | null, via: string): Promise<void>;
  unbindGroup(c: SolaCity): Promise<void>;
  follow(c: SolaCity, group: SolaGroupRef, on: boolean): Promise<void>;
  unfollow(c: SolaCity, f: SolaFollow): Promise<void>;
  skip(c: SolaCity, ids: readonly string[]): Promise<void>;
  take(c: SolaCity, list: readonly SolaRemote[], enrich?: boolean): Promise<boolean>;
  follow2(c: SolaCity, fixes: readonly (readonly [SolaEvent, SolaDrift])[]): Promise<void>;
  autoOn(c: SolaCity, f: SolaFollow, settings: SolaAutoSettings): Promise<void>;
  autoOff(c: SolaCity, f: SolaFollow): Promise<void>;
  linkAccount(c: SolaCity, a: SolaAccountRow, who: string): Promise<void>;
  unlinkAccount(c: SolaCity, a: SolaAccountRow): Promise<void>;

  connectWallet(c: SolaCity): Promise<{ readonly account: SolaAccount | null }>;
  requestCode(c: SolaCity, email: string): Promise<void>;
  login(c: SolaCity, email: string, code: string): Promise<{ readonly account: SolaAccount | null }>;
  logout(c: SolaCity): Promise<void>;
  retry(e: SolaEvent, novenue?: boolean): Promise<void>;
  pull(
    c: SolaCity,
    group: string,
    between?: { readonly from: number; readonly to: number },
    tags?: readonly string[],
  ): Promise<readonly SolaRemote[]>;
  peek(c: SolaCity, id: string): Promise<Peeked | null>;
  group(c: SolaCity, id: string): Promise<Group | null>;
  searchGroups(c: SolaCity, query: string): Promise<readonly Group[]>;
  accountGroups(c: SolaCity, account: { readonly id?: string; readonly name?: string } | null): Promise<readonly MemberGroup[]>;
  refresh(): Promise<void>;
}
