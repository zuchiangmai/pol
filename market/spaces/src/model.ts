import type {
  CityHold,
  CitySpace,
  CohortExpr,
  FileRef,
  FoldedCohorts,
  FoldedFormEntry,
  ResolvedFormDef,
  SimpleAccessSpec,
  Source,
  SpaceCategory,
  SpaceKind,
  SpacePersonAccess,
  SpacePhoto,
  SpacePolicyBody,
  SpaceRule,
  Tile,
} from "@pol/app-kit";
import type { ActionOutcome, ReviewHoldInput } from "@pol-market/events";

export type { CityHold, CitySpace, SpaceKind, SpacePersonAccess, SpacePhoto, SpaceRule };

export const SPACE_NAME_MAX = 80;
export const SPACE_PLACE_MAX = 120;
export const SPACE_HOURS_MAX = 60;
export const SPACE_ABOUT_MAX = 400;
export const SPACE_EXHIBITION_MAX = 160;
export const SPACE_HIGHLIGHT_MAX = 60;
export const SPACE_SCREEN_FORM_MAX = 200;
export const HOLD_TITLE_MAX = 120;
export const HOLD_NOTE_MAX = 400;
export const REVIEW_WHY_MAX = 400;
export const BADGE_TITLE_MAX = 80;
export const BADGE_ABOUT_MAX = 300;
export const BADGE_NOTE_MAX = 240;

declare module "cordis" {
  interface Context {
    "model.spaces": SpacesModel;
  }
}

interface SpacesCity {
  readonly id: string;
  readonly name: string;
}

/** Raw image bytes selected in the client before storing in `ctx.files`. */
export interface SpacePictureInput {
  readonly bytes: Uint8Array;
  readonly type: string;
  readonly caption?: string;
}

/** Editable photograph item passed to `saveSpace`. */
export interface SpacePhotoDraft {
  readonly cid: string;
  readonly mime: string;
  readonly size: number;
  readonly caption?: string;
  readonly ref: FileRef;
}

export interface SpacesBoard {
  readonly loaded: boolean;
  readonly city: SpacesCity | null;
  readonly me: string;
  readonly canManage: boolean;
  readonly canManageCity?: boolean | undefined;
  readonly now: number;
  readonly zone: number;
  readonly todayFrom: number;
  readonly todayTo: number;
  readonly spaces: readonly CitySpace[];
  readonly holds: readonly CityHold[];
  readonly accessBySpace?: ReadonlyMap<string, SpacePersonAccess> | undefined;
  readonly policies?: ReadonlyMap<string, SpacePolicyBody> | undefined;
  readonly cohorts?: FoldedCohorts | undefined;
  readonly residents?: readonly string[] | undefined;
  readonly screenDefs?: ReadonlyMap<string, ResolvedFormDef> | undefined;
  readonly screenEntries?: ReadonlyMap<string, FoldedFormEntry> | undefined;
}

interface SpaceInput {
  readonly id?: string;
  readonly name: string;
  readonly place?: string;
  readonly kind: SpaceKind;
  readonly category?: SpaceCategory;
  readonly cap?: number;
  readonly hours?: string;
  readonly rule: SpaceRule;
  readonly about?: string;
  readonly exhibition?: string;
  readonly highlights?: readonly string[];
  readonly photos?: readonly SpacePhotoDraft[];
  readonly graceMin?: number;
  readonly cooldownDays?: number;
  readonly maxHours?: number;
  readonly reviewMaxHours?: number;
  readonly access?: SimpleAccessSpec;
  readonly stewardBadge?: string;
  readonly screenForm?: string | undefined;
}

interface HoldInput {
  readonly space: string;
  readonly start: number;
  readonly end: number;
  readonly tz?: string;
  readonly title: string;
  readonly note?: string;
  readonly from?: string;
  readonly ref?: string;
  readonly answers?: Readonly<Record<string, unknown>> | undefined;
}

interface BadgeInput {
  readonly slug?: string;
  readonly title: string;
  readonly about?: string;
  readonly issuerBadge?: string;
  readonly issuer?: CohortExpr;
}

interface BadgeGrantInput {
  readonly badge: string;
  readonly subject: string;
  readonly note?: string;
  readonly expiresAt?: number;
}

export interface SpacesModel {
  readonly sources: {
    readonly board: Source<SpacesBoard>;
  };
  readonly tile: Source<Tile>;
  saveSpace(input: SpaceInput): Promise<string>;
  removeSpace(id: string): Promise<void>;
  book(input: HoldInput): Promise<string>;
  cancelHold(id: string): Promise<void>;
  /**
   * A space officer or delegated space steward approves a hold, or declines it with a reason, for the slot it holds now.
   * Refused as invalid, not_found (another city, no such hold), forbidden (not an officer/steward, a closed city) or conflict.
   */
  reviewHold(input: ReviewHoldInput): Promise<ActionOutcome>;
  uploadPhoto?(input: SpacePictureInput): Promise<SpacePhotoDraft>;
  venueQrToken?(spaceId: string): Promise<string>;
  checkInHold?(holdId: string, qrToken?: string): Promise<void>;
  saveBadge?(input: BadgeInput): Promise<string>;
  grantBadge?(input: BadgeGrantInput): Promise<void>;
  revokeBadge?(badge: string, subject: string): Promise<void>;
}
