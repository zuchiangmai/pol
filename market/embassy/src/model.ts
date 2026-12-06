import type { Source } from "@pol/app-kit/source";
import type { ResolvedSocialEntity, SocialEntityAccount, SocialGrantRole, SocialPlatform } from "@pol/contract/svc/social";
import type { CityRoutes, ModelTarget } from "@pol/svc-kit/catalog";
import type { EmbassyQuota, QuotaGrant, QuotaGrantIn } from "./quota.ts";

export type { SocialGrantRole, SocialPlatform };

declare module "cordis" {
  interface Context {
    "model.embassy": EmbassyModel;
  }
}

/** One governance record as the page reads it: a join waiting, or an admission. */
export interface EmbassyRecord {
  /** The record's CID as text. */
  readonly id: string;
  /** What it is, in V0.2's name: "polis/join" or "polis/admit". */
  readonly type: string;
  /**
   * Who signed it. For an admission: the coordinator, the city's own DID (the operator), or, when an invitation let
   * the person in, the invitation's `key`.
   */
  readonly by: string;
  readonly at: number;
  /** The city, the join, the person. */
  readonly links: readonly string[];
  /** Optional self-introduction carried on a join record. */
  readonly note?: string;
  /** Written on this device and not yet kept by the city's host. */
  readonly pending: boolean;
}

/** An invitation (city/invite): it admits one person and stays until it is used or withdrawn (specs/city.md). */
export interface EmbassyInvite {
  /** The CID of the invitation as last signed. */
  readonly id: string;
  /** What an admission by this invitation names as its signer: the same CID. */
  readonly key: string;
  readonly by: string;
  readonly at: number;
  /** Who it let in. */
  readonly used: readonly string[];
  /** Withdrawn by its signer (its record removed). */
  readonly revoked: boolean;
  /** For a reserved visa (a city/invite keyed `seat:<name>`): the handle it holds, until when, and whether it was claimed or ran out. */
  readonly seat?: EmbassySeat;
  /** The removal, when withdrawn. */
  readonly revokeRec: string;
  readonly pending: boolean;
}

interface EmbassySeat {
  readonly name: string;
  readonly until: number;
  readonly state: "open" | "claimed" | "expired";
  readonly claimer?: string;
}

/** One change of an office: given (`on`) or ended, when, and who signed it. */
export interface OfficeStep {
  readonly id: string;
  readonly at: number;
  readonly by: string;
  readonly on: boolean;
}

/** An open proposal about a coordinator (rule 5). */
export interface EmbassyMotion {
  /** The vote that opened it. */
  readonly id: string;
  /** "coord": about `who`'s coordinator office; "remove": that `who` leave the city (rule 7, `on` false). */
  readonly kind: "coord" | "remove";
  readonly who: string;
  /** True to appoint, false to dismiss or remove. */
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
  /** The city put on the public list (true) or taken off it (false): V0.2's polis/open. */
  readonly open?: boolean;
  /** A change of the city's card (V0.2's polis/edit): which of its name and description it changed. */
  readonly fields?: readonly ("name" | "about")[];
  /** A review of an event (V0.2's polis/review): the event's title; empty when its record is not held. */
  readonly title?: string;
  /** A default install or a takedown (V0.2's polis/default, polis/delist): the app's title; empty when no listing here names it. */
  readonly name?: string;
}

/** The city, read from its chain. */
export interface EmbassyCity {
  /** The city's DID. */
  readonly id: string;
  readonly name: string;
  /** When the first governance record was signed; 0 for a city with none. */
  readonly at: number;
  /** What follows the name on the home page's title (zumind 0180); empty for none. */
  readonly tagline: string;
  readonly about: string;
  /** A data: URL; empty for none. */
  readonly logo: string;
  /** On the public list, as the city's card says (zumind 0153); true unless the card says `listed: false`. */
  readonly open: boolean;
  /** How joins are admitted, as the city's card says (open: at once; manual: by coordinators); empty while it says nothing. */
  readonly admit: "open" | "manual" | "";
  /** When the city was closed, as its card says (zumind 0184): it can be viewed and not changed; 0 while it is open. */
  readonly closed: number;
  readonly members: ReadonlySet<string>;
  readonly coords: ReadonlySet<string>;
  readonly curators: ReadonlySet<string>;
  readonly inviters: ReadonlySet<string>;
  readonly coordLog: ReadonlyMap<string, readonly OfficeStep[]>;
  readonly curatorLog: ReadonlyMap<string, readonly OfficeStep[]>;
  readonly inviterLog: ReadonlyMap<string, readonly OfficeStep[]>;
  /** The latest join of each person who is not a resident. */
  readonly pending: readonly EmbassyRecord[];
  /** Every admission that took effect, oldest first. */
  readonly admits: readonly EmbassyRecord[];
  /** Newest first. */
  readonly invites: readonly EmbassyInvite[];
  /** Open proposals about coordinators. */
  readonly motions: readonly EmbassyMotion[];
}

/** One of the city's keyed services, as the host tells a coordinator (svc-kit.ts `state`); never the key. */
export interface EmbassyKey {
  /** ok, missing, invalid (refused by the provider), empty (no balance), unknown (not tried yet), unreachable (the host could not be asked). */
  readonly state: "ok" | "missing" | "invalid" | "empty" | "unknown" | "unreachable";
  /** When the provider last said so; 0 when it has not. */
  readonly at: number;
  /** city: set by a coordinator in 大使馆; host: the host's own; empty with no key. */
  readonly from: "city" | "host" | "";
  /** The model the host's service is configured with, when told. */
  readonly model?: string;
  /** What is left on the account as a decimal string, when the provider tells one. */
  readonly balance?: string;
  /** ISO 4217 code of the balance's currency, such as CNY or USD. */
  readonly currency?: string;
  /** The last call or probe that failed at the provider. */
  readonly failed?: { readonly word: string; readonly status: number; readonly at: number };
}

/** One of the application credentials a social platform takes (svc-social `keys`); never the value. */
export interface EmbassyAppKey {
  /** clientId and clientSecret on x, configId/appId/appSecret on ins, appId and appSecret on fb, apiKey on farcaster. */
  readonly name: string;
  readonly set: boolean;
  /** city: set by a coordinator in 大使馆; host: the host's own; empty with none. */
  readonly from: "city" | "host" | "";
}

/**
 * One of the host's rows the machine's operator hands the city to switch (zumind 0182; svc-switch `list`): its id
 * (social, ai, link, ...) and whether it is on, from the city's latest choice when one is held here.
 */
export interface EmbassySwitch {
  readonly id: string;
  readonly on: boolean;
  /** The coordinator whose choice it follows; absent while it follows the operator's default. */
  readonly by?: string;
  readonly at?: number;
}

/** One organization social account held by the city on its host. */
export interface EmbassySocialAccount {
  readonly platform: SocialPlatform;
  readonly id: string;
  readonly handle: string;
  readonly name: string;
  readonly avatar?: string;
  readonly broken: boolean;
}

/** Active permission record (`social/grant`) signed by a coordinator for a city social account. */
export interface EmbassySocialGrant {
  readonly key: string;
  readonly cid: string;
  readonly by: string;
  readonly at: number;
  readonly pending: boolean;
  readonly platform: SocialPlatform;
  readonly account: string;
  readonly handle?: string;
  readonly name?: string;
  readonly shared: boolean;
  readonly members: readonly string[];
  readonly roles: readonly SocialGrantRole[];
}

/** One of the city's posting entities (`social/entity`): a name and the city accounts it posts from. Entities are peers. */
export type EmbassySocialEntity = ResolvedSocialEntity;

interface EmbassySocialEntityIn {
  readonly key?: string;
  readonly name: string;
  readonly accounts: readonly SocialEntityAccount[];
}

/** Result of starting an OAuth or credential authorization flow for a city social account. */
export interface EmbassySocialAuthOut {
  readonly kind: string;
  readonly url?: string;
  readonly state?: string;
  readonly publicKey?: string;
}

interface EmbassySocialLoginIn {
  readonly handle?: string;
  readonly secret: string;
  readonly pds?: string;
  readonly fid?: string;
  readonly apiKey?: string;
}

interface EmbassySocialGrantIn {
  readonly platform: SocialPlatform;
  readonly account: string;
  readonly handle?: string;
  readonly name?: string;
  readonly members: readonly string[];
  readonly roles: readonly SocialGrantRole[];
}

interface EmbassyProviderField {
  readonly name: string;
  readonly label: string;
  readonly envName: string;
  readonly set: boolean;
  readonly from: "city" | "host" | "";
}

/** Unified provider entry in Embassy's categorized third-party service hub. */
export interface EmbassyProvider {
  readonly id: string;
  readonly label: string;
  readonly category: string;
  readonly summary: string;
  readonly custom: boolean;
  readonly baseUrl?: string;
  readonly status: "ok" | "missing" | "invalid" | "empty" | "unknown" | "unreachable";
  readonly from: "city" | "host" | "";
  readonly at: number;
  readonly balance?: string;
  readonly currency?: string;
  readonly fields: readonly EmbassyProviderField[];
  readonly powers: readonly string[];
}

interface EmbassyResolvedRoutes {
  readonly aiMain: readonly ModelTarget[];
  readonly aiFast: readonly ModelTarget[];
  readonly aiVision: readonly ModelTarget[];
  readonly art: readonly ModelTarget[];
  readonly stt: readonly ModelTarget[];
}

/** Full coordinator control-plane state returned by `svc.config`. */
export interface EmbassyConfigState {
  readonly providers: readonly EmbassyProvider[];
  readonly routes: CityRoutes;
  readonly resolved: EmbassyResolvedRoutes;
}

/** Partial routing update submitted by a coordinator from Embassy's Capabilities & Routing page. */
export interface EmbassyRoutesUpdate {
  readonly aiMain?: ModelTarget;
  readonly aiFallbacks?: readonly ModelTarget[];
  readonly aiFast?: ModelTarget;
  readonly clearAiFast?: boolean;
  readonly aiVision?: ModelTarget;
  readonly clearAiVision?: boolean;
  readonly art?: ModelTarget;
  readonly stt?: ModelTarget;
}

interface EmbassyCustomProviderInput {
  readonly id: string;
  readonly label: string;
  readonly baseUrl: string;
  readonly models: readonly string[];
  readonly key?: string;
}

/** 大使馆 as the app last read it from the records on this device. A part that did not change keeps its reference. */
export interface Embassy {
  /** The person on this device; empty while no identity is unlocked. */
  readonly me: string;
  /** True once the app has read the city this page is in, or found the page in none. */
  readonly settled: boolean;
  /** The city this page is in; null before the first reading or when the page is in none. */
  readonly city: EmbassyCity | null;
  /** Whether the person runs the city: its coordinator, or a resident who invites. */
  readonly runs: boolean;
  /** Whether the person lives in the city. */
  readonly resident: boolean;
  /** The city's log, newest first. */
  readonly log: readonly LogEntry[];
  /**
   * The city's keyed services as the host told this coordinator, by key kind (deepseek: ai, soniox: stt,
   * openrouter: art); a kind is left out until its state is read, and all are for anyone who is not a coordinator.
   */
  readonly keys: Readonly<Record<string, EmbassyKey>>;
  /**
   * The social platforms' application credentials as the host told this coordinator (zumind 0179), by platform (x,
   * ins, farcaster); a platform is left out until read, or when its host does not run it; empty for anyone else.
   * Optional on older bundles.
   */
  readonly apps?: Readonly<Record<string, readonly EmbassyAppKey[]>>;
  /** The city services this host offers now (ai, stt, art, link, shot, geo, sola, social); optional on older bundles. */
  readonly services?: readonly string[];
  /**
   * The rows the operator hands the city to switch, as the host told this coordinator and as the city's records here
   * say since (zumind 0182); empty when the host offers none, and for anyone who is not a coordinator.
   */
  readonly switches?: readonly EmbassySwitch[];
  /** Organization social accounts held by the city on its host, as read by a coordinator; optional on older bundles. */
  readonly socialAccounts?: readonly EmbassySocialAccount[];
  /**
   * The platforms whose city accounts the host has told this coordinator; an entity's account on any other platform is
   * not yet known, so it does not read as unbound. Optional on older bundles.
   */
  readonly socialRead?: readonly SocialPlatform[];
  /** Active organization social account grants signed by coordinators (`social/grant`); optional on older bundles. */
  readonly socialGrants?: readonly EmbassySocialGrant[];
  /** The city's posting entities, oldest first, as read by a coordinator; optional on older bundles. */
  readonly socialEntities?: readonly EmbassySocialEntity[];
  /** Unified categorized provider standings and multi-model routing state (`svc.config`); optional on older hosts. */
  readonly config?: EmbassyConfigState;
}

interface Opened {
  readonly key: string;
  readonly code: string;
}

export interface EmbassyModel {
  readonly sources: { readonly embassy: Source<Embassy>; readonly quota: Source<EmbassyQuota> };

  /** Reads every quota of the city's services and who used them, from the host's quota service; coordinators only. */
  readQuota(): Promise<void>;
  /** Reads one person's count of every quota, and their grants; takes anyone's DID. */
  readQuotaPerson(did: string): Promise<void>;
  /** Changes a quota's limits; a limit left out goes back to the server's. */
  setQuotaLimit(meter: string, perPerson?: number, perCity?: number): Promise<void>;
  /** Clears one person's count of the current period. */
  resetQuota(did: string): Promise<void>;
  /** Signs a grant of extra quota to one person until a time. */
  grantQuota(input: QuotaGrantIn): Promise<void>;
  /** Removes a grant this coordinator signed. */
  revokeQuota(grant: QuotaGrant): Promise<void>;

  /** Opens an invitation for one person: signs the hash of a fresh secret, and keeps the secret on this device to show again. */
  invite(): Promise<Opened>;
  /** The code of an invitation the person opened on this device; undefined when its secret is not kept here. */
  codeOf(inv: EmbassyInvite): Promise<string | undefined>;
  /** Withdraws an invitation the person signed (removes its record); for a reserved visa, also the garden records written for it. */
  revoke(inv: EmbassyInvite): Promise<void>;
  /** A coordinator admits a waiting join. */
  admit(join: EmbassyRecord): Promise<void>;

  /** A coordinator appoints a resident curator or inviter, or dismisses one (rule 4). */
  appoint(who: string, kind: "curator" | "inviter", on: boolean): Promise<void>;
  /** A coordinator's vote about another person's coordinator office (rule 5): opens a proposal, or joins the open one. */
  vote(who: string, on: boolean, why?: string): Promise<void>;
  /** A coordinator's vote that another resident leave the city (rule 7): opens a proposal, or joins the open one. */
  remove(who: string): Promise<void>;
  /** The person gives up an office they hold (rule 6). */
  resign(kind: "coordinator" | "curator" | "inviter"): Promise<void>;

  /** Changes the city's name or description: a coordinator's pol/card, which the city's host signs into its card. */
  edit(field: "name" | "tagline" | "about", value: string): Promise<void>;
  /** Says how joins are admitted, on the city's card: "open", every join at once; "manual", coordinators admit. */
  setAdmit(mode: "open" | "manual"): Promise<void>;
  /** Changes the city's logo, a data: URL; an empty `src` removes it. */
  logo(src: string): Promise<void>;
  /** Puts the city on the public list or takes it off, on the city's card (zumind 0153). */
  setOpen(on: boolean): Promise<void>;
  /** Closes the city (true) or opens it again (false), on the city's card (zumind 0184). */
  setClosed(on: boolean): Promise<void>;
  /** Hands one of the city's API keys to the host; an empty value removes it. */
  setKey(kind: string, value: string): Promise<void>;
  /** Asks the host to test one of the city's keys now. */
  probeKey(kind: string): Promise<void>;
  /** Hands a social platform's application credentials to the host, by name; an empty value removes that one. */
  setAppKeys(platform: string, values: Readonly<Record<string, string>>): Promise<void>;
  /** A coordinator turns one of the rows the operator offers on or off; the city signs the choice and its host follows it. */
  setService(id: string, on: boolean): Promise<void>;
  /** Reloads the city's bound organization social accounts from the host. */
  refreshSocialAccounts(): Promise<void>;
  /** Starts an OAuth sign-in flow on a platform for binding a city social account. */
  startSocialAuth(platform: SocialPlatform, returnTo: string): Promise<EmbassySocialAuthOut>;
  /** Creates a one-time handoff Connect Link URL so an external account owner can bind a city social account. */
  createSocialConnectLink(platform: SocialPlatform, origin: string): Promise<{ readonly url: string; readonly state: string }>;
  /** Binds a Bluesky or Farcaster account to the city using an app password or approved signer. */
  connectSocialAccount(platform: SocialPlatform, input: EmbassySocialLoginIn): Promise<void>;
  /** Disconnects a bound city social account on the host and revokes any active sharing grant for it. */
  disconnectSocialAccount(platform: SocialPlatform, account: string): Promise<void>;
  /** Signs or clears a `social/grant` record authorizing roles and members to post from a city social account. */
  setSocialGrant(input: EmbassySocialGrantIn): Promise<void>;
  /** A coordinator makes an entity, or renames one and changes its accounts; resolves to its key. */
  saveSocialEntity(input: EmbassySocialEntityIn): Promise<string>;
  /** A coordinator removes an entity; its accounts stay bound to the city, and who may post from them stays. */
  removeSocialEntity(key: string): Promise<void>;
  /** Sets or clears credentials for any built-in or custom third-party provider via `svc.config`. */
  setProviderCredentials?(provider: string, values: Readonly<Record<string, string>>): Promise<void>;
  /** Probes one provider's key health and balance via `svc.config`. */
  probeProvider?(provider: string): Promise<void>;
  /** Updates the city's multi-model capability routing slots and fallback chain. */
  setRoutes?(input: EmbassyRoutesUpdate): Promise<void>;
  /** Adds or updates a custom OpenAI-compatible provider endpoint and optional key. */
  saveCustomProvider?(input: EmbassyCustomProviderInput): Promise<void>;
  /** Removes a custom provider endpoint and clears its key. */
  removeCustomProvider?(id: string): Promise<void>;

  /** Declines a join, with a reason. */
  decline(join: EmbassyRecord, why: string): Promise<never>;
  /** Objects to a proposal, with a reason. */
  object(motion: EmbassyMotion, why: string): Promise<never>;
  /** Gives a resident another name in the city. */
  rename(who: string, name: string): Promise<never>;
  /** Shows the code that says a resident lives here. */
  visa(who: string): Promise<never>;
  /** Moves a resident's place in the city to the identity of a waiting join. */
  rekey(from: string, join: EmbassyRecord, why: string): Promise<never>;
}

/** What 大使馆's page gives an entry in embassy.today: the city it is the page of, by its DID. */
export interface EmbassyTodayOwner {
  readonly sub: string;
}

interface EmbassyAppsOwner {
  readonly sub: "apps";
}

interface EmbassyChannelsOwner {
  readonly sub: string;
  readonly city: string;
  readonly base: string;
}

interface EmbassyRolesOwner {
  readonly sub: "roles";
}

/**
 * The places 大使馆 leaves, as dsh's SlotMap names a slot (dsh's SlotMap can be merged into only from @pol/ui, so
 * they are named here): each a list on the root's scope, with the owner props above.
 */
export interface EmbassyPlaces {
  "embassy.today": { kind: "list"; scope: "root"; owner: EmbassyTodayOwner };
  "embassy.apps": { kind: "list"; scope: "root"; owner: EmbassyAppsOwner };
  "embassy.channels": { kind: "list"; scope: "root"; owner: EmbassyChannelsOwner };
  "embassy.roles": { kind: "list"; scope: "root"; owner: EmbassyRolesOwner };
}

declare module "../../../packages/ui/node_modules/@deepseek-ai/dsh-client-ui-slots/lib/types/index.js" {
  interface SlotMap {
    "embassy.today": { kind: "list"; scope: "root"; owner: EmbassyTodayOwner };
    "embassy.apps": { kind: "list"; scope: "root"; owner: EmbassyAppsOwner };
    "embassy.channels": { kind: "list"; scope: "root"; owner: EmbassyChannelsOwner };
    "embassy.roles": { kind: "list"; scope: "root"; owner: EmbassyRolesOwner };
  }
}
