import type { CitySpace } from "@pol/app-kit";
import { CAMERA_IMAGE_ACCEPT } from "@pol/app-kit";
import { Button } from "@pol/ui-kit/button";
import { Combobox } from "@pol/ui-kit/combobox";
import { DatePicker } from "@pol/ui-kit/date-picker";
import { Input } from "@pol/ui-kit/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@pol/ui-kit/select";
import { Switch } from "@pol/ui-kit/switch";
import { TimePicker } from "@pol/ui-kit/time-picker";
import { ZonePicker } from "@pol/ui-kit/zone-picker";
import { CalendarClock, ImagePlus, Link2, MapPin, Minus, Plus, Repeat, Shuffle, Trash2, UserRound, X } from "lucide-react";
import { type CSSProperties, type KeyboardEvent, type ReactNode, type RefObject, useEffect, useId, useMemo, useRef, useState } from "react";
import { SHORT_ID, shortlist, twins } from "../guests.ts";
import { findSpaceConflict, matchCitySpace, type SpaceConflictInfo } from "../helpers.ts";
import type { PictureRef } from "../model.ts";
import { type Draft, draftRange, endBad, type Hints, pastOf, uniq, whenWhy } from "./form.tsx";
import { handleOf, isAccountHost, type Kit, type T } from "./kit.ts";
import {
  buildSeriesDates,
  clock,
  dayLabel,
  extractMeetingLink,
  formatDuration,
  hueOf,
  inputValue,
  localeNow,
  MOTIF_NAMES,
  MOTIFS,
  mdLabel,
  motifOf,
  placeKey,
  randomStyle,
  TINT_NAMES,
  TINTS,
  wall,
  zoned,
} from "./lib/ev.ts";
import { Mark } from "./parts.tsx";
import type { Style } from "./sheets.tsx";
import { SpaceSchedulePanel } from "./space-schedule.tsx";

type RepeatMode = "none" | "daily" | "weekly";

export interface RepeatState {
  readonly mode: RepeatMode;
  readonly count: number;
  readonly skipped: readonly string[];
}

export interface DraftAgendaRow {
  readonly id: string;
  readonly time: string;
  readonly title: string;
  readonly who: string;
  readonly by?: string;
}

const ONLINE = /^[a-z][\w+.-]*:\/\//i;
const ASK_WAIT = 300;
const SERIES_MIN = 2;
const SERIES_MAX = 12;

export function CreateWhen({
  t,
  d,
  set,
  repeat,
  setRepeat,
}: {
  readonly t: T;
  readonly d: Draft;
  readonly set: (p: Partial<Draft>) => void;
  readonly repeat: RepeatState;
  readonly setRepeat: (next: RepeatState) => void;
}): ReactNode {
  const lang = localeNow();
  const allDayId = useId();
  const [sDay = "", sTime = "19:00"] = d.start.split("T");
  const endBase = d.end || (Number.isFinite(zoned(d.start, d.tz)) ? inputValue(zoned(d.start, d.tz) + 2 * 3600e3, d.tz) : d.start);
  const [eDay = "", eTime = "21:00"] = d.end.split("T");
  const [bDay = "", bTime = "21:00"] = endBase.split("T");
  const [today = "", nowHm = ""] = inputValue(Date.now(), d.tz).split("T");
  const endDay = eDay || bDay;
  // biome-ignore lint/complexity/useMathMinMax: two days written YYYY-MM-DD, compared as text
  const endFrom = sDay > today ? sDay : today;
  const endMin = [endDay === today ? nowHm : "", endDay === sDay ? sTime : ""].sort().pop() || undefined;
  const past = pastOf(d);
  const bad = endBad(d) || past.end;
  const why = whenWhy(t, d);

  const range = draftRange(d);
  const duration =
    range.end !== null && Number.isFinite(range.start) && Number.isFinite(range.end)
      ? formatDuration(t, range.start, range.end, !!d.allDay)
      : "";

  const setStart = (nextStart: string): void => {
    if (d.allDay) {
      const prevS = Date.parse(`${sDay}T00:00Z`);
      const prevE = Date.parse(`${eDay || sDay}T00:00Z`);
      const nextDay = nextStart.split("T")[0] ?? sDay;
      const nextS = Date.parse(`${nextDay}T00:00Z`);
      const spanDays = Number.isFinite(prevS) && Number.isFinite(prevE) && prevE >= prevS ? prevE - prevS : 0;
      const nextEDay = Number.isFinite(nextS) ? new Date(nextS + spanDays).toISOString().slice(0, 10) : nextDay;
      set({ start: `${nextDay}T${sTime}`, end: `${nextEDay}T${eTime || bTime}` });
      return;
    }
    const a = zoned(d.start, d.tz);
    const b = zoned(nextStart, d.tz);
    const e = d.end ? zoned(d.end, d.tz) : Number.NaN;
    set({
      start: nextStart,
      ...(Number.isFinite(a) && Number.isFinite(b) && Number.isFinite(e) ? { end: inputValue(e + b - a, d.tz) } : {}),
    });
  };

  const toggleAllDay = (on: boolean): void => {
    if (on) {
      set({ allDay: true, end: `${eDay && eDay >= sDay ? eDay : sDay}T${eTime || bTime}` });
    } else {
      const nextStart = `${sDay}T${sTime || "19:00"}`;
      const sMs = zoned(nextStart, d.tz);
      const nextEnd = Number.isFinite(sMs) ? inputValue(sMs + 2 * 3600e3, d.tz) : `${sDay}T21:00`;
      set({ allDay: false, start: nextStart, end: nextEnd });
    }
  };

  const seriesDates = useMemo(
    () => (repeat.mode === "none" ? [] : buildSeriesDates(sDay, repeat.mode, repeat.count)),
    [repeat.mode, repeat.count, sDay],
  );
  const skippedSet = useMemo(() => new Set(repeat.skipped), [repeat.skipped]);
  const activeCount = seriesDates.filter((day) => !skippedSet.has(day)).length;
  const skippedCount = seriesDates.length - activeCount;

  const toggleSkip = (day: string): void => {
    if (day === seriesDates[0]) return;
    if (skippedSet.has(day)) {
      setRepeat({ ...repeat, skipped: repeat.skipped.filter((x) => x !== day) });
    } else if (activeCount > 1) {
      setRepeat({ ...repeat, skipped: [...repeat.skipped, day] });
    }
  };

  const setRepeatMode = (mode: string): void => {
    const next: RepeatMode = mode === "daily" || mode === "weekly" ? mode : "none";
    setRepeat({ mode: next, count: repeat.count, skipped: [] });
  };

  return (
    <div className="ev-time-wrap">
      <div className="ev-fbox ev-time-card">
        <div className="ev-when-row ev-create-when-row" data-allday={d.allDay ? "" : undefined} data-bad={past.start ? "" : undefined}>
          <span className="ev-dot" aria-hidden />
          <span className="grow">{t("Starts", { $ctx: "Form: start time" })}</span>
          <DatePicker
            tone="warm"
            aria-label={t("Start date")}
            lang={lang}
            timeZone={d.tz}
            from={today}
            value={sDay}
            invalid={past.start}
            onChange={(x) => setStart(`${x}T${sTime}`)}
          />
          {d.allDay ? null : (
            <TimePicker
              tone="warm"
              aria-label={t("Start time")}
              lang={lang}
              {...(sDay === today ? { min: nowHm } : {})}
              value={sTime}
              invalid={past.start}
              onChange={(x) => setStart(`${sDay}T${x}`)}
            />
          )}
        </div>
        <div className="ev-when-row ev-create-when-row" data-allday={d.allDay ? "" : undefined} data-bad={bad ? "" : undefined}>
          <span className="ev-dot end" aria-hidden />
          <span className="grow">
            {t("Ends", { $ctx: "Form: end time" })}
            {duration ? <span className="ev-dur-in">{duration}</span> : null}
          </span>
          <DatePicker
            tone="warm"
            aria-label={t("End date")}
            lang={lang}
            timeZone={d.tz}
            from={endFrom}
            value={eDay || sDay}
            invalid={bad}
            onChange={(x) => set({ end: `${x}T${eTime || bTime}` })}
          />
          {d.allDay ? null : (
            <TimePicker
              tone="warm"
              aria-label={t("End time")}
              lang={lang}
              {...(endMin === undefined ? {} : { min: endMin })}
              value={eTime}
              invalid={bad}
              onChange={(x) => set({ end: `${eDay || bDay}T${x}` })}
            />
          )}
          {duration ? <span className="ev-dur">{duration}</span> : null}
        </div>
        <div className="ev-time-bar">
          <div className="ev-time-allday">
            <Switch id={allDayId} checked={!!d.allDay} onCheckedChange={toggleAllDay} />
            <label htmlFor={allDayId}>{t("All day")}</label>
          </div>
          <ZonePicker
            tone="warm"
            className="ev-tz-inline"
            label={t("Time zone")}
            placeholder={t("Search for a city, time zone or GMT+7")}
            lang={lang}
            value={d.tz}
            onChange={(tz) => set({ tz })}
          />
          <Select value={repeat.mode} onValueChange={setRepeatMode}>
            <SelectTrigger className="ev-repeat-sel" aria-label={t("Repeat")}>
              <Repeat aria-hidden />
              <SelectValue />
            </SelectTrigger>
            <SelectContent tone="warm" align="end" className="ev-sheet">
              <SelectItem value="none">{t("Never")}</SelectItem>
              <SelectItem value="daily">{t("Daily")}</SelectItem>
              <SelectItem value="weekly">{t("Weekly")}</SelectItem>
            </SelectContent>
          </Select>
        </div>
        {repeat.mode !== "none" ? (
          <div className="ev-series">
            <div className="ev-series-head">
              <span className="ev-series-label">
                {skippedCount > 0
                  ? `${t("{n} sessions", { $ctx: "series total", n: activeCount })} · ${t("{n} skipped", { n: skippedCount })}`
                  : `${t("{n} sessions", { $ctx: "series total", n: activeCount })} · ${t("Select a date to skip that session.")}`}
              </span>
              <span className="ev-stepper">
                <Button
                  variant="ghost"
                  aria-label={t("Decrease")}
                  disabled={repeat.count <= SERIES_MIN}
                  onClick={() => setRepeat({ ...repeat, count: Math.max(SERIES_MIN, repeat.count - 1) })}
                >
                  <Minus aria-hidden />
                </Button>
                <span className="ev-series-n">{t("{n} sessions", { n: repeat.count })}</span>
                <Button
                  variant="ghost"
                  aria-label={t("Increase")}
                  disabled={repeat.count >= SERIES_MAX}
                  onClick={() => setRepeat({ ...repeat, count: Math.min(SERIES_MAX, repeat.count + 1) })}
                >
                  <Plus aria-hidden />
                </Button>
              </span>
            </div>
            <div className="ev-series-chips">
              {seriesDates.map((day, idx) => {
                const isSkipped = skippedSet.has(day);
                const w = wall(zoned(`${day}T12:00`, d.tz), d.tz);
                return (
                  <button
                    key={day}
                    type="button"
                    className={`ev-series-chip${isSkipped ? " skipped" : ""}`}
                    disabled={idx === 0}
                    aria-pressed={!isSkipped}
                    onClick={() => toggleSkip(day)}
                  >
                    {mdLabel(w)}
                  </button>
                );
              })}
            </div>
          </div>
        ) : null}
      </div>
      {why ? (
        <p className="say bad ev-when-why" role="alert">
          {why}
        </p>
      ) : null}
    </div>
  );
}

interface PlaceOption {
  readonly value: string;
  readonly label: string;
  readonly hint?: string;
  readonly group?: string;
  readonly online?: boolean;
}

export function InlinePlace({
  t,
  placeRef,
  value,
  link,
  space,
  startMs,
  endMs,
  tz = "UTC",
  conflict,
  hints,
  error,
  onPlaceChange,
  onLinkChange,
}: {
  readonly t: T;
  readonly placeRef: RefObject<HTMLInputElement | null>;
  readonly value: string;
  readonly link: string;
  readonly space?: string;
  readonly startMs: number;
  readonly endMs: number;
  readonly tz?: string;
  readonly conflict?: SpaceConflictInfo;
  readonly hints: Hints;
  readonly error?: string;
  readonly onPlaceChange: (place: string, space?: string) => void;
  readonly onLinkChange: (link: string) => void;
}): ReactNode {
  const [open, setOpen] = useState(false);
  const [lit, setLit] = useState(-1);
  const [remote, setRemote] = useState<readonly { readonly label: string; readonly place: string }[]>([]);
  const [extracted, setExtracted] = useState(false);
  const listId = useId();
  const q = value.trim().replace(/\s+/g, " ");
  const online = ONLINE.test(q);

  const spaceByKey = useMemo(() => {
    const map = new Map<string, CitySpace>();
    for (const sp of hints.spaces ?? []) {
      const k = placeKey(sp.name);
      if (k && !map.has(k)) map.set(k, sp);
    }
    return map;
  }, [hints.spaces]);

  useEffect(() => {
    setRemote([]);
    if (!open || online || q.length < 2) return;
    const stop = new AbortController();
    const timer = setTimeout(() => {
      hints.ask?.(q, localeNow()).then(
        (items) => {
          if (!stop.signal.aborted) setRemote([...items]);
        },
        () => {},
      );
    }, ASK_WAIT);
    return () => {
      clearTimeout(timer);
      stop.abort();
    };
  }, [open, q, online, hints.ask]);

  const options = useMemo((): PlaceOption[] => {
    const spaceHint = (sp: CitySpace): string => {
      const hit = findSpaceConflict(t, hints.spaceHolds ?? [], sp, [{ start: startMs, end: endMs }], tz);
      if (hit) return hit.message;
      const rule = sp.rule === "direct" ? t("Direct booking") : sp.rule === "open" ? t("Open") : t("Review required");
      return [sp.cap > 0 ? t("{n, plural, one {# person} other {# people}}", { n: sp.cap }) : "", rule].filter(Boolean).join(" · ");
    };
    const toOption = (p: string, group?: string): PlaceOption => {
      const sp = spaceByKey.get(placeKey(p));
      const hint = sp ? spaceHint(sp) : undefined;
      return { value: p, label: p, ...(hint ? { hint } : {}), ...(group ? { group } : {}) };
    };
    if (online) return [{ value: q, label: q, hint: t("Online link"), online: true }];
    if (!q) {
      const recentGroup = t("Recent", { $ctx: "Place popover group: places used by events I created or hosted" });
      const commonGroup = t("Common Places in This City");
      const usual = uniq([...hints.common, ...hints.past.slice(0, 5)], hints.recent).slice(0, 6);
      return [
        ...hints.recent.map((p, i) => toOption(p, i === 0 ? recentGroup : undefined)),
        ...usual.map((p, i) => toOption(p, i === 0 ? commonGroup : undefined)),
      ];
    }
    const want = placeKey(q);
    const local = uniq([...hints.recent, ...hints.common, ...hints.past])
      .filter((p) => placeKey(p).includes(want))
      .slice(0, 6);
    const seen = new Set(local.map(placeKey));
    const far = remote.filter((x) => {
      const k = placeKey(x.place);
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
    return [
      ...local.map((p) => toOption(p)),
      ...far.map((x) => {
        const hint = x.place.startsWith(`${x.label}, `) ? x.place.slice(x.label.length + 2) : x.place === x.label ? undefined : x.place;
        return { value: x.place, label: x.label, ...(hint ? { hint } : {}) };
      }),
    ];
  }, [online, q, hints.recent, hints.common, hints.past, remote, spaceByKey, startMs, endMs, hints.spaceHolds, t, tz]);

  const updatePlace = (next: string): void => {
    setLit(-1);
    if (!hints.spaces || hints.spaces.length === 0) {
      onPlaceChange(next);
      return;
    }
    const matched = spaceByKey.get(placeKey(next));
    onPlaceChange(next, matched ? matched.id : "");
  };

  const pick = (p: string): void => {
    updatePlace(p);
    setOpen(false);
  };

  const onPlaceKey = (e: KeyboardEvent<HTMLInputElement>): void => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "ArrowDown" && options.length > 0) {
      e.preventDefault();
      setOpen(true);
      setLit((i) => (i + 1) % options.length);
    } else if (e.key === "ArrowUp" && options.length > 0) {
      e.preventDefault();
      setOpen(true);
      setLit((i) => (i <= 0 ? options.length : i) - 1);
    } else if (e.key === "Enter") {
      if (open && lit >= 0 && options[lit]) {
        e.preventDefault();
        pick(options[lit].value);
      } else {
        setOpen(false);
      }
    } else if (e.key === "Escape" && open) {
      e.preventDefault();
      setOpen(false);
    }
  };

  const pickedSpace = matchCitySpace(hints.spaces, value, space);
  const takenNow = conflict ?? findSpaceConflict(t, hints.spaceHolds ?? [], pickedSpace, [{ start: startMs, end: endMs }], tz);

  const showList = open && options.length > 0;

  const handleLinkInput = (raw: string): void => {
    const res = extractMeetingLink(raw);
    onLinkChange(res.url);
    setExtracted(res.extracted);
  };

  const hasBad = !!(error || takenNow);

  return (
    <div className="ev-place-stack">
      <div className="ev-place-wrap">
        <div className="ev-fbox ev-inrow" data-bad={hasBad ? "" : undefined}>
          {online ? <Link2 className="ev-opt-i" aria-hidden /> : <MapPin className="ev-opt-i" aria-hidden />}
          <input
            ref={placeRef}
            className="ev-inrow-in"
            role="combobox"
            aria-label={t("Location")}
            aria-expanded={showList}
            aria-controls={showList ? listId : undefined}
            aria-autocomplete="list"
            aria-activedescendant={showList && lit >= 0 ? `${listId}-${lit}` : undefined}
            aria-invalid={hasBad ? true : undefined}
            autoComplete="off"
            maxLength={200}
            placeholder={t("Place or online link")}
            value={value}
            onFocus={() => setOpen(true)}
            onBlur={() => setOpen(false)}
            onChange={(x) => {
              updatePlace(x.target.value);
              setOpen(true);
            }}
            onKeyDown={onPlaceKey}
          />
          {value ? (
            <button
              type="button"
              className="ev-inrow-x"
              aria-label={t("Clear")}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => updatePlace("")}
            >
              <X aria-hidden />
            </button>
          ) : null}
        </div>
        {showList ? (
          <div id={listId} role="listbox" aria-label={t("Location")} className="ev-place-list">
            {options.map((opt, i) => (
              <div key={opt.value}>
                {opt.group ? <div className="ev-place-grp">{opt.group}</div> : null}
                {/* biome-ignore lint/a11y/useKeyWithClickEvents: keyboard navigation is handled on the combobox input via aria-activedescendant */}
                <div
                  id={`${listId}-${i}`}
                  role="option"
                  tabIndex={-1}
                  aria-selected={i === lit}
                  className="ev-place-opt"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => pick(opt.value)}
                >
                  {opt.online ? <Link2 className="ev-opt-i" aria-hidden /> : <MapPin className="ev-opt-i" aria-hidden />}
                  <span className="ev-place-opt-b">
                    <span className="ev-place-opt-t">{opt.label}</span>
                    {opt.hint ? <span className="ev-place-opt-h">{opt.hint}</span> : null}
                  </span>
                </div>
              </div>
            ))}
            {!online && q && remote.length > 0 ? <div className="ev-place-foot">© OpenStreetMap</div> : null}
          </div>
        ) : null}
      </div>
      {error ? (
        <p className="say bad ev-when-why" role="alert">
          {error}
        </p>
      ) : null}
      {takenNow ? (
        <p className="say bad ev-when-why" role="alert">
          {takenNow.message}
        </p>
      ) : null}
      <SpaceSchedulePanel
        t={t}
        space={pickedSpace}
        holds={hints.spaceHolds ?? []}
        startMs={startMs}
        endMs={endMs}
        tz={tz}
        {...(takenNow === undefined ? {} : { conflict: takenNow })}
      />
      <div className="ev-fbox ev-inrow">
        <Link2 className="ev-opt-i" aria-hidden />
        <input
          className="ev-inrow-in"
          type="text"
          inputMode="url"
          autoComplete="off"
          maxLength={500}
          aria-label={t("Meeting link")}
          placeholder={t("Meeting link (optional). You can paste a Tencent Meeting or Zoom invite.")}
          value={link}
          onPaste={(e) => {
            const pasted = e.clipboardData?.getData("text") ?? "";
            const res = extractMeetingLink(pasted);
            if (res.extracted) {
              e.preventDefault();
              onLinkChange(res.url);
              setExtracted(true);
            }
          }}
          onChange={(x) => handleLinkInput(x.target.value)}
        />
        {extracted && link ? <span className="ev-tag ok">{t("Link extracted")}</span> : null}
        {link ? (
          <button
            type="button"
            className="ev-inrow-x"
            aria-label={t("Clear")}
            onClick={() => {
              onLinkChange("");
              setExtracted(false);
            }}
          >
            <X aria-hidden />
          </button>
        ) : null}
      </div>
    </div>
  );
}

function SpeakerField({
  k,
  row,
  people,
  change,
}: {
  readonly k: Kit;
  readonly row: DraftAgendaRow;
  readonly people: readonly string[];
  readonly change: (speaker: { readonly who: string; readonly by?: string }) => void;
}) {
  const { t } = k;
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const matches = open ? shortlist(people, { want: query, nameOf: k.nameOf, handleOf: (did) => handleOf(k, did) }) : undefined;
  const items =
    matches?.list.map((did) => {
      const handle = handleOf(k, did);
      return { value: did, label: k.nameOf(did), hint: handle ? `@${handle}` : did.slice(-SHORT_ID) };
    }) ?? [];
  return (
    <div className="ev-ag-field">
      {row.by ? (
        <div className="ev-ag-picked">
          <span dir="auto">{k.nameOf(row.by, row.who)}</span>
          <Button variant="ghost" aria-label={t("Remove Speaker")} onClick={() => change({ who: "" })}>
            <X aria-hidden />
          </Button>
        </div>
      ) : (
        <Input
          className="ev-create-ag-who"
          aria-label={t("Speaker (optional)")}
          placeholder={t("Speaker (optional)")}
          maxLength={80}
          value={row.who}
          onChange={(e) => change({ who: e.target.value })}
        />
      )}
      {people.length > 0 && (
        <Combobox
          tone="warm"
          label={t("Choose Speaker")}
          open={open}
          onOpenChange={(next) => {
            setOpen(next);
            setQuery("");
          }}
          trigger={
            <Button variant="ghost" aria-label={t("Choose Speaker")}>
              <UserRound aria-hidden />
            </Button>
          }
          text={query}
          onTextChange={setQuery}
          placeholder={t("Name or handle")}
          groups={[{ items }]}
          onPick={(by) => {
            change({ by, who: k.nameOf(by).trim().slice(0, 80) });
            setOpen(false);
          }}
        />
      )}
    </div>
  );
}

export function InlineAgenda({
  k,
  people,
  rows,
  defaultTime,
  onChange,
}: {
  readonly k: Kit;
  readonly people: readonly string[];
  readonly rows: readonly DraftAgendaRow[];
  readonly defaultTime: string;
  readonly onChange: (next: readonly DraftAgendaRow[]) => void;
}): ReactNode {
  const { t } = k;
  const lang = localeNow();
  const seq = useRef(rows.length);

  const nextTime = (): string => {
    const last = rows.at(-1)?.time;
    if (!last) return defaultTime || "19:00";
    const [hStr = "19", mStr = "00"] = last.split(":");
    const total = (Number(hStr) * 60 + Number(mStr) + 30) % (24 * 60);
    const hh = String(Math.floor(total / 60)).padStart(2, "0");
    const mm = String(total % 60).padStart(2, "0");
    return `${hh}:${mm}`;
  };

  const add = (): void => {
    seq.current += 1;
    onChange([...rows, { id: `ag-${seq.current}`, time: nextTime(), title: "", who: "" }]);
  };

  const update = (id: string, patch: Partial<DraftAgendaRow>): void => {
    onChange(rows.map((r) => (r.id === id ? { ...r, ...patch } : r)));
  };

  const remove = (id: string): void => {
    onChange(rows.filter((r) => r.id !== id));
  };

  return (
    <section className="ev-create-ag">
      <div className="ev-create-ag-h">
        <div className="ev-create-ag-title">
          <CalendarClock className="ev-opt-i" aria-hidden />
          <h4>{t("Agenda")}</h4>
          {rows.length > 0 ? <span className="ev-n">{t("{n, plural, one {# item} other {# items}}", { n: rows.length })}</span> : null}
        </div>
        <Button variant="ghost" className="ev-create-ag-add" onClick={add}>
          <Plus aria-hidden />
          {t("Add Item")}
        </Button>
      </div>
      {rows.length > 0 ? (
        <ol className="ev-create-ag-list">
          {rows.map((row) => (
            <li key={row.id} className="ev-create-ag-row">
              <TimePicker
                tone="warm"
                className="ev-create-ag-t"
                lang={lang}
                value={row.time}
                aria-label={t("Time")}
                onChange={(time) => update(row.id, { time })}
              />
              <Input
                className="ev-create-ag-in"
                aria-label={t("Agenda item title")}
                placeholder={t("Agenda item title")}
                maxLength={120}
                value={row.title}
                onChange={(x) => update(row.id, { title: x.target.value })}
              />
              <SpeakerField
                k={k}
                row={row}
                people={people}
                change={(speaker) => {
                  const { by: _, ...rest } = row;
                  onChange(rows.map((r) => (r.id === row.id ? { ...rest, ...speaker } : r)));
                }}
              />
              <Button variant="ghost" className="ev-create-ag-del" aria-label={t("Delete This Item")} onClick={() => remove(row.id)}>
                <Trash2 aria-hidden />
              </Button>
            </li>
          ))}
        </ol>
      ) : null}
    </section>
  );
}

export function HostsPicker({
  k,
  hosts,
  candidates,
  onChange,
}: {
  readonly k: Kit;
  readonly hosts: readonly string[];
  readonly candidates: readonly string[];
  readonly onChange: (next: readonly string[]) => void;
}): ReactNode {
  const { t } = k;
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const listId = useId();
  const excluded = useMemo(() => new Set(hosts), [hosts]);
  const pool = useMemo(() => candidates.filter((who) => !excluded.has(who)), [candidates, excluded]);
  const trimmed = q.trim();
  const { list } = useMemo(
    () => shortlist(pool, { want: trimmed.toLowerCase(), nameOf: (who) => k.nameOf(who), handleOf: (who) => handleOf(k, who) }),
    [pool, trimmed, k],
  );
  const shown = list.slice(0, 8);
  const same = useMemo(() => twins(shown, (who) => k.nameOf(who)), [shown, k]);
  const accountCount = useMemo(() => hosts.filter(isAccountHost).length, [hosts]);
  const customName = trimmed.startsWith("@") ? trimmed.slice(1).trim() : trimmed;
  const canCreateCustom =
    customName !== "" &&
    !shown.some(
      (who) =>
        who.toLowerCase() === customName.toLowerCase() ||
        k.nameOf(who).toLowerCase() === customName.toLowerCase() ||
        (handleOf(k, who)?.toLowerCase() ?? "") === customName.toLowerCase(),
    ) &&
    !hosts.some(
      (h) =>
        h.toLowerCase() === customName.toLowerCase() ||
        k.nameOf(h).toLowerCase() === customName.toLowerCase() ||
        (handleOf(k, h)?.toLowerCase() ?? "") === customName.toLowerCase(),
    );
  const dropdownOpen = open && (shown.length > 0 || canCreateCustom);

  const add = (who: string): void => {
    const v = who.trim();
    if (!v || excluded.has(v)) return;
    onChange([...hosts, v]);
    setQ("");
    setOpen(false);
  };

  const commitTyped = (): void => {
    const raw = trimmed.startsWith("@") ? trimmed.slice(1).trim().toLowerCase() : trimmed.toLowerCase();
    if (!raw) return;
    const exact = pool.find(
      (who) => who.toLowerCase() === raw || k.nameOf(who).toLowerCase() === raw || (handleOf(k, who)?.toLowerCase() ?? "") === raw,
    );
    if (exact) {
      add(exact);
      return;
    }
    if (shown[0] && !canCreateCustom) {
      add(shown[0]);
      return;
    }
    if (canCreateCustom) add(customName);
  };

  return (
    <section className="ev-fbox ev-hosts-card">
      <div className="ev-hosts-card-h">
        <UserRound className="ev-opt-i" aria-hidden />
        <span>{t("Hosts")}</span>
      </div>
      {hosts.length > 0 ? (
        <div className="ev-cohost-chips">
          {hosts.map((who) => {
            const handle = isAccountHost(who) ? handleOf(k, who) : undefined;
            const removable = k.city?.reviewer ? hosts.length > 1 : !(isAccountHost(who) && accountCount <= 1);
            return (
              <span key={who} className="ev-cohost-chip">
                <Mark who={who} size={18} />
                <span>{k.nameOf(who)}</span>
                {handle ? <span className="ev-handle">@{handle}</span> : null}
                {removable ? (
                  <button
                    type="button"
                    aria-label={t("Remove {name}", { name: k.nameOf(who) })}
                    onClick={() => onChange(hosts.filter((x) => x !== who))}
                  >
                    <X aria-hidden />
                  </button>
                ) : null}
              </span>
            );
          })}
        </div>
      ) : null}
      <div className="ev-cohost-search">
        <input
          className="ev-cohost-in"
          role="combobox"
          aria-label={t("Add Host")}
          aria-expanded={dropdownOpen}
          aria-controls={dropdownOpen ? listId : undefined}
          placeholder={t("Search by name or @handle, or enter a name")}
          autoComplete="off"
          value={q}
          onFocus={() => setOpen(true)}
          onBlur={() => setOpen(false)}
          onChange={(x) => {
            setQ(x.target.value);
            setOpen(true);
          }}
          onKeyDown={(e) => {
            if (e.key === "Escape") setOpen(false);
            else if (e.key === "Enter" && trimmed !== "") {
              e.preventDefault();
              commitTyped();
            }
          }}
        />
        {dropdownOpen ? (
          <div id={listId} role="listbox" aria-label={t("Hosts")} className="ev-place-list">
            {shown.map((who) => {
              const handle = handleOf(k, who);
              return (
                // biome-ignore lint/a11y/useKeyWithClickEvents: selection via click or Enter on combobox input
                <div
                  key={who}
                  role="option"
                  tabIndex={-1}
                  aria-selected={false}
                  className="ev-place-opt"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => add(who)}
                >
                  <Mark who={who} size={22} />
                  <span className="ev-place-opt-t">
                    {k.nameOf(who)}
                    {handle ? (
                      <span className="ev-handle"> @{handle}</span>
                    ) : same.has(who) ? (
                      <span className="ev-id"> {who.slice(0, SHORT_ID)}</span>
                    ) : null}
                  </span>
                </div>
              );
            })}
            {canCreateCustom ? (
              // biome-ignore lint/a11y/useKeyWithClickEvents: selection via click or Enter on combobox input
              <div
                role="option"
                tabIndex={-1}
                aria-selected={false}
                className="ev-place-opt ev-place-custom"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => add(customName)}
              >
                <Mark who={customName} size={22} />
                <span className="ev-place-opt-t">＋ {t("Add “{name}”", { name: customName })}</span>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </section>
  );
}

function KeptCoverImage({ k, cid, type }: { readonly k: Kit; readonly cid: string; readonly type: string }): ReactNode {
  const src = k.useFile(cid, type);
  if (!src) return null;
  return <img src={src} alt="" draggable={false} referrerPolicy="no-referrer" />;
}

export function PosterWorkbench({
  k,
  id,
  d,
  style,
  localSrc,
  kept,
  cityName,
  hostLine,
  repeatBadge,
  onPickFile,
  onClearCover,
  onStyleChange,
}: {
  readonly k: Kit;
  readonly id: string;
  readonly d: Draft;
  readonly style: Style;
  readonly localSrc: string;
  readonly kept: PictureRef | null;
  readonly cityName: string;
  readonly hostLine: string;
  readonly repeatBadge: string;
  readonly onPickFile: (file: File) => void;
  readonly onClearCover: () => void;
  readonly onStyleChange: (patch: Partial<Style>) => void;
}): ReactNode {
  const { t } = k;
  const fileRef = useRef<HTMLInputElement>(null);
  const hasImage = !!(localSrc || kept);
  const tints = TINT_NAMES(t);
  const motifs = MOTIF_NAMES(t);
  const h = hueOf({ id, tint: style.tint });
  const range = draftRange(d);
  const startMs = Number.isFinite(range.start) ? range.start : Date.now();
  const w0 = wall(startMs, d.tz);
  const w1 = range.end && Number.isFinite(range.end) ? wall(range.end, d.tz) : null;
  const timeText = d.allDay
    ? `${dayLabel(w0)} · ${t("All day")}`
    : `${dayLabel(w0)} · ${clock(w0)}${w1 && w1.key === w0.key ? `–${clock(w1)}` : ""}`;
  const placeText = d.place.trim();

  return (
    <aside className="ev-create-side" aria-label={t("Poster style")}>
      <div className="ev-create-preview">
        {hasImage ? (
          <span className="ev-poster cover big ev-create-poster" aria-hidden="true">
            {localSrc ? (
              <img src={localSrc} alt="" draggable={false} referrerPolicy="no-referrer" />
            ) : kept && "cid" in kept ? (
              <KeptCoverImage k={k} cid={kept.cid} type={kept.type} />
            ) : kept && "url" in kept ? (
              <img src={kept.url} alt="" draggable={false} referrerPolicy="no-referrer" />
            ) : null}
          </span>
        ) : (
          <span
            className="ev-poster big ev-create-poster"
            data-motif={motifOf(style)}
            style={{ "--h": String(h) } as CSSProperties}
            aria-hidden="true"
          >
            <span className="ev-poster-top">
              {repeatBadge ? (
                <span className="ev-poster-pill">{repeatBadge}</span>
              ) : cityName ? (
                <span className="ev-poster-pill">{cityName}</span>
              ) : null}
              <b>{d.title.trim() || t("No name")}</b>
            </span>
            <span className="ev-poster-meta">
              <i>{timeText}</i>
              {placeText ? <span className="ev-poster-sub">{placeText}</span> : null}
              {hostLine ? <span className="ev-poster-sub">{hostLine}</span> : null}
            </span>
          </span>
        )}
      </div>

      <input
        ref={fileRef}
        type="file"
        accept={CAMERA_IMAGE_ACCEPT}
        hidden
        onChange={(x) => {
          const picked = x.target.files?.[0];
          x.target.value = "";
          if (picked) onPickFile(picked);
        }}
      />

      <div className="ev-poster-bar">
        <Button variant="secondary" className="ev-poster-up" onClick={() => fileRef.current?.click()}>
          <ImagePlus aria-hidden />
          {hasImage ? t("Change Image") : t("Upload Image")}
        </Button>
        {hasImage ? (
          <Button variant="ghost" onClick={onClearCover}>
            {t("Remove Cover")}
          </Button>
        ) : (
          <Button variant="ghost" onClick={() => onStyleChange(randomStyle())}>
            <Shuffle aria-hidden />
            {t("Shuffle", { $ctx: "Button: randomly change the poster's colors and pattern" })}
          </Button>
        )}
      </div>

      {hasImage ? null : (
        <div className="ev-style-inline">
          <fieldset className="ev-tints-inline" aria-label={t("Color")}>
            {Object.keys(TINTS).map((key) => (
              <button
                key={key}
                type="button"
                className="ev-tint-dot"
                style={{ "--h": String(TINTS[key]) } as CSSProperties}
                aria-label={tints[key]}
                title={tints[key]}
                aria-pressed={key === style.tint}
                onClick={() => onStyleChange({ tint: key })}
              />
            ))}
          </fieldset>
          <fieldset className="ev-motifs-inline" aria-label={t("Pattern")}>
            {MOTIFS.map((m) => (
              <button
                key={m}
                type="button"
                className="ev-motif-btn"
                aria-pressed={m === style.motif}
                onClick={() => onStyleChange({ motif: m })}
              >
                <span className="ev-poster" data-motif={m} style={{ "--h": String(h) } as CSSProperties} aria-hidden="true" />
                <span>{motifs[m]}</span>
              </button>
            ))}
          </fieldset>
        </div>
      )}
    </aside>
  );
}
