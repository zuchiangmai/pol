import type { CohortExpr, FoldedBadge, FoldedCohort, FoldedCohorts, FoldedPoapOption, Model, Source } from "@pol/app-kit";

export type { CohortExpr, FoldedBadge, FoldedCohort, FoldedCohorts, FoldedPoapOption };

/** Maximum title length for a custom city badge (`id/badge.title`). */
export const ROLE_BADGE_TITLE_MAX = 80;
/** Maximum description length for a custom city badge (`id/badge.about`). */
export const ROLE_BADGE_ABOUT_MAX = 300;
/** Maximum note length when granting a badge (`id/grant.note`). */
export const ROLE_GRANT_NOTE_MAX = 240;
/** Maximum title length for a composable cohort (`id/cohort.title`). */
export const ROLE_COHORT_TITLE_MAX = 80;
/** Maximum description length for a composable cohort (`id/cohort.about`). */
export const ROLE_COHORT_ABOUT_MAX = 300;

/** The active city metadata exposed to `@pol-market/role` views. */
export interface RoleCity {
  readonly id: string;
  readonly name: string;
  readonly closed: boolean;
}

/** Reactive snapshot exposed by `RoleModel.sources.board`. */
export interface RoleBoard {
  readonly loaded: boolean;
  readonly city: RoleCity | null;
  readonly me: string;
  readonly now: number;
  readonly canManage: boolean;
  readonly canIssueAny: boolean;
  readonly residents: readonly string[];
  readonly cohorts: FoldedCohorts | null;
}

/** Payload for creating or updating a city badge definition (`id/badge`). */
export interface SaveRoleBadgeInput {
  readonly slug?: string;
  readonly title: string;
  readonly about?: string;
  readonly issuer?: CohortExpr;
}

/** Payload for granting a badge (`id/grant`) to a resident. */
export interface GrantRoleBadgeInput {
  readonly badge: string;
  readonly subject: string;
  readonly note?: string;
  readonly expiresAt?: number;
}

/** Payload for creating or updating a named composable cohort (`id/cohort`). */
export interface SaveRoleCohortInput {
  readonly slug?: string;
  readonly title: string;
  readonly about?: string;
  readonly expr: CohortExpr;
}

/** Object-layer model exposed by `@pol-market/role`. */
export interface RoleModel extends Model {
  readonly sources: {
    readonly board: Source<RoleBoard>;
  };
  saveBadge(input: SaveRoleBadgeInput): Promise<string>;
  removeBadge(slug: string): Promise<void>;
  grantBadge(input: GrantRoleBadgeInput): Promise<void>;
  revokeBadge(badge: string, subject: string): Promise<void>;
  saveCohort(input: SaveRoleCohortInput): Promise<string>;
  removeCohort(slug: string): Promise<void>;
}

/** Owner props handed by Embassy when rendering `embassy.roles`. */
export interface EmbassyRolesOwner {
  readonly sub: "roles";
}

declare module "cordis" {
  interface Context {
    "model.role": RoleModel;
  }
}

declare module "../../../packages/ui/node_modules/@deepseek-ai/dsh-client-ui-slots/lib/types/index.js" {
  interface SlotMap {
    "embassy.roles": { kind: "list"; scope: "root"; owner: EmbassyRolesOwner };
  }
}
