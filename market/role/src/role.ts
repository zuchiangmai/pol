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
  type PAGE_SERVICES,
  sameData,
} from "@pol/app-kit";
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

/** Context required by `@pol-market/role`. */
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

/** Builds the reactive `RoleModel` for `@pol-market/role`. */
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
    if (!view.did) throw new Error("当前没有所在的城");
    if (view.closed !== undefined) throw new Error("这座城已关闭，不能更改身份组");
    return view;
  };

  const saveBadge = async (input: SaveRoleBadgeInput): Promise<string> => {
    const view = requireActiveCity();
    const me = view.me ?? "";
    if (!canManageSpaces(view, me)) throw new Error("只有城邦协调者或策展人可以管理身份定义");
    const title = clip(input.title, ROLE_BADGE_TITLE_MAX);
    if (!title) throw new Error("请填写身份名称");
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
    if (!canManageSpaces(view, me)) throw new Error("只有城邦协调者或策展人可以删除身份定义");
    const clean = slug.trim();
    const existing = board.getSnapshot().cohorts?.badges.find((b) => b.slug === clean);
    if (!existing) return;
    await BadgeDefs.put(ctx.store, {
      to: view.did,
      key: clean,
      body: { title: existing.title, off: true },
    });
  };

  const grantBadge = async (input: GrantRoleBadgeInput): Promise<void> => {
    const view = requireActiveCity();
    const me = view.me ?? "";
    const snap = board.getSnapshot();
    const badge = snap.cohorts?.badges.find((b) => b.slug === input.badge.trim());
    if (!badge || !snap.cohorts) throw new Error("未找到该身份");
    if (!canIssueBadge(badge, snap.cohorts, me)) throw new Error("你没有发放该身份的权限");
    const subject = input.subject.trim();
    if (!subject) throw new Error("请选择要发放的居民");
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
    const snap = board.getSnapshot();
    const badge = snap.cohorts?.badges.find((b) => b.slug === badgeSlug.trim());
    if (!badge || !snap.cohorts) throw new Error("未找到该身份");
    if (!canIssueBadge(badge, snap.cohorts, me)) throw new Error("你没有撤销该身份的权限");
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
    if (!canManageSpaces(view, me)) throw new Error("只有城邦协调者或策展人可以管理组合人群");
    const title = clip(input.title, ROLE_COHORT_TITLE_MAX);
    if (!title) throw new Error("请填写组合人群名称");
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
    if (!canManageSpaces(view, me)) throw new Error("只有城邦协调者或策展人可以删除组合人群");
    const clean = slug.trim();
    const existing = board.getSnapshot().cohorts?.cohortList?.find((c) => c.slug === clean);
    if (!existing) return;
    await CohortDefs.put(ctx.store, {
      to: view.did,
      key: clean,
      body: { title: existing.title, expr: existing.expr, off: true },
    });
  };

  return {
    sources: { board },
    saveBadge,
    removeBadge,
    grantBadge,
    revokeBadge,
    saveCohort,
    removeCohort,
  };
}
