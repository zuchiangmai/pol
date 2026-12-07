import type { Source } from "@pol/app-kit";
import type { ZutalkCommands } from "./commands.ts";

declare module "cordis" {
  interface Context {
    "model.zutalk": ZutalkModel;
  }
}

export const MIN_GRANT_CENTS = 100;
export const MAX_GRANT_CENTS = 100_000;
export const MIN_GRANT_DAYS = 1;
export const MAX_GRANT_DAYS = 365;
export const MIN_GRANT_HOURS = 6;
export const MAX_GRANT_HOURS = 500;
export const MICROS_PER_CENT = 10_000;
export const DEFAULT_MICROS_PER_SECOND = 50;
export const DEFAULT_ASYNC_MICROS_PER_SECOND = 28;
export const DEFAULT_RESIDENT_MONTHLY_MICROS = 3_600_000;
export const ZUTALK_RELEASE_URL = "https://github.com/zuchiangmai/ZuTalk/releases/latest";

export type CaptionLanes = 1 | 3;

export type ZutalkView = "quota" | "client" | "pulse" | "accounts";

export type AccountFilter = "all" | "used" | "granted" | "live";

export function resolveZutalkView(sub: string | undefined, override: ZutalkView | null, can: boolean): ZutalkView {
  if (override !== null) {
    if ((override === "pulse" || override === "accounts") && !can) return "quota";
    return override;
  }
  const seg = (sub ?? "").split("/")[0]?.trim() ?? "";
  if (seg === "client") return "client";
  if (seg === "pulse") return can ? "pulse" : "quota";
  if (seg === "accounts") return can ? "accounts" : "quota";
  return "quota";
}

export function zutalkViewPath(view: ZutalkView): `/zutalk` | `/zutalk/${Exclude<ZutalkView, "quota">}` {
  return view === "quota" ? "/zutalk" : `/zutalk/${view}`;
}

export function microsToHours(micros: number, lanes: CaptionLanes = 1, microsPerSecond: number = DEFAULT_MICROS_PER_SECOND): number {
  if (!Number.isFinite(micros) || micros <= 0) return 0;
  const rate = Math.max(1, microsPerSecond) * lanes * 3600;
  return micros / rate;
}

export function estimateHours(cents: number, lanes: CaptionLanes = 1, microsPerSecond: number = DEFAULT_MICROS_PER_SECOND): number {
  if (!Number.isFinite(cents) || cents <= 0) return 0;
  return Math.max(1, Math.round(microsToHours(cents * MICROS_PER_CENT, lanes, microsPerSecond)));
}

export function hoursToGrantCents(hours: number, microsPerSecond: number = DEFAULT_MICROS_PER_SECOND): number {
  if (!Number.isFinite(hours) || hours <= 0) return 0;
  const rate = Math.max(1, microsPerSecond);
  return Math.round((hours * 3600 * rate) / MICROS_PER_CENT);
}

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
  readonly active: boolean;
  readonly pending: boolean;
  readonly mineToRevoke: boolean;
}

export interface ZutalkMine {
  readonly cents: number;
  readonly count: number;
  readonly until: number;
}

export interface ZutalkGrantPurse {
  readonly cid: string;
  readonly by: string;
  readonly cents: number;
  readonly until: number;
  readonly usedMicros: number;
  readonly leftMicros: number;
}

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
  readonly maxAsyncPerUser?: number;
  readonly sttReady: boolean;
  readonly aiReady: boolean;
}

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
  readonly aiMicros?: number;
  readonly openLanes: number;
  readonly lastUsedAt: number;
}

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
  readonly monthAiMicros?: number;
  readonly monthActiveUsers: number;
  readonly openLanes: number;
  readonly maxOpenLanes: number;
  readonly recipientUsage: Readonly<Record<string, ZutalkRecipientUsage>>;
}

export interface ZutalkAccountRow {
  readonly did: string;
  readonly resident: boolean;
  readonly coordinator: boolean;
  readonly liveSeconds: number;
  readonly liveMicros: number;
  readonly asyncSeconds: number;
  readonly asyncMicros: number;
  readonly aiCalls: number;
  readonly aiMicros?: number;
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

interface ZutalkHorizonScale {
  readonly capacityMicros: number;
  readonly basePct: number;
  readonly grantPct: number;
  readonly usedPct: number;
  readonly ticks: readonly { readonly pct: number; readonly hours: number }[];
}

export function buildHorizonScale(input: {
  readonly monthlyLeftMicros: number;
  readonly grantLeftMicros: number;
  readonly monthlyUsedMicros: number;
  readonly grantUsedMicros: number;
  readonly lanes: CaptionLanes;
  readonly rateMicros: number;
}): ZutalkHorizonScale {
  const baseLeft = Math.max(0, input.monthlyLeftMicros);
  const grantLeft = Math.max(0, input.grantLeftMicros);
  const used = Math.max(0, input.monthlyUsedMicros) + Math.max(0, input.grantUsedMicros);
  const rawTotal = baseLeft + grantLeft + used;
  const capacityMicros = Math.max(DEFAULT_RESIDENT_MONTHLY_MICROS, rawTotal);
  const pct = (v: number): number => Math.max(0, Math.min(100, Number(((v / capacityMicros) * 100).toFixed(2))));
  const basePct = pct(baseLeft);
  const grantPct = Math.min(100 - basePct, pct(grantLeft));
  const usedPct = Math.min(100 - basePct - grantPct, pct(used));
  const stops = [0, 25, 50, 75, 100] as const;
  const ticks = stops.map((stop) => ({
    pct: stop,
    hours: microsToHours((capacityMicros * stop) / 100, input.lanes, input.rateMicros),
  }));
  return { capacityMicros, basePct, grantPct, usedPct, ticks };
}

interface ZutalkAccountPeaks {
  readonly maxLiveSeconds: number;
  readonly maxAsyncSeconds: number;
  readonly maxAiCalls: number;
  readonly maxLeftMicros: number;
}

export function computeAccountPeaks(rows: readonly ZutalkAccountRow[]): ZutalkAccountPeaks {
  let maxLiveSeconds = 3600;
  let maxAsyncSeconds = 1800;
  let maxAiCalls = 10;
  let maxLeftMicros = DEFAULT_RESIDENT_MONTHLY_MICROS;
  for (const row of rows) {
    if (row.liveSeconds > maxLiveSeconds) maxLiveSeconds = row.liveSeconds;
    if (row.asyncSeconds > maxAsyncSeconds) maxAsyncSeconds = row.asyncSeconds;
    if (row.aiCalls > maxAiCalls) maxAiCalls = row.aiCalls;
    if (row.totalLeftMicros > maxLeftMicros) maxLeftMicros = row.totalLeftMicros;
  }
  return { maxLiveSeconds, maxAsyncSeconds, maxAiCalls, maxLeftMicros };
}

export interface ZutalkEvent {
  readonly hosts: readonly string[];
}

export interface ZutalkDesk {
  readonly loaded?: boolean;
  readonly city: ZutalkCity | null;
  readonly me: string;
  readonly resident: boolean;
  readonly can: boolean;
  readonly served?: boolean;
  readonly residents: readonly string[];
  readonly coordinators?: readonly string[];
  readonly activeCents: number;
  readonly activeRecipients: number;
  readonly mine: ZutalkMine;
  readonly liveQuota: ZutalkLiveQuota | null;
  readonly overview: ZutalkOverview | null;
  readonly grants: readonly ZutalkGrant[];
  readonly events: ReadonlyMap<string, ZutalkEvent>;
}

export interface ZutalkModel {
  readonly sources: { readonly desk: Source<ZutalkDesk> };
  readonly commands: ZutalkCommands;
  grant(to: string, cents: number, days: number): Promise<boolean>;
  revoke(id: string): Promise<boolean>;
  refresh?(): Promise<void>;
}
