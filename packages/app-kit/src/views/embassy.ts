// What 大使馆 hands to its view (ctx.slots.show("embassy", api)). The view
// came with pol and is V0.2's (packages/ui/src/views/embassy/): it reads a
// city in the shape V0.2's lib/polis.js folded one, so the app builds that
// shape from pol's governance chain (specs/city.md): residents, joins waiting,
// invitations, who holds which office and since when, the open proposals
// about coordinators, and the city's log. Every reader answers at once, from
// what the app has already read; `onChange` says when the answers changed.
//
// The city's name, description, logo, admission and whether it is on the
// public list are its card (pol/city), which a coordinator changes with a
// pol/card the city's host signs into it. What
// V0.2's city had and pol does not (a founder, named visas, residency
// programmes, a server of its own, a short name, allies, keys) is empty here,
// and the actions on it throw an error that names what pol lacks.

/** V0.2's "never expires": pol's invitations stay until they are used or withdrawn. */
export const FOREVER = 8.64e15;

/** One governance record as V0.2's views read a polis/* record: a join, or an admission. */
export interface EmbassyRecord {
  /** The record's CID as text. */
  readonly id: string;
  /** V0.2's name for what it is: "polis/join" or "polis/admit". */
  readonly type: string;
  /**
   * Who signed it. For an admission: the coordinator, the city's own DID
   * (the operator), or, when an invitation let the person in, the
   * invitation's `key`.
   */
  readonly by: string;
  readonly at: number;
  /** V0.2's links: [the city, the join, the person]. */
  readonly links: readonly string[];
  /** A join carries no application in pol: empty. */
  readonly body: Readonly<Record<string, unknown>>;
  /** Written on this device and not yet kept by the city's host. */
  readonly pending: boolean;
}

/** A city/invite record, in the shape V0.2's views read an invitation. */
export interface EmbassyInvite {
  /** The CID of the invitation as last signed. */
  readonly id: string;
  /** What admissions by this invitation name as their signer (V0.2: the invitation's key); here the same CID. */
  readonly key: string;
  readonly by: string;
  readonly at: number;
  /** pol's invitation admits one person (specs/city.md). */
  readonly n: 1;
  /** pol's invitations do not expire: FOREVER. */
  readonly until: number;
  /** Who it let in. */
  readonly used: readonly string[];
  /** Withdrawn by its signer (its record removed). */
  readonly revoked: boolean;
  /** The removal, when withdrawn. */
  readonly revokeRec: string;
  /** V0.2's named visa ("seat"): pol has none, always undefined. */
  readonly name?: string | undefined;
  readonly claimed?: string | undefined;
  readonly pending: boolean;
}

/** One change of an office: given (`on`) or ended, when, and who signed it. */
export interface OfficeStep {
  readonly id: string;
  readonly at: number;
  readonly by: string;
  readonly on: boolean;
}

/** An open proposal about a coordinator (rule 5), as V0.2's council reads a motion. */
export interface EmbassyMotion {
  /** The vote that opened it. */
  readonly id: string;
  readonly kind: "coord";
  readonly who: string;
  /** True to appoint, false to dismiss. */
  readonly on: boolean;
  /** Who opened it. */
  readonly by: string;
  readonly at: number;
  /** When it closes: 14 days after it opened. */
  readonly until: number;
  /** Coordinators in office when it opened. */
  readonly n: number;
  /** Votes that pass it: n / 2 + 1, rounded down. */
  readonly need: number;
  readonly votes: ReadonlySet<string>;
  /** pol's records carry no reason: empty. */
  readonly why: string;
}

/** One line of the city's log (城志), in V0.2's words: `type` names what V0.2 would have signed for it. */
export interface LogEntry {
  readonly id: string;
  readonly type: string;
  readonly at: number;
  readonly by: string;
  /** The filter it falls under: gate, invite, coord, events, look, apps, server. */
  readonly kind: string;
  readonly who?: string;
  readonly on?: boolean;
  /** A proposal still open. */
  readonly pending?: boolean;
  /** A vote that joined a proposal someone else opened. */
  readonly approve?: boolean;
  /** An admission an invitation made: "link". */
  readonly via?: string;
  /** A key that changed: its kind (deepseek, soniox). */
  readonly what?: string;
  readonly n?: number;
  /** The city put on the public list (true) or taken off it (false): V0.2's polis/open. */
  readonly open?: boolean;
  /** A change of the city's card (V0.2's polis/edit): which of its name and description it changed. */
  readonly fields?: readonly ("name" | "about")[];
  /** A review of an event (V0.2's polis/review): the event's title; empty when its record is not held. */
  readonly title?: string;
  /** A default install or a takedown (V0.2's polis/default, polis/delist): the app's title; empty when no listing here names it. */
  readonly name?: string;
}

/** A city as V0.2's embassy views read it, built from pol's chain. */
export interface EmbassyCity {
  /** The city's DID. */
  readonly id: string;
  readonly name: string;
  /** When the first governance record was signed; 0 for a city with none. */
  readonly at: number;
  /** pol has no founder: the city's operator signs as the city. Empty. */
  readonly founder: string;
  readonly founderOn: false;
  readonly about: string;
  readonly logo: string;
  readonly home: string;
  readonly slug: string;
  /** pol: on the public list, as the city's card says (zumind 0153); true unless the card says `listed: false`. */
  readonly open: boolean;
  readonly applyNote: string;
  /** pol: how joins are admitted, as the city's card says (open: at once; manual: by coordinators); empty while it says nothing. */
  readonly admit: "open" | "manual" | "";
  readonly members: ReadonlySet<string>;
  readonly coords: ReadonlySet<string>;
  readonly curators: ReadonlySet<string>;
  readonly inviters: ReadonlySet<string>;
  readonly coordLog: ReadonlyMap<string, readonly OfficeStep[]>;
  readonly curatorLog: ReadonlyMap<string, readonly OfficeStep[]>;
  readonly inviterLog: ReadonlyMap<string, readonly OfficeStep[]>;
  /** The latest join of each person who is not a resident. */
  readonly pending: readonly EmbassyRecord[];
  /** Every join on the chain. */
  readonly joins: readonly EmbassyRecord[];
  /** Every admission that took effect, oldest first. */
  readonly admits: readonly EmbassyRecord[];
  readonly invites: readonly EmbassyInvite[];
  /** Open proposals about coordinators. */
  readonly motions: readonly EmbassyMotion[];
  /** V0.2's residency programmes, curator reviews, identity changes, allies, names: pol has none. */
  readonly programs: ReadonlyMap<string, never>;
  readonly reviews: readonly never[];
  readonly rekeys: readonly never[];
  readonly rekeyed: ReadonlySet<string>;
  readonly allies: ReadonlyMap<string, never>;
  readonly names: ReadonlyMap<string, never>;
}

/** What the person may do in the city now, by the folded state. */
export interface Standing {
  readonly resident: boolean;
  readonly coordinator: boolean;
  readonly curator: boolean;
  readonly inviter: boolean;
  /** An inviter or a coordinator. */
  readonly invites: boolean;
}

/** An invitation just opened: its record and the code the person invited takes to 护照, `<CID>.<secret in hex>`. */
export interface Opened {
  readonly key: string;
  readonly code: string;
}

/** One of the city's keyed services, as the host tells a coordinator (svc-kit.ts `state`); never the key. */
export interface EmbassyKey {
  /** ok, missing, invalid (refused by the provider), empty (no balance), unknown (not tried yet), unreachable (the host could not be asked). */
  readonly state: "ok" | "missing" | "invalid" | "empty" | "unknown" | "unreachable";
  /** When the provider last said so; 0 when it has not. */
  readonly at: number;
  /** city: set by a coordinator in 大使馆; host: the host's own; empty with no key. */
  readonly from: "city" | "host" | "";
}

export interface EmbassyApi {
  /** The person on this device; empty while no identity is unlocked. */
  readonly me: string;

  // ----- reading (at once, from memory)
  /** True once the city has been read. */
  settled(): boolean;
  /** The cities the person runs: the one this page is in, when they are its coordinator, or a resident inviter. */
  mine(): readonly EmbassyCity[];
  /** The city this page is in, as read; null before the first reading or when the page is in none. */
  city(): EmbassyCity | null;
  /** Whether the person lives in a city. */
  resident(): boolean;
  standing(): Standing;
  /** The city's log, newest first. */
  log(c: EmbassyCity): readonly LogEntry[];
  /** The latest admission of `who`. */
  admitOf(c: EmbassyCity, who: string): EmbassyRecord | undefined;
  /** Says when what the readers answer changed; what it returns stops it. */
  onChange(listener: () => void): () => void;
  /** Reads again. */
  load(): void;

  // ----- invitations and admission
  /** Opens an invitation for one person: signs the hash of a fresh secret, and keeps the secret on this device to show again. */
  invite(): Promise<Opened>;
  /** The code of an invitation opened on this device; undefined when the secret is not kept here. */
  codeOf(inv: EmbassyInvite): Promise<string | undefined>;
  /** Withdraws an invitation the person signed (removes its record). */
  revoke(inv: EmbassyInvite): Promise<void>;
  /** A coordinator admits a waiting join. */
  admit(join: EmbassyRecord): Promise<void>;

  // ----- offices
  /** A coordinator appoints a resident curator or inviter, or dismisses one (rule 4). */
  appoint(who: string, kind: "curator" | "inviter", on: boolean): Promise<void>;
  /** A coordinator's vote about another person's coordinator office (rule 5): opens a proposal, or joins the open one. */
  vote(who: string, on: boolean, why?: string): Promise<void>;
  /** The person gives up an office they hold (rule 6). */
  resign(kind: "coordinator" | "curator" | "inviter"): Promise<void>;
  /** The person leaves the city; every office ends with it. */
  leave(): Promise<void>;

  // ----- what pol does not have: each throws an error naming what is missing
  /** Declines a join (V0.2's polis/decline). */
  decline(join: EmbassyRecord, why: string): Promise<never>;
  /** Issues a named visa for a person not here yet (V0.2's seat). */
  seat(name: string, until: number): Promise<never>;
  /** An invitation for several people, or one that expires (V0.2's polis/invite { n, until }). */
  inviteMany(n: number, until: number): Promise<never>;
  /** Vetoes a proposal (V0.2's founder's one vote). */
  veto(motion: EmbassyMotion, why: string): Promise<never>;
  /** Objects to a proposal, with a reason (V0.2's polis/object). */
  object(motion: EmbassyMotion, why: string): Promise<never>;
  /** Changes the city's name or description (V0.2's polis/edit): a coordinator's pol/card, which the city's host signs into its card. */
  edit(field: "name" | "about", value: string): Promise<void>;
  /** Says how joins are admitted (pol, on the city's card): "open", every join at once; "manual", coordinators admit. */
  setAdmit(mode: "open" | "manual"): Promise<void>;
  /** Changes the city's logo (V0.2's polis/logo), a data: URL; an empty `src` removes it. */
  logo(src: string): Promise<void>;
  /** Writes the note shown above the application form (V0.2's polis/apply). */
  setApplyNote(note: string): Promise<never>;
  /** Gives a resident another name in the city (V0.2's polis/name). */
  rename(who: string, name: string): Promise<never>;
  /** Moves a resident's place in the city to a new identity (V0.2's polis/rekey). */
  rekey(from: string, join: EmbassyRecord, why: string): Promise<never>;
  /**
   * Puts the city on the public list or takes it off (V0.2's polis/open): `on` is a coordinator's pol/card with
   * `listed`, which the city's host signs into its card. pol has no short names: a `slug` is refused.
   */
  setOpen(patch: { readonly on?: boolean; readonly slug?: string }): Promise<void>;
  /** Names the city's own server (V0.2's polis/home). */
  setHome(url: string): Promise<never>;
  /** Hands one of the city's API keys to the host (V0.2's polis/keys); an empty value removes it. */
  setKey(kind: string, value: string): Promise<void>;
  /** Asks the host to test one of the city's keys now. */
  probeKey(kind: string): Promise<void>;
  /**
   * The city's keyed services as the host tells a coordinator, by V0.2's key kind (deepseek: the ai service, soniox:
   * stt); a kind is left out until its state is read, and for anyone who is not a coordinator.
   */
  keys(): Readonly<Record<string, EmbassyKey>>;
  /** Makes or ends an alliance with another city (V0.2's polis/ally). */
  ally(other: string, on: boolean): Promise<never>;
  /** Founds a city (V0.2's polis/found). */
  found(name: string, about: string): Promise<never>;
  /** Writes a residency programme, new or changed (V0.2's polis/program). */
  saveProgram(id: string | null, body: Readonly<Record<string, unknown>>): Promise<never>;
  /** Takes a person into a programme, or out of it (V0.2's polis/cohort). */
  cohort(program: string, enroll: string, on: boolean, visa: boolean): Promise<never>;
}
