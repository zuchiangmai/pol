// Shared types and limits between `@pol-market/zutalk`'s compartment object
// layer (`src/`) and its page interface plugin (`src/client/`). Neither side
// imports runtime code from the other.

import type { Source } from "@pol/app-kit";

declare module "cordis" {
  interface Context {
    /** ZuTalk's model, provided by the app's door (`ctx.views.show("zutalk", ...)`). */
    "model.zutalk": ZutalkModel;
  }
}

/** Minimum single grant: $1.00 (100 cents). */
export const MIN_GRANT_CENTS = 100;
/** Maximum single grant: $1,000.00 (100,000 cents). */
export const MAX_GRANT_CENTS = 100_000;
/** Minimum validity window in days. */
export const MIN_GRANT_DAYS = 1;
/** Maximum validity window in days. */
export const MAX_GRANT_DAYS = 365;
/** Live caption cost in cents per hour (`50 u$/s * 3600 s = 180,000 u$ = 18 cents`). */
export const LIVE_CENTS_PER_HOUR = 18;
/** Latest macOS universal release page for ZuTalk. */
export const ZUTALK_RELEASE_URL = "https://github.com/zuchiangmai/ZuTalk/releases/latest";

export interface ZutalkCity {
  readonly id: string;
  readonly name: string;
}

export interface ZutalkGrant {
  readonly id: string;
  readonly by: string;
  readonly to: string;
  readonly at: number;
  readonly cents: number;
  readonly until: number;
  /** True while `until` is still ahead of the viewer's clock. */
  readonly active: boolean;
  /** True while this device holds the record and the city's host has not kept it yet. */
  readonly pending: boolean;
  /** True when the signed-in coordinator authored this grant and can remove its path. */
  readonly mineToRevoke: boolean;
}

export interface ZutalkMine {
  /** Sum of active `cents` granted to `me` (note: actual usage is drawn on `zutalk-server`). */
  readonly cents: number;
  /** Number of active grant records for `me`. */
  readonly count: number;
  /** Latest expiry timestamp among active grants for `me`, or 0 when none. */
  readonly until: number;
}

export interface ZutalkDesk {
  /** False while the local projection has not completed its first fold. */
  readonly loaded?: boolean;
  /** The city on this device; null until read. */
  readonly city: ZutalkCity | null;
  /** Signed-in DID on this device, or empty string for a visitor. */
  readonly me: string;
  /** Whether the viewer currently holds the coordinator office in this city. */
  readonly can: boolean;
  /** Sorted resident DIDs of the city, for selecting a recipient. */
  readonly residents: readonly string[];
  /** Sum of active `cents` across all coordinator grants in this city. */
  readonly activeCents: number;
  /** Count of distinct recipients holding at least one active grant. */
  readonly activeRecipients: number;
  /** Summary of active grants addressed to `me`. */
  readonly mine: ZutalkMine;
  /** All grants signed by current coordinators, newest first. */
  readonly grants: readonly ZutalkGrant[];
}

export interface ZutalkModel {
  readonly sources: { readonly desk: Source<ZutalkDesk> };
  /** Signs a `talk/grant` record to the city for `to` worth `cents` valid for `days` days. */
  grant(to: string, cents: number, days: number): Promise<boolean>;
  /** Removes a grant authored by the signed-in coordinator under `id`. */
  revoke(id: string): Promise<boolean>;
}
