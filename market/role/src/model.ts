import type { CohortExpr, FoldedCohorts, Model, Source } from "@pol/app-kit";
import type { RoleCommands } from "./commands.ts";

export const ROLE_BADGE_TITLE_MAX = 80;
export const ROLE_BADGE_ABOUT_MAX = 300;
export const ROLE_GRANT_NOTE_MAX = 240;
export const ROLE_COHORT_TITLE_MAX = 80;
export const ROLE_COHORT_ABOUT_MAX = 300;

interface RoleCity {
  readonly id: string;
  readonly name: string;
  readonly closed: boolean;
}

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

export interface SaveRoleBadgeInput {
  readonly slug?: string;
  readonly title: string;
  readonly about?: string;
  readonly issuer?: CohortExpr;
}

export interface GrantRoleBadgeInput {
  readonly badge: string;
  readonly subject: string;
  readonly note?: string;
  readonly expiresAt?: number;
}

export interface SaveRoleCohortInput {
  readonly slug?: string;
  readonly title: string;
  readonly about?: string;
  readonly expr: CohortExpr;
}

export interface RoleModel extends Model {
  readonly sources: {
    readonly board: Source<RoleBoard>;
  };
  readonly commands: RoleCommands;
  saveBadge(input: SaveRoleBadgeInput): Promise<string>;
  removeBadge(slug: string): Promise<void>;
  grantBadge(input: GrantRoleBadgeInput): Promise<void>;
  revokeBadge(badge: string, subject: string): Promise<void>;
  saveCohort(input: SaveRoleCohortInput): Promise<string>;
  removeCohort(slug: string): Promise<void>;
}

interface EmbassyRolesOwner {
  readonly sub: "roles";
}

declare module "cordis" {
  interface Context {
    "model.role": RoleModel;
  }
}

declare module "@deepseek-ai/dsh-client-ui-slots" {
  interface SlotMap {
    "embassy.roles": { kind: "list"; scope: "root"; owner: EmbassyRolesOwner };
  }
}
