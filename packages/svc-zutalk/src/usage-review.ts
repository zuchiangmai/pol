import { type AiBudget, asArray, asObject } from "@pol/svc-kit";

const DAY_MS = 86_400_000;
const SKEW_MS = 60_000;
const ORIGIN = "https://api.soniox.com";
const BATCH = 100;
const POLL_MS = 15 * 60_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
type Attempt = ReturnType<AiBudget["unresolved"]>[number];

interface Options {
  readonly budget: AiBudget;
  readonly base: string;
  readonly key: () => string | undefined;
  readonly warn: (message: string) => void;
  readonly now?: () => number;
  readonly fetcher?: typeof fetch;
}

function micros(value: unknown) {
  if (typeof value !== "string" || !/^\d{1,7}(?:\.\d{1,10})?$/.test(value)) return;
  const [whole, fraction = ""] = value.split(".");
  return Number((BigInt(whole + fraction.padEnd(10, "0")) + 5000n) / 10000n);
}

function payment(call: Attempt, row: Record<string, unknown>, end: number) {
  const receipt = row.uuid;
  const ms = row.input_audio_duration_ms;
  const cost = micros(row.cost_usd);
  if (
    typeof receipt !== "string" ||
    !UUID.test(receipt) ||
    (call.receipt !== undefined && call.receipt !== receipt) ||
    row.request_scope !== "api" ||
    row.model !== call.model ||
    !call.model.startsWith("stt-async-") ||
    cost === undefined ||
    cost > call.ceiling ||
    typeof ms !== "number" ||
    !Number.isSafeInteger(ms) ||
    ms <= 0 ||
    typeof row.start_time !== "string" ||
    typeof row.end_time !== "string"
  )
    return;
  const start = Date.parse(row.start_time);
  const finish = Date.parse(row.end_time);
  if (!(start >= call.at - SKEW_MS && start <= finish && finish < end && finish <= call.at + 2 * DAY_MS)) return;
  return { receipt, cost, units: Math.ceil(ms / 1000), source: "reconciled" as const };
}

async function receipts(calls: Attempt[], key: string, end: number, signal: AbortSignal, fetcher: typeof fetch) {
  const url = new URL("/v1/usage-logs", ORIGIN);
  url.searchParams.set("start_time", new Date(Math.min(...calls.map((c) => c.at)) - SKEW_MS).toISOString());
  url.searchParams.set("end_time", new Date(end).toISOString());
  url.searchParams.set("limit", "1000");
  url.searchParams.set("sort", "end_time_asc");
  const tasks = new Map(calls.map((c) => [`zutalk-${c.task}`, c]));
  const found = new Map<Attempt, ReturnType<typeof payment>>();
  const cursors = new Set<string>();
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (;;) {
    signal.throwIfAborted();
    const res = await fetcher(url, { headers: { authorization: `Bearer ${key}` }, redirect: "error", signal });
    if (!res.ok) throw new Error("Usage unavailable");
    const data = asObject(await res.json());
    const logs = asArray(data?.usage_logs);
    if (!logs || logs.length > 1000) throw new Error("Incomplete page");
    for (const item of logs) {
      const row = asObject(item);
      if (!row) throw new Error("Invalid row");
      if (typeof row.uuid === "string") {
        if (seen.has(row.uuid)) duplicates.add(row.uuid);
        seen.add(row.uuid);
      }
      if (typeof row.client_reference_id !== "string") continue;
      const call = tasks.get(row.client_reference_id);
      if (call) found.set(call, found.has(call) ? undefined : payment(call, row, end));
    }
    const cursor = data?.next_page_cursor;
    if (cursor === null || cursor === undefined) break;
    if (typeof cursor !== "string" || !cursor || cursor.length > 4096 || cursors.has(cursor) || cursors.size >= 9)
      throw new Error("Incomplete usage");
    cursors.add(cursor);
    url.searchParams.set("cursor", cursor);
  }
  for (const [call, result] of found) if (result && duplicates.has(result.receipt)) found.delete(call);
  return found;
}

export function usageReview(opts: Options) {
  const cursors = { recent: 0, earlier: 0 };
  let nextSweep = 0;
  const stop = new AbortController();
  const { budget, base, key, warn, now = Date.now, fetcher = fetch } = opts;

  async function batch(range: keyof typeof cursors, at: number) {
    try {
      if (stop.signal.aborted) return;
      const scope = {
        service: "zutalk",
        purpose: "transcription",
        provider: "soniox",
        since: at - (range === "recent" ? 1 : 90) * DAY_MS,
        until: at - (range === "recent" ? 5 * 60_000 : DAY_MS + 1),
      };
      const cursor = cursors[range];
      const rows = budget.unresolved(cursor, BATCH, scope);
      const first = rows[0];
      const boundary = first ? rows.findIndex((row) => Math.abs(row.at - first.at) > DAY_MS) : -1;
      const selected = boundary < 0 ? rows : rows.slice(0, boundary);
      cursors[range] = boundary >= 0 || rows.length === BATCH ? (selected.at(-1)?.seq ?? 0) : 0;
      const calls = selected.filter((c) => /^[0-9a-f]{24}$/.test(c.task));
      if (!calls.length) return;
      const auth = key();
      if (!auth) return;
      const end = Math.min(at, Math.max(...calls.map((c) => c.at)) + 2 * DAY_MS);
      const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(45_000)]);
      const found = await receipts(calls, auth, end, signal, fetcher);
      if (signal.aborted || key() !== auth || !found.size) return;
      const pending = new Set(budget.unresolved(cursor, BATCH, scope).map((r) => r.id));
      for (const [call, result] of found) {
        if (!result || !pending.has(call.id)) continue;
        try {
          budget.settle(call.id, result);
        } catch {
          warn("A ZuTalk receipt could not be applied. The original entry is unchanged.");
        }
      }
    } catch {
      if (!stop.signal.aborted) warn("ZuTalk will retry the usage check later.");
    }
  }

  async function run() {
    if (base.replace(/\/+$/, "") !== ORIGIN) return;
    const at = now();
    await batch("recent", at);
    if (at >= nextSweep) {
      await batch("earlier", at);
      if (!cursors.earlier) nextSweep = at + 6 * 3_600_000;
    }
  }

  function start() {
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      await run();
      if (!stop.signal.aborted) timer = setTimeout(poll, POLL_MS).unref();
    };
    timer = setTimeout(poll, 30_000).unref();
    return () => {
      stop.abort();
      clearTimeout(timer);
    };
  }
  return { start, run };
}
