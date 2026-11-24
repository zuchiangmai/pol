// Shared types between `@pol-market/spaces`'s object layer (`src/`) and its
// interface plugin (`src/client/`). Neither side imports the other's runtime code.

import type { CityHold, CitySpace, Source, SpaceKind, SpaceRule, Tile } from "@pol/app-kit";

export type { CityHold, CitySpace, SpaceKind, SpaceRule };

export const SPACE_NAME_MAX = 80;
export const SPACE_PLACE_MAX = 120;
export const SPACE_HOURS_MAX = 60;
export const SPACE_ABOUT_MAX = 400;
export const HOLD_TITLE_MAX = 120;
export const REVIEW_WHY_MAX = 400;

declare module "cordis" {
  interface Context {
    /** 空间's model, provided by `ctx.views.show("spaces", model)`. */
    "model.spaces": SpacesModel;
  }
}

export interface SpacesCity {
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
}

export interface SpaceInput {
  readonly id?: string;
  readonly name: string;
  readonly place?: string;
  readonly kind: SpaceKind;
  readonly cap?: number;
  readonly hours?: string;
  readonly rule: SpaceRule;
  readonly about?: string;
}

export interface HoldInput {
  readonly space: string;
  readonly start: number;
  readonly end: number;
  readonly tz?: string;
  readonly title: string;
  readonly from?: string;
  readonly ref?: string;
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
  reviewHold(id: string, ok: boolean, why?: string): Promise<void>;
}
