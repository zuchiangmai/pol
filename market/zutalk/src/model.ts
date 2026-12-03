import type { Source } from "@pol/app-kit";

declare module "cordis" {
  interface Context {
    "model.zutalk": ZutalkModel;
  }
}

/** Minimum single grant: $1.00 (100 cents). */
export const MIN_GRANT_CENTS = 100;
/** Maximum single grant: $1,000.00 (100,000 cents). */
export const MAX_GRANT_CENTS = 100_000;
/** Minimum validity window in days. */
export const MIN_GRANT_DAYS = 1;
/** Maximum validity window in days. */
export const MAX_GRANT_DAYS = 365;
/** Micro-dollars per US cent (`$0.01 = 10,000 u$`). */
export const MICROS_PER_CENT = 10_000;
/** Default live caption cost per stream lane per second (`50 u$/s = $0.18/h`). */
export const DEFAULT_MICROS_PER_SECOND = 50;
/** Default async WAV transcription cost per audio second (`28 u$/s ~= $0.10/h`). */
export const DEFAULT_ASYNC_MICROS_PER_SECOND = 28;
/** Default monthly base pool per city resident (`20 h * 3600 s * 50 u$/s = 3,600,000 u$ = $3.60`). */
export const DEFAULT_RESIDENT_MONTHLY_MICROS = 3_600_000;
/** Latest macOS universal release page for ZuTalk. */
export const ZUTALK_RELEASE_URL = "https://github.com/zuchiangmai/ZuTalk/releases/latest";

/** Parallel Soniox WebSocket stream lanes opened by ZuTalk (`1` for 1-2 languages, `3` for 3-4 languages). */
export type CaptionLanes = 1 | 3;

/** Filter mode for the unified coordinator account and quota table. */
export type AccountFilter = "all" | "used" | "granted";

/** Converts micro-dollar balance into remaining live-caption hours for the selected stream lane count. */
export function microsToHours(micros: number, lanes: CaptionLanes = 1, microsPerSecond: number = DEFAULT_MICROS_PER_SECOND): number {
  if (!Number.isFinite(micros) || micros <= 0) return 0;
  const rate = Math.max(1, microsPerSecond) * lanes * 3600;
  return micros / rate;
}

/** Estimates whole live-caption hours covered by `cents` at `lanes` concurrent caption streams. */
export function estimateHours(cents: number, lanes: CaptionLanes = 1, microsPerSecond: number = DEFAULT_MICROS_PER_SECOND): number {
  if (!Number.isFinite(cents) || cents <= 0) return 0;
  return Math.max(1, Math.round(microsToHours(cents * MICROS_PER_CENT, lanes, microsPerSecond)));
}

/** Computes effective remaining micro-dollars from live ledger state or local resident + grant fallback. */
export function effectiveLeftMicros(desk: Pick<ZutalkDesk, "me" | "resident" | "mine" | "liveQuota">): number {
  if (desk.me === "") return 0;
  if (desk.liveQuota !== null) return Math.max(0, desk.liveQuota.leftMicros);
  const base = desk.resident ? DEFAULT_RESIDENT_MONTHLY_MICROS : 0;
  return base + Math.max(0, desk.mine.cents) * MICROS_PER_CENT;
}

export interface ZutalkCity {
  readonly id: string;
  readonly name: string;
}

export interface ZutalkGrant {
  readonly id: string;
  readonly cid?: string;
  readonly by: string;
  readonly to: string;
  readonly toResident?: boolean;
  readonly at: number;
  readonly cents: number;
  readonly until: number;
  /** True while `until` is still ahead of the viewer's clock. */
  readonly active: boolean;
  /** True while this device holds the record and the city's host has not kept it yet. */
  readonly pending: boolean;
  /** True when the signed-in coordinator authored this grant and can remove its path. */
  readonly mineToRevoke: boolean;
}

export interface ZutalkMine {
  /** Sum of active `cents` granted to `me`. */
  readonly cents: number;
  /** Number of active grant records for `me`. */
  readonly count: number;
  /** Latest expiry timestamp among active grants for `me`, or 0 when none. */
  readonly until: number;
}

/** Per-grant purse usage returned by `svc.zutalk` `quota`. */
export interface ZutalkGrantPurse {
  readonly cid: string;
  readonly by: string;
  readonly cents: number;
  readonly until: number;
  readonly usedMicros: number;
  readonly leftMicros: number;
}

/** Real-time personal quota ledger snapshot returned by `svc.zutalk` `quota`. */
export interface ZutalkLiveQuota {
  readonly isResident: boolean;
  readonly microsPerSecond: number;
  readonly asyncMicrosPerSecond: number;
  readonly leftMicros: number;
  readonly totalLimitMicros: number;
  readonly monthlyLimitMicros: number;
  readonly monthlyUsedMicros: number;
  readonly monthlyLeftMicros: number;
  readonly monthResetsAt: number;
  readonly grantTotalMicros: number;
  readonly grantUsedMicros: number;
  readonly grantLeftMicros: number;
  readonly grants: readonly ZutalkGrantPurse[];
  readonly sonioxUsed: number;
  readonly sonioxLimit: number;
  readonly aiUsed: number;
  readonly aiLimit: number;
  readonly sttReady: boolean;
  readonly aiReady: boolean;
}

/** Per-account monthly service consumption & grant usage returned by `svc.zutalk` `overview`. */
export interface ZutalkRecipientUsage {
  readonly did: string;
  readonly grantTotalMicros: number;
  readonly grantUsedMicros: number;
  readonly grantLeftMicros: number;
  readonly monthResidentUsedMicros: number;
  readonly liveSeconds: number;
  readonly liveMicros: number;
  readonly asyncSeconds: number;
  readonly asyncMicros: number;
  readonly aiCalls: number;
  readonly openLanes: number;
  readonly lastUsedAt: number;
}

/** City-wide consumption & service readiness summary returned by `svc.zutalk` `overview`. */
export interface ZutalkOverview {
  readonly sttReady: boolean;
  readonly aiReady: boolean;
  readonly microsPerSecond: number;
  readonly asyncMicrosPerSecond: number;
  readonly residentMonthlyMicros: number;
  readonly monthResetsAt: number;
  readonly monthLiveSeconds: number;
  readonly monthLiveMicros: number;
  readonly monthAsyncSeconds: number;
  readonly monthAsyncMicros: number;
  readonly monthAiCalls: number;
  readonly monthActiveUsers: number;
  readonly openLanes: number;
  readonly maxOpenLanes: number;
  readonly recipientUsage: Readonly<Record<string, ZutalkRecipientUsage>>;
}

/** Unified coordinator account row combining residency, 3-service usage, remaining quota, and grants. */
export interface ZutalkAccountRow {
  readonly did: string;
  readonly resident: boolean;
  readonly coordinator: boolean;
  readonly liveSeconds: number;
  readonly liveMicros: number;
  readonly asyncSeconds: number;
  readonly asyncMicros: number;
  readonly aiCalls: number;
  readonly openLanes: number;
  readonly lastUsedAt: number;
  readonly monthlyLimitMicros: number;
  readonly monthlyUsedMicros: number;
  readonly monthlyLeftMicros: number;
  readonly grantTotalMicros: number;
  readonly grantUsedMicros: number;
  readonly grantLeftMicros: number;
  readonly totalLeftMicros: number;
  readonly grants: readonly ZutalkGrant[];
}

/** Builds the unified coordinator account list across all residents, grant holders, and active users. */
export function buildAccountRows(input: {
  readonly residents: readonly string[];
  readonly coordinators?: readonly string[];
  readonly grants: readonly ZutalkGrant[];
  readonly overview: ZutalkOverview | null;
}): readonly ZutalkAccountRow[] {
  const residentSet = new Set(input.residents);
  const coordSet = new Set(input.coordinators ?? []);
  const grantsByDid = new Map<string, ZutalkGrant[]>();
  const allDids = new Set<string>(input.residents);

  for (const g of input.grants) {
    allDids.add(g.to);
    const list = grantsByDid.get(g.to);
    if (list) list.push(g);
    else grantsByDid.set(g.to, [g]);
  }
  if (input.overview) {
    for (const did of Object.keys(input.overview.recipientUsage)) allDids.add(did);
  }

  const baseCap = input.overview?.residentMonthlyMicros ?? DEFAULT_RESIDENT_MONTHLY_MICROS;
  const rows: ZutalkAccountRow[] = [];

  for (const did of allDids) {
    if (did === "") continue;
    const resident = residentSet.has(did);
    const coordinator = coordSet.has(did);
    const grants = grantsByDid.get(did) ?? [];
    const localActiveGrantMicros = grants.reduce((sum, g) => sum + (g.active ? g.cents * MICROS_PER_CENT : 0), 0);
    const usage = input.overview?.recipientUsage[did];

    const monthlyLimitMicros = resident ? baseCap : 0;
    const monthlyUsedMicros = usage
      ? Math.min(monthlyLimitMicros > 0 ? monthlyLimitMicros : usage.monthResidentUsedMicros, usage.monthResidentUsedMicros)
      : 0;
    const monthlyLeftMicros = Math.max(0, monthlyLimitMicros - monthlyUsedMicros);

    const grantTotalMicros = usage ? usage.grantTotalMicros : localActiveGrantMicros;
    const grantUsedMicros = usage ? usage.grantUsedMicros : 0;
    const grantLeftMicros = usage ? usage.grantLeftMicros : localActiveGrantMicros;

    rows.push({
      did,
      resident,
      coordinator,
      liveSeconds: usage?.liveSeconds ?? 0,
      liveMicros: usage?.liveMicros ?? 0,
      asyncSeconds: usage?.asyncSeconds ?? 0,
      asyncMicros: usage?.asyncMicros ?? 0,
      aiCalls: usage?.aiCalls ?? 0,
      openLanes: usage?.openLanes ?? 0,
      lastUsedAt: usage?.lastUsedAt ?? 0,
      monthlyLimitMicros,
      monthlyUsedMicros,
      monthlyLeftMicros,
      grantTotalMicros,
      grantUsedMicros,
      grantLeftMicros,
      totalLeftMicros: monthlyLeftMicros + grantLeftMicros,
      grants,
    });
  }

  rows.sort((a, b) => {
    if (b.openLanes !== a.openLanes) return b.openLanes - a.openLanes;
    const aScore = a.liveMicros + a.asyncMicros + a.aiCalls * 1_000;
    const bScore = b.liveMicros + b.asyncMicros + b.aiCalls * 1_000;
    if (bScore !== aScore) return bScore - aScore;
    if (b.grantTotalMicros !== a.grantTotalMicros) return b.grantTotalMicros - a.grantTotalMicros;
    if (b.grants.length !== a.grants.length) return b.grants.length - a.grants.length;
    return a.did < b.did ? -1 : a.did > b.did ? 1 : 0;
  });

  return rows;
}

/** What the desk knows of one of the city's events, by its ref. */
export interface ZutalkEvent {
  /** Who hosts it now, the first host first. */
  readonly hosts: readonly string[];
}

export interface ZutalkDesk {
  /** False while the local projection has not completed its first fold. */
  readonly loaded?: boolean;
  /** The city on this device; null until read. */
  readonly city: ZutalkCity | null;
  /** Signed-in DID on this device, or empty string for a visitor. */
  readonly me: string;
  /** Whether the signed-in viewer is a resident of this city. */
  readonly resident: boolean;
  /** Whether the viewer currently holds the coordinator office in this city. */
  readonly can: boolean;
  /** Whether `svc.zutalk` is mounted for this city on the current device. */
  readonly served?: boolean;
  /** Sorted resident DIDs of the city, for selecting a recipient. */
  readonly residents: readonly string[];
  /** Sorted coordinator DIDs of the city. */
  readonly coordinators?: readonly string[];
  /** Sum of active `cents` across all coordinator grants in this city. */
  readonly activeCents: number;
  /** Count of distinct recipients holding at least one active grant. */
  readonly activeRecipients: number;
  /** Summary of active grants addressed to `me`. */
  readonly mine: ZutalkMine;
  /** Live ledger snapshot from `svc.zutalk` `quota`, or null when offline / unavailable. */
  readonly liveQuota: ZutalkLiveQuota | null;
  /** Coordinator city-wide ledger overview from `svc.zutalk` `overview`, or null when unavailable. */
  readonly overview: ZutalkOverview | null;
  /** All grants signed by current coordinators, newest first. */
  readonly grants: readonly ZutalkGrant[];
  /** The city's events by ref: their hosts. */
  readonly events: ReadonlyMap<string, ZutalkEvent>;
}

export interface ZutalkModel {
  readonly sources: { readonly desk: Source<ZutalkDesk> };
  /** Signs a `talk/grant` record to the city for `to` worth `cents` valid for `days` days. */
  grant(to: string, cents: number, days: number): Promise<boolean>;
  /** Removes a grant authored by the signed-in coordinator under `id`. */
  revoke(id: string): Promise<boolean>;
  /** Re-queries `svc.zutalk` for live personal quota and coordinator city overview when available. */
  refresh?(): Promise<void>;
}
