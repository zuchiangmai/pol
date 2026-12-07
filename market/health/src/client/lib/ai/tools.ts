import type { ObsHit, ReportHit, ReportLines } from "../health/db/ai-query.ts";
import type { RoomSeries } from "../health/db/room.ts";
import { CATALOG } from "../health/metrics/catalog.data.ts";
import { unitFits } from "../health/ocr/unit.ts";
import type { ToolSpec } from "./call.ts";
import { createNameLookup, type NameLookup } from "./names.ts";

const FUTURE_SLACK_MS = 5 * 60_000;
const MAX_PROPOSED = 20;

const realDay = (y: number, m: number, d: number): boolean => {
  if (y < 1900) return false;
  const t = new Date(y, m - 1, d);
  return t.getFullYear() === y && t.getMonth() === m - 1 && t.getDate() === d;
};

const whenOf = (s: string, now: number): { ms: number; tz_min: number } | null => {
  let ms = now;
  if (s) {
    const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?$/.exec(s.trim());
    if (!m) return null;
    const [y = 0, mo = 0, d = 0, h, mi = 0] = m.slice(1).map((x) => (x === undefined ? undefined : Number(x)));
    if (!realDay(y, mo, d) || (h !== undefined && (h > 23 || mi > 59))) return null;
    const today = new Date(now);
    const sameDay = y === today.getFullYear() && mo === today.getMonth() + 1 && d === today.getDate();
    ms = h === undefined ? (sameDay ? now : new Date(y, mo - 1, d, 12).getTime()) : new Date(y, mo - 1, d, h, mi).getTime();
  }
  if (!Number.isFinite(ms) || ms > now + FUTURE_SLACK_MS) return null;
  return { ms, tz_min: -new Date(ms).getTimezoneOffset() };
};

export type Cite =
  | {
      kind: "obs";
      import: string;
      code: string;
      name: string;
      at: number;
      tz_min?: number;
      value: string;
      unit: string;
      source: string;
    }
  | { kind: "report"; import: string; name: string; at: number; lines: [number, number] };

export interface ToolDb {
  aiFindMetrics(a: {
    words: string[];
    limit?: number;
    codes?: string[];
  }): Promise<{ code: string; name: string; unit: string; n: number }[]>;
  aiObservations(a: { codes: string[]; from: number; to: number; perCode?: number }): Promise<ObsHit[]>;
  aiSearchReports(a: { q: string }): Promise<ReportHit[]>;
  aiReadReport(a: { import: string; from?: number; count?: number }): Promise<ReportLines | null>;
  aiListReports(): Promise<{ import: string; name: string; at: number; lines: number }[]>;
  searchMetrics(a: { q: string; manual?: boolean; limit?: number }): Promise<{ code: string; name: string; units: string[] }[]>;
  roomSeries(a: { from: number; to: number; size: number; shift?: number; until?: number }): Promise<RoomSeries[]>;
}

export interface Proposed {
  metric: string;
  name: string;
  value: number;
  unit?: string;
  at: { ms: number; tz_min: number };
}

interface ToolOut {
  text: string;
  rows: number;
  ok: boolean;
}

const obj = (properties: Record<string, unknown>, required: string[]) => ({
  type: "object",
  additionalProperties: false,
  properties,
  required,
});

export const TOOLS: ToolSpec[] = [
  {
    type: "function",
    function: {
      name: "propose_records",
      description:
        "Prepare new measurements the person asks you to record, such as height, weight, blood pressure or a lab value they tell you. Nothing is saved: the app shows them to the person, who confirms or cancels. Each value is checked against the indicator catalog; an error names the units an indicator accepts. Use it only when the person asks to record something.",
      parameters: obj(
        {
          records: {
            type: "array",
            items: obj(
              {
                indicator: {
                  type: "string",
                  description: "Indicator name in English or the person's language, e.g. body weight, 体重, systolic blood pressure",
                },
                value: { type: "number" },
                unit: { type: "string", description: "Unit as the person gave it, e.g. kg, cm, mmHg, mmol/L" },
                time: { type: "string", description: "Local time YYYY-MM-DD or YYYY-MM-DDTHH:mm; omit for now" },
              },
              ["indicator", "value"],
            ),
          },
        },
        ["records"],
      ),
    },
  },
  {
    type: "function",
    function: {
      name: "query_health_indicators",
      description:
        "Look up recorded health measurements (lab results, vitals, body composition, activity) by indicator names or keywords, in a date range. Keywords may be in English or Chinese (glucose, 血糖, 谷丙转氨酶); include the English name too when you know it. Returns rows, each with a cite id like [r3]: the value (text results such as negative included), the H or L flag and the reference range when the report printed them; judge a value against its own printed range, not a remembered one. When nothing matches, returns the names of the indicators that have records.",
      parameters: obj(
        {
          keywords: {
            type: "array",
            items: { type: "string" },
            description: "Indicator names or keywords in English and the person's language, e.g. glucose, 血糖, HbA1c, weight",
          },
          from: { type: "string", description: "Start date YYYY-MM-DD (optional)" },
          to: { type: "string", description: "End date YYYY-MM-DD, inclusive (optional)" },
          limit: { type: "integer", description: "Most rows of each indicator, newest first (default 40, max 200)" },
        },
        ["keywords"],
      ),
    },
  },
  {
    type: "function",
    function: {
      name: "query_sleep_room",
      description:
        "Read the sensors of the rooms the person slept in (room temperature, humidity, CO2, PM2.5, and bed temperature for each side of the bed), summarised so long stays fit. detail=nights gives one row per indicator per night, a night running from 12:00 to 12:00 the next day in the room's time, with the time-weighted average, the lowest and highest value and how many hours had data; these rows include the daytime hours, so do not call them overnight figures, and use detail=hours for what happened during sleep. detail=hours gives hourly rows for at most 2 days. Each row has a cite id like [r3].",
      parameters: obj(
        {
          from: { type: "string", description: "First night or day YYYY-MM-DD (default: 7 days ago)" },
          to: { type: "string", description: "Last night or day YYYY-MM-DD, inclusive (default: today)" },
          detail: { type: "string", enum: ["nights", "hours"], description: "nights (default) or hours" },
        },
        [],
      ),
    },
  },
  {
    type: "function",
    function: {
      name: "list_reports",
      description: "List the person's saved report documents (lab reports, checkups), newest first, with their report_id.",
      parameters: obj({}, []),
    },
  },
  {
    type: "function",
    function: {
      name: "search_reports",
      description:
        "Search the full text of saved reports for a word or phrase. Returns matching reports with a short passage and its line number.",
      parameters: obj({ query: { type: "string" } }, ["query"]),
    },
  },
  {
    type: "function",
    function: {
      name: "read_report",
      description: "Read lines of a saved report by report_id. Returns numbered lines and a cite id for the passage.",
      parameters: obj(
        {
          report_id: { type: "string" },
          from_line: { type: "integer", description: "First line, from 1 (default 1)" },
          count: { type: "integer", description: "Number of lines (default 80, max 200)" },
        },
        ["report_id"],
      ),
    },
  },
];

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const NOON_MS = 12 * HOUR_MS;
const MAX_ROOM_LINES = 400;
const EDGE_MS = 6 * HOUR_MS;

const ABSENCE = "An indicator with no row was never recorded here; that is not evidence the condition is absent.";

const ymd = (ms: number, tz = -new Date(ms).getTimezoneOffset()) => new Date(ms + tz * 60_000).toISOString().slice(0, 10);
const dayMs = (s: unknown, end = false): number | null => {
  if (typeof s !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const [y = 0, m = 0, d = 0] = s.split("-").map(Number);
  if (!realDay(y, m, d)) return null;
  const t = new Date(y, m - 1, d + (end ? 1 : 0)).getTime();
  return Number.isFinite(t) ? t : null;
};
const fmt = (v: unknown) => (typeof v === "number" ? String(Math.round(v * 1000) / 1000) : String(v ?? "").slice(0, 200));

export function createToolbox(db: ToolDb, now: () => number, names: NameLookup = createNameLookup()) {
  const cites = new Map<string, Cite>();
  const cite = (c: Cite) => {
    const id = `r${cites.size + 1}`;
    cites.set(id, c);
    return id;
  };
  const proposed: Proposed[] = [];
  const started = now();
  async function propose(list: unknown): Promise<ToolOut> {
    const items = Array.isArray(list) ? list.slice(0, MAX_PROPOSED) : [];
    if (!items.length) return { text: "Error: records is required.", rows: 0, ok: false };
    const out: string[] = [];
    let added = 0;
    for (const [i, raw] of items.entries()) {
      const r = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
      const word = typeof r.indicator === "string" ? r.indicator.trim() : "";
      const value = typeof r.value === "number" && Number.isFinite(r.value) ? r.value : null;
      const said = typeof r.unit === "string" ? r.unit.trim() : "";
      if (!word || value === null) {
        out.push(`${i + 1}: Error: indicator and a numeric value are required.`);
        continue;
      }
      const codes = await names([word]);
      const hits = await db.searchMetrics({ q: word, manual: true, limit: 8 });
      const m = hits.find((h) => codes.includes(h.code)) ?? hits[0];
      if (!m) {
        out.push(`${i + 1}: Error: no indicator named ${JSON.stringify(word)}; ask the person which measurement they mean.`);
        continue;
      }
      const unit = said ? m.units.find((u) => unitFits(said, [u])) : m.units.length === 1 ? m.units[0] : undefined;
      if (m.units.length && !unit) {
        out.push(`${i + 1}: Error: ${m.name} takes ${m.units.join(", ")}; give the unit.`);
        continue;
      }
      const at = whenOf(typeof r.time === "string" ? r.time : "", started);
      if (!at) {
        out.push(`${i + 1}: Error: time must be YYYY-MM-DD or YYYY-MM-DDTHH:mm and not in the future.`);
        continue;
      }
      const item: Proposed = { metric: m.code, name: m.name, value, ...(unit ? { unit } : {}), at };
      const same = proposed.find((p) => p.metric === item.metric && p.at.ms === item.at.ms);
      if (same?.value === item.value && same.unit === item.unit) {
        out.push(`${i + 1}: ${m.name} ${value}${unit ? ` ${unit}` : ""} is already prepared.`);
        continue;
      }
      if (same) {
        out.push(
          `${i + 1}: Error: ${m.name} already has ${same.value}${same.unit ? ` ${same.unit}` : ""} prepared for that time; give each value its own time (YYYY-MM-DDTHH:mm).`,
        );
        continue;
      }
      if (proposed.length >= MAX_PROPOSED) {
        out.push(`${i + 1}: Error: at most ${MAX_PROPOSED} values can be prepared in one answer.`);
        continue;
      }
      proposed.push(item);
      added++;
      out.push(
        `${i + 1}: ${m.name} ${value}${unit ? ` ${unit}` : ""} at ${new Date(at.ms + at.tz_min * 60_000).toISOString().slice(0, 16)} — ready.`,
      );
    }
    out.push(
      added
        ? `${added} record(s) are shown to the person to confirm; nothing is saved until they do. Tell them to check and press Save.`
        : "Nothing was prepared.",
    );
    return { text: out.join("\n"), rows: added, ok: added > 0 };
  }
  async function sleepRoom(a: Record<string, unknown>): Promise<ToolOut> {
    const hours = a.detail === "hours";
    if (a.detail !== undefined && a.detail !== "nights" && !hours) return { text: "Error: detail is nights or hours.", rows: 0, ok: false };
    const asked = { from: dayMs(a.from), to: dayMs(a.to, true) };
    if (asked.from !== null && asked.to !== null && asked.from >= asked.to) return { text: "Error: from is after to.", rows: 0, ok: false };
    const end = Math.min(asked.to ?? now(), now());
    const from = asked.from ?? (hours ? end - 2 * DAY_MS : end - 7 * DAY_MS);
    const start = from + (hours ? 0 : NOON_MS + EDGE_MS);
    const stop = hours ? end : Math.max(end + NOON_MS - EDGE_MS, start + HOUR_MS);
    if (start >= now()) return { text: "No room sensor data yet: that window has not started.", rows: 0, ok: true };
    if (hours && stop - start > 2 * DAY_MS + NOON_MS)
      return { text: "Error: detail=hours covers at most 2 days. Narrow from and to, or use detail=nights.", rows: 0, ok: false };
    if (stop - start > 92 * DAY_MS) return { text: "Error: ask for at most 92 nights at a time.", rows: 0, ok: false };
    const series = await db.roomSeries({
      from: start,
      to: Math.min(stop, now()),
      size: hours ? HOUR_MS : DAY_MS,
      until: now(),
      ...(hours ? {} : { shift: NOON_MS }),
    });
    const window = `Window: ${ymd(hours ? start : from)} to ${ymd((hours ? Math.min(stop, now()) : end) - 1)}${hours ? ", hourly" : ", nights from 12:00 to 12:00 room time, daytime included"}.`;
    if (!series.length)
      return {
        text: `${window}\nNo room sensor data in that window. The person may not have checked in to a room then.`,
        rows: 0,
        ok: true,
      };
    const lines: string[] = [];
    let skipped = 0;
    for (const s of series.sort(
      (x, y) => x.room.localeCompare(y.room) || (x.side ?? "").localeCompare(y.side ?? "") || x.code.localeCompare(y.code),
    )) {
      const name = CATALOG.find((r) => r[0] === s.code)?.[1] ?? s.code;
      const where = s.side ? `${s.name} (${s.side} side of the bed)` : s.name;
      for (const b of s.buckets) {
        if (lines.length >= MAX_ROOM_LINES) {
          skipped += 1;
          continue;
        }
        const local = new Date(b.at + s.tz_min * 60_000).toISOString();
        const when = hours ? `${local.slice(0, 10)} ${local.slice(11, 16)}` : `night of ${local.slice(0, 10)}`;
        const id = cite({
          kind: "obs",
          import: b.imp,
          code: s.code,
          name,
          at: b.at,
          tz_min: s.tz_min,
          value: `${fmt(b.avg)} (${fmt(b.min)}–${fmt(b.max)})`,
          unit: s.unit,
          source: s.side ? `${s.name}/${s.side}` : s.name,
        });
        lines.push(
          `[${id}] ${when} | ${where} | ${name} | avg ${fmt(b.avg)} ${s.unit}, min ${fmt(b.min)}, max ${fmt(b.max)} | ${fmt(b.ms / HOUR_MS)} h with data`,
        );
      }
    }
    return {
      text: [
        window,
        "Times are the room's local time. Averages are weighted by how long each value held.",
        ...lines,
        ...(skipped ? [`${skipped} more rows are not shown. Narrow from and to${hours ? ", or use detail=nights" : ""}.`] : []),
      ].join("\n"),
      rows: lines.length,
      ok: true,
    };
  }
  async function run(name: string, argsText: string): Promise<ToolOut> {
    let a: Record<string, unknown>;
    try {
      const v: unknown = JSON.parse(argsText || "{}");
      if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error();
      a = v as Record<string, unknown>;
    } catch {
      return { text: "Error: arguments are not a JSON object. Call again with valid JSON.", rows: 0, ok: false };
    }
    const spec = TOOLS.find((t) => t.function.name === name);
    if (!spec) return { text: `Error: there is no tool named ${JSON.stringify(name)}.`, rows: 0, ok: false };
    const allowed = Object.keys((spec.function.parameters as { properties?: Record<string, unknown> }).properties ?? {});
    const unknown = Object.keys(a).filter((k) => !allowed.includes(k));
    if (unknown.length)
      return {
        text: `Error: ${unknown.join(", ")}: unknown parameter${unknown.length > 1 ? "s" : ""}. ${allowed.length ? `This tool takes ${allowed.join(", ")}.` : "This tool takes none."} Fix the arguments and try once more.`,
        rows: 0,
        ok: false,
      };
    if (name === "query_health_indicators") {
      const words = Array.isArray(a.keywords) ? a.keywords.filter((w): w is string => typeof w === "string").slice(0, 8) : [];
      if (!words.length) return { text: "Error: keywords is required.", rows: 0, ok: false };
      const metrics = await db.aiFindMetrics({ words, codes: await names(words) });
      if (!metrics.length) {
        const names = (await db.aiFindMetrics({ words: [], limit: 60 })).map((m) => m.name).join("; ");
        return {
          text: `No recorded indicator matches ${JSON.stringify(words)}. ${names ? `Indicators with records: ${names}` : "There are no recorded indicators."}`,
          rows: 0,
          ok: true,
        };
      }
      const from = dayMs(a.from);
      const to = dayMs(a.to, true);
      const limit = typeof a.limit === "number" ? Math.min(Math.max(1, Math.floor(a.limit)), 200) : 40;
      const got = await db.aiObservations({
        codes: metrics.map((m) => m.code),
        from: from ?? 0,
        to: to ?? now() + 86_400_000,
        perCode: limit + 1,
      });
      const window =
        from === null && to === null
          ? "Window: all recorded data."
          : `Window: ${from === null ? "the first record" : ymd(from)} to ${to === null ? "today" : ymd(to - 1)}, inclusive.`;
      if (!got.length)
        return {
          text: `${window}\nIndicators found (${metrics.map((m) => m.name).join(", ")}) but no values in that window.\n${ABSENCE}`,
          rows: 0,
          ok: true,
        };
      const byCode = new Map<string, ObsHit[]>();
      for (const r of got) byCode.set(r.code, [...(byCode.get(r.code) ?? []), r]);
      const cut: string[] = [];
      const shown = new Set<ObsHit>();
      for (const list of byCode.values()) {
        const keep = list.slice(0, limit);
        for (const r of keep) shown.add(r);
        const [newest, oldest, hidden] = [keep[0], keep.at(-1), list[limit]];
        if (hidden && newest && oldest)
          cut.push(
            `${oldest.name}: only the latest ${limit} rows are shown, ${ymd(oldest.start_ms, oldest.tz_min)} to ${ymd(newest.start_ms, newest.tz_min)}. Earlier rows exist and are not shown; they are not missing. For them, call again with to=${ymd(hidden.start_ms, hidden.tz_min)}.`,
          );
      }
      const rows = got.filter((r) => shown.has(r));
      const lines = rows.map((r) => {
        const id = cite({
          kind: "obs",
          import: r.import,
          code: r.code,
          name: r.name,
          at: r.start_ms,
          tz_min: r.tz_min,
          value: `${r.cmp ?? ""}${fmt(r.value)}`,
          unit: r.unit,
          source: r.source,
        });
        const unit = r.unit === "{ratio}" || typeof r.value === "string" ? "" : ` ${r.unit}`;
        const ref = r.ref ? ` | ref ${r.ref}${r.ref_unit ? ` (printed in ${r.ref_unit})` : ""}` : "";
        return `[${id}] ${ymd(r.start_ms, r.tz_min)} | ${r.name} | ${r.cmp ?? ""}${fmt(r.value)}${unit}${r.flag ? ` ${r.flag}` : ""}${r.corrected ? " (corrected)" : ""}${ref} | ${r.source}`;
      });
      return {
        text: [...cut, window, `${rows.length} rows, newest first:`, ...lines, ABSENCE].join("\n"),
        rows: rows.length,
        ok: true,
      };
    }
    if (name === "query_sleep_room") return sleepRoom(a);
    if (name === "list_reports") {
      const list = await db.aiListReports();
      if (!list.length) return { text: "No saved reports.", rows: 0, ok: true };
      return {
        text: list.map((r) => `report_id=${r.import} | ${r.at ? ymd(r.at) : "date unknown"} | ${r.name} | ${r.lines} lines`).join("\n"),
        rows: list.length,
        ok: true,
      };
    }
    if (name === "search_reports") {
      const q = typeof a.query === "string" ? a.query : "";
      if (!q.trim()) return { text: "Error: query is required.", rows: 0, ok: false };
      const hits = await db.aiSearchReports({ q });
      if (!hits.length) return { text: `No report contains ${JSON.stringify(q)}.`, rows: 0, ok: true };
      return {
        text: hits
          .map((h) => `report_id=${h.import} | ${h.at ? ymd(h.at) : "date unknown"} | ${h.name} | line ${h.line}:\n${h.snippet}`)
          .join("\n\n"),
        rows: hits.length,
        ok: true,
      };
    }
    if (name === "read_report") {
      const id = typeof a.report_id === "string" ? a.report_id : "";
      const from = typeof a.from_line === "number" ? a.from_line : 1;
      const count = typeof a.count === "number" ? Math.min(a.count, 200) : 80;
      const r = id ? await db.aiReadReport({ import: id, from, count }) : null;
      if (!r) return { text: `Error: no report with report_id ${JSON.stringify(id)}. Use list_reports.`, rows: 0, ok: false };
      const last = r.from + r.lines.length - 1;
      const cid = cite({ kind: "report", import: r.import, name: r.name, at: r.at, lines: [r.from, last] });
      const body = r.lines.map((l, i) => `${r.from + i}: ${l}`).join("\n");
      return { text: `[${cid}] ${r.name}, lines ${r.from}-${last} of ${r.total}:\n${body}`, rows: r.lines.length, ok: true };
    }
    if (name === "propose_records") return propose(a.records);
    return { text: `Error: there is no tool named ${JSON.stringify(name)}.`, rows: 0, ok: false };
  }
  return { run, cites, proposed };
}
