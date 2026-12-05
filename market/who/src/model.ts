import type { Source } from "@pol/app-kit";

declare module "cordis" {
  interface Context {
    "model.who": WhoModel;
  }
}

declare module "../../../packages/ui/node_modules/@deepseek-ai/dsh-client-ui-slots/lib/types/index.js" {
  interface SlotMap {
    "who.page": { kind: "list"; scope: "root"; owner: WhoGardenOwner };
    "who.hosted": { kind: "list"; scope: "root"; owner: WhoGardenOwner };
  }
}

interface WhoGardenOwner {
  readonly did: string;
  readonly handle: string;
  readonly seat?: string;
}

/** The places who leaves in a person's detail: their personal page, and what the city hosts of it. */
export interface WhoPlaces {
  "who.page": { kind: "list"; scope: "root"; owner: WhoGardenOwner };
  "who.hosted": { kind: "list"; scope: "root"; owner: WhoGardenOwner };
}

export type WhoRole = "coordinator" | "curator" | "inviter";

/** A resident of the city. */
export interface WhoResident {
  readonly did: string;
  readonly roles: readonly WhoRole[];
  /** When the city first admitted them, as its records here say; absent when none says. */
  readonly since?: number;
  readonly handle: string;
}

/** A reserved visa: a handle and a garden kept for one person. */
export interface WhoSeat {
  /** The invitation's CID. */
  readonly cid: string;
  readonly name: string;
  /** The coordinator who issued it. */
  readonly by: string;
  readonly at: number;
  readonly until: number;
  readonly state: "open" | "claimed" | "expired";
  /** Who it went to, when, and for an assignment the coordinator who signed it. */
  readonly claim?: { readonly by: string; readonly at: number; readonly assigned?: string };
  /** Written on this device and not yet kept by the city's host. */
  readonly pending: boolean;
}

/** Someone the city keeps from V0.2 who has not taken their old identity over yet. */
export interface WhoOld {
  readonly did: string;
  readonly handle: string;
}

/** Everyone in the city, as the records here say. A part that did not change keeps its reference. */
export interface WhoBoard {
  /** False while the local projection has not completed its first fold. */
  readonly loaded: boolean;
  /** Whether the city's offices have been read once. */
  readonly cityReady: boolean;
  /** Whether the person holds the coordinator's office now. */
  readonly can: boolean;
  /** When the city was closed; 0 while it is open. */
  readonly closed: number;
  readonly me: string;
  readonly residents: readonly WhoResident[];
  readonly seats: readonly WhoSeat[];
  readonly old: readonly WhoOld[];
}

export interface WhoModel {
  readonly sources: { readonly board: Source<WhoBoard> };
  /**
   * Issues a reserved visa that keeps `name` until `until` (ms): its invitation CID and the code its link carries,
   * kept on this device.
   */
  issue(name: string, until: number): Promise<{ readonly cid: string; readonly code: string }>;
  /** The code of a reserved visa's link, when this device keeps its secret. */
  codeOf(cid: string): Promise<string | undefined>;
  /** Binds an open reserved visa to someone who already has an identity: its handle and garden become theirs. */
  assign(cid: string, did: string): Promise<void>;
  /** Withdraws an open reserved visa: its handle, its garden and its hosted page are no longer kept for anyone. */
  withdraw(cid: string): Promise<void>;
}
