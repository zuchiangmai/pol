// What 护照's two sides share (packages/ui/README.md): the object layer
// (index.ts) reads the cities from the records on this device and provides
// this model as the service `model.passport`; the interface plugin (client/)
// draws it as the booklet turned sideways, a page at a time: the holder, then
// a page for each city the person lives in, lived in, is invited to or has
// asked to join. A ribbon lies at "now": the pages before it are cities the
// person has left. Types only, and the one constant both sides keep to;
// neither side imports the other's code.

import type { Source } from "@pol/app-kit";

declare module "cordis" {
  interface Context {
    /** 护照's model, provided by the plugin itself (it is a row of pol's own tree, with its real ctx). */
    "model.passport": PassportModel;
  }
}

/** While it is shown, a code is signed again this often (V0.2's REDO); the line under it runs out in this time. */
export const REDO_MS = 30_000;

/**
 * How the person stands in a city, which is what its page is:
 * `resident` they live there; `past` they lived there and left, or it closed
 * while they did; `held` an invitation was taken and not used yet; `waiting`
 * their join waits for a coordinator; `visit` the city the page is in, which
 * they have not joined.
 */
export type VisaKind = "resident" | "past" | "held" | "waiting" | "visit";

export interface VisaPage {
  /** The city's DID. */
  readonly city: string;
  readonly name: string;
  /** What the city says it is; empty when it says nothing. */
  readonly about: string;
  /** The colour of the city's paper, 0 to 359. */
  readonly hue: number;
  readonly kind: VisaKind;
  readonly coordinator: boolean;
  /** The city this page of the device is in. */
  readonly here: boolean;
  /** The name the person took in this city (garden/name); empty when they took none. */
  readonly handle: string;
  /** When they became a resident, in milliseconds; undefined when they never were, or it cannot be told. */
  readonly from: number | undefined;
  /** When they left; undefined while they live there. */
  readonly until: number | undefined;
  /** Who opened the invitation held for this city, by the name on their card; empty when unknown. */
  readonly inviter: string;
  /** A join is being signed and sent for this city now. */
  readonly busy: boolean;
  /** What went wrong the last time something was tried on this page; empty when nothing did. */
  readonly error: string;
  /** How the city admits joins on its card, when known. */
  readonly admit?: "open" | "manual";
  /**
   * When the city was closed, as its card on this device says (zumind 0184): the page is in the past, ending at the
   * day they left or the day it closed, whichever came first. Absent while the city is open.
   */
  readonly closed?: number;
  /** The city cannot be reached now (its link is down): what needs its host, such as 申请加入, is not pressed. */
  readonly offline: boolean;
}

export interface Holder {
  /** Undefined while no identity is unlocked on this device: the booklet is a guest's. */
  readonly did: string | undefined;
  /** The name on their card in the city the page is in; empty while they have none. */
  readonly name: string;
}

/** The booklet as the plugin last read it from the records on this device. A part that did not change keeps its reference. */
export interface Booklet {
  readonly holder: Holder;
  /**
   * The city pages in the booklet's order: the cities left, or closed while
   * the person lived there, first (the one left longest ago first), then where the person lives (the city this page
   * of the device is in before the others, so the booklet opens at it), then
   * invitations held, joins waiting, and the city being visited.
   */
  readonly pages: readonly VisaPage[];
  /** How many of `pages` are in the past: the ribbon lies before the page at this index. */
  readonly now: number;
}

/** A city whose page the booklet is asked to turn to: an invitation for it was just taken. `n` grows with each ask. */
export interface Wanted {
  readonly city: string;
  readonly n: number;
}

/** A person whose code was just checked. */
export interface Met {
  readonly who: string;
  /** The name on their card in the city their code shows; empty when unknown. */
  readonly name: string;
  /** When their code was signed, in milliseconds. */
  readonly at: number;
  /** The city their code shows; empty when it shows none. */
  readonly city: string;
  readonly cityName: string;
  /** How they stand there, as far as this device can tell; empty with no city. */
  readonly standing: "resident" | "coordinator" | "not" | "unknown" | "";
}

/** What a scanned or pasted code turned out to be. */
export type Took =
  /** An invitation, now held on that city's page (or the person lives there already). */
  | { readonly kind: "city"; readonly city: string }
  | { readonly kind: "met"; readonly met: Met }
  | { readonly kind: "login"; readonly code: string }
  | { readonly kind: "no"; readonly why: string };

export interface PassportModel {
  readonly sources: {
    readonly booklet: Source<Booklet>;
    /** The page the booklet is asked to turn to; null when nothing asks. */
    readonly wanted: Source<Wanted | null>;
  };
  /** A code that shows who the person is, and with `city` that they show it for that city. Signed now. */
  code(city: string | undefined): Promise<string>;
  /** Uses the invitation held for a city: signs the join that carries it. What goes wrong is said on the city's page. */
  claim(city: string): Promise<void>;
  /** Asks to join a city; `invitation` is a link or a code, or empty; `note` is an optional self-introduction. */
  ask(city: string, invitation: string, note?: string): Promise<void>;
  /** Takes a scanned or pasted code: an invitation is held on its city's page, a person's code is checked. */
  take(text: string): Promise<Took>;
  /** The booklet turned to the page `wanted` asked for (its `n`): it is asked no more. */
  turned(n: number): Promise<void>;
}
