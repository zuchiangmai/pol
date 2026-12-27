import type {
  CityHold,
  CitySpace,
  FileRef,
  FoldedCohorts,
  FoldedFormEntry,
  ResolvedFormDef,
  Source,
  SpaceKind,
  SpacePersonAccess,
  SpacePhoto,
  SpacePolicyBody,
  SpaceRule,
  Tile,
} from "@pol/app-kit";
import type { SpacesCommands } from "./commands.ts";

export type { CityHold, CitySpace, SpaceKind, SpacePersonAccess, SpacePhoto, SpaceRule };

export const SPACE_NAME_MAX = 80;
export const SPACE_PLACE_MAX = 120;
export const SPACE_HOURS_MAX = 60;
export const SPACE_ABOUT_MAX = 400;
export const SPACE_EXHIBITION_MAX = 160;
export const SPACE_HIGHLIGHT_MAX = 60;
export const SPACE_SCREEN_FORM_MAX = 200;
export const SPACE_CREDENTIALS_MAX = 16;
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

export interface SpacePictureInput {
  readonly bytes: Uint8Array;
  readonly type: string;
  readonly caption?: string;
}

export interface SpacePhotoDraft {
  readonly cid: string;
  readonly mime: string;
  readonly size: number;
  readonly caption?: string;
  readonly ref?: FileRef;
}

export interface SpacesBoard {
  readonly loaded: boolean;
  readonly syncing?: boolean | undefined;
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

export interface SpacesModel {
  readonly sources: {
    readonly board: Source<SpacesBoard>;
  };
  readonly commands: SpacesCommands;
  readonly tile: Source<Tile>;
}
