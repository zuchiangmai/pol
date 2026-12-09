import {
  type ActionErrorCode,
  type ActionOutcome,
  type CohortExpr,
  CohortExprSchema,
  type CommandData,
  type CommandDefinition,
  defineCommands,
  evalPersonCohort,
  type FoldedBadge,
  type FoldedCohort,
  refused,
  resolvePersonSlug,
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

function serializeBadge(badge: FoldedBadge) {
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

function serializeCohort(cohort: FoldedCohort, board: RoleBoard) {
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
): { readonly active: boolean; readonly start: number; readonly end?: number; readonly nextCursor?: string } {
  const trimmed = cursor?.trim() ?? "";
  if (limit === undefined && trimmed === "") return { active: false, start: 0 };
  const maxLen = lengths.reduce((m, n) => Math.max(m, n), 0);
  const m = trimmed === "" ? undefined : /^(?:offset:)?(\d+)$/.exec(trimmed);
  const start = trimmed === "" ? 0 : m ? Math.min(maxLen, Number.parseInt(m[1] ?? "0", 10)) : maxLen;
  const cap = limit !== undefined ? Math.max(1, Math.trunc(limit)) : undefined;
  const end = cap !== undefined ? start + cap : undefined;
  const nextCursor = end !== undefined && end < maxLen ? String(end) : undefined;
  return {
    active: true,
    start,
    ...(end !== undefined ? { end } : {}),
    ...(nextCursor !== undefined ? { nextCursor } : {}),
  };
}

export function roleCommands(ops: RoleCommandOps) {
  const defs = {
    list: cmd({
      doc: "List city badge definitions, badge holders, and reusable cohorts.",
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
        const allBadges = kind === "all" || kind === "badges" ? (board.cohorts?.badges ?? []).map(serializeBadge) : [];
        const allCohorts =
          kind === "all" || kind === "cohorts" ? (board.cohorts?.cohortList ?? []).map((c) => serializeCohort(c, board)) : [];
        const win = multiPageWindow([allBadges.length, allCohorts.length], args.limit, args.cursor);
        return {
          ok: true,
          data: {
            ...(board.city ? { city: board.city } : {}),
            me: board.me,
            canManage: board.canManage,
            canIssueAny: board.canIssueAny,
            badges: win.active ? allBadges.slice(win.start, win.end) : allBadges,
            cohorts: win.active ? allCohorts.slice(win.start, win.end) : allCohorts,
            ...(win.nextCursor !== undefined ? { nextCursor: win.nextCursor } : {}),
          },
        };
      },
    }),
    check: cmd({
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
      nextStep: "Run role.list to inspect available slugs and retry role.check.",
      async run({ target, person }) {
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
          return refused("not_found", "Badge or cohort not found.", "target", "Run role.list to inspect available badge and cohort slugs.");
        }
        return {
          ok: true,
          data: {
            target: raw,
            person: did,
            matched: evalPersonCohort(expr, cohorts, did),
          },
        };
      },
    }),
    saveBadge: cmd({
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
      run: (args) =>
        runMapped(
          async () => ({ slug: await ops.saveBadge(args), title: args.title.trim().slice(0, ROLE_BADGE_TITLE_MAX) }),
          "Verify coordinator/curator role and valid badge title, then retry role.saveBadge.",
        ),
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
