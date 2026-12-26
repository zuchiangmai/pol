import { createNameLookup, createTermLookup, type NameLookup, type TermLookup } from "../../ai/names.ts";
import type { ObsHit, ReportHit, ReportLines } from "../health/db/ai-query.ts";
import type { LibKind, LibRead } from "../health/db/library.ts";
import type { RoomSeries } from "../health/db/room.ts";
import { isNightly } from "../health/metrics/bed.ts";
import { CATALOG } from "../health/metrics/catalog.data.ts";
import { unitFits } from "../health/ocr/unit.ts";
import { cleanLine, cleanText, type LibFound, type LibSource, type Role } from "../health/packs.ts";
import { HOUR_MS } from "../health/time.ts";
import type { ToolSpec } from "./call.ts";
import type { Extracted } from "./extract.ts";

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
  | { kind: "report"; import: string; name: string; at: number; lines: [number, number] }
  | {
      kind: "lib";
      doc: number;
      name: string;
      part: number;
      text: string;
      sha?: string;
      sec?: number;
      at?: number;
      head?: string;
      from?: LibKind;
      src?: LibSource | null;
    };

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
  roomSeries(a: {
    from: number;
    to: number;
    size: number;
    shift?: number;
    until?: number;
    heard?: Record<string, number>;
  }): Promise<RoomSeries[]>;
  libSearch(a: { groups: string[][]; limit?: number }): Promise<LibFound[]>;
  libRead(a: { sha: string; sec: number; at?: number; from?: number; go?: "here" | "next" | "prev" }): Promise<LibRead | null>;
  libUsable(): Promise<boolean>;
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
        "Look up recorded health measurements (lab results, vitals, body composition, activity) by indicator names or keywords, in a date range. Keywords may be in English or Chinese (glucose, 血糖, 谷丙转氨酶); include the English name too when you know it. Returns rows, each with a cite id like [r3]: the value (text results such as negative included), the H or L flag and the reference range when the report printed them; judge a value against its own printed range, not a remembered one. When nothing matches, returns the names of the indicators that have records. Room sensors appear here only as the newest few hours of raw values; use query_sleep_room for them.",
      parameters: obj(
        {
          keywords: {
            type: "array",
            items: { type: "string" },
            description: "Indicator names or keywords in English and the person's language, e.g. glucose, 血糖, HbA1c, weight",
          },
          from: { type: "string", description: "Start date YYYY-MM-DD (optional)" },
          to: {
            type: "string",
            description: "End date YYYY-MM-DD, inclusive; or a local time YYYY-MM-DDTHH:mm, which stops just before it (optional)",
          },
          limit: { type: "integer", description: "Most rows of each indicator, newest first (default 40, max 200)" },
        },
        ["keywords"],
      ),
    },
  },
  {
    type: "function",
    function: {
      name: "read_library",
      description:
        "Read more around a library passage found in this turn: its section from where the passage starts, a continuation, or the next or previous section. Use it when a passage is cut off or the answer needs the text around it. Returns up to about 3000 characters with a new cite id.",
      parameters: obj(
        {
          ref: { type: "string", description: "cite id of a library passage from this turn, e.g. r3" },
          go: {
            type: "string",
            enum: ["here", "next", "prev"],
            description: "here (default): the passage's section from the passage on; next or prev: the neighbouring section",
          },
          from: { type: "number", description: "continue the section from this position, as the previous read said" },
        },
        ["ref"],
      ),
    },
  },
  {
    type: "function",
    function: {
      name: "query_sleep_room",
      description:
        "Read the sensors of the rooms the person slept in (room temperature, humidity, CO2, PM2.5, and, once the room's Eight Sleep mattress is turned on, bed temperature, time in bed, heart rate, the mattress's heating or cooling settings and its nightly scores). Mattress data belongs to whoever was in the bed, which may not be this person, and its heart rate is not a reading from their own watch; heating or cooling levels are settings, not measured temperatures. Results are summarised so long stays fit. detail=nights gives one row per indicator per night, a night running from 12:00 to 12:00 the next day in the room's time, with the time-weighted average, the lowest and highest value and how many hours had data; these rows include the daytime hours, so do not call them overnight figures, and use detail=hours for what happened during sleep. detail=hours gives hourly rows for at most 2 days. Each row has a cite id like [r3].",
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
      name: "search_library",
      description:
        "Search the medical reference library on this device: files the person imported and disease or expert libraries they added. Give 2 to 4 short keywords, one concept each, such as a test name, a condition or a drug: e.g. ALT, fatty liver, metformin. Lab test names are expanded to their abbreviations and English and Chinese names automatically; for every other concept the keyword must hold both the English term and the term in the person's language, e.g. gout and the Chinese word for it, because the library has English and Chinese documents. Returns the best passages, each with a cite id like [r3] and its document and section. If none is about the question, search once more with other words before answering without the library.",
      parameters: obj(
        {
          keywords: { type: "array", items: { type: "string" }, description: "2 to 4 short keywords or phrases, one concept each" },
        },
        ["keywords"],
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

const MINUTE_MS = 60_000;
const DAY_MS = 24 * HOUR_MS;
const NOON_MS = 12 * HOUR_MS;
const MAX_ROOM_LINES = 400;
const EDGE_MS = 6 * HOUR_MS;

const LIB_CHARS = 1400;
const DIGEST_ITEMS = 24;
const EARLIER_ROWS = 30;
const data = (s: string) => s.replace(/<\s*\/?\s*(history|report)\b[^>]*>/gi, " ");
const libText = (s: string) =>
  data(cleanText(s))
    .replace(/<\s*\/?\s*library-text\b[^>]*>/gi, " ")
    .replace(/\[\s*(r\d+)\s*\]/gi, "($1)");
const quoted = (s: string) => `<library-text>\n${s}\n</library-text>`;
const label = (s: string) =>
  s
    .replace(/\s>\s/g, " / ")
    .replace(/[\p{Cc}\u2028\u2029[\]<>{}"]/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);
const ROLE: Record<Role, string> = { team: "team", dietitian: "dietitian", coach: "coach", advisor: "medical advisor" };
const SEP = /[\u00b7/"'\u201c\u201d\u2018\u2019()[\]<>{}|]/g;
const docBit = (s: string) =>
  `"${cleanLine(s.replace(/\s>\s/g, " "), 400).replace(SEP, " ").replace(/\s+/g, " ").trim().slice(0, 40) || "untitled"}"`;
const sure = (s: string) => cleanLine(s, 400).replace(SEP, " ").replace(/\s+/g, " ").trim().slice(0, 80);
function sourceHead(from: LibKind, src: LibSource | null | undefined): string {
  if (from === "user") return "Imported by the person";
  if (from === "expert") {
    if (!src) return "Expert opinion, not reviewed";
    return `Expert opinion, not reviewed · ${ROLE[src.role]} (self-described) ${sure(src.publisher)} · library "${sure(src.title)}" v${src.version}`;
  }
  if (!src) return "Public library, not reviewed";
  const review = !src.reviewed
    ? "not reviewed"
    : src.reviewer === "medical"
      ? "reviewed by a medical advisor"
      : "reviewed by the PhysiMind team";
  return `Public library, ${review}${src.topic ? ` · ${sure(src.topic)}` : ""} · library "${sure(src.title)}" v${src.version}`;
}
const AROUND_BEFORE_MS = 183 * DAY_MS;
const AROUND_AFTER_MS = 31 * DAY_MS;
const AROUND_ROWS = 10;
const KEY_CODES = new Set([
  "loinc:29463-7",
  "loinc:39156-5",
  "loinc:41982-0",
  "loinc:8480-6",
  "loinc:8462-4",
  "loinc:40443-4",
  "loinc:2339-0",
]);

const ABSENCE = "An indicator with no row was never recorded here; that is not evidence the condition is absent.";

const ymd = (ms: number, tz = -new Date(ms).getTimezoneOffset()) => new Date(ms + tz * 60_000).toISOString().slice(0, 10);
const dayMs = (s: unknown, end = false): number | null => {
  if (typeof s !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const [y = 0, m = 0, d = 0] = s.split("-").map(Number);
  if (!realDay(y, m, d)) return null;
  const t = new Date(y, m - 1, d + (end ? 1 : 0)).getTime();
  return Number.isFinite(t) ? t : null;
};
const midnight = (ms: number) => new Date(ms).setHours(0, 0, 0, 0);
const dayBefore = (day: string) => new Date(Date.parse(day) - DAY_MS).toISOString().slice(0, 10);
const localMinute = (ms: number) => {
  const tz = -new Date(ms).getTimezoneOffset();
  return new Date(ms + tz * MINUTE_MS).toISOString().slice(0, 16);
};
const spanText = (ms: number): string => {
  const min = Math.round(ms / MINUTE_MS);
  return min < 60 ? `${min} min` : `${Math.floor(min / 60)} h ${min % 60} min`;
};
const fmt = (v: unknown) => (typeof v === "number" ? String(Math.round(v * 1000) / 1000) : String(v ?? "").slice(0, 200));

export function createToolbox(
  db: ToolDb,
  now: () => number,
  names: NameLookup = createNameLookup(),
  terms: TermLookup = createTermLookup(names),
  heard: () => Promise<Record<string, number>> = async () => ({}),
) {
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
    const from = asked.from ?? (hours ? end - 2 * DAY_MS : midnight(end - 7 * DAY_MS));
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
      heard: await heard().catch(() => ({})),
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
    const numeric = series.filter((s) => s.unit !== "{state}" || s.code === "x:bed_occupied");
    for (const s of numeric.sort(
      (x, y) => x.room.localeCompare(y.room) || (x.side ?? "").localeCompare(y.side ?? "") || x.code.localeCompare(y.code),
    )) {
      const name = CATALOG.find((r) => r[0] === s.code)?.[1] ?? s.code;
      const where = s.side ? `${s.name} (${s.side} side of the bed)` : s.name;
      for (const b of s.buckets) {
        if (lines.length >= MAX_ROOM_LINES) {
          skipped += 1;
          continue;
        }
        const inBed = s.code === "x:bed_occupied" ? fmt((b.avg * b.ms) / HOUR_MS) : null;
        const cut = inBed
          ? (s.gaps ?? []).reduce((ms, [x, y]) => ms + Math.max(0, Math.min(y, b.at + (hours ? HOUR_MS : DAY_MS)) - Math.max(x, b.at)), 0)
          : 0;
        const hoursLong = s.code === "x:bed_time_slept";
        const nightly = isNightly(s.code) ? fmt(hoursLong ? b.avg / 3600 : b.avg) : null;
        const local = new Date(b.at + s.tz_min * 60_000).toISOString();
        const when = hours ? `${local.slice(0, 10)} ${local.slice(11, 16)}` : `night of ${local.slice(0, 10)}`;
        const id = cite({
          kind: "obs",
          import: b.imp,
          code: s.code,
          name,
          at: b.at,
          tz_min: s.tz_min,
          value: nightly ?? inBed ?? `${fmt(b.avg)} (${fmt(b.min)}–${fmt(b.max)})`,
          unit: nightly ? (hoursLong ? "h" : s.unit) : inBed ? "h" : s.unit,
          source: s.side ? `${s.name}/${s.side}` : s.name,
        });
        lines.push(
          nightly
            ? `[${id}] ${when} | ${where} | ${name} | ${nightly} ${hoursLong ? "h" : s.unit} | one result for the whole night`
            : inBed
              ? `[${id}] ${when} | ${where} | Time in bed | ${inBed} h | ${fmt(b.ms / HOUR_MS)} h with data${cut ? ` | at least: the mattress disconnected and presence is unknown for ${fmt(cut / HOUR_MS)} h` : ""}`
              : `[${id}] ${when} | ${where} | ${name} | avg ${fmt(b.avg)} ${s.unit}, min ${fmt(b.min)}, max ${fmt(b.max)} | ${fmt(b.ms / HOUR_MS)} h with data`,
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
  const libLine = (h: LibFound) => {
    const text = libText(h.text.slice(0, LIB_CHARS));
    const id = cite({
      kind: "lib",
      doc: h.doc,
      name: h.name,
      part: h.part,
      text,
      sha: h.sha,
      sec: h.sec,
      at: h.at,
      head: h.head,
      from: h.kind,
      src: h.src,
    });
    const date = h.date ? ` (${label(h.date)})` : "";
    const audience = h.audience ? ` for ${docBit(h.audience)}` : "";
    return `[${id}] ${sourceHead(h.kind, h.src)} · doc: ${docBit(h.name)}${date}${audience} / ${docBit(h.head)} (${h.size} characters):\n${quoted(text)}`;
  };
  const obsCite = (r: ObsHit) =>
    cite({
      kind: "obs",
      import: r.import,
      code: r.code,
      name: r.name,
      at: r.start_ms,
      tz_min: r.tz_min,
      value: `${r.cmp ?? ""}${valueText(r)}`,
      unit: lasts(r) ? "" : r.unit,
      source: r.source,
    });
  const isSpan = (r: ObsHit) => r.value === null && r.end_ms != null;
  const isLong = (r: ObsHit) => r.unit === "ms" && typeof r.value === "number" && r.value >= MINUTE_MS;
  const lasts = (r: ObsHit) => isSpan(r) || isLong(r);
  const unitText = (r: ObsHit) => (r.unit === "{ratio}" || typeof r.value === "string" || lasts(r) ? "" : ` ${r.unit}`);
  const valueText = (r: ObsHit) =>
    isSpan(r) ? spanText((r.end_ms ?? r.start_ms) - r.start_ms) : isLong(r) ? spanText(Number(r.value)) : fmt(r.value);
  const dayOf = (r: ObsHit) => ymd(isSpan(r) ? (r.end_ms ?? r.start_ms) : r.start_ms, r.tz_min);
  const obsText = (r: ObsHit) => {
    const unit = unitText(r);
    return `[${obsCite(r)}] ${dayOf(r)} ${data(`${r.cmp ?? ""}${valueText(r)}${unit}${r.flag ? ` ${r.flag}` : ""}`)}`;
  };
  async function history(codes: string[], from: number, to: number, perCode: number): Promise<ObsHit[]> {
    const out: ObsHit[] = [];
    for (let i = 0; i < codes.length; i += 20) out.push(...(await db.aiObservations({ codes: codes.slice(i, i + 20), from, to, perCode })));
    return out;
  }
  async function digest(got: Extracted): Promise<string> {
    const today = now();
    const at = got.day ? new Date(got.day.y, got.day.m - 1, got.day.d, 12).getTime() : null;
    const day = at === null ? null : ymd(at);
    const items = [...got.items].sort((x, y) => (y.flag ? 1 : 0) - (x.flag ? 1 : 0)).slice(0, DIGEST_ITEMS);
    const picked = new Map<string, (typeof items)[number]>();
    const unknown: string[] = [];
    const same: string[] = [];
    for (const it of items) {
      const words = [it.analyte, it.name].filter((w): w is string => !!w?.trim());
      const codes = words.length ? await names(words) : [];
      const found = codes.length
        ? await db.aiFindMetrics({ words: [], codes, limit: 6 })
        : (await db.aiFindMetrics({ words: [it.name], limit: 6 })).filter((m) => m.name === it.name);
      const hit =
        found.find((m) => !picked.has(m.code) && it.unit && unitFits(it.unit, [m.unit])) ?? found.find((m) => !picked.has(m.code));
      if (hit) picked.set(hit.code, it);
      else if (found.length) same.push(it.name);
      else unknown.push(it.name);
    }
    const codes = [...picked.keys()];
    const rows =
      at === null
        ? await history(codes, 0, today + DAY_MS, EARLIER_ROWS)
        : [...(await history(codes, 0, at, EARLIER_ROWS)), ...(await history(codes, at, today + DAY_MS, 2))];
    const byCode = new Map<string, ObsHit[]>();
    for (const r of rows) byCode.set(r.code, [...(byCode.get(r.code) ?? []), r]);
    const lines: string[] = [];
    let later = 0;
    for (const [code, it] of picked) {
      const list = (byCode.get(code) ?? []).filter((r) => day === null || ymd(r.start_ms, r.tz_min) !== day);
      const before = at === null ? list : list.filter((r) => r.start_ms < at);
      const after = at === null ? [] : list.filter((r) => r.start_ms > at);
      if (after.length) later++;
      const value = `${it.cmp ?? ""}${it.v}${it.unit ? ` ${it.unit}` : ""}${it.flag ? ` ${it.flag}` : ""}${it.ref ? ` (printed range ${it.ref})` : ""}`;
      const many = before.length >= EARLIER_ROWS ? "at least " : "";
      const parts = [
        `- ${data(it.name)}: this report ${data(value)}`,
        before.length
          ? `earlier: ${before.slice(0, 3).map(obsText).join("; ")}${before.length > 3 ? ` (+${many}${before.length - 3} older)` : ""}`
          : "earlier: none recorded",
        ...(after.length ? [`later: ${after.slice(0, 2).map(obsText).join("; ")}`] : []),
        ...(before.length ? [`earlier flagged: ${before.filter((r) => r.flag).length} of ${many}${before.length}`] : []),
      ];
      lines.push(parts.join(" | "));
    }
    const around: string[] = [];
    if (at !== null || items.length) {
      const centre = at ?? today;
      const common = (await db.aiFindMetrics({ words: [], limit: 60 })).map((m) => m.code).filter((c) => !picked.has(c));
      const near = await history(common, centre - AROUND_BEFORE_MS, centre + AROUND_AFTER_MS, 1);
      const keep = near.filter((r) => r.flag || KEY_CODES.has(r.code)).sort((x, y) => (y.flag ? 1 : 0) - (x.flag ? 1 : 0));
      for (const r of keep.slice(0, AROUND_ROWS)) around.push(`- ${data(r.name)}: ${obsText(r)}`);
    }
    const lib: string[] = [];
    const seen = new Set<string>();
    for (const it of items.filter((x) => x.flag).slice(0, 4)) {
      const words = [it.name, it.analyte].filter((w): w is string => !!w?.trim());
      const group = [...new Set((await terms(words).catch(() => [words])).flat())].slice(0, 8);
      for (const h of await db.libSearch({ groups: [group], limit: 2 }).catch(() => [])) {
        const k = `${h.doc}:${h.part}`;
        if (seen.has(k) || lib.length >= 4) continue;
        seen.add(k);
        lib.push(libLine(h));
      }
    }
    const age = at === null ? null : Math.round((today - at) / (30 * DAY_MS));
    return [
      "<history>",
      `Report date: ${day ?? "not printed"}; today: ${ymd(today)}${age !== null && age >= 2 ? `; the report is about ${age} months old` : ""}.`,
      ...(later ? [`${later} indicator(s) have results recorded after this report: it is not the newest picture for them.`] : []),
      "Each line: the report's value, then the person's own records of the same indicator (newest first, units as recorded; compare only like units).",
      ...(lines.length ? lines : ["No indicator in this report has earlier records here."]),
      ...(unknown.length ? [`Not matched to a known indicator: ${data(unknown.slice(0, 12).join(", "))}.`] : []),
      ...(same.length ? [`Same indicator as a row above, not looked up again: ${data(same.slice(0, 12).join(", "))}.`] : []),
      ...(around.length
        ? [
            at === null
              ? "Other records from the last six months:"
              : "Other records within six months before to one month after the report date:",
            ...around,
          ]
        : []),
      ...(lib.length ? ["Passages from the person's reference library about the flagged results:", ...lib] : []),
      "</history>",
    ].join("\n");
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
      const timed = typeof a.to === "string" && a.to.length > 10 ? whenOf(a.to, now()) : null;
      const to = timed?.ms ?? dayMs(a.to, true);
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
          : `Window: ${from === null ? "the first record" : ymd(from)} to ${timed ? `just before ${a.to}` : `${to === null ? "today" : ymd(to - 1)}, inclusive`}.`;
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
        if (!hidden || !newest || !oldest) continue;
        const last = ymd(oldest.start_ms, oldest.tz_min);
        const day = ymd(hidden.start_ms, hidden.tz_min);
        const next = localMinute(hidden.start_ms + MINUTE_MS);
        const again =
          day !== last
            ? `to=${day}`
            : `${next > localMinute(newest.start_ms) ? "a higher limit" : `to=${next}`}, or to=${dayBefore(day)} to skip the rest of ${day}`;
        cut.push(
          `${oldest.name}: only the latest ${limit} rows are shown, ${last} to ${ymd(newest.start_ms, newest.tz_min)}.${day === last ? ` ${day} is shown only in part.` : ""} Earlier rows exist and are not shown; they are not missing. For them, call again with ${again}.`,
        );
      }
      const rows = got.filter((r) => shown.has(r));
      const lines = rows.map((r) => {
        const id = obsCite(r);
        const unit = unitText(r);
        const ref = r.ref ? ` | ref ${r.ref}${r.ref_unit ? ` (printed in ${r.ref_unit})` : ""}` : "";
        return `[${id}] ${dayOf(r)} | ${r.name} | ${r.cmp ?? ""}${valueText(r)}${unit}${r.flag ? ` ${r.flag}` : ""}${r.corrected ? " (corrected)" : ""}${ref} | ${r.source}`;
      });
      return {
        text: [...cut, window, `${rows.length} rows, newest first:`, ...lines, ABSENCE].join("\n"),
        rows: rows.length,
        ok: true,
      };
    }
    if (name === "query_sleep_room") return sleepRoom(a);
    if (name === "search_library") {
      const words = Array.isArray(a.keywords) ? a.keywords.filter((w): w is string => typeof w === "string").slice(0, 8) : [];
      if (!words.length) return { text: "Error: keywords is required.", rows: 0, ok: false };
      const groups = await terms(words).catch(() => words.map((w) => [w]));
      const hits = await db.libSearch({ groups, limit: 5 });
      if (!hits.length)
        return {
          text: `No passage in the reference library matches ${JSON.stringify(words)}. Answer from general knowledge and say so.`,
          rows: 0,
          ok: true,
        };
      return { text: hits.map(libLine).join("\n\n"), rows: hits.length, ok: true };
    }
    if (name === "read_library") {
      const ref = typeof a.ref === "string" ? a.ref.replace(/[[\]\s]/g, "") : "";
      const c = cites.get(ref);
      if (c?.kind !== "lib" || !c.sha)
        return {
          text: `Error: ${JSON.stringify(ref)} is not a library passage from this turn. Use a ref like r3 from search_library.`,
          rows: 0,
          ok: false,
        };
      const go = a.go === "next" || a.go === "prev" ? a.go : "here";
      const from = go === "here" && typeof a.from === "number" && Number.isFinite(a.from) ? a.from : undefined;
      const r = await db.libRead({
        sha: c.sha,
        sec: c.sec ?? 0,
        go,
        ...(c.at === undefined ? {} : { at: c.at }),
        ...(from === undefined ? {} : { from }),
      });
      if (!r) return { text: "Error: that passage can no longer be read; its document was removed.", rows: 0, ok: false };
      if (!r.text && go !== "here")
        return { text: `There is no ${go === "next" ? "later" : "earlier"} section in this document.`, rows: 0, ok: true };
      if (!r.text)
        return {
          text: r.next
            ? `That section has no more text. The next section is "${label(r.next)}": call read_library with ref ${ref} and go next.`
            : "That section has no more text, and it is the end of the document.",
          rows: 0,
          ok: true,
        };
      const text = libText(r.text);
      const id = cite({
        kind: "lib",
        doc: c.doc,
        name: r.name,
        part: c.part,
        text,
        sha: r.sha,
        sec: r.sec,
        at: r.from,
        head: r.head,
        ...(c.from ? { from: c.from } : {}),
        ...(c.src ? { src: c.src } : {}),
      });
      const after = r.more
        ? `More of this section follows: call read_library with ref ${id} and from ${r.to}.`
        : r.next
          ? `End of this section. The next section is "${label(r.next)}": call read_library with ref ${id} and go next.`
          : "End of the document.";
      return {
        text: `[${id}] ${sourceHead(c.from ?? "user", c.src)} · doc: ${docBit(r.name)} / ${docBit(r.head)}. ${after}\n${quoted(text)}`,
        rows: 1,
        ok: true,
      };
    }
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
  return { run, cites, proposed, digest };
}
