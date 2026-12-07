import {
  type ActionErrorCode,
  type ActionOutcome,
  actionErrorOf,
  type CohortExpr,
  CohortExprSchema,
  defineCommands,
  evalPersonCohort,
  type FoldedBadge,
  type FoldedCohort,
  resolvePersonSlug,
  s,
} from "@pol/app-kit";
import {
  type GrantRoleBadgeInput,
  ROLE_BADGE_ABOUT_MAX,
  ROLE_BADGE_TITLE_MAX,
  ROLE_COHORT_ABOUT_MAX,
  ROLE_COHORT_TITLE_MAX,
  ROLE_GRANT_NOTE_MAX,
  type RoleBoard,
  type SaveRoleBadgeInput,
  type SaveRoleCohortInput,
} from "./model.ts";

export interface RoleBadgeHolderItem {
  readonly subject: string;
  readonly by: string;
  readonly at: number;
  readonly note: string;
  readonly expiresAt?: number;
  readonly pending: boolean;
}

export interface RoleBadgeItem {
  readonly slug: string;
  readonly title: string;
  readonly about: string;
  readonly issuer: CohortExpr;
  readonly by: string;
  readonly at: number;
  readonly pending: boolean;
  readonly holders: readonly RoleBadgeHolderItem[];
}

export interface RoleCohortItem {
  readonly slug: string;
  readonly title: string;
  readonly about: string;
  readonly expr: CohortExpr;
  readonly by: string;
  readonly at: number;
  readonly pending: boolean;
  readonly matched: readonly string[];
  readonly matchedCount: number;
}

export interface RoleListOutput {
  readonly city?: {
    readonly id: string;
    readonly name: string;
    readonly closed: boolean;
  };
  readonly me: string;
  readonly canManage: boolean;
  readonly canIssueAny: boolean;
  readonly badges: readonly RoleBadgeItem[];
  readonly cohorts: readonly RoleCohortItem[];
}

export interface RoleCheckOutput {
  readonly target: string;
  readonly person: string;
  readonly matched: boolean;
}

export interface SaveBadgeOutput {
  readonly slug: string;
  readonly title: string;
}

export interface RemoveBadgeOutput {
  readonly removed: boolean;
  readonly slug: string;
}

export interface GrantBadgeOutput {
  readonly granted: boolean;
  readonly badge: string;
  readonly subject: string;
}

export interface RevokeBadgeOutput {
  readonly revoked: boolean;
  readonly badge: string;
  readonly subject: string;
}

export interface SaveCohortOutput {
  readonly slug: string;
  readonly title: string;
}

export interface RemoveCohortOutput {
  readonly removed: boolean;
  readonly slug: string;
}

export interface RoleCommandOps {
  readBoard(): Promise<RoleBoard>;
  saveBadge(input: SaveRoleBadgeInput): Promise<string>;
  removeBadge(slug: string): Promise<void>;
  grantBadge(input: GrantRoleBadgeInput): Promise<void>;
  revokeBadge(badge: string, subject: string): Promise<void>;
  saveCohort(input: SaveRoleCohortInput): Promise<string>;
  removeCohort(slug: string): Promise<void>;
}

const holderSchema = s.object({
  subject: s.string(),
  by: s.string(),
  at: s.int(),
  note: s.string(),
  expiresAt: s.optional(s.int()),
  pending: s.boolean(),
});

const badgeSchema = s.object({
  slug: s.string(),
  title: s.string(),
  about: s.string(),
  issuer: CohortExprSchema,
  by: s.string(),
  at: s.int(),
  pending: s.boolean(),
  holders: s.array(holderSchema),
});

const cohortSchema = s.object({
  slug: s.string(),
  title: s.string(),
  about: s.string(),
  expr: CohortExprSchema,
  by: s.string(),
  at: s.int(),
  pending: s.boolean(),
  matched: s.array(s.string()),
  matchedCount: s.int(),
});

const citySchema = s.object({
  id: s.string(),
  name: s.string(),
  closed: s.boolean(),
});

interface RoleCommandArgs {
  readonly list: {
    readonly kind?: "all" | "badges" | "cohorts";
  };
  readonly check: {
    readonly target: string;
    readonly person?: string;
  };
  readonly saveBadge: {
    readonly slug?: string;
    readonly title: string;
    readonly about?: string;
    readonly issuer?: CohortExpr;
  };
  readonly removeBadge: {
    readonly slug: string;
  };
  readonly grantBadge: {
    readonly badge: string;
    readonly subject: string;
    readonly note?: string;
    readonly expiresAt?: number;
  };
  readonly revokeBadge: {
    readonly badge: string;
    readonly subject: string;
  };
  readonly saveCohort: {
    readonly slug?: string;
    readonly title: string;
    readonly about?: string;
    readonly expr: CohortExpr;
  };
  readonly removeCohort: {
    readonly slug: string;
  };
}

interface RoleCommandRet {
  readonly list: RoleListOutput;
  readonly check: RoleCheckOutput;
  readonly saveBadge: SaveBadgeOutput;
  readonly removeBadge: RemoveBadgeOutput;
  readonly grantBadge: GrantBadgeOutput;
  readonly revokeBadge: RevokeBadgeOutput;
  readonly saveCohort: SaveCohortOutput;
  readonly removeCohort: RemoveCohortOutput;
}

function serializeBadge(badge: FoldedBadge): RoleBadgeItem {
  return {
    slug: badge.slug,
    title: badge.title,
    about: badge.about,
    issuer: badge.issuer,
    by: badge.by,
    at: badge.at,
    pending: badge.pending,
    holders: badge.holders.map((h) => ({
      subject: h.subject,
      by: h.by,
      at: h.at,
      note: h.note,
      ...(h.expiresAt === undefined ? {} : { expiresAt: h.expiresAt }),
      pending: h.pending,
    })),
  };
}

function serializeCohort(cohort: FoldedCohort, board: RoleBoard): RoleCohortItem {
  const matched = board.cohorts
    ? board.residents.filter((did) => evalPersonCohort(cohort.expr, board.cohorts as NonNullable<RoleBoard["cohorts"]>, did))
    : [];
  return {
    slug: cohort.slug,
    title: cohort.title,
    about: cohort.about,
    expr: cohort.expr,
    by: cohort.by,
    at: cohort.at,
    pending: cohort.pending,
    matched,
    matchedCount: matched.length,
  };
}

function resolveSubject(raw: string, residents: readonly string[]): string {
  const trimmed = raw.trim();
  if (trimmed === "") return "";
  return resolvePersonSlug(trimmed, residents) ?? trimmed;
}

function errorCodeOfMessage(msg: string): ActionErrorCode | undefined {
  if (msg.includes("Only city coordinators") || msg.includes("don’t have permission") || msg.includes("closed")) return "forbidden";
  if (msg.includes("not found") || msg.includes("Not currently in a city")) return "not_found";
  if (msg.includes("Please enter") || msg.includes("Please select")) return "invalid";
  return undefined;
}

function fail(
  err: unknown,
  nextStep: string,
  overrides?: { readonly code?: ActionErrorCode; readonly field?: string },
): ActionOutcome<never> {
  const base = actionErrorOf(err);
  const inferred = overrides?.code ?? errorCodeOfMessage(base.messageKey);
  return {
    ok: false,
    error: {
      ...base,
      ...(inferred !== undefined ? { code: inferred } : {}),
      ...(overrides?.field !== undefined ? { field: overrides.field } : {}),
      nextStep: base.nextStep ?? nextStep,
    },
  };
}

export function roleCommands(ops: RoleCommandOps) {
  return defineCommands<RoleCommandArgs, RoleCommandRet>({
    list: {
      doc: "List city badge definitions, badge holders, and reusable cohorts.",
      effect: "read",
      args: s.object({
        kind: s.optional(s.doc(s.oneOf("all", "badges", "cohorts"), "Filter output to badges, cohorts, or all")),
      }),
      ret: s.object({
        city: s.optional(citySchema),
        me: s.string(),
        canManage: s.boolean(),
        canIssueAny: s.boolean(),
        badges: s.array(badgeSchema),
        cohorts: s.array(cohortSchema),
      }),
      async run(args): Promise<ActionOutcome<RoleListOutput>> {
        try {
          const board = await ops.readBoard();
          const kind = args.kind ?? "all";
          const badges = kind === "all" || kind === "badges" ? (board.cohorts?.badges ?? []).map(serializeBadge) : [];
          const cohorts =
            kind === "all" || kind === "cohorts" ? (board.cohorts?.cohortList ?? []).map((c) => serializeCohort(c, board)) : [];
          return {
            ok: true,
            data: {
              ...(board.city ? { city: board.city } : {}),
              me: board.me,
              canManage: board.canManage,
              canIssueAny: board.canIssueAny,
              badges,
              cohorts,
            },
          };
        } catch (err) {
          return fail(err, "Check local device storage and retry role.list.");
        }
      },
    },
    check: {
      doc: "Evaluate whether a person matches a named cohort or holds a badge.",
      effect: "read",
      args: s.object({
        target: s.doc(s.text(80), "Cohort slug, badge slug, or prefixed cohort:<slug> / badge:<slug>"),
        person: s.optional(s.doc(s.text(256), "Person DID or u-code (defaults to current signed-in user)")),
      }),
      ret: s.object({
        target: s.string(),
        person: s.string(),
        matched: s.boolean(),
      }),
      errs: {
        not_found: "No matching cohort or badge was found.",
        forbidden: "Sign in first or pass --person <did>.",
      },
      async run({ target, person }): Promise<ActionOutcome<RoleCheckOutput>> {
        try {
          const board = await ops.readBoard();
          const did = person !== undefined && person.trim() !== "" ? resolveSubject(person, board.residents) : board.me;
          if (did === "") {
            return {
              ok: false,
              error: {
                code: "forbidden",
                field: "person",
                retryable: false,
                messageKey: "Sign in first.",
                nextStep: "Sign in on this device or pass --person <did>.",
              },
            };
          }
          const cohorts = board.cohorts;
          if (!cohorts) {
            return {
              ok: false,
              error: {
                code: "not_found",
                retryable: false,
                messageKey: "Not currently in a city.",
                nextStep: "Select an active city and retry role.check.",
              },
            };
          }
          const raw = target.trim();
          let expr: CohortExpr | undefined;
          if (raw.startsWith("badge:")) {
            const slug = raw.slice(6);
            if (cohorts.badges.some((b) => b.slug === slug)) expr = { op: "atom", id: `badge:${slug}` };
          } else if (raw.startsWith("cohort:")) {
            const slug = raw.slice(7);
            if (cohorts.cohorts.has(slug)) expr = { op: "ref", cohort: slug };
          } else if (cohorts.cohorts.has(raw)) {
            expr = { op: "ref", cohort: raw };
          } else if (cohorts.badges.some((b) => b.slug === raw)) {
            expr = { op: "atom", id: `badge:${raw}` };
          }
          if (!expr) {
            return {
              ok: false,
              error: {
                code: "not_found",
                field: "target",
                retryable: false,
                messageKey: "Badge or cohort not found.",
                nextStep: "Run role.list to inspect available badge and cohort slugs.",
              },
            };
          }
          return {
            ok: true,
            data: {
              target: raw,
              person: did,
              matched: evalPersonCohort(expr, cohorts, did),
            },
          };
        } catch (err) {
          return fail(err, "Run role.list to inspect available slugs and retry role.check.");
        }
      },
    },
    saveBadge: {
      doc: "Create or update a badge definition (coordinators and curators only).",
      effect: "write",
      args: s.object({
        slug: s.optional(s.doc(s.text(64), "Optional badge slug (derived from title if omitted)")),
        title: s.doc(s.text(ROLE_BADGE_TITLE_MAX), "Badge title"),
        about: s.optional(s.doc(s.string(ROLE_BADGE_ABOUT_MAX), "Optional badge description")),
        issuer: s.optional(s.doc(CohortExprSchema, "Optional issuer cohort expression")),
      }),
      ret: s.object({
        slug: s.string(),
        title: s.string(),
      }),
      errs: {
        invalid: "Badge title is required.",
        forbidden: "Only city coordinators or curators can manage badge definitions.",
      },
      async run(args): Promise<ActionOutcome<SaveBadgeOutput>> {
        try {
          const slug = await ops.saveBadge(args);
          return { ok: true, data: { slug, title: args.title.trim().slice(0, ROLE_BADGE_TITLE_MAX) } };
        } catch (err) {
          return fail(err, "Verify coordinator/curator role and valid badge title, then retry role.saveBadge.");
        }
      },
    },
    removeBadge: {
      doc: "Deactivate a badge definition by slug (coordinators and curators only).",
      effect: "write",
      args: s.object({
        slug: s.doc(s.text(64), "Badge slug to delete"),
      }),
      ret: s.object({
        removed: s.boolean(),
        slug: s.string(),
      }),
      errs: {
        not_found: "Badge not found.",
        forbidden: "Only city coordinators or curators can delete badge definitions.",
      },
      async run({ slug }): Promise<ActionOutcome<RemoveBadgeOutput>> {
        try {
          const clean = slug.trim();
          await ops.removeBadge(clean);
          return { ok: true, data: { removed: true, slug: clean } };
        } catch (err) {
          return fail(err, "Verify coordinator/curator permissions and slug via role.list, then retry role.removeBadge.");
        }
      },
    },
    grantBadge: {
      doc: "Grant a badge to a resident or person by DID or u-code.",
      effect: "write",
      args: s.object({
        badge: s.doc(s.text(64), "Badge slug"),
        subject: s.doc(s.text(256), "Recipient DID or u-code"),
        note: s.optional(s.doc(s.string(ROLE_GRANT_NOTE_MAX), "Optional grant note")),
        expiresAt: s.optional(s.doc(s.int(), "Optional expiry timestamp in milliseconds")),
      }),
      ret: s.object({
        granted: s.boolean(),
        badge: s.string(),
        subject: s.string(),
      }),
      errs: {
        not_found: "Badge not found.",
        forbidden: "You don’t have permission to issue this badge.",
        invalid: "Recipient is required.",
      },
      async run(args): Promise<ActionOutcome<GrantBadgeOutput>> {
        try {
          const board = await ops.readBoard();
          const subject = resolveSubject(args.subject, board.residents);
          await ops.grantBadge({
            badge: args.badge,
            subject,
            ...(args.note !== undefined ? { note: args.note } : {}),
            ...(args.expiresAt !== undefined ? { expiresAt: args.expiresAt } : {}),
          });
          return { ok: true, data: { granted: true, badge: args.badge.trim(), subject } };
        } catch (err) {
          return fail(err, "Check badge slug and issuer permissions via role.list, then retry role.grantBadge.");
        }
      },
    },
    revokeBadge: {
      doc: "Revoke a previously granted badge from a person by DID or u-code.",
      effect: "write",
      args: s.object({
        badge: s.doc(s.text(64), "Badge slug"),
        subject: s.doc(s.text(256), "Holder DID or u-code"),
      }),
      ret: s.object({
        revoked: s.boolean(),
        badge: s.string(),
        subject: s.string(),
      }),
      errs: {
        not_found: "Badge not found.",
        forbidden: "You don’t have permission to revoke this badge.",
      },
      async run({ badge, subject }): Promise<ActionOutcome<RevokeBadgeOutput>> {
        try {
          const board = await ops.readBoard();
          const resolved = resolveSubject(subject, board.residents);
          await ops.revokeBadge(badge, resolved);
          return { ok: true, data: { revoked: true, badge: badge.trim(), subject: resolved } };
        } catch (err) {
          return fail(err, "Check badge slug and issuer permissions via role.list, then retry role.revokeBadge.");
        }
      },
    },
    saveCohort: {
      doc: "Create or update a reusable cohort expression (coordinators and curators only).",
      effect: "write",
      args: s.object({
        slug: s.optional(s.doc(s.text(64), "Optional cohort slug (derived from title if omitted)")),
        title: s.doc(s.text(ROLE_COHORT_TITLE_MAX), "Cohort title"),
        about: s.optional(s.doc(s.string(ROLE_COHORT_ABOUT_MAX), "Optional cohort description")),
        expr: s.doc(CohortExprSchema, "Cohort set-algebra expression"),
      }),
      ret: s.object({
        slug: s.string(),
        title: s.string(),
      }),
      errs: {
        invalid: "Cohort title and expression are required.",
        forbidden: "Only city coordinators or curators can manage cohorts.",
      },
      async run(args): Promise<ActionOutcome<SaveCohortOutput>> {
        try {
          const slug = await ops.saveCohort(args);
          return { ok: true, data: { slug, title: args.title.trim().slice(0, ROLE_COHORT_TITLE_MAX) } };
        } catch (err) {
          return fail(err, "Verify coordinator/curator permissions and valid cohort expression, then retry role.saveCohort.");
        }
      },
    },
    removeCohort: {
      doc: "Deactivate a reusable cohort by slug (coordinators and curators only).",
      effect: "write",
      args: s.object({
        slug: s.doc(s.text(64), "Cohort slug to delete"),
      }),
      ret: s.object({
        removed: s.boolean(),
        slug: s.string(),
      }),
      errs: {
        not_found: "Cohort not found.",
        forbidden: "Only city coordinators or curators can delete cohorts.",
      },
      async run({ slug }): Promise<ActionOutcome<RemoveCohortOutput>> {
        try {
          const clean = slug.trim();
          await ops.removeCohort(clean);
          return { ok: true, data: { removed: true, slug: clean } };
        } catch (err) {
          return fail(err, "Verify coordinator/curator permissions and slug via role.list, then retry role.removeCohort.");
        }
      },
    },
  });
}

export type RoleCommands = ReturnType<typeof roleCommands>;
