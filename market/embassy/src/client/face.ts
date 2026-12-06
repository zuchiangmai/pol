import { personSlug, resolvePersonSlug } from "@pol/app-kit";
import type { EntryProps, Source } from "@pol/ui";
import type {} from "@pol/ui-city";
import type { RefObject } from "react";
import type { Embassy, EmbassyCity, EmbassyModel, EmbassyPlaces, EmbassySocialAuthOut, SocialPlatform } from "../model.ts";
import type { EmbassyQuota } from "../quota.ts";
import type { Open } from "./sheets.tsx";
import type { EmbassyStoreProps } from "./store.ts";

/** One-time OAuth callback outcome parsed from the browser query string upon returning to Embassy. */
export interface EmbassySocialReturn {
  readonly connected?: SocialPlatform;
  readonly reason?: string;
  readonly platform?: SocialPlatform;
}

/** What people are called, as this device knows it now: a new snapshot when a name becomes known. */
export interface Names {
  of(did: string): string;
  /** The person's `@name` handle in this city, when they hold one (for `/@name` garden links). */
  handle?(did: string): string | undefined;
  /** Resolves a claimed `@name` handle to its holder's DID in this city when known locally. */
  didOfHandle?(handle: string): string | undefined;
}

/** Formats a resident URL segment (`@handle` when claimed, else `u-<tail>`) within `c`. */
export const personSegment = (c: EmbassyCity, names: Names, did: string, extra?: Iterable<string>): string =>
  personSlug(did, names.handle?.(did), extra ? [...c.members, ...extra] : c.members);

/** Resolves a resident URL segment (`@handle`, `u-<tail>`, or legacy `did:...`) against `candidates`. */
export const resolvePersonSegment = (param: string, candidates: Iterable<string>, names: Names): string | undefined =>
  resolvePersonSlug(param, candidates, {
    handleOf: (did) => names.handle?.(did),
    didOfHandle: (handle) => names.didOfHandle?.(handle),
  });

export interface EmbassyFace {
  readonly hooks: {
    readonly embassy: Source<Embassy>;
    readonly names: Source<Names>;
    /** The kinds of key the host is testing now. */
    readonly probing: Source<ReadonlySet<string>>;
    /** The host rows being switched now (zumind 0182). */
    readonly switching: Source<ReadonlySet<string>>;
    /** One-time social OAuth callback state read from the URL query string. */
    readonly socialReturn: Source<EmbassySocialReturn | null>;
    /** What the host said last about the city's quotas. */
    readonly quota: Source<EmbassyQuota>;
  };

  readonly invite: EmbassyModel["invite"];
  readonly codeOf: EmbassyModel["codeOf"];
  readonly revoke: EmbassyModel["revoke"];
  readonly admit: EmbassyModel["admit"];
  readonly appoint: EmbassyModel["appoint"];
  readonly vote: EmbassyModel["vote"];
  readonly remove: EmbassyModel["remove"];
  readonly resign: EmbassyModel["resign"];
  readonly edit: EmbassyModel["edit"];
  readonly setAdmit: EmbassyModel["setAdmit"];
  readonly logo: EmbassyModel["logo"];
  readonly setOpen: EmbassyModel["setOpen"];
  readonly setClosed: EmbassyModel["setClosed"];
  readonly setKey: EmbassyModel["setKey"];
  readonly setAppKeys: EmbassyModel["setAppKeys"];
  readonly setProviderCredentials?: NonNullable<EmbassyModel["setProviderCredentials"]>;
  readonly probeProvider?: NonNullable<EmbassyModel["probeProvider"]>;
  readonly setRoutes?: NonNullable<EmbassyModel["setRoutes"]>;
  readonly saveCustomProvider?: NonNullable<EmbassyModel["saveCustomProvider"]>;
  readonly removeCustomProvider?: NonNullable<EmbassyModel["removeCustomProvider"]>;
  readonly refreshSocialAccounts: EmbassyModel["refreshSocialAccounts"];
  readonly startSocialAuth: (platform: SocialPlatform) => Promise<EmbassySocialAuthOut>;
  readonly createSocialConnectLink: (platform: SocialPlatform) => Promise<{ readonly url: string; readonly state: string }>;
  readonly connectSocialAccount: EmbassyModel["connectSocialAccount"];
  readonly disconnectSocialAccount: EmbassyModel["disconnectSocialAccount"];
  readonly setSocialGrant: EmbassyModel["setSocialGrant"];
  readonly saveSocialEntity: EmbassyModel["saveSocialEntity"];
  readonly removeSocialEntity: EmbassyModel["removeSocialEntity"];
  readonly clearSocialReturn: () => void;
  readonly openExternal: (url: string) => void;
  readonly decline: EmbassyModel["decline"];
  readonly object: EmbassyModel["object"];
  readonly rename: EmbassyModel["rename"];
  readonly rekey: EmbassyModel["rekey"];
  readonly visa: EmbassyModel["visa"];
  readonly readQuota: EmbassyModel["readQuota"];
  readonly readQuotaPerson: EmbassyModel["readQuotaPerson"];
  readonly setQuotaLimit: EmbassyModel["setQuotaLimit"];
  readonly resetQuota: EmbassyModel["resetQuota"];
  readonly grantQuota: EmbassyModel["grantQuota"];
  readonly revokeQuota: EmbassyModel["revokeQuota"];
  /** Asks the host to test one of the city's keys now; `probing` holds its kind meanwhile. */
  probeKey(kind: string): Promise<void>;
  /** Turns one of the rows the operator offers on or off; `switching` holds its id meanwhile. */
  setService(id: string, on: boolean): Promise<void>;

  /** Where links to this city are written to: the city's public address. */
  origin(): string;
  /** The host a key is handed to, as the page names it. */
  host(): string;
  /** Whether the browser can hand a link to another app. */
  readonly canShare: boolean;
  /** Hands a link to another app; a cancelled share is no error. */
  share(title: string, url: string): Promise<void>;
  /** Copies `text`; false when the browser would not. */
  copy(text: string): Promise<boolean>;
  /** Saves `text` as a file named `name`. */
  download(name: string, text: string, type: string): void;
  /** A picture chosen on this device made the city's logo for its card: a square PNG, as a data: URL (lib/image.ts). */
  shrink(file: File): Promise<string>;
  /** Draws the camera into `box` and reads the codes it sees (V0.2's lens); what it returns closes it. */
  lens(box: HTMLElement, onHit: (code: string) => void): () => void;
  /** A scanned link of pol: the address to go to here, true when it was opened elsewhere, false when it is not pol's. */
  openLink(code: string): string | boolean;
  /** Hears the page's keys until what it returns is called. */
  keys(heard: (e: KeyboardEvent) => void): () => void;
}

/** What 大使馆's page is given: the standard kit, its face, its words, and the way to draw the places it leaves. */
export type EmbassyProps = EntryProps<"main", EmbassyFace, keyof EmbassyPlaces, "embassy"> & EmbassyStoreProps;
export type T = EmbassyProps["t"];

/** What each section of the workbench is handed by the page: its props, the city, who is here, and the page's two ways to act. */
export interface Desk {
  readonly props: EmbassyProps;
  readonly c: EmbassyCity;
  readonly me: string;
  /** The address of this city's workbench: /embassy. */
  readonly base: string;
  readonly cityHandle?: string;
  readonly names: Names;
  readonly t: T;
  /** Whether the person is a coordinator of the city. */
  readonly steward: boolean;
  /**
   * The city has closed (zumind 0184): it is only viewed. Nothing that writes to it is shown, but the row on 城的资料
   * that opens it again.
   */
  readonly closed: boolean;
  /** A step to take on a press; what it throws is said at the foot of the page. */
  readonly run: (fn: () => unknown) => () => Promise<void>;
  /** Opens a sheet over the page. */
  readonly open: (sheet: Open) => void;
  /** Whether a sheet is open over the page. */
  readonly sheet: boolean;
  /** The part of the page that scrolls: the node, and word when it scrolled (what `onScroll` returns stops it). */
  readonly scroller: { readonly ref: RefObject<HTMLElement | null>; onScroll(listener: () => void): () => void };
}
