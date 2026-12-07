import {
  type AppContext,
  BadgeDefs,
  BadgeGrants,
  badgeGrantKey,
  CohortDefs,
  canIssueBadge,
  canManageSpaces,
  cohortSlugOf,
  derive,
  foldCohorts,
  localReady,
  type PAGE_SERVICES,
  refusal,
  sameData,
} from "@pol/app-kit";
import { roleCommands } from "./commands.ts";
import {
  type GrantRoleBadgeInput,
  ROLE_BADGE_ABOUT_MAX,
  ROLE_BADGE_TITLE_MAX,
  ROLE_COHORT_ABOUT_MAX,
  ROLE_COHORT_TITLE_MAX,
  ROLE_GRANT_NOTE_MAX,
  type RoleBoard,
  type RoleModel,
  type SaveRoleBadgeInput,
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

function keep<T>(was: T, next: T): T {
  return sameData(was, next) ? was : next;
}

function keepBoard(was: RoleBoard, next: RoleBoard): RoleBoard {
  if (!was.loaded) return next;
  const out: RoleBoard = {
    loaded: next.loaded,
    city: keep(was.city, next.city),
    me: next.me,
    now: next.now,
    canManage: next.canManage,
    canIssueAny: next.canIssueAny,
    residents: keep(was.residents, next.residents),
    cohorts: keep(was.cohorts, next.cohorts),
  };
  return (Object.keys(out) as (keyof RoleBoard)[]).every((k) => out[k] === was[k]) ? was : out;
}

export function roleOf(ctx: RoleCtx): RoleModel {
  const cityDid = ctx.city.now().did;
  const slice = ctx.projections.register(roleRecordsUnit(cityDid));
  void ctx.city.refresh().catch(() => undefined);

  let lastBoard: RoleBoard = EMPTY_BOARD;
  const board = derive([slice, slice.status, ctx.city.source], (data, status, view): RoleBoard => {
    if (!status.ready) return lastBoard;
    const now = ctx.clock.now();
    const me = view.me ?? "";
    if (!view.did) {
      lastBoard = keepBoard(lastBoard, { ...EMPTY_BOARD, loaded: true, now, me });
      return lastBoard;
    }
    const cohorts = foldCohorts(view, {
      badges: data.badges,
      grants: data.grants,
      cohorts: data.cohorts,
      poapDrops: data.poapDrops,
      poapClaims: data.poapClaims,
      poapGrants: data.poapGrants,
      now,
    });
    const canManage = canManageSpaces(view, me);
    const canIssueAny = canManage || cohorts.badges.some((b) => canIssueBadge(b, cohorts, me));
    const residents = [
      ...new Set([...view.residents, ...view.holders.coordinator, ...view.holders.curator, ...view.holders.inviter, ...(me ? [me] : [])]),
    ].sort();
    lastBoard = keepBoard(lastBoard, {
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
    });
    return lastBoard;
  });

  const requireActiveCity = () => {
    const view = ctx.city.now();
    if (!view.did) throw refusal("Not currently in a city.");
    if (view.closed !== undefined) throw refusal("This city has closed; role groups can no longer be changed.");
    return view;
  };

  const saveBadge = async (input: SaveRoleBadgeInput): Promise<string> => {
    const view = requireActiveCity();
    const me = view.me ?? "";
    if (!canManageSpaces(view, me)) throw refusal("Only city coordinators or curators can manage badge definitions.");
    const title = clip(input.title, ROLE_BADGE_TITLE_MAX);
    if (!title) throw refusal("Please enter a badge title");
    const slug = cohortSlugOf(input.slug?.trim() || title);
    const about = clip(input.about, ROLE_BADGE_ABOUT_MAX);
    await BadgeDefs.put(ctx.store, {
      to: view.did,
      key: slug,
      body: {
        title,
        ...(about ? { about } : {}),
        ...(input.issuer ? { issuer: input.issuer } : {}),
      },
    });
    return slug;
  };

  const removeBadge = async (slug: string): Promise<void> => {
    const view = requireActiveCity();
    const me = view.me ?? "";
    if (!canManageSpaces(view, me)) throw refusal("Only city coordinators or curators can delete badge definitions.");
    const clean = slug.trim();
    await localReady(slice);
    const existing = board.getSnapshot().cohorts?.badges.find((b) => b.slug === clean);
    if (!existing) throw refusal("Badge not found.");
    await BadgeDefs.put(ctx.store, {
      to: view.did,
      key: clean,
      body: { title: existing.title, off: true },
    });
  };

  const grantBadge = async (input: GrantRoleBadgeInput): Promise<void> => {
    const view = requireActiveCity();
    const me = view.me ?? "";
    await localReady(slice);
    const snap = board.getSnapshot();
    const badge = snap.cohorts?.badges.find((b) => b.slug === input.badge.trim());
    if (!badge || !snap.cohorts) throw refusal("Badge not found.");
    if (!canIssueBadge(badge, snap.cohorts, me)) throw refusal("You don’t have permission to issue this badge.");
    const subject = input.subject.trim();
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
    const view = requireActiveCity();
    const me = view.me ?? "";
    await localReady(slice);
    const snap = board.getSnapshot();
    const badge = snap.cohorts?.badges.find((b) => b.slug === badgeSlug.trim());
    if (!badge || !snap.cohorts) throw refusal("Badge not found.");
    if (!canIssueBadge(badge, snap.cohorts, me)) throw refusal("You don’t have permission to revoke this badge.");
    const cleanSubj = subject.trim();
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
    const view = requireActiveCity();
    const me = view.me ?? "";
    if (!canManageSpaces(view, me)) throw refusal("Only city coordinators or curators can manage cohorts.");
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
    const view = requireActiveCity();
    const me = view.me ?? "";
    if (!canManageSpaces(view, me)) throw refusal("Only city coordinators or curators can delete cohorts.");
    const clean = slug.trim();
    await localReady(slice);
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
    saveBadge,
    removeBadge,
    grantBadge,
    revokeBadge,
    saveCohort,
    removeCohort,
  };
}
