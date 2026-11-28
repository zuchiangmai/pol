// What Social Layer's interface plugin hands each of its registrations
// (index.ts), and so what its components are given besides the standard kit:
// the model's two sources and the clock and names as hooks, the model's
// actions said in the person's words, what Social Layer's public interface
// answers, and where this page is.

import type { MainProps, Source } from "@pol/ui";
import type {} from "@pol/ui-city";
import type { SolaAccount, SolaBoard, SolaCity, SolaLayer, SolaModel, SolaRemote } from "../model.ts";
import type { Group, MemberGroup, Peeked } from "./lib/sola.ts";
import type { SolaStoreProps } from "./store.ts";

/** What people are called: `of(did)` is their name, or the end of their DID while none is known. */
export interface Names {
  of(did: string): string;
}

/** The model's actions the parts take. */
type Acts = Pick<
  SolaModel,
  | "save"
  | "choose"
  | "setRule"
  | "pick"
  | "bindGroup"
  | "unbindGroup"
  | "follow"
  | "unfollow"
  | "skip"
  | "follow2"
  | "autoOn"
  | "autoOff"
  | "linkAccount"
  | "unlinkAccount"
  | "requestCode"
  | "login"
  | "logout"
  | "retry"
>;

export interface SolaFace extends Acts {
  readonly hooks: {
    readonly layer: Source<SolaLayer>;
    readonly board: Source<SolaBoard>;
    /** The time, told again every half minute: what was over, today's day. */
    readonly now: Source<number>;
    readonly names: Source<Names>;
  };
  /** Takes these events into the city's calendar, each read whole from Social Layer first (a list does not carry its about). */
  take(c: SolaCity, list: readonly SolaRemote[]): Promise<boolean>;

  // Social Layer's public interface: reject when it cannot be reached.
  /** A group, by its id: its names, picture and venues. Kept while the plugin is up; one that could not be read is asked again. */
  group(id: string): Promise<Group | null>;
  searchGroups(q: string): Promise<readonly Group[]>;
  /** The groups an account is in, owners' and managers' first. */
  accountGroups(account: SolaAccount | null): Promise<readonly MemberGroup[]>;
  /** A group's coming events, with these tags only when there are any. */
  upcoming(gid: string, tags: readonly string[]): Promise<readonly SolaRemote[]>;
  /** A group's events between two days (YYYY-MM-DD). */
  between(gid: string, from: string, to: string, tags: readonly string[]): Promise<readonly SolaRemote[]>;
  /** The same, kept five minutes: the calendar is turned back to a month without asking again. */
  month(gid: string, from: string, to: string, tags: readonly string[]): Promise<readonly SolaRemote[]>;
  /** One event read whole, kept five minutes (one that could not be read too). */
  peek(id: string): Promise<Peeked | null>;
  /** The tags a group's events carry; none where they cannot be read. */
  tagsOf(gid: string): Promise<readonly string[]>;

  /** This page's origin (https://…), and its host as the page shows it. */
  readonly origin: string;
  readonly host: string;
  /** Whether an address is one of this page's. */
  ours(url: string): boolean;
}

/** What a registration of Social Layer's is given: the standard kit, the owner's `sub`, the face and `t`. */
export type SolaProps = MainProps<SolaFace, "sola">;
/** Props passed to SolaPage and Section, including their per-registration UI store. */
export type SolaPageProps = SolaProps & SolaStoreProps;
export type T = SolaProps["t"];
