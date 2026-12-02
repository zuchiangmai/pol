import type { CityHold, CitySpace, FoldedFormEntry, ResolvedFormDef, Source, SpaceKind, SpaceRule, Tile } from "@pol/app-kit";
import type { ActionOutcome, ReviewHoldInput } from "@pol-market/events";

export type { CityHold, CitySpace, SpaceKind, SpaceRule };

export const SPACE_NAME_MAX = 80;
export const SPACE_PLACE_MAX = 120;
export const SPACE_HOURS_MAX = 60;
export const SPACE_ABOUT_MAX = 400;
export const SPACE_SCREEN_FORM_MAX = 200;
export const HOLD_TITLE_MAX = 120;
export const REVIEW_WHY_MAX = 400;

declare module "cordis" {
  interface Context {
    "model.spaces": SpacesModel;
  }
}

interface SpacesCity {
  readonly id: string;
  readonly name: string;
}

export interface SpacesBoard {
  readonly loaded: boolean;
  readonly city: SpacesCity | null;
  readonly me: string;
  readonly canManage: boolean;
  readonly now: number;
  readonly zone: number;
  readonly todayFrom: number;
  readonly todayTo: number;
  readonly spaces: readonly CitySpace[];
  readonly holds: readonly CityHold[];
  readonly screenDefs?: ReadonlyMap<string, ResolvedFormDef> | undefined;
  readonly screenEntries?: ReadonlyMap<string, FoldedFormEntry> | undefined;
}

interface SpaceInput {
  readonly id?: string;
  readonly name: string;
  readonly place?: string;
  readonly kind: SpaceKind;
  readonly cap?: number;
  readonly hours?: string;
  readonly rule: SpaceRule;
  readonly about?: string;
  readonly screenForm?: string | undefined;
}

interface HoldInput {
  readonly space: string;
  readonly start: number;
  readonly end: number;
  readonly tz?: string;
  readonly title: string;
  readonly from?: string;
  readonly ref?: string;
  readonly answers?: Readonly<Record<string, unknown>> | undefined;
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
   * A space officer approves a hold, or declines it with a reason, for the slot it holds now: moving it asks again.
   * Refused as invalid, not_found (another city, no such hold), forbidden (not an officer, a closed city) or conflict.
   */
  reviewHold(input: ReviewHoldInput): Promise<ActionOutcome>;
}
