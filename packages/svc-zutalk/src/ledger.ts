import { randomBytes } from "node:crypto";
import { type Live, readLive } from "@pol/boot/config";
import { type AiBudget, asArray, asObject, StateFile, SvcFailure } from "@pol/svc-kit";

import { carryMonth, holdLive, type LiveWindow, type Payment, postPayment, readPayments, readWindows } from "./billing.ts";

const DAY_MS = 86_400_000;
const STREAM_WINDOW_S = 1_800;
const WARM_WINDOW_S = 900;
const SONIOX_MAX_SESSION_S = 5 * 3_600;
const RESERVATION_TTL_MS = 6 * 3_600_000;
const GRANT_RETENTION_MS = 30 * DAY_MS;
const MAX_LANES = 4;
const KEYS_PER_LANE = 256;
const SESSION_KEY_FLOOR = 16;
const MAX_ACTIVE_USERS_TRACKED = 10_000;

export interface ActiveGrantPurse {
  readonly id: string;
  readonly by: string;
  readonly to: string;
  readonly key: string;
  readonly at: number;
  readonly micros: number;
  readonly until: number;
}

interface GrantSlice {
  readonly id: string;
  readonly until: number;
  micros: number;
}

export interface AsyncChargeReceipt {
  readonly month: number;
  readonly audioSeconds: number;
  readonly totalMicros: number;
  readonly residentMicros: number;
  readonly grantSlices: readonly GrantSlice[];
}

export interface AiChargeReceipt {
  readonly month: number;
  readonly totalMicros: number;
  readonly residentMicros: number;
  readonly grantSlices: readonly GrantSlice[];
}

interface SettledSessionReceipt {
  readonly month: number;
  readonly chargedSeconds: number;
  readonly residentMicros: number;
  readonly grantSlices: GrantSlice[];
}

interface ClaimEntry {
  readonly token: string;
  readonly addedSeconds: number;
  readonly addedResidentMicros: number;
  readonly addedGrantSlices: GrantSlice[];
  readonly keysCount: number;
  readonly prevLastKeyAt: number;
}

interface SessionState {
  readonly id: string;
  readonly asker: string;
  readonly month: number;
  readonly day: number;
  readonly lanes: number;
  readonly warm: boolean;
  reservedSeconds: number;
  residentMicros: number;
  grantSlices: GrantSlice[];
  settledSeconds: number | null;
  autoSettled: boolean;
  settledReceipt: SettledSessionReceipt | null;
  readonly createdAt: number;
  lastKeyAt: number;
  coveredUntil: number;
  keysIssued: number;
  windows: LiveWindow[];
  claims: ClaimEntry[];
}

interface StoredGrantSpend {
  micros: number;
  until: number;
}

interface UserMonthStats {
  liveSeconds: number;
  liveMicros: number;
  asyncSeconds: number;
  asyncMicros: number;
  aiCalls: number;
  aiMicros: number;
  lastUsedAt: number;
}

interface CityMonthStats {
  liveSeconds: number;
  liveMicros: number;
  asyncSeconds: number;
  asyncMicros: number;
  aiCalls: number;
  aiMicros: number;
  activeUsers: string[];
  users: Record<string, UserMonthStats>;
}

interface StoredLedger {
  cutover?: { version: 1; city: string; at: number };
  payments: Payment[];
  preparing: Record<string, AsyncChargeReceipt & { asker: string }>;
  grantSpent: Record<string, StoredGrantSpend>;
  residentMonthMicros: Record<string, { month: number; micros: number }>;
  cityMonths: Record<string, CityMonthStats>;
  sessions: Record<string, SessionState>;
}

interface LedgerOptions {
  readonly microsPerSecond: Live<number>;
  readonly maxOpenLanes?: Live<number>;
  readonly now?: () => number;
  readonly warn?: (message: string) => void;
}

interface BalanceQuery {
  readonly asker: string;
  readonly isResident: boolean;
  readonly grants: readonly ActiveGrantPurse[];
  readonly residentMonthlyMicros: number;
  readonly nowMs: number;
}

interface ReserveLiveInput extends BalanceQuery {
  readonly lanes: number;
  readonly count: number;
  readonly warm?: boolean;
}

interface ExtendLiveInput extends BalanceQuery {
  readonly sessionId: string;
  readonly count: number;
}

export interface GrantBalanceView {
  readonly id: string;
  readonly by: string;
  readonly key: string;
  readonly at: number;
  readonly micros: number;
  readonly usedMicros: number;
  readonly leftMicros: number;
  readonly until: number;
}

export interface BalanceReport {
  readonly left: number;
  readonly residentLimit: number;
  readonly residentUsed: number;
  readonly residentFree: number;
  readonly grantTotal: number;
  readonly grantUsed: number;
  readonly grantFree: number;
  readonly grants: GrantBalanceView[];
}

export interface RecipientUsageView {
  readonly did: string;
  readonly grantTotalMicros: number;
  readonly grantUsedMicros: number;
  readonly grantLeftMicros: number;
  readonly monthlyUsedMicros: number;
  readonly liveSeconds: number;
  readonly liveMicros: number;
  readonly asyncSeconds: number;
  readonly asyncMicros: number;
  readonly aiCalls: number;
  readonly aiMicros: number;
  readonly openLanes: number;
  readonly lastUsedAt: number;
}

export interface CityOverviewReport {
  readonly monthResetsAt: number;
  readonly monthLiveSeconds: number;
  readonly monthLiveMicros: number;
  readonly monthAsyncSeconds: number;
  readonly monthAsyncMicros: number;
  readonly monthAiCalls: number;
  readonly monthAiMicros: number;
  readonly monthActiveUsers: number;
  readonly openLanes: number;
  readonly recipientUsage: RecipientUsageView[];
}

type LiveClaimResult =
  | {
      readonly ok: true;
      readonly session: string;
      readonly claimToken: string;
      readonly sessionCapS: number;
      readonly left: number;
    }
  | {
      readonly ok: false;
      readonly reason: "quota" | "gone" | "busy";
    };

type SettleResult =
  | {
      readonly ok: true;
      readonly alreadyClosed: boolean;
      readonly refundDailyCount: boolean;
      readonly sessionDay: number;
    }
  | {
      readonly ok: false;
      readonly reason: "gone";
    };

function utcDay(nowMs: number): number {
  return Math.floor(nowMs / DAY_MS);
}

function utcMonth(nowMs: number): number {
  const d = new Date(nowMs);
  return d.getUTCFullYear() * 12 + d.getUTCMonth();
}

export function nextUtcMidnightMs(nowMs: number): number {
  return (utcDay(nowMs) + 1) * DAY_MS;
}

export function nextUtcMonthMs(nowMs: number): number {
  const d = new Date(nowMs);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1);
}

function clampInt(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, Math.trunc(v)));
}

function emptyUserStats(): UserMonthStats {
  return { liveSeconds: 0, liveMicros: 0, asyncSeconds: 0, asyncMicros: 0, aiCalls: 0, aiMicros: 0, lastUsedAt: 0 };
}

function emptyMonthStats(): CityMonthStats {
  return { liveSeconds: 0, liveMicros: 0, asyncSeconds: 0, asyncMicros: 0, aiCalls: 0, aiMicros: 0, activeUsers: [], users: {} };
}

function ensureMonthStats(state: StoredLedger, month: number): CityMonthStats {
  const key = String(month);
  let stats = state.cityMonths[key];
  if (!stats) {
    stats = emptyMonthStats();
    state.cityMonths[key] = stats;
  }
  return stats;
}

function ensureUserStats(stats: CityMonthStats, asker: string): UserMonthStats {
  let u = stats.users[asker];
  if (!u) {
    u = emptyUserStats();
    stats.users[asker] = u;
  }
  return u;
}

function markActiveUser(stats: CityMonthStats, asker: string, nowMs: number): void {
  if (!asker) return;
  if (!stats.activeUsers.includes(asker) && stats.activeUsers.length < MAX_ACTIVE_USERS_TRACKED) {
    stats.activeUsers.push(asker);
  }
  if (Object.keys(stats.users).length < MAX_ACTIVE_USERS_TRACKED || stats.users[asker] !== undefined) {
    const u = ensureUserStats(stats, asker);
    if (nowMs > u.lastUsedAt) u.lastUsedAt = nowMs;
  }
}

function parseGrantSlices(raw: unknown): GrantSlice[] {
  const arr = asArray(raw);
  if (!arr) return [];
  const out: GrantSlice[] = [];
  for (const item of arr) {
    const o = asObject(item);
    if (o && typeof o.id === "string" && typeof o.until === "number" && typeof o.micros === "number" && o.micros > 0) {
      out.push({ id: o.id, until: Math.trunc(o.until), micros: Math.trunc(o.micros) });
    }
  }
  return out;
}

function parseSettledReceipt(raw: unknown): SettledSessionReceipt | null {
  const o = asObject(raw);
  if (!o || typeof o.month !== "number" || typeof o.chargedSeconds !== "number" || typeof o.residentMicros !== "number") {
    return null;
  }
  return {
    month: Math.trunc(o.month),
    chargedSeconds: Math.max(0, Math.trunc(o.chargedSeconds)),
    residentMicros: Math.max(0, Math.trunc(o.residentMicros)),
    grantSlices: parseGrantSlices(o.grantSlices),
  };
}

function parseLedger(raw: unknown): StoredLedger | undefined {
  const root = asObject(raw);
  if (!root) return undefined;
  const grantRaw = asObject(root.grantSpent) ?? {};
  const monthRaw = asObject(root.residentMonthMicros) ?? {};
  const cityMonthsRaw = asObject(root.cityMonths) ?? {};
  const sessionsRaw = asObject(root.sessions) ?? {};

  const grantSpent: Record<string, StoredGrantSpend> = {};
  for (const [k, v] of Object.entries(grantRaw)) {
    const o = asObject(v);
    if (o && typeof o.micros === "number" && Number.isFinite(o.micros) && o.micros >= 0 && typeof o.until === "number") {
      grantSpent[k] = { micros: Math.trunc(o.micros), until: Math.trunc(o.until) };
    }
  }

  const residentMonthMicros: Record<string, { month: number; micros: number }> = {};
  for (const [k, v] of Object.entries(monthRaw)) {
    const o = asObject(v);
    if (o && typeof o.month === "number" && typeof o.micros === "number" && o.micros >= 0) {
      residentMonthMicros[k] = { month: Math.trunc(o.month), micros: Math.trunc(o.micros) };
    }
  }

  const cityMonths: Record<string, CityMonthStats> = {};
  for (const [k, v] of Object.entries(cityMonthsRaw)) {
    const o = asObject(v);
    if (!o) continue;
    const rawUsers = asArray(o.activeUsers) ?? [];
    const usersRaw = asObject(o.users) ?? {};
    const users: Record<string, UserMonthStats> = {};
    for (const [did, uv] of Object.entries(usersRaw)) {
      const uo = asObject(uv);
      if (!uo || !did) continue;
      users[did] = {
        liveSeconds: typeof uo.liveSeconds === "number" && uo.liveSeconds >= 0 ? Math.trunc(uo.liveSeconds) : 0,
        liveMicros: typeof uo.liveMicros === "number" && uo.liveMicros >= 0 ? Math.trunc(uo.liveMicros) : 0,
        asyncSeconds: typeof uo.asyncSeconds === "number" && uo.asyncSeconds >= 0 ? Math.trunc(uo.asyncSeconds) : 0,
        asyncMicros: typeof uo.asyncMicros === "number" && uo.asyncMicros >= 0 ? Math.trunc(uo.asyncMicros) : 0,
        aiCalls: typeof uo.aiCalls === "number" && uo.aiCalls >= 0 ? Math.trunc(uo.aiCalls) : 0,
        aiMicros: typeof uo.aiMicros === "number" && uo.aiMicros >= 0 ? Math.trunc(uo.aiMicros) : 0,
        lastUsedAt: typeof uo.lastUsedAt === "number" && uo.lastUsedAt >= 0 ? Math.trunc(uo.lastUsedAt) : 0,
      };
    }
    cityMonths[k] = {
      liveSeconds: typeof o.liveSeconds === "number" && o.liveSeconds >= 0 ? Math.trunc(o.liveSeconds) : 0,
      liveMicros: typeof o.liveMicros === "number" && o.liveMicros >= 0 ? Math.trunc(o.liveMicros) : 0,
      asyncSeconds: typeof o.asyncSeconds === "number" && o.asyncSeconds >= 0 ? Math.trunc(o.asyncSeconds) : 0,
      asyncMicros: typeof o.asyncMicros === "number" && o.asyncMicros >= 0 ? Math.trunc(o.asyncMicros) : 0,
      aiCalls: typeof o.aiCalls === "number" && o.aiCalls >= 0 ? Math.trunc(o.aiCalls) : 0,
      aiMicros: typeof o.aiMicros === "number" && o.aiMicros >= 0 ? Math.trunc(o.aiMicros) : 0,
      activeUsers: rawUsers.filter((u): u is string => typeof u === "string").slice(0, MAX_ACTIVE_USERS_TRACKED),
      users,
    };
  }

  const sessions: Record<string, SessionState> = {};
  for (const [id, v] of Object.entries(sessionsRaw)) {
    const o = asObject(v);
    if (
      !o ||
      typeof o.asker !== "string" ||
      typeof o.day !== "number" ||
      typeof o.lanes !== "number" ||
      typeof o.reservedSeconds !== "number" ||
      typeof o.residentMicros !== "number" ||
      (o.settledSeconds !== null && typeof o.settledSeconds !== "number") ||
      typeof o.createdAt !== "number" ||
      typeof o.lastKeyAt !== "number" ||
      typeof o.keysIssued !== "number"
    ) {
      return undefined;
    }
    const createdAt = Math.trunc(o.createdAt);
    const month = typeof o.month === "number" ? Math.trunc(o.month) : utcMonth(createdAt);
    const windows = readWindows(o.windows);
    if (!windows || (windows.length && windows.reduce((sum, w) => sum + w.seconds, 0) !== o.reservedSeconds)) return;
    sessions[id] = {
      windows,
      id,
      asker: o.asker,
      month,
      day: Math.trunc(o.day),
      lanes: clampInt(o.lanes, 1, MAX_LANES),
      warm: o.warm === true,
      reservedSeconds: Math.max(0, Math.trunc(o.reservedSeconds)),
      residentMicros: Math.max(0, Math.trunc(o.residentMicros)),
      grantSlices: parseGrantSlices(o.grantSlices),
      settledSeconds: o.settledSeconds === null ? null : Math.max(0, Math.trunc(o.settledSeconds)),
      autoSettled: o.autoSettled === true,
      settledReceipt: parseSettledReceipt(o.settledReceipt),
      createdAt,
      lastKeyAt: Math.trunc(o.lastKeyAt),
      coveredUntil:
        typeof o.coveredUntil === "number"
          ? o.coveredUntil
          : createdAt + Math.floor(o.reservedSeconds / clampInt(o.lanes, 1, MAX_LANES)) * 1_000,
      keysIssued: Math.max(0, Math.trunc(o.keysIssued)),
      claims: [],
    };
  }
  const payments = readPayments(root.payments);
  if (!payments) return;
  const preparing: StoredLedger["preparing"] = {};
  for (const [id, raw] of Object.entries(asObject(root.preparing) ?? {})) {
    const hold = asObject(raw);
    if (
      !/^[0-9a-f]{24}$/.test(id) ||
      !hold ||
      typeof hold.asker !== "string" ||
      typeof hold.month !== "number" ||
      !Number.isSafeInteger(hold.month) ||
      typeof hold.audioSeconds !== "number" ||
      !Number.isSafeInteger(hold.audioSeconds) ||
      hold.audioSeconds < 1 ||
      typeof hold.residentMicros !== "number" ||
      !Number.isSafeInteger(hold.residentMicros) ||
      hold.residentMicros < 0 ||
      typeof hold.totalMicros !== "number" ||
      !Number.isSafeInteger(hold.totalMicros) ||
      hold.totalMicros <= 0
    )
      return;
    const grantSlices = parseGrantSlices(hold.grantSlices);
    if (grantSlices.reduce((sum, slice) => sum + slice.micros, hold.residentMicros) !== hold.totalMicros) return;
    preparing[id] = {
      asker: hold.asker,
      month: hold.month,
      audioSeconds: hold.audioSeconds,
      residentMicros: hold.residentMicros,
      totalMicros: hold.totalMicros,
      grantSlices,
    };
  }
  const cutover = asObject(root.cutover);
  if (root.cutover !== undefined && (cutover?.version !== 1 || typeof cutover.city !== "string" || typeof cutover.at !== "number")) return;
  return {
    grantSpent,
    residentMonthMicros,
    cityMonths,
    sessions,
    payments,
    preparing,
    ...(cutover ? { cutover: { version: 1, city: String(cutover.city), at: Number(cutover.at) } } : {}),
  };
}

function addGrantSlices(target: GrantSlice[], added: readonly GrantSlice[]): void {
  for (const slice of added) {
    if (slice.micros <= 0) continue;
    const existing = target.find((s) => s.id === slice.id);
    if (existing) existing.micros += slice.micros;
    else target.push({ id: slice.id, until: slice.until, micros: slice.micros });
  }
}

function subtractGrantSlices(target: GrantSlice[], removed: readonly GrantSlice[]): void {
  for (const slice of removed) {
    const existing = target.find((s) => s.id === slice.id);
    if (!existing) continue;
    existing.micros = Math.max(0, existing.micros - slice.micros);
  }
  for (let i = target.length - 1; i >= 0; i--) {
    if ((target[i]?.micros ?? 0) <= 0) target.splice(i, 1);
  }
}

function sortedGrants(grants: readonly ActiveGrantPurse[], nowMs: number): ActiveGrantPurse[] {
  return grants
    .filter((g) => g.until > nowMs && g.micros > 0)
    .sort((a, b) => a.until - b.until || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

function reservedThisMonth(s: SessionState, month: number) {
  if (!s.windows.length) return s.month === month ? s.residentMicros : 0;
  return s.windows.reduce((sum, w) => sum + (w.month === month ? w.residentMicros : 0), 0);
}

function applyLiveUsage(state: StoredLedger, session: SessionState, window: LiveWindow, seconds: number, reverse: boolean) {
  const { month, rate } = window;
  let left = seconds * rate;
  const sign = reverse ? -1 : 1;
  const resident = Math.min(window.residentMicros, left);
  left -= resident;
  const prev = state.residentMonthMicros[session.asker];
  if (resident && (!prev || prev.month <= month)) {
    const base = prev?.month === month ? prev.micros : 0;
    state.residentMonthMicros[session.asker] = { month, micros: Math.max(0, base + sign * resident) };
  }
  for (const g of window.grantSlices) {
    if (left <= 0) break;
    const take = Math.min(left, g.micros);
    left -= take;
    const micros = (state.grantSpent[g.id]?.micros ?? 0) + sign * take;
    if (micros <= 0) delete state.grantSpent[g.id];
    else state.grantSpent[g.id] = { micros, until: g.until };
  }
  if (seconds > 0) {
    const stats = ensureMonthStats(state, month);
    markActiveUser(stats, session.asker, session.lastKeyAt);
    const user = stats.users[session.asker];
    for (const row of user ? [stats, user] : [stats]) {
      row.liveSeconds = Math.max(0, row.liveSeconds + sign * seconds);
      row.liveMicros = Math.max(0, row.liveMicros + sign * (seconds * rate - left));
    }
  }
}

function commitSessionCharge(
  state: StoredLedger,
  session: SessionState,
  chargedSeconds: number,
  microsPerSecond: number,
  autoSettled: boolean,
) {
  const old = session.settledReceipt ?? session;
  const windows = session.windows.length
    ? session.windows
    : [
        {
          id: "",
          month: session.month,
          seconds: session.reservedSeconds,
          rate: microsPerSecond,
          residentMicros: old.residentMicros,
          grantSlices: old.grantSlices,
        },
      ];
  let remaining = chargedSeconds;
  let prior = session.autoSettled ? (session.settledSeconds ?? 0) : 0;
  for (const w of windows) {
    if (prior > 0) {
      const previous = Math.min(prior, w.seconds);
      prior -= previous;
      applyLiveUsage(state, session, w, previous, true);
    }
    const units = Math.min(remaining, w.seconds);
    remaining -= units;
    applyLiveUsage(state, session, w, units, false);
    if (w.id)
      state.payments.push({
        id: w.id,
        units,
        cost: units * w.rate,
        state: autoSettled ? "pending" : units ? "paid" : "cancelled",
      });
  }
  session.settledSeconds = chargedSeconds;
  session.autoSettled = autoSettled;
  session.settledReceipt = autoSettled
    ? { month: session.month, chargedSeconds, residentMicros: session.residentMicros, grantSlices: session.grantSlices }
    : null;
  session.residentMicros = 0;
  session.grantSlices = [];
  session.claims = [];
}

function deductPools(
  state: StoredLedger,
  asker: string,
  month: number,
  residentFree: number,
  grantOrder: ReadonlyArray<{ purse: ActiveGrantPurse; free: number }>,
  amount: number,
): { residentMicros: number; grantSlices: GrantSlice[] } {
  const residentMicros = Math.min(residentFree, amount);
  let rem = amount - residentMicros;
  const grantSlices: GrantSlice[] = [];
  for (const item of grantOrder) {
    if (rem <= 0) break;
    const take = Math.min(item.free, rem);
    if (take > 0) {
      grantSlices.push({ id: item.purse.id, until: item.purse.until, micros: take });
      rem -= take;
    }
  }
  if (residentMicros > 0) {
    const prev = state.residentMonthMicros[asker];
    const base = prev && prev.month === month ? prev.micros : 0;
    state.residentMonthMicros[asker] = { month, micros: base + residentMicros };
  }
  for (const gs of grantSlices) {
    const prev = state.grantSpent[gs.id]?.micros ?? 0;
    state.grantSpent[gs.id] = { micros: prev + gs.micros, until: gs.until };
  }
  return { residentMicros, grantSlices };
}

export class LedgerBook {
  private readonly file: StateFile<StoredLedger>;
  private readonly warn: ((message: string) => void) | undefined;
  private readonly microsPerSecondOpt: Live<number>;
  private readonly maxOpenLanesOpt: Live<number>;

  constructor(path: string, opts: LedgerOptions) {
    this.warn = opts.warn;
    this.microsPerSecondOpt = opts.microsPerSecond;
    this.maxOpenLanesOpt = opts.maxOpenLanes ?? 80;
    this.file = new StateFile<StoredLedger>(path, {
      empty: () => ({ payments: [], preparing: {}, grantSpent: {}, residentMonthMicros: {}, cityMonths: {}, sessions: {} }),
      read: parseLedger,
      ...(opts.warn ? { warn: opts.warn } : {}),
      ...(opts.now ? { now: opts.now } : {}),
    });
  }

  private budget: AiBudget | undefined;
  private version = 0;

  revision() {
    return this.version;
  }

  private save(state: StoredLedger) {
    this.version++;
    this.file.save(state);
  }

  connect(city: string, budget: AiBudget | undefined, now: number): void {
    const state = this.file.load();
    if ((budget && budget.city !== city) || (state.cutover && state.cutover.city !== city)) {
      throw new SvcFailure("busy", "ZuTalk billing belongs to a different city.");
    }
    if (budget && !state.cutover) {
      const month = utcMonth(now);
      carryMonth(budget, now, month, state.cityMonths[String(month)] ?? emptyMonthStats(), Object.values(state.sessions), this.warn);
      state.cutover = { version: 1, city, at: now };
      this.save(state);
    }
    this.budget = budget;
    if (state.cutover && !budget) this.warn?.("The shared ZuTalk ledger is unavailable. Paid requests are paused.");
    this.flush(state);
  }

  private flush(state: StoredLedger): void {
    if (!this.budget || !state.payments.length) return;
    const remaining: Payment[] = [];
    for (const payment of state.payments) {
      try {
        postPayment(this.budget, payment);
      } catch {
        remaining.push(payment);
        this.warn?.("A ZuTalk settlement is still awaiting confirmation.");
      }
    }
    if (remaining.length === state.payments.length) return;
    state.payments = remaining;
    this.save(state);
  }

  private saveLive(state: StoredLedger): void {
    this.save(state);
    this.flush(state);
  }

  shared(now: number): boolean {
    const state = this.file.load();
    return !!state.cutover && utcMonth(state.cutover.at) <= utcMonth(now);
  }

  ready(): boolean {
    return this.budget !== undefined || this.file.load().cutover === undefined;
  }

  available(asker: string, now: number, renewing = false): number {
    if (!this.budget) return this.ready() ? Infinity : 0;
    const balance = this.budget.balance(asker, now);
    const cityUsed = balance.total === undefined ? 0 : this.budget.totals(undefined, balance.month).used;
    if (
      renewing &&
      (balance.limit === 0 ||
        balance.total === 0 ||
        (balance.limit !== undefined && balance.used > balance.limit) ||
        (balance.total !== undefined && cityUsed > balance.total))
    ) {
      throw new SvcFailure("full", "The AI budget for live captions is paused.");
    }
    const city = balance.total === undefined ? Infinity : Math.max(0, balance.total - cityUsed);
    return Math.min(balance.available ?? Infinity, city);
  }

  private get microsPerSecond(): number {
    return Math.max(1, Math.trunc(readLive(this.microsPerSecondOpt)));
  }

  private get maxOpenLanes(): number {
    return readLive(this.maxOpenLanesOpt);
  }

  expireStale(nowMs: number): void {
    const state = this.file.load();
    let dirty = false;
    for (const [id, session] of Object.entries(state.sessions)) {
      if (session.settledSeconds === null && nowMs - session.lastKeyAt >= RESERVATION_TTL_MS) {
        commitSessionCharge(state, session, session.reservedSeconds, this.microsPerSecond, true);
        dirty = true;
      } else if (session.settledSeconds !== null && nowMs - session.lastKeyAt >= 7 * DAY_MS) {
        delete state.sessions[id];
        dirty = true;
      }
    }
    for (const [gid, entry] of Object.entries(state.grantSpent)) {
      if (nowMs - entry.until >= GRANT_RETENTION_MS) {
        delete state.grantSpent[gid];
        dirty = true;
      }
    }
    const curMonth = utcMonth(nowMs);
    for (const key of Object.keys(state.cityMonths)) {
      const m = Number(key);
      if (!Number.isInteger(m) || curMonth - m > 2) {
        delete state.cityMonths[key];
        dirty = true;
      }
    }
    if (dirty) this.saveLive(state);
    else this.flush(state);
  }

  private pools(
    state: StoredLedger,
    q: BalanceQuery,
  ): BalanceReport & { readonly openLanes: number; readonly grantOrder: Array<{ purse: ActiveGrantPurse; free: number }> } {
    const month = utcMonth(q.nowMs);
    const monthEntry = state.residentMonthMicros[q.asker];
    const settledMonthMicros = monthEntry && monthEntry.month === month ? monthEntry.micros : 0;
    let openResident = 0;
    let openLanes = 0;
    const openByGrant = new Map<string, number>();

    for (const s of Object.values(state.sessions)) {
      if (s.settledSeconds !== null) continue;
      openLanes += s.lanes;
      if (s.asker === q.asker) openResident += reservedThisMonth(s, month);
      for (const gs of s.grantSlices) {
        openByGrant.set(gs.id, (openByGrant.get(gs.id) ?? 0) + gs.micros);
      }
    }

    const residentLimit = q.isResident ? Math.max(0, Math.trunc(q.residentMonthlyMicros)) : 0;
    const residentUsed = Math.min(residentLimit, settledMonthMicros + openResident);
    const residentFree = Math.max(0, residentLimit - settledMonthMicros - openResident);

    const ordered = sortedGrants(q.grants, q.nowMs);
    const grants: GrantBalanceView[] = [];
    const grantOrder: Array<{ purse: ActiveGrantPurse; free: number }> = [];
    let grantTotal = 0;
    let grantUsed = 0;
    let grantFree = 0;

    for (const purse of ordered) {
      const spent = state.grantSpent[purse.id]?.micros ?? 0;
      const open = openByGrant.get(purse.id) ?? 0;
      const used = Math.min(purse.micros, spent + open);
      const free = Math.max(0, purse.micros - spent - open);
      grantTotal += purse.micros;
      grantUsed += used;
      grantFree += free;
      grants.push({
        id: purse.id,
        by: purse.by,
        key: purse.key,
        at: purse.at,
        micros: purse.micros,
        usedMicros: used,
        leftMicros: free,
        until: purse.until,
      });
      if (free > 0) grantOrder.push({ purse, free });
    }

    return {
      left: residentFree + grantFree,
      residentLimit,
      residentUsed,
      residentFree,
      grantTotal,
      grantUsed,
      grantFree,
      grants,
      openLanes,
      grantOrder,
    };
  }

  balance(q: BalanceQuery): BalanceReport {
    this.expireStale(q.nowMs);
    const state = this.file.load();
    const { openLanes: _lanes, grantOrder: _order, ...report } = this.pools(state, q);
    return report;
  }

  hasOpenLive(asker: string, nowMs: number): boolean {
    this.expireStale(nowMs);
    const state = this.file.load();
    return Object.values(state.sessions).some((s) => s.asker === asker && s.settledSeconds === null);
  }

  releaseIdleWarm(asker: string, nowMs: number): number {
    this.expireStale(nowMs);
    const state = this.file.load();
    const today = utcDay(nowMs);
    let dirty = false;
    let refundDaily = 0;
    for (const s of Object.values(state.sessions)) {
      if (s.asker !== asker || s.settledSeconds !== null || !s.warm || s.windows.some((w) => w.id)) continue;
      if (s.day === today && s.keysIssued <= s.lanes) refundDaily += 1;
      commitSessionCharge(state, s, 0, this.microsPerSecond, false);
      dirty = true;
    }
    if (dirty) this.saveLive(state);
    return refundDaily;
  }

  refundableLiveMicros(asker: string, nowMs: number): number {
    this.expireStale(nowMs);
    const state = this.file.load();
    let refundable = 0;
    for (const s of Object.values(state.sessions)) {
      if (s.asker !== asker || s.settledSeconds !== null) continue;
      const reservedMicros = s.residentMicros + s.grantSlices.reduce((sum, g) => sum + g.micros, 0);
      const elapsedLaneSeconds = Math.max(0, Math.floor((nowMs - s.createdAt) / 1_000)) * s.lanes;
      const consumedMicros = elapsedLaneSeconds * this.microsPerSecond;
      refundable += Math.max(0, reservedMicros - consumedMicros);
    }
    return refundable;
  }

  chargeAsync(q: BalanceQuery, audioSeconds: number, asyncMicrosPerSecond: number, job?: string): AsyncChargeReceipt | undefined {
    this.expireStale(q.nowMs);
    const state = this.file.load();
    const { residentFree, grantFree, grantOrder } = this.pools(state, q);
    const secs = Math.max(1, Math.trunc(audioSeconds));
    const rate = Math.max(1, Math.trunc(asyncMicrosPerSecond));
    const cost = secs * rate;
    if (residentFree + grantFree < cost) return undefined;

    const month = utcMonth(q.nowMs);
    const { residentMicros, grantSlices } = deductPools(state, q.asker, month, residentFree, grantOrder, cost);
    const stats = ensureMonthStats(state, month);
    stats.asyncSeconds += secs;
    stats.asyncMicros += cost;
    markActiveUser(stats, q.asker, q.nowMs);
    const u = stats.users[q.asker];
    if (u) {
      u.asyncSeconds += secs;
      u.asyncMicros += cost;
    }

    const receipt = {
      month,
      audioSeconds: secs,
      totalMicros: cost,
      residentMicros,
      grantSlices,
    };
    if (job) state.preparing[job] = { ...receipt, asker: q.asker };
    this.save(state);
    return receipt;
  }

  submitted(job: string): void {
    const state = this.file.load();
    if (!state.preparing[job]) return;
    delete state.preparing[job];
    this.save(state);
  }

  cancelUpload(job: string): void {
    const state = this.file.load();
    const hold = state.preparing[job];
    if (!hold) return;
    if (!this.ready()) throw new SvcFailure("busy");
    if (this.budget) {
      const calls = this.budget.history(hold.asker, { task: job }).items;
      for (const call of calls) {
        if (call.service !== "zutalk" || call.purpose !== "transcription" || call.state === "settled") throw new SvcFailure("busy");
        if (call.state !== "void") this.budget.settle(call.id, { cost: 0, source: "waived", failed: true });
      }
    }
    delete state.preparing[job];
    this.refund(hold.asker, hold, hold.audioSeconds);
  }

  refundAsync(asker: string, receipt: AsyncChargeReceipt, usedSeconds = 0): void {
    const seconds = receipt.audioSeconds - clampInt(usedSeconds, 0, receipt.audioSeconds);
    if (seconds <= 0) return;
    const totalMicros = seconds * (receipt.totalMicros / receipt.audioSeconds);
    let left = totalMicros;
    const grantSlices: GrantSlice[] = [];
    for (const g of [...receipt.grantSlices].reverse()) {
      if (left <= 0) break;
      const micros = Math.min(left, g.micros);
      grantSlices.push({ ...g, micros });
      left -= micros;
    }
    this.refund(asker, { month: receipt.month, residentMicros: left, totalMicros, grantSlices }, seconds);
  }

  refundAi(asker: string, receipt: AiChargeReceipt): void {
    this.refund(asker, receipt);
  }

  private refund(asker: string, receipt: AiChargeReceipt, seconds?: number): void {
    const state = this.file.load();
    if (receipt.residentMicros > 0) {
      const entry = state.residentMonthMicros[asker];
      if (entry && entry.month === receipt.month) {
        entry.micros = Math.max(0, entry.micros - receipt.residentMicros);
      }
    }
    for (const gs of receipt.grantSlices) {
      const entry = state.grantSpent[gs.id];
      if (entry) {
        entry.micros = Math.max(0, entry.micros - gs.micros);
        if (entry.micros === 0) delete state.grantSpent[gs.id];
      }
    }
    const stats = state.cityMonths[String(receipt.month)];
    if (stats) {
      const u = stats.users[asker];
      for (const row of u ? [stats, u] : [stats]) {
        if (seconds === undefined) {
          row.aiCalls = Math.max(0, row.aiCalls - 1);
          row.aiMicros = Math.max(0, row.aiMicros - receipt.totalMicros);
        } else {
          row.asyncSeconds = Math.max(0, row.asyncSeconds - seconds);
          row.asyncMicros = Math.max(0, row.asyncMicros - receipt.totalMicros);
        }
      }
    }
    this.save(state);
  }

  chargeAi(q: BalanceQuery, micros: number): AiChargeReceipt {
    this.expireStale(q.nowMs);
    const state = this.file.load();
    const { residentFree, grantFree, grantOrder } = this.pools(state, q);
    const availableLeft = residentFree + grantFree;
    const want = Math.max(0, Math.trunc(micros));
    const actual = Math.min(availableLeft, want);
    const month = utcMonth(q.nowMs);
    const { residentMicros, grantSlices } =
      actual > 0
        ? deductPools(state, q.asker, month, residentFree, grantOrder, actual)
        : { residentMicros: 0, grantSlices: [] as GrantSlice[] };
    const stats = ensureMonthStats(state, month);
    stats.aiCalls += 1;
    stats.aiMicros += actual;
    markActiveUser(stats, q.asker, q.nowMs);
    const u = stats.users[q.asker];
    if (u) {
      u.aiCalls += 1;
      u.aiMicros += actual;
    }
    this.save(state);
    return {
      month,
      totalMicros: actual,
      residentMicros,
      grantSlices,
    };
  }

  overview(opts: {
    readonly allActiveGrants: readonly ActiveGrantPurse[];
    readonly residentMonthlyMicros: number;
    readonly nowMs: number;
  }): CityOverviewReport {
    this.expireStale(opts.nowMs);
    const state = this.file.load();
    const month = utcMonth(opts.nowMs);
    const stats = state.cityMonths[String(month)] ?? emptyMonthStats();

    let openLanes = 0;
    const openResidentByDid = new Map<string, number>();
    const openLanesByDid = new Map<string, number>();
    const openByGrant = new Map<string, number>();
    for (const s of Object.values(state.sessions)) {
      if (s.settledSeconds !== null) continue;
      openLanes += s.lanes;
      if (!s.warm) {
        openLanesByDid.set(s.asker, (openLanesByDid.get(s.asker) ?? 0) + s.lanes);
      }
      const reserved = reservedThisMonth(s, month);
      if (reserved > 0) {
        openResidentByDid.set(s.asker, (openResidentByDid.get(s.asker) ?? 0) + reserved);
      }
      for (const gs of s.grantSlices) {
        openByGrant.set(gs.id, (openByGrant.get(gs.id) ?? 0) + gs.micros);
      }
    }

    const dids = new Set<string>();
    const grantsByDid = new Map<string, ActiveGrantPurse[]>();
    for (const g of opts.allActiveGrants) {
      if (g.until <= opts.nowMs || g.micros <= 0) continue;
      dids.add(g.to);
      const list = grantsByDid.get(g.to);
      if (list) list.push(g);
      else grantsByDid.set(g.to, [g]);
    }
    for (const [did, entry] of Object.entries(state.residentMonthMicros)) {
      if (entry.month === month && entry.micros > 0) dids.add(did);
    }
    for (const did of Object.keys(stats.users)) dids.add(did);
    for (const did of openResidentByDid.keys()) dids.add(did);
    for (const did of openLanesByDid.keys()) dids.add(did);

    const resCap = Math.max(0, Math.trunc(opts.residentMonthlyMicros));
    const recipientUsage: RecipientUsageView[] = [];
    for (const did of [...dids].sort()) {
      const settledRes = state.residentMonthMicros[did]?.month === month ? (state.residentMonthMicros[did]?.micros ?? 0) : 0;
      const openRes = openResidentByDid.get(did) ?? 0;
      const monthlyUsedMicros = Math.min(resCap > 0 ? resCap : settledRes + openRes, settledRes + openRes);
      let grantTotalMicros = 0;
      let grantUsedMicros = 0;
      let grantLeftMicros = 0;
      for (const g of grantsByDid.get(did) ?? []) {
        const spent = state.grantSpent[g.id]?.micros ?? 0;
        const open = openByGrant.get(g.id) ?? 0;
        const used = Math.min(g.micros, spent + open);
        const free = Math.max(0, g.micros - spent - open);
        grantTotalMicros += g.micros;
        grantUsedMicros += used;
        grantLeftMicros += free;
      }
      const u = stats.users[did];
      const liveSeconds = u?.liveSeconds ?? 0;
      const liveMicros = u?.liveMicros ?? 0;
      const asyncSeconds = u?.asyncSeconds ?? 0;
      const asyncMicros = u?.asyncMicros ?? 0;
      const aiCalls = u?.aiCalls ?? 0;
      const aiMicros = u?.aiMicros ?? 0;
      const userOpenLanes = openLanesByDid.get(did) ?? 0;
      const lastUsedAt = u?.lastUsedAt ?? 0;
      if (
        grantTotalMicros > 0 ||
        monthlyUsedMicros > 0 ||
        liveSeconds > 0 ||
        asyncSeconds > 0 ||
        aiCalls > 0 ||
        aiMicros > 0 ||
        userOpenLanes > 0
      ) {
        recipientUsage.push({
          did,
          grantTotalMicros,
          grantUsedMicros,
          grantLeftMicros,
          monthlyUsedMicros,
          liveSeconds,
          liveMicros,
          asyncSeconds,
          asyncMicros,
          aiCalls,
          aiMicros,
          openLanes: userOpenLanes,
          lastUsedAt,
        });
      }
    }

    return {
      monthResetsAt: nextUtcMonthMs(opts.nowMs),
      monthLiveSeconds: stats.liveSeconds,
      monthLiveMicros: stats.liveMicros,
      monthAsyncSeconds: stats.asyncSeconds,
      monthAsyncMicros: stats.asyncMicros,
      monthAiCalls: stats.aiCalls,
      monthAiMicros: stats.aiMicros,
      monthActiveUsers: stats.activeUsers.length,
      openLanes,
      recipientUsage,
    };
  }

  reserveLive(input: ReserveLiveInput): LiveClaimResult {
    this.expireStale(input.nowMs);
    const state = this.file.load();
    const count = clampInt(input.count, 1, MAX_LANES);
    const lanes = Math.max(count, clampInt(input.lanes, 1, MAX_LANES));
    const warm = input.warm === true;
    const { residentFree, grantFree, openLanes, grantOrder } = this.pools(state, input);
    if (openLanes + lanes > this.maxOpenLanes) return { ok: false, reason: "busy" };

    const shared = this.available(input.asker, input.nowMs);
    if (shared < this.microsPerSecond * lanes) throw new SvcFailure("full", "Not enough AI budget for live captions.");
    const freeMicros = Math.min(shared, residentFree + grantFree);
    const freeSeconds = Math.floor(freeMicros / this.microsPerSecond);
    const windowS = warm ? WARM_WINDOW_S : STREAM_WINDOW_S;
    const wantedSeconds = windowS * lanes;
    let reservedSeconds = Math.min(wantedSeconds, freeSeconds);
    reservedSeconds -= reservedSeconds % lanes;
    if (reservedSeconds < lanes) return { ok: false, reason: "quota" };

    const costMicros = reservedSeconds * this.microsPerSecond;
    const fromResident = Math.min(residentFree, costMicros);
    let rem = costMicros - fromResident;
    const grantSlices: GrantSlice[] = [];
    for (const item of grantOrder) {
      if (rem <= 0) break;
      const take = Math.min(item.free, rem);
      if (take > 0) {
        grantSlices.push({ id: item.purse.id, until: item.purse.until, micros: take });
        rem -= take;
      }
    }

    const sessionId = randomBytes(16).toString("hex");
    const claimToken = randomBytes(12).toString("hex");

    const window = holdLive(
      this.budget,
      input.asker,
      sessionId,
      claimToken,
      {
        seconds: reservedSeconds,
        month: utcMonth(input.nowMs),
        rate: this.microsPerSecond,
        residentMicros: fromResident,
        grantSlices,
      },
      false,
    );
    state.sessions[sessionId] = {
      windows: [window],
      coveredUntil: input.nowMs + (reservedSeconds / lanes) * 1_000,
      id: sessionId,
      asker: input.asker,
      month: utcMonth(input.nowMs),
      day: utcDay(input.nowMs),
      lanes,
      warm,
      reservedSeconds,
      residentMicros: fromResident,
      grantSlices: grantSlices.map((g) => ({ ...g })),
      settledSeconds: null,
      autoSettled: false,
      settledReceipt: null,
      createdAt: input.nowMs,
      lastKeyAt: input.nowMs,
      keysIssued: count,
      claims: [
        {
          token: claimToken,
          addedSeconds: reservedSeconds,
          addedResidentMicros: fromResident,
          addedGrantSlices: grantSlices.map((g) => ({ ...g })),
          keysCount: count,
          prevLastKeyAt: input.nowMs,
        },
      ],
    };
    this.save(state);
    const sessionCapS = Math.min(SONIOX_MAX_SESSION_S, Math.floor(reservedSeconds / lanes));
    return {
      ok: true,
      session: sessionId,
      claimToken,
      sessionCapS,
      left: freeMicros - costMicros,
    };
  }

  extendLive(input: ExtendLiveInput): LiveClaimResult {
    this.expireStale(input.nowMs);
    const state = this.file.load();
    const session = state.sessions[input.sessionId];
    if (!session || session.asker !== input.asker || session.settledSeconds !== null || !session.reservedSeconds) {
      return { ok: false, reason: "gone" };
    }
    const count = clampInt(input.count, 1, MAX_LANES);
    const budget = Math.max(SESSION_KEY_FLOOR, KEYS_PER_LANE * session.lanes);
    if (count > session.lanes || session.keysIssued + count > budget) {
      return { ok: false, reason: "quota" };
    }

    const { residentFree, grantFree, grantOrder } = this.pools(state, input);
    const shared = this.available(input.asker, input.nowMs, true);
    const availResident = session.month === utcMonth(input.nowMs) || session.windows.length ? residentFree : 0;
    const coveredS = Math.max(0, Math.floor((session.coveredUntil - input.nowMs) / 1_000));
    const freeSeconds = Math.floor(Math.min(availResident + grantFree, shared) / this.microsPerSecond);
    const extraS = Math.max(0, Math.min(STREAM_WINDOW_S - coveredS, Math.floor(freeSeconds / session.lanes)));
    const streamSeconds = Math.min(SONIOX_MAX_SESSION_S, coveredS + extraS);
    if (streamSeconds <= 0) {
      if (shared < session.lanes * this.microsPerSecond) throw new SvcFailure("full", "Not enough AI budget to extend live captions.");
      return { ok: false, reason: "quota" };
    }

    const prevLastKeyAt = session.lastKeyAt;
    const claimToken = randomBytes(12).toString("hex");
    const addedSeconds = extraS * session.lanes;
    const addMicros = addedSeconds * this.microsPerSecond;
    const addedResidentMicros = Math.min(availResident, addMicros);
    const addedGrantSlices: GrantSlice[] = [];
    if (addedSeconds > 0) {
      let rem = addMicros - addedResidentMicros;
      for (const item of grantOrder) {
        if (rem <= 0) break;
        const take = Math.min(item.free, rem);
        if (take > 0) {
          addedGrantSlices.push({ id: item.purse.id, until: item.purse.until, micros: take });
          rem -= take;
        }
      }
      if (!session.windows.length) {
        const original = session.residentMicros + session.grantSlices.reduce((sum, g) => sum + g.micros, 0);
        const rate = original / session.reservedSeconds;
        if (!Number.isSafeInteger(rate) || rate <= 0) throw new SvcFailure("busy", "The original live rate needs review.");
        session.windows.push({
          id: "",
          seconds: session.reservedSeconds,
          month: session.month,
          rate,
          residentMicros: session.residentMicros,
          grantSlices: session.grantSlices.map((g) => ({ ...g })),
        });
      }
      session.windows.push(
        holdLive(
          this.budget,
          input.asker,
          session.id,
          claimToken,
          {
            seconds: addedSeconds,
            month: utcMonth(input.nowMs),
            rate: this.microsPerSecond,
            residentMicros: addedResidentMicros,
            grantSlices: addedGrantSlices,
          },
          true,
        ),
      );
      session.coveredUntil = Math.max(session.coveredUntil, input.nowMs) + extraS * 1_000;
      session.reservedSeconds += addedSeconds;
      session.residentMicros += addedResidentMicros;
      addGrantSlices(session.grantSlices, addedGrantSlices);
    }
    session.keysIssued += count;
    session.lastKeyAt = input.nowMs;
    session.claims.push({
      token: claimToken,
      addedSeconds,
      addedResidentMicros,
      addedGrantSlices,
      keysCount: count,
      prevLastKeyAt,
    });
    this.save(state);
    const addedGrantTotal = addedGrantSlices.reduce((sum, g) => sum + g.micros, 0);
    return {
      ok: true,
      session: session.id,
      claimToken,
      sessionCapS: streamSeconds,
      left: Math.min(shared, residentFree + grantFree) - addedResidentMicros - addedGrantTotal,
    };
  }

  rollbackClaim(sessionId: string, claimToken: string): void {
    const state = this.file.load();
    const session = state.sessions[sessionId];
    if (!session || session.settledSeconds !== null) return;
    const idx = session.claims.findIndex((c) => c.token === claimToken);
    if (idx < 0) return;
    const claim = session.claims[idx];
    if (!claim) return;
    if (claim.addedSeconds > 0) {
      const laterWindows = session.claims.slice(idx + 1).filter((c) => c.addedSeconds > 0).length;
      const [window] = session.windows.splice(session.windows.length - laterWindows - 1, 1);
      if (window?.id) state.payments.push({ id: window.id, state: "failed", cost: 0, units: 0 });
    }
    session.claims.splice(idx, 1);
    if (session.reservedSeconds <= claim.addedSeconds) {
      delete state.sessions[sessionId];
    } else {
      session.reservedSeconds = Math.max(0, session.reservedSeconds - claim.addedSeconds);
      session.residentMicros = Math.max(0, session.residentMicros - claim.addedResidentMicros);
      subtractGrantSlices(session.grantSlices, claim.addedGrantSlices);
      session.keysIssued = Math.max(0, session.keysIssued - claim.keysCount);
      if (idx === session.claims.length) session.lastKeyAt = claim.prevLastKeyAt;
      session.coveredUntil -= (claim.addedSeconds / session.lanes) * 1_000;
    }
    this.saveLive(state);
  }

  settleSession(asker: string, sessionId: string, usedSeconds: number, nowMs: number): SettleResult {
    this.expireStale(nowMs);
    const state = this.file.load();
    const session = state.sessions[sessionId];
    if (!session || session.asker !== asker) return { ok: false, reason: "gone" };

    if (session.settledSeconds !== null) {
      if (!session.autoSettled || !session.settledReceipt) {
        return { ok: true, alreadyClosed: true, refundDailyCount: false, sessionDay: session.day };
      }
      const actualSeconds = clampInt(usedSeconds, 0, session.settledReceipt.chargedSeconds);
      commitSessionCharge(state, session, actualSeconds, this.microsPerSecond, false);
      this.saveLive(state);
      return {
        ok: true,
        alreadyClosed: false,
        refundDailyCount: actualSeconds === 0 && session.keysIssued <= session.lanes,
        sessionDay: session.day,
      };
    }

    const chargedSeconds = clampInt(usedSeconds, 0, session.reservedSeconds);
    commitSessionCharge(state, session, chargedSeconds, this.microsPerSecond, false);
    this.saveLive(state);
    return {
      ok: true,
      alreadyClosed: false,
      refundDailyCount: chargedSeconds === 0 && session.keysIssued <= session.lanes,
      sessionDay: session.day,
    };
  }
}
