import {
  type AppContext,
  BadgeDefs,
  BadgeGrants,
  badgeGrantExpiry,
  badgeGrantKey,
  CohortDefs,
  canIssueBadge,
  canManageRoles,
  cohortSlugOf,
  deriveKept,
  foldCohorts,
  localReady,
  type PAGE_SERVICES,
  refusal,
  resolveCityDid,
} from "@pol/app-kit";
import { type RoleCommandOps, roleCommands } from "./commands.ts";
import {
  type GrantRoleBadgeInput,
  ROLE_COHORT_ABOUT_MAX,
  ROLE_COHORT_TITLE_MAX,
  ROLE_GRANT_NOTE_MAX,
  type RoleBoard,
  type RoleModel,
  type SaveRoleCohortInput,
} from "./model.ts";
import { roleRecordsUnit } from "./units.ts";

export type RoleCtx = AppContext<(typeof PAGE_SERVICES)[number]>;

const EMPTY_BOARD: RoleBoard = {
  loaded: false,
  city: null,
  me: "",
  now: 0,
  canManage: false,
  canIssueAny: false,
  residents: [],
  cohorts: null,
};

const clip = (text: string | undefined, max: number): string => (text ?? "").trim().slice(0, max);

export function roleOf(ctx: RoleCtx): RoleModel {
  const cityDid = ctx.city.now().did;
  const slice = ctx.projections.register(roleRecordsUnit(cityDid));
  void ctx.city.refresh().catch(() => undefined);

  const expiry = badgeGrantExpiry(slice, ctx.clock);
  const board = deriveKept(EMPTY_BOARD, [slice, slice.status, ctx.city.source, expiry], (prev, data, status, view): RoleBoard => {
    if (!status.ready) return prev;
    const now = ctx.clock.now();
    const me = view.me ?? "";
    if (!view.did) return { ...EMPTY_BOARD, loaded: true, now, me };
    const cohorts = foldCohorts(view, {
      badges: data.badges,
      grants: data.grants,
      cohorts: data.cohorts,
      poapDrops: data.poapDrops,
      poapClaims: data.poapClaims,
      poapGrants: data.poapGrants,
      now,
    });
    const canManage = canManageRoles(view, me);
    const canIssueAny = canManage || cohorts.badges.some((b) => canIssueBadge(b, cohorts, me));
    const residents = [
      ...new Set([...view.residents, ...view.holders.coordinator, ...view.holders.curator, ...view.holders.inviter, ...(me ? [me] : [])]),
    ].sort();
    return {
      loaded: true,
      city: {
        id: view.did,
        name: view.label,
        closed: view.closed !== undefined,
      },
      me,
      now,
      canManage,
      canIssueAny,
      residents,
      cohorts,
    };
  });

  const requireActiveCity = () => {
    const view = ctx.city.now();
    if (!view.did) throw refusal("Not currently in a city.");
    if (view.closed !== undefined) throw refusal("This city has closed; role groups can no longer be changed.");
    return view;
  };

  const saveBadge: RoleCommandOps["saveBadge"] = async ({ slug, ...body }) => {
    const view = requireActiveCity();
    if (!canManageRoles(view, view.me)) throw refusal("Only city coordinators or curators can manage roles.");
    await BadgeDefs.put(ctx.store, { to: view.did, key: slug, body });
  };

  const removeBadge = async (slug: string): Promise<void> => {
    await localReady(slice);
    const view = requireActiveCity();
    if (!canManageRoles(view, view.me)) throw refusal("Only city coordinators or curators can delete roles.");
    const clean = slug.trim();
    const existing = board.getSnapshot().cohorts?.badges.find((b) => b.slug === clean);
    if (!existing) throw refusal("Badge not found.");
    await BadgeDefs.put(ctx.store, {
      to: view.did,
      key: clean,
      body: { title: existing.title, off: true },
    });
  };

  const grantBadge = async (input: GrantRoleBadgeInput): Promise<void> => {
    await localReady(slice);
    const view = requireActiveCity();
    const me = view.me ?? "";
    const snap = board.getSnapshot();
    const badge = snap.cohorts?.badges.find((b) => b.slug === input.badge.trim());
    if (!badge || !snap.cohorts) throw refusal("Badge not found.");
    if (!canIssueBadge(badge, snap.cohorts, me)) throw refusal("You don’t have permission to issue this badge.");
    const subject = resolveCityDid(view, input.subject.trim());
    if (!subject) throw refusal("Please select a resident to grant this badge to.");
    const note = clip(input.note, ROLE_GRANT_NOTE_MAX);
    await BadgeGrants.put(ctx.store, {
      to: view.did,
      key: badgeGrantKey(badge.slug, subject),
      body: {
        badge: badge.slug,
        subject,
        active: true,
        ...(note ? { note } : {}),
        ...(input.expiresAt !== undefined ? { expiresAt: input.expiresAt } : {}),
      },
    });
  };

  const revokeBadge = async (badgeSlug: string, subject: string): Promise<void> => {
    await localReady(slice);
    const view = requireActiveCity();
    const me = view.me ?? "";
    const snap = board.getSnapshot();
    const badge = snap.cohorts?.badges.find((b) => b.slug === badgeSlug.trim());
    if (!badge || !snap.cohorts) throw refusal("Badge not found.");
    if (!canIssueBadge(badge, snap.cohorts, me)) throw refusal("You don’t have permission to revoke this badge.");
    const cleanSubj = resolveCityDid(view, subject.trim());
    if (!cleanSubj) return;
    await BadgeGrants.put(ctx.store, {
      to: view.did,
      key: badgeGrantKey(badge.slug, cleanSubj),
      body: {
        badge: badge.slug,
        subject: cleanSubj,
        active: false,
      },
    });
  };

  const saveCohort = async (input: SaveRoleCohortInput): Promise<string> => {
    await localReady(slice);
    const view = requireActiveCity();
    if (!canManageRoles(view, view.me)) throw refusal("Only city coordinators or curators can manage cohorts.");
    const title = clip(input.title, ROLE_COHORT_TITLE_MAX);
    if (!title) throw refusal("Please enter a cohort name");
    const slug = cohortSlugOf(input.slug?.trim() || title);
    const about = clip(input.about, ROLE_COHORT_ABOUT_MAX);
    await CohortDefs.put(ctx.store, {
      to: view.did,
      key: slug,
      body: {
        title,
        ...(about ? { about } : {}),
        expr: input.expr,
      },
    });
    return slug;
  };

  const removeCohort = async (slug: string): Promise<void> => {
    await localReady(slice);
    const view = requireActiveCity();
    if (!canManageRoles(view, view.me)) throw refusal("Only city coordinators or curators can delete cohorts.");
    const clean = slug.trim();
    const existing = board.getSnapshot().cohorts?.cohortList?.find((c) => c.slug === clean);
    if (!existing) throw refusal("Cohort not found.");
    await CohortDefs.put(ctx.store, {
      to: view.did,
      key: clean,
      body: { title: existing.title, expr: existing.expr, off: true },
    });
  };

  const commands = roleCommands({
    async readBoard(): Promise<RoleBoard> {
      await localReady(slice);
      return board.getSnapshot();
    },
    saveBadge,
    removeBadge,
    grantBadge,
    revokeBadge,
    saveCohort,
    removeCohort,
  });

  return {
    sources: { board },
    commands,
  };
}
