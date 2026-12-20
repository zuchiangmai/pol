import {
  type ActionErrorCode,
  type ActionOutcome,
  type CohortExpr,
  CohortExprSchema,
  type CommandData,
  type CommandDefinition,
  cohortSlugOf,
  defineCommands,
  evalPersonCohort,
  type FoldedBadge,
  type FoldedCohort,
  isCohortAtomId,
  isRolePermission,
  newRoleSlug,
  normalizeRolePermission,
  refused,
  resolveCityDid,
  resolvePersonSlug,
  roleIncludesCycle,
  rolePermissionsFor,
  runCommand,
  type Schema,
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

export interface RoleCommandOps {
  readBoard(): Promise<RoleBoard>;
  saveBadge(input: SaveRoleBadgeInput & { readonly slug: string }): Promise<void>;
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
  includes: s.doc(s.array(s.string()), "Directly included role slugs"),
  parents: s.doc(s.array(s.string()), "Roles that directly include this role"),
  members: s.doc(s.array(s.string()), "Direct and inherited member DIDs"),
  permissions: s.doc(s.array(s.string()), "Direct permission names"),
  effectivePermissions: s.doc(s.array(s.string()), "Direct and inherited permission names"),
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

function serializeBadge(badge: FoldedBadge) {
  return {
    slug: badge.slug,
    title: badge.title,
    about: badge.about,
    issuer: badge.issuer,
    by: badge.by,
    at: badge.at,
    pending: badge.pending,
    includes: badge.includes ?? [],
    parents: badge.parents ?? [],
    members: badge.members ?? badge.holders.map((h) => h.subject),
    permissions: badge.permissions ?? [],
    effectivePermissions: badge.effectivePermissions ?? badge.permissions ?? [],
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

function serializeCohort(cohort: FoldedCohort, board: RoleBoard) {
  const { cohorts } = board;
  const matched = cohorts ? board.residents.filter((did) => evalPersonCohort(cohort.expr, cohorts, did)) : [];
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

async function runMapped<T>(fn: () => Promise<T>, nextStep: string) {
  const res = await runCommand(fn, nextStep);
  if (res.ok) return res;
  const code = errorCodeOfMessage(res.error.messageKey);
  return code ? { ok: false as const, error: { ...res.error, code } } : res;
}

function cmd<Args = Readonly<Record<never, never>>, Ret = unknown>(
  def: Omit<CommandDefinition<Args, Ret>, "run"> & { readonly run: (args: NoInfer<Args>) => Promise<ActionOutcome<Ret>> },
) {
  return def;
}

type ArgsOf<D> = {
  readonly [K in keyof D]: D[K] extends { readonly args?: Schema<infer A> | undefined } ? A : Readonly<Record<never, never>>;
};
type RetOf<D> = {
  readonly [K in keyof D]: D[K] extends { readonly run: (...args: never[]) => Promise<ActionOutcome<infer R>> } ? R : never;
};

const LIMIT_ARG = s.optional(s.doc(s.int(), "Maximum number of items to return"));
const CURSOR_ARG = s.optional(s.doc(s.string(256), "Pagination cursor from a previous call"));

function multiPageWindow(
  lengths: readonly number[],
  limit: number | undefined,
  cursor: string | undefined,
): { readonly start: number; readonly end?: number; readonly nextCursor?: string } {
  const trimmed = cursor?.trim() ?? "";
  if (limit === undefined && trimmed === "") return { start: 0 };
  const maxLen = lengths.reduce((m, n) => Math.max(m, n), 0);
  const m = trimmed === "" ? undefined : /^(?:offset:)?(\d+)$/.exec(trimmed);
  const start = trimmed === "" ? 0 : m ? Math.min(maxLen, Number.parseInt(m[1] ?? "0", 10)) : maxLen;
  const cap = limit !== undefined ? Math.max(1, Math.trunc(limit)) : undefined;
  const end = cap !== undefined ? start + cap : undefined;
  const nextCursor = end !== undefined && end < maxLen ? String(end) : undefined;
  return {
    start,
    ...(end !== undefined ? { end } : {}),
    ...(nextCursor !== undefined ? { nextCursor } : {}),
  };
}

export function roleCommands(ops: RoleCommandOps) {
  const defs = {
    list: cmd({
      doc: "List city roles (badges), direct holders, effective members, permissions, and reusable cohort rules.",
      effect: "read",
      args: s.object({
        kind: s.optional(s.doc(s.oneOf("all", "badges", "cohorts"), "Filter output to badges, cohorts, or all")),
        limit: LIMIT_ARG,
        cursor: CURSOR_ARG,
      }),
      ret: s.object({
        city: s.optional(citySchema),
        me: s.string(),
        canManage: s.boolean(),
        canIssueAny: s.boolean(),
        badges: s.array(badgeSchema),
        cohorts: s.array(cohortSchema),
        nextCursor: s.optional(s.string()),
      }),
      nextStep: "Check local device storage and retry role.list.",
      async run(args) {
        const board = await ops.readBoard();
        const kind = args.kind ?? "all";
        const allBadges = kind === "cohorts" ? [] : (board.cohorts?.badges ?? []);
        const allCohorts = kind === "badges" ? [] : (board.cohorts?.cohortList ?? []);
        const win = multiPageWindow([allBadges.length, allCohorts.length], args.limit, args.cursor);
        return {
          ok: true,
          data: {
            ...(board.city ? { city: board.city } : {}),
            me: board.me,
            canManage: board.canManage,
            canIssueAny: board.canIssueAny,
            badges: allBadges.slice(win.start, win.end).map(serializeBadge),
            cohorts: allCohorts.slice(win.start, win.end).map((c) => serializeCohort(c, board)),
            ...(win.nextCursor !== undefined ? { nextCursor: win.nextCursor } : {}),
          },
        };
      },
    }),
    check: cmd({
      doc: "Check a role, permission, or cohort and list the person's effective roles and permissions.",
      effect: "read",
      args: s.object({
        target: s.doc(s.text(80), "Role or cohort slug, badge:<slug>, cohort:<slug>, or permission:<name>"),
        limit: LIMIT_ARG,
        cursor: CURSOR_ARG,
        person: s.optional(s.doc(s.text(256), "Person DID or u-code (defaults to current signed-in user)")),
      }),
      ret: s.object({
        target: s.string(),
        person: s.string(),
        matched: s.boolean(),
        roles: s.array(s.string()),
        permissions: s.array(s.string()),
        nextCursor: s.optional(s.string()),
      }),
      errs: {
        invalid: "Invalid permission name.",
        not_found: "No matching cohort or badge was found.",
        forbidden: "Sign in first or pass --person <did>.",
      },
      nextStep: "Run role.list to inspect available slugs and retry role.check.",
      async run({ target, person, limit, cursor }) {
        const board = await ops.readBoard();
        const did = person !== undefined && person.trim() !== "" ? resolveSubject(person, board.residents) : board.me;
        if (did === "") {
          return refused("forbidden", "Sign in first.", "person", "Sign in on this device or pass --person <did>.");
        }
        const cohorts = board.cohorts;
        if (!cohorts) {
          return refused("not_found", "Not currently in a city.", undefined, "Select an active city and retry role.check.");
        }
        const raw = target.trim();
        let expr: CohortExpr | undefined;
        if (raw.startsWith("permission:")) {
          const name = normalizeRolePermission(raw.slice(11));
          if (!isRolePermission(name)) {
            return refused("invalid", "Invalid permission name.", "target", "Use permission:<name> with a name from role.list.");
          }
          expr = { op: "atom", id: `permission:${name}` };
        } else if (raw.startsWith("badge:")) {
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
          return refused("not_found", "Badge or cohort not found.", "target", "Run role.list to inspect available badge and cohort slugs.");
        }
        const atoms = cohorts.atomsByPerson.get(resolveCityDid(cohorts.city, did));
        const roles = [...(atoms ?? [])]
          .filter((id) => id.startsWith("badge:"))
          .map((id) => id.slice(6))
          .sort();
        const permissions = rolePermissionsFor(cohorts, did);
        const win = multiPageWindow([roles.length, permissions.length], limit, cursor);
        return {
          ok: true,
          data: {
            target: raw,
            person: did,
            matched: evalPersonCohort(expr, cohorts, did),
            roles: roles.slice(win.start, win.end),
            permissions: permissions.slice(win.start, win.end),
            ...(win.nextCursor !== undefined ? { nextCursor: win.nextCursor } : {}),
          },
        };
      },
    }),
    saveBadge: cmd({
      doc: "Create or edit a role. Included roles inherit its permissions. Use grantBadge for direct members.",
      effect: "write",
      args: s.object({
        slug: s.optional(s.doc(s.text(64), "Omit for a new role. An exact slug edits or restores a role with its grants")),
        title: s.doc(s.text(ROLE_BADGE_TITLE_MAX), "Role title"),
        about: s.optional(s.doc(s.string(ROLE_BADGE_ABOUT_MAX), "Role description. Omit to keep, or pass an empty string to clear")),
        issuer: s.optional(s.doc(CohortExprSchema, "Who can grant this role. Omit to keep the current rule")),
        includes: s.optional(s.doc(s.array(s.text(64)), "Child role slugs. Omit to keep, or pass [] to clear")),
        permissions: s.optional(
          s.doc(s.array(s.text(256)), "Direct permission names of up to 64 characters. Omit to keep, or pass [] to clear"),
        ),
      }),
      ret: s.object({
        slug: s.string(),
        title: s.string(),
      }),
      errs: {
        invalid: "Check the role title, slug, permissions, and inclusion rules.",
        not_found: "An included role was not found.",
        conflict: "A role with that slug already exists.",
        forbidden: "Only city coordinators or curators can manage roles.",
      },
      async run(args) {
        const board = await ops.readBoard();
        const badges = board.cohorts?.badges ?? [];
        const title = args.title.trim();
        const slug = args.slug?.trim() ?? newRoleSlug(board.cohorts, cohortSlugOf(title));
        if (!isCohortAtomId(`badge:${slug}`)) {
          return refused("invalid", "Invalid role slug.", "slug", "Use lowercase letters, digits and hyphens.");
        }
        const bySlug = new Map(badges.map((b) => [b.slug, b]));
        const existing = bySlug.get(slug);
        if (existing && args.slug === undefined) {
          return refused("conflict", "This role already exists.", "title", "Choose a different title or pass the existing slug to edit.");
        }
        const includes = args.includes
          ? [...new Set(args.includes.map((id) => id.trim()))]
          : (existing?.declaredIncludes ?? existing?.includes ?? []);
        if (args.includes) {
          if (roleIncludesCycle(badges, slug, includes)) {
            return refused(
              "invalid",
              "A role can’t include itself.",
              "includes",
              "Remove any roles that directly or indirectly include this one.",
            );
          }
          if (includes.some((id) => !bySlug.has(id) && !existing?.declaredIncludes?.includes(id))) {
            return refused("not_found", "Included role not found.", "includes", "Choose existing role slugs from role.list.");
          }
        }
        const permissions = [...new Set((args.permissions ?? existing?.permissions ?? []).map(normalizeRolePermission))];
        if (!permissions.every(isRolePermission)) {
          return refused("invalid", "Invalid permission name.", "permissions", "Use 1–64 characters beginning with a letter or number.");
        }
        const issuer = args.issuer ?? existing?.issuer;
        const about = (args.about ?? existing?.about)?.trim();
        return runMapped(async () => {
          await ops.saveBadge({
            title,
            slug,
            ...(about ? { about } : {}),
            ...(issuer ? { issuer } : {}),
            ...(includes.length ? { includes } : {}),
            ...(permissions.length ? { permissions } : {}),
          });
          return { slug, title };
        }, "Check coordinator or curator permissions, then retry role.saveBadge.");
      },
    }),
    removeBadge: cmd({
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
      run: ({ slug }) =>
        runMapped(async () => {
          const clean = slug.trim();
          await ops.removeBadge(clean);
          return { removed: true, slug: clean };
        }, "Verify coordinator/curator permissions and slug via role.list, then retry role.removeBadge."),
    }),
    grantBadge: cmd({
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
      run: (args) =>
        runMapped(async () => {
          const board = await ops.readBoard();
          const subject = resolveSubject(args.subject, board.residents);
          await ops.grantBadge({
            badge: args.badge,
            subject,
            ...(args.note !== undefined ? { note: args.note } : {}),
            ...(args.expiresAt !== undefined ? { expiresAt: args.expiresAt } : {}),
          });
          return { granted: true, badge: args.badge.trim(), subject };
        }, "Check badge slug and issuer permissions via role.list, then retry role.grantBadge."),
    }),
    revokeBadge: cmd({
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
      run: ({ badge, subject }) =>
        runMapped(async () => {
          const board = await ops.readBoard();
          const resolved = resolveSubject(subject, board.residents);
          await ops.revokeBadge(badge, resolved);
          return { revoked: true, badge: badge.trim(), subject: resolved };
        }, "Check badge slug and issuer permissions via role.list, then retry role.revokeBadge."),
    }),
    saveCohort: cmd({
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
      run: (args) =>
        runMapped(
          async () => ({ slug: await ops.saveCohort(args), title: args.title.trim().slice(0, ROLE_COHORT_TITLE_MAX) }),
          "Verify coordinator/curator permissions and valid cohort expression, then retry role.saveCohort.",
        ),
    }),
    removeCohort: cmd({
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
      run: ({ slug }) =>
        runMapped(async () => {
          const clean = slug.trim();
          await ops.removeCohort(clean);
          return { removed: true, slug: clean };
        }, "Verify coordinator/curator permissions and slug via role.list, then retry role.removeCohort."),
    }),
  };
  return defineCommands<ArgsOf<typeof defs>, RetOf<typeof defs>>(defs);
}

export type RoleCommands = ReturnType<typeof roleCommands>;
export type SaveBadgeOutput = CommandData<RoleCommands["saveBadge"]>;
export type RemoveBadgeOutput = CommandData<RoleCommands["removeBadge"]>;
export type GrantBadgeOutput = CommandData<RoleCommands["grantBadge"]>;
export type RevokeBadgeOutput = CommandData<RoleCommands["revokeBadge"]>;
export type SaveCohortOutput = CommandData<RoleCommands["saveCohort"]>;
export type RemoveCohortOutput = CommandData<RoleCommands["removeCohort"]>;
