import { randomBytes } from "node:crypto";
import { asObject, StateFile } from "@pol/svc-kit";

const DAY_MS = 86_400_000;
const STREAM_WINDOW_S = 3 * 3_600;
const SONIOX_MAX_SESSION_S = 5 * 3_600;
const RESERVATION_TTL_MS = 6 * 3_600_000;
const MAX_LANES = 4;
const KEYS_PER_LANE = 256;
const SESSION_KEY_FLOOR = 16;

interface ClaimEntry {
  readonly token: string;
  readonly addedSeconds: number;
  readonly addedResidentMicros: number;
  readonly addedGrantMicros: number;
  readonly keysCount: number;
  readonly createdSession: boolean;
  readonly prevLastKeyAt: number;
}

interface SessionState {
  readonly id: string;
  readonly asker: string;
  readonly day: number;
  readonly lanes: number;
  reservedSeconds: number;
  residentMicros: number;
  grantMicros: number;
  settledSeconds: number | null;
  readonly createdAt: number;
  lastKeyAt: number;
  keysIssued: number;
  claims: ClaimEntry[];
}

interface StoredLedger {
  spentGrantMicros: Record<string, number>;
  residentDayMicros: Record<string, { day: number; micros: number }>;
  sessions: Record<string, SessionState>;
}

interface LedgerOptions {
  readonly microsPerSecond: number;
  readonly maxOpenLanes?: number;
  readonly now?: () => number;
  readonly warn?: (message: string) => void;
}

interface BalanceQuery {
  readonly asker: string;
  readonly isResident: boolean;
  readonly activeGrantMicros: number;
  readonly residentDailyMicros: number;
  readonly nowMs: number;
}

interface ReserveLiveInput extends BalanceQuery {
  readonly lanes: number;
  readonly count: number;
}

interface ExtendLiveInput extends BalanceQuery {
  readonly sessionId: string;
  readonly count: number;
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
    }
  | {
      readonly ok: false;
      readonly reason: "gone";
    };

function utcDay(nowMs: number): number {
  return Math.floor(nowMs / DAY_MS);
}

/** Next UTC midnight epoch timestamp in milliseconds after `nowMs`. */
export function nextUtcMidnightMs(nowMs: number): number {
  return (utcDay(nowMs) + 1) * DAY_MS;
}

function clampInt(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, Math.trunc(v)));
}

function parseLedger(raw: unknown): StoredLedger | undefined {
  const root = asObject(raw);
  if (!root) return undefined;
  const spentRaw = asObject(root.spentGrantMicros) ?? {};
  const dayRaw = asObject(root.residentDayMicros) ?? {};
  const sessionsRaw = asObject(root.sessions) ?? {};

  const spentGrantMicros: Record<string, number> = {};
  for (const [k, v] of Object.entries(spentRaw)) {
    if (typeof v === "number" && Number.isFinite(v) && v >= 0) spentGrantMicros[k] = Math.trunc(v);
  }

  const residentDayMicros: Record<string, { day: number; micros: number }> = {};
  for (const [k, v] of Object.entries(dayRaw)) {
    const o = asObject(v);
    if (o && typeof o.day === "number" && typeof o.micros === "number" && o.micros >= 0) {
      residentDayMicros[k] = { day: Math.trunc(o.day), micros: Math.trunc(o.micros) };
    }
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
      typeof o.grantMicros !== "number" ||
      (o.settledSeconds !== null && typeof o.settledSeconds !== "number") ||
      typeof o.createdAt !== "number" ||
      typeof o.lastKeyAt !== "number" ||
      typeof o.keysIssued !== "number"
    ) {
      return undefined;
    }
    sessions[id] = {
      id,
      asker: o.asker,
      day: Math.trunc(o.day),
      lanes: clampInt(o.lanes, 1, MAX_LANES),
      reservedSeconds: Math.max(0, Math.trunc(o.reservedSeconds)),
      residentMicros: Math.max(0, Math.trunc(o.residentMicros)),
      grantMicros: Math.max(0, Math.trunc(o.grantMicros)),
      settledSeconds: o.settledSeconds === null ? null : Math.max(0, Math.trunc(o.settledSeconds)),
      createdAt: Math.trunc(o.createdAt),
      lastKeyAt: Math.trunc(o.lastKeyAt),
      keysIssued: Math.max(0, Math.trunc(o.keysIssued)),
      claims: [],
    };
  }
  return { spentGrantMicros, residentDayMicros, sessions };
}

/** Persistent quota and realtime-session reservation book backed by `@pol/svc-kit` `StateFile`. */
export class LedgerBook {
  private readonly file: StateFile<StoredLedger>;
  private readonly microsPerSecond: number;
  private readonly maxOpenLanes: number;

  constructor(path: string, opts: LedgerOptions) {
    this.microsPerSecond = Math.max(1, Math.trunc(opts.microsPerSecond));
    this.maxOpenLanes = opts.maxOpenLanes ?? 32;
    this.file = new StateFile<StoredLedger>(path, {
      empty: () => ({ spentGrantMicros: {}, residentDayMicros: {}, sessions: {} }),
      read: parseLedger,
      ...(opts.warn ? { warn: opts.warn } : {}),
      ...(opts.now ? { now: opts.now } : {}),
    });
  }

  /** Sweeps unsettled sessions idle past the 6-hour reservation TTL and prunes closed history older than 7 days. */
  expireStale(nowMs: number): void {
    const state = this.file.load();
    let dirty = false;
    for (const [id, session] of Object.entries(state.sessions)) {
      if (session.settledSeconds === null && nowMs - session.lastKeyAt >= RESERVATION_TTL_MS) {
        session.settledSeconds = 0;
        session.residentMicros = 0;
        session.grantMicros = 0;
        session.claims = [];
        dirty = true;
      } else if (session.settledSeconds !== null && nowMs - session.lastKeyAt >= 7 * DAY_MS) {
        delete state.sessions[id];
        dirty = true;
      }
    }
    if (dirty) this.file.save(state);
  }

  private pools(state: StoredLedger, q: BalanceQuery): { residentFree: number; grantFree: number; openLanes: number } {
    const day = utcDay(q.nowMs);
    const dayEntry = state.residentDayMicros[q.asker];
    const settledDayMicros = dayEntry && dayEntry.day === day ? dayEntry.micros : 0;
    let openResident = 0;
    let openGrant = 0;
    let openLanes = 0;
    for (const s of Object.values(state.sessions)) {
      if (s.settledSeconds !== null) continue;
      openLanes += s.lanes;
      if (s.asker !== q.asker) continue;
      if (s.day === day) openResident += s.residentMicros;
      openGrant += s.grantMicros;
    }
    const residentFree = q.isResident ? Math.max(0, q.residentDailyMicros - settledDayMicros - openResident) : 0;
    const spentGrant = state.spentGrantMicros[q.asker] ?? 0;
    const grantFree = Math.max(0, q.activeGrantMicros - spentGrant - openGrant);
    return { residentFree, grantFree, openLanes };
  }

  /** Computes remaining micro-dollars available to `asker`. */
  balance(q: BalanceQuery): { left: number; residentFree: number; grantFree: number } {
    this.expireStale(q.nowMs);
    const state = this.file.load();
    const { residentFree, grantFree } = this.pools(state, q);
    return { left: residentFree + grantFree, residentFree, grantFree };
  }

  /** Charges a fixed micro-dollar slice (for whole-recording async transcription) against resident base then grants. */
  chargeFixed(q: BalanceQuery, micros: number): boolean {
    this.expireStale(q.nowMs);
    const state = this.file.load();
    const { residentFree, grantFree } = this.pools(state, q);
    const cost = Math.max(0, Math.trunc(micros));
    if (residentFree + grantFree < cost) return false;
    const takeResident = Math.min(residentFree, cost);
    const takeGrant = cost - takeResident;
    const day = utcDay(q.nowMs);
    if (takeResident > 0) {
      const prev = state.residentDayMicros[q.asker];
      const base = prev && prev.day === day ? prev.micros : 0;
      state.residentDayMicros[q.asker] = { day, micros: base + takeResident };
    }
    if (takeGrant > 0) {
      state.spentGrantMicros[q.asker] = (state.spentGrantMicros[q.asker] ?? 0) + takeGrant;
    }
    this.file.save(state);
    return true;
  }

  /** Refunds a fixed micro-dollar slice after an upstream failure. */
  refundFixed(asker: string, micros: number, nowMs: number): void {
    const state = this.file.load();
    let leftToRefund = Math.max(0, Math.trunc(micros));
    const spentGrant = state.spentGrantMicros[asker] ?? 0;
    const refundGrant = Math.min(spentGrant, leftToRefund);
    if (refundGrant > 0) {
      state.spentGrantMicros[asker] = spentGrant - refundGrant;
      leftToRefund -= refundGrant;
    }
    const day = utcDay(nowMs);
    const dayEntry = state.residentDayMicros[asker];
    if (leftToRefund > 0 && dayEntry && dayEntry.day === day) {
      dayEntry.micros = Math.max(0, dayEntry.micros - leftToRefund);
    }
    this.file.save(state);
  }

  /** Opens a new realtime session reservation and claims `count` key slots. */
  reserveLive(input: ReserveLiveInput): LiveClaimResult {
    this.expireStale(input.nowMs);
    const state = this.file.load();
    const lanes = clampInt(input.lanes, 1, MAX_LANES);
    const count = clampInt(input.count, 1, MAX_LANES);
    const { residentFree, grantFree, openLanes } = this.pools(state, input);
    if (openLanes + lanes > this.maxOpenLanes) return { ok: false, reason: "busy" };

    const freeMicros = residentFree + grantFree;
    const freeSeconds = Math.floor(freeMicros / this.microsPerSecond);
    const wantedSeconds = STREAM_WINDOW_S * lanes;
    let reservedSeconds = Math.min(wantedSeconds, freeSeconds);
    reservedSeconds -= reservedSeconds % lanes;
    if (reservedSeconds < lanes) return { ok: false, reason: "quota" };

    const costMicros = reservedSeconds * this.microsPerSecond;
    const fromResident = Math.min(residentFree, costMicros);
    const fromGrant = costMicros - fromResident;
    const sessionId = randomBytes(16).toString("hex");
    const claimToken = randomBytes(12).toString("hex");

    state.sessions[sessionId] = {
      id: sessionId,
      asker: input.asker,
      day: utcDay(input.nowMs),
      lanes,
      reservedSeconds,
      residentMicros: fromResident,
      grantMicros: fromGrant,
      settledSeconds: null,
      createdAt: input.nowMs,
      lastKeyAt: input.nowMs,
      keysIssued: count,
      claims: [
        {
          token: claimToken,
          addedSeconds: reservedSeconds,
          addedResidentMicros: fromResident,
          addedGrantMicros: fromGrant,
          keysCount: count,
          createdSession: true,
          prevLastKeyAt: input.nowMs,
        },
      ],
    };
    this.file.save(state);
    const sessionCapS = Math.min(SONIOX_MAX_SESSION_S, Math.floor(reservedSeconds / lanes));
    return {
      ok: true,
      session: sessionId,
      claimToken,
      sessionCapS,
      left: freeMicros - costMicros,
    };
  }

  /** Extends an open realtime session window and claims `count` reconnect/rollover key slots. */
  extendLive(input: ExtendLiveInput): LiveClaimResult {
    this.expireStale(input.nowMs);
    const state = this.file.load();
    const session = state.sessions[input.sessionId];
    if (!session || session.asker !== input.asker || session.settledSeconds !== null) {
      return { ok: false, reason: "gone" };
    }
    const count = clampInt(input.count, 1, MAX_LANES);
    const budget = Math.max(SESSION_KEY_FLOOR, KEYS_PER_LANE * session.lanes);
    if (session.keysIssued + count > budget) {
      return { ok: false, reason: "quota" };
    }

    const { residentFree, grantFree } = this.pools(state, input);
    const elapsedS = Math.max(0, Math.ceil((input.nowMs - session.createdAt) / 1_000));
    let coveredS = Math.floor(session.reservedSeconds / session.lanes);
    const wantedS = elapsedS + STREAM_WINDOW_S;
    let addedSeconds = 0;
    let addedResidentMicros = 0;
    let addedGrantMicros = 0;

    if (coveredS < wantedS) {
      const freeSeconds = Math.floor((residentFree + grantFree) / this.microsPerSecond);
      addedSeconds = Math.min(session.lanes * (wantedS - coveredS), freeSeconds);
      addedSeconds -= addedSeconds % session.lanes;
      if (addedSeconds > 0) {
        const addMicros = addedSeconds * this.microsPerSecond;
        const sameDay = session.day === utcDay(input.nowMs);
        addedResidentMicros = sameDay ? Math.min(residentFree, addMicros) : 0;
        addedGrantMicros = addMicros - addedResidentMicros;
        session.reservedSeconds += addedSeconds;
        session.residentMicros += addedResidentMicros;
        session.grantMicros += addedGrantMicros;
        coveredS = Math.floor(session.reservedSeconds / session.lanes);
      }
    }

    const streamSeconds = Math.min(SONIOX_MAX_SESSION_S, coveredS - elapsedS);
    if (streamSeconds <= 0) {
      if (addedSeconds > 0) {
        session.reservedSeconds -= addedSeconds;
        session.residentMicros -= addedResidentMicros;
        session.grantMicros -= addedGrantMicros;
      }
      return { ok: false, reason: "quota" };
    }

    const prevLastKeyAt = session.lastKeyAt;
    const claimToken = randomBytes(12).toString("hex");
    session.keysIssued += count;
    session.lastKeyAt = input.nowMs;
    session.claims.push({
      token: claimToken,
      addedSeconds,
      addedResidentMicros,
      addedGrantMicros,
      keysCount: count,
      createdSession: false,
      prevLastKeyAt,
    });
    this.file.save(state);
    return {
      ok: true,
      session: session.id,
      claimToken,
      sessionCapS: streamSeconds,
      left: residentFree + grantFree - addedResidentMicros - addedGrantMicros,
    };
  }

  /** Undoes an uncommitted key claim when upstream Soniox temporary-key minting fails. */
  rollbackClaim(sessionId: string, claimToken: string): void {
    const state = this.file.load();
    const session = state.sessions[sessionId];
    if (!session || session.settledSeconds !== null) return;
    const idx = session.claims.findIndex((c) => c.token === claimToken);
    if (idx < 0) return;
    const claim = session.claims[idx];
    if (!claim) return;
    session.claims.splice(idx, 1);
    if (claim.createdSession && session.claims.length === 0) {
      delete state.sessions[sessionId];
    } else {
      session.reservedSeconds = Math.max(0, session.reservedSeconds - claim.addedSeconds);
      session.residentMicros = Math.max(0, session.residentMicros - claim.addedResidentMicros);
      session.grantMicros = Math.max(0, session.grantMicros - claim.addedGrantMicros);
      session.keysIssued = Math.max(0, session.keysIssued - claim.keysCount);
      session.lastKeyAt = claim.prevLastKeyAt;
    }
    this.file.save(state);
  }

  /** Settles `sessionId` at `usedSeconds` (lane-seconds), refunding unused reservation idempotently. */
  settleSession(asker: string, sessionId: string, usedSeconds: number, nowMs: number): SettleResult {
    this.expireStale(nowMs);
    const state = this.file.load();
    const session = state.sessions[sessionId];
    if (!session || session.asker !== asker) return { ok: false, reason: "gone" };
    if (session.settledSeconds !== null) {
      return { ok: true, alreadyClosed: true };
    }
    const chargedSeconds = clampInt(usedSeconds, 0, session.reservedSeconds);
    const chargedMicros = chargedSeconds * this.microsPerSecond;
    const chargeResident = Math.min(session.residentMicros, chargedMicros);
    const chargeGrant = Math.min(session.grantMicros, chargedMicros - chargeResident);

    if (chargeResident > 0) {
      const prev = state.residentDayMicros[asker];
      const base = prev && prev.day === session.day ? prev.micros : 0;
      state.residentDayMicros[asker] = { day: session.day, micros: base + chargeResident };
    }
    if (chargeGrant > 0) {
      state.spentGrantMicros[asker] = (state.spentGrantMicros[asker] ?? 0) + chargeGrant;
    }
    session.settledSeconds = chargedSeconds;
    session.residentMicros = 0;
    session.grantMicros = 0;
    session.claims = [];
    this.file.save(state);
    return { ok: true, alreadyClosed: false };
  }
}
