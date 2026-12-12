import { createHash } from "node:crypto";
import { type AiBudget, asArray, asObject, SvcFailure } from "@pol/svc-kit";

export interface LiveWindow {
  readonly id: string;
  readonly seconds: number;
  readonly rate: number;
  readonly month: number;
  readonly residentMicros: number;
  readonly grantSlices: { id: string; until: number; micros: number }[];
}

export interface Payment {
  readonly id: string;
  readonly cost: number;
  readonly units: number;
  readonly state: "paid" | "pending" | "cancelled" | "failed";
}

function natural(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

export function readWindows(raw: unknown): LiveWindow[] | undefined {
  if (raw === undefined) return [];
  const windows = asArray(raw);
  if (!windows) return;
  const out: LiveWindow[] = [];
  for (const item of windows) {
    const w = asObject(item);
    if (
      !w ||
      typeof w.id !== "string" ||
      !natural(w.rate) ||
      !w.rate ||
      !natural(w.seconds) ||
      !w.seconds ||
      !natural(w.month) ||
      !natural(w.residentMicros)
    )
      return;
    const slices = asArray(w.grantSlices);
    if (!slices) return;
    const grantSlices: LiveWindow["grantSlices"] = [];
    for (const raw of slices) {
      const slice = asObject(raw);
      if (!slice || typeof slice.id !== "string" || !natural(slice.until) || !natural(slice.micros)) return;
      grantSlices.push({ id: slice.id, until: slice.until, micros: slice.micros });
    }
    if (w.rate * w.seconds !== w.residentMicros + grantSlices.reduce((sum, g) => sum + g.micros, 0)) return;
    out.push({ id: w.id, rate: w.rate, seconds: w.seconds, month: w.month, residentMicros: w.residentMicros, grantSlices });
  }
  return out;
}

export function readPayments(raw: unknown): Payment[] | undefined {
  if (raw === undefined) return [];
  const payments = asArray(raw);
  if (!payments) return;
  const out: Payment[] = [];
  for (const item of payments) {
    const p = asObject(item);
    if (
      !p ||
      typeof p.id !== "string" ||
      !p.id ||
      !natural(p.units) ||
      !natural(p.cost) ||
      (p.state !== "paid" && p.state !== "pending" && p.state !== "cancelled" && p.state !== "failed")
    )
      return;
    out.push({ id: p.id, state: p.state, units: p.units, cost: p.cost });
  }
  return out;
}

export function postPayment(budget: AiBudget, p: Payment) {
  if (p.state === "failed" || p.state === "cancelled") {
    budget.settle(p.id, { cost: 0, source: "waived", failed: p.state === "failed", units: 0 });
  } else {
    budget.settle(p.id, { cost: p.cost, units: p.units, source: "configured", estimated: true, provisional: p.state === "pending" });
  }
}

export function holdLive(
  budget: AiBudget | undefined,
  payer: string,
  session: string,
  token: string,
  window: Omit<LiveWindow, "id">,
  extension: boolean,
): LiveWindow {
  const id = budget ? `zutalk:live:${token}` : "";
  budget?.reserve({
    id,
    payer,
    service: "zutalk",
    purpose: "live",
    group: session,
    provider: "soniox",
    reason: extension ? "extension" : "initial",
    ceiling: window.seconds * window.rate,
    price: JSON.stringify({ microsPerSecond: window.rate, laneSeconds: window.seconds }),
  });
  return { id, ...window };
}

interface Totals {
  liveMicros: number;
  liveSeconds: number;
  asyncMicros: number;
  asyncSeconds: number;
  aiCalls: number;
  aiMicros: number;
}

interface OpenSession {
  readonly id: string;
  readonly asker: string;
  readonly month: number;
  readonly reservedSeconds: number;
  readonly residentMicros: number;
  readonly grantSlices: LiveWindow["grantSlices"];
  readonly autoSettled: boolean;
  readonly settledSeconds: number | null;
  readonly settledReceipt: { residentMicros: number; grantSlices: LiveWindow["grantSlices"] } | null;
  windows: LiveWindow[];
}

export function carryMonth(
  budget: AiBudget,
  now: number,
  month: number,
  totals: Totals & { users: Record<string, Totals> },
  sessions: OpenSession[],
  warn?: (message: string) => void,
) {
  const rows: Parameters<AiBudget["carryService"]>[2][number][] = [];
  const pending = new Map<string, { seconds: number; amount: number }>();
  const prefix = `zutalk:v1:${month}:`;
  const changed = new Map<OpenSession, LiveWindow>();
  for (const session of sessions) {
    if (session.month !== month || (session.settledSeconds !== null && !session.autoSettled)) continue;
    const allocation = session.settledReceipt ?? session;
    const amount = allocation.residentMicros + allocation.grantSlices.reduce((sum, g) => sum + g.micros, 0);
    const seconds = session.settledSeconds ?? session.reservedSeconds;
    if (!amount && !seconds) continue;
    const rate = amount / seconds;
    const id = `${prefix}session:${session.id}`;
    const known = natural(rate) && rate > 0;
    if (known)
      changed.set(session, {
        id,
        month,
        seconds,
        rate,
        residentMicros: allocation.residentMicros,
        grantSlices: allocation.grantSlices.map((g) => ({ ...g })),
      });
    else warn?.("An older ZuTalk live session has no single verifiable rate. Its reserve needs review.");
    rows.push({
      id,
      group: session.id,
      payer: session.asker,
      amount,
      units: seconds,
      purpose: "live",
      state: session.autoSettled || !known ? "pending" : "held",
    });
    if (session.autoSettled) {
      const user = pending.get(session.asker) ?? { seconds: 0, amount: 0 };
      pending.set(session.asker, { seconds: user.seconds + seconds, amount: user.amount + amount });
    }
  }
  for (const [purpose, money, units] of [
    ["live", "liveMicros", "liveSeconds"],
    ["transcription", "asyncMicros", "asyncSeconds"],
    ["ai", "aiMicros", "aiCalls"],
  ] as const) {
    const users = Object.entries(totals.users);
    const matches =
      users.reduce((sum, [, u]) => sum + u[money], 0) === totals[money] &&
      users.reduce((sum, [, u]) => sum + u[units], 0) === totals[units];
    if (!matches) warn?.("ZuTalk monthly totals do not match the individual records. Unverified charges need review.");
    for (const [payer, user] of users) {
      const open = purpose === "live" ? pending.get(payer) : undefined;
      const amount = user[money] - (open?.amount ?? 0);
      const quantity = user[units] - (open?.seconds ?? 0);
      if (!amount) continue;
      if (amount < 0 || quantity < 0) throw new SvcFailure("busy", "ZuTalk has inconsistent legacy receipts.");
      const id = `${prefix}${purpose}:${createHash("sha256").update(payer).digest("hex")}`;
      const verified = matches && quantity > 0 && purpose !== "transcription";
      if (!verified) warn?.("The old ZuTalk ledger lacks confirmation for a charge. Funds remain reserved for review.");
      rows.push({ id, payer, amount, units: quantity, purpose, state: verified ? "settled" : "pending" });
    }
  }
  budget.carryService("zutalk", now, rows);
  for (const [s, window] of changed) s.windows = [window];
}
