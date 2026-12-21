import { formatEventTime, zonedEventTime } from "@pol/app-kit";
import { useId, useRef, useState } from "react";
import { DatePicker } from "./date-picker.tsx";
import { Switch } from "./switch.tsx";
import { TimePicker } from "./time-picker.tsx";
import { ZonePicker } from "./zone-picker.tsx";
import "./generated-schedule.css";

type Range = { start?: number | undefined; end?: number | undefined; tz: string; allDay: boolean };
type Words = (s: string) => string;

export function scheduleZone(raw: unknown) {
  try {
    if (typeof raw === "string" && raw) return new Intl.DateTimeFormat("en", { timeZone: raw }).resolvedOptions().timeZone;
  } catch {}
  return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
}

function localInput(ts: unknown, zone: string) {
  return typeof ts === "number" && Number.isFinite(new Date(ts).getTime()) ? formatEventTime(ts, zone).slice(0, 16) : "";
}
function fromInput(text: string, zone: string) {
  const at = zonedEventTime(text, zone);
  return Number.isFinite(at) ? at : undefined;
}
function boundary(v: string, last: boolean) {
  return v ? v.slice(0, 10) + (last ? "T23:59" : "T00:00") : "";
}
export function wholeDays(start: number, end: number | undefined, tz: string) {
  return {
    start: fromInput(boundary(localInput(start, tz), false), tz),
    end: fromInput(boundary(localInput(end ?? start, tz), true), tz),
  };
}
export function GeneratedSchedule({
  value,
  past,
  onChange,
  t,
  lang,
}: {
  value: Range;
  past?: "start" | "end" | undefined;
  onChange: (value: Range) => void;
  t: Words;
  lang: string;
}) {
  const id = useId();
  const { start, end, tz, allDay } = value;
  const now = localInput(Date.now(), tz);
  const today = now.slice(0, 10);
  const a = localInput(start, tz),
    b = localInput(end, tz);
  const timed = useRef<[string, string]>(["19:00", "21:00"]);
  const invalid = start !== undefined && end !== undefined && end <= start;
  const change = (key: "start" | "end", input: string) => {
    const ms = fromInput(allDay ? boundary(input, key === "end") : input, tz);
    if (key === "start" && start !== undefined && end !== undefined && end > start && ms !== undefined) {
      const day = (local: string) => Date.parse(local.slice(0, 10) + "T00:00Z");
      const next = allDay ? fromInput(boundary(new Date(day(input) + day(b) - day(a)).toISOString(), true), tz) : ms + end - start;
      onChange({ ...value, start: ms, end: next });
      return;
    }
    if (allDay && key === "start" && !end && ms !== undefined) {
      onChange({ ...value, ...wholeDays(ms, undefined, tz) });
      return;
    }
    onChange({ ...value, [key]: ms });
  };
  const toggle = (allDay: boolean) => {
    if (allDay) timed.current = [a.slice(11) || "19:00", b.slice(11) || ""];
    const [s, e] = timed.current;
    const from = fromInput(allDay ? boundary(a, false) : a.slice(0, 10) + "T" + s, tz);
    const until = !allDay && !e ? undefined : fromInput(allDay ? boundary(b || a, true) : (b || a).slice(0, 10) + "T" + e, tz);
    onChange({ start: from, end: until, tz, allDay });
  };
  return (
    <div className="ui-gen-schedule" data-field="range">
      {(["start", "end"] as const).map((key) => {
        const first = key === "start";
        const local = first ? a : b;
        const date = local.slice(0, 10);
        const time = local.slice(11);
        const bad = past === key || (!first && invalid);
        return (
          <div key={key} className="ui-gen-schedule-row">
            <span>{first ? t("Start") : t("End")}</span>
            <DatePicker
              aria-label={first ? t("Start date") : t("End date")}
              placeholder={t("Date")}
              lang={lang}
              timeZone={tz}
              from={first || a.slice(0, 10) < today ? today : a.slice(0, 10)}
              required={first || allDay}
              invalid={bad}
              value={date}
              onChange={(day) => change(key, day + "T" + (time || (first ? "19:00" : "21:00")))}
            />
            {!allDay && (
              <TimePicker
                aria-label={first ? t("Start time") : t("End time")}
                placeholder={t("Time")}
                required={first}
                lang={lang}
                {...(date === today ? { min: now.slice(11) } : {})}
                invalid={bad}
                value={time}
                disabled={!date && !a}
                onChange={(hm) => change(key, (date || a.slice(0, 10)) + "T" + hm)}
              />
            )}
          </div>
        );
      })}
      <div>
        <label htmlFor={id}>{t("All day")}</label>
        <Switch id={id} checked={allDay} onCheckedChange={toggle} />
        <ZonePicker
          label={t("Time Zone")}
          lang={lang}
          value={tz}
          onChange={(zone) => onChange({ ...value, tz: zone, start: fromInput(a, zone), end: fromInput(b, zone) })}
        />
      </div>
      {past === "start" ? (
        <small role="alert">{t("The start time can’t be in the past.")}</small>
      ) : invalid ? (
        <small role="alert">{t("Choose an end time after the start time.")}</small>
      ) : past === "end" ? (
        <small role="alert">{t("The end time can’t be in the past.")}</small>
      ) : null}
    </div>
  );
}

type Part = { at: number; title: string; who: string; by?: string; use?: string };
export function validAgenda(value: unknown): value is Part[] {
  return (
    Array.isArray(value) &&
    value.every(
      (v) =>
        v &&
        typeof v === "object" &&
        Number.isSafeInteger(v.at) &&
        Number.isFinite(new Date(v.at).getTime()) &&
        typeof v.title === "string" &&
        typeof v.who === "string",
    )
  );
}
export function GeneratedAgenda({
  parts,
  start,
  tz,
  onChange,
  t,
  max,
}: {
  parts: Part[];
  start: number | undefined;
  tz: string;
  onChange: (rows: Part[]) => void;
  t: Words;
  max: number;
}) {
  const [rowKeys, setKeys] = useState(() => parts.map(() => crypto.randomUUID()));
  const update = (at: number, patch: Partial<Part>) => onChange(parts.map((row, i) => (i === at ? { ...row, ...patch } : row)));
  return (
    <div className="ui-gen-agenda">
      <div>
        <span>{t("Agenda")}</span>
        <button
          type="button"
          disabled={!start || parts.length >= max}
          onClick={() => {
            if (start) {
              setKeys((prev) => [...prev, crypto.randomUUID()]);
              onChange([...parts, { at: parts.at(-1)?.at ?? start, title: "", who: "" }]);
            }
          }}
        >
          {t("Add Session")}
        </button>
      </div>
      {parts.map((part, i) => (
        <div key={rowKeys[i]}>
          <input
            aria-label={t("Start")}
            type="datetime-local"
            value={localInput(part.at, tz)}
            onChange={(e) => {
              const at = fromInput(e.target.value, tz);
              if (at !== undefined) update(i, { at });
            }}
          />
          <button
            type="button"
            onClick={() => {
              setKeys((prev) => prev.filter((_, j) => j !== i));
              onChange(parts.filter((_, j) => j !== i));
            }}
          >
            {t("Remove")}
          </button>
          <input
            aria-label={t("Session title")}
            placeholder={t("Session title")}
            required
            maxLength={120}
            value={part.title}
            onChange={(e) => update(i, { title: e.target.value })}
          />
          <input
            aria-label={t("Speaker")}
            placeholder={t("Speaker")}
            maxLength={80}
            value={part.who}
            onChange={(e) =>
              onChange(
                parts.map((row, j) =>
                  j === i ? { at: row.at, title: row.title, who: e.target.value, ...(row.use ? { use: row.use } : {}) } : row,
                ),
              )
            }
          />
        </div>
      ))}
    </div>
  );
}
