// What 护照 hands its view (ctx.views.show("passport", passport)). The plugin
// is packages/app-passport; the view came with pol:
// packages/ui/src/views/passport/. A booklet turned sideways, a page at a
// time: the holder, then a page for each city the person lives in, lived in,
// is invited to or has asked to join. A ribbon lies at "now": the pages
// before it are cities the person has left.

/**
 * How the person stands in a city, which is what its page is:
 * `resident` they live there; `past` they lived there and left; `held` an
 * invitation was taken and not used yet; `waiting` their join waits for a
 * coordinator; `visit` the city the page is in, which they have not joined.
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
}

export interface Holder {
  /** Undefined while no identity is unlocked on this device: the booklet is a guest's. */
  readonly did: string | undefined;
  /** The name on their card in the city the page is in; empty while they have none. */
  readonly name: string;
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
  | { readonly kind: "no"; readonly why: string };

export interface PassportApi {
  holder(): Holder;
  /**
   * The city pages in the booklet's order: the cities left first (the one
   * left longest ago first), then where the person lives (the city this page
   * of the device is in before the others, so the booklet opens at it), then
   * invitations held, joins waiting, and the city being visited.
   */
  pages(): readonly VisaPage[];
  /** How many of `pages()` are in the past: the ribbon lies before the page at this index. */
  now(): number;
  /** A city whose page the booklet should turn to (an invitation was just taken); answered once. */
  turnTo(): string | undefined;
  /** How long a code is good for before it is signed again, in milliseconds. */
  readonly redoMs: number;
  /** A code that shows who the person is, and with `city` that they show it for that city. Signed now. */
  code(city: string | undefined): Promise<string>;
  /** Uses the invitation held for a city: signs the join that carries it. */
  claim(city: string): Promise<void>;
  /** Asks to join a city; `invitation` is a link or a code, or empty. */
  ask(city: string, invitation: string): Promise<void>;
  /** Takes a scanned or pasted code: an invitation is held, a person's code is checked. */
  take(text: string): Promise<Took>;
  /** Reads the cities again: what the pages say was read a while ago. */
  reload(): Promise<void>;
  watch(changed: () => void): () => void;
}
