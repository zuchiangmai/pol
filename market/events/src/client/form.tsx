import { type CityHold, type CitySpace, DEFAULT_SPACE_HOLD_MS } from "@pol/app-kit";
import { Button } from "@pol/ui-kit/button";
import { Combobox, type ComboboxItem } from "@pol/ui-kit/combobox";
import { DatePicker } from "@pol/ui-kit/date-picker";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@pol/ui-kit/select";
import { Sheet } from "@pol/ui-kit/sheet";
import { TagInput } from "@pol/ui-kit/tag-input";
import { Textarea } from "@pol/ui-kit/textarea";
import { TimePicker } from "@pol/ui-kit/time-picker";
import { ZonePicker } from "@pol/ui-kit/zone-picker";
import { AlignLeft, CalendarRange, Hash, Landmark, Link2, MapPin } from "lucide-react";
import { type ReactNode, useEffect, useId, useState } from "react";
import { type Ev, type EvCity, TITLE_MAX } from "../model.ts";
import type { T } from "./kit.ts";
import { inputValue, localeNow, placeCounts, placeKey, SCOPE_HINTS, SCOPES, TAG_LEN, TAGS_MAX, tagCounts, zoned } from "./lib/ev.ts";
import { effectiveSpaceEnd, findSpaceConflict, matchCitySpace } from "./lib/space.ts";
import { SpaceSchedulePanel } from "./space-schedule.tsx";

type City = EvCity;

export interface Draft {
  readonly title: string;
  readonly start: string;
  readonly end: string;
  readonly tz: string;
  readonly allDay?: boolean;
  readonly place: string;
  readonly link?: string;
  readonly space?: string;
  readonly about: string;
  readonly tags: readonly string[];
}

export const draftOf = (e: {
  readonly title: string;
  readonly about: string;
  readonly place: string;
  readonly link?: string;
  readonly allDay?: boolean;
  readonly space?: string;
  readonly start: number;
  readonly end: number | null;
  readonly tz: string;
  readonly tags?: readonly string[];
}): Draft => ({
  title: e.title,
  about: e.about,
  place: e.place,
  ...(e.link ? { link: e.link } : {}),
  ...(e.allDay ? { allDay: true } : {}),
  ...(e.space ? { space: e.space } : {}),
  start: inputValue(e.start, e.tz),
  end: e.end ? inputValue(e.end, e.tz) : "",
  tz: e.tz,
  tags: e.tags || [],
});

/** Resolves start/end timestamps of a draft, accounting for all-day mode (00:00 to 23:59 in d.tz). */
export function draftRange(d: Draft): { readonly start: number; readonly end: number | null } {
  if (d.allDay) {
    const sDay = d.start.split("T")[0] ?? "";
    const eDay = (d.end.split("T")[0] ?? "") || sDay;
    return { start: zoned(`${sDay}T00:00`, d.tz), end: zoned(`${eDay}T23:59`, d.tz) };
  }
  return { start: zoned(d.start, d.tz), end: d.end ? zoned(d.end, d.tz) : null };
}

export const endBad = (d: Draft): boolean => {
  if (d.allDay) {
    const sDay = d.start.split("T")[0] ?? "";
    const eDay = d.end.split("T")[0] ?? "";
    return !!eDay && eDay < sDay;
  }
  return !!d.end && !(zoned(d.end, d.tz) > zoned(d.start, d.tz));
};

export function pastOf(d: Draft, was?: Draft): { start: boolean; end: boolean } {
  if (d.allDay) {
    const today = inputValue(Date.now(), d.tz).split("T")[0] ?? "";
    const sDay = d.start.split("T")[0] ?? "";
    const eDay = d.end.split("T")[0] ?? "";
    const movedStart = !was || sDay !== (was.start.split("T")[0] ?? "");
    const movedEnd = !was || eDay !== (was.end.split("T")[0] ?? "");
    return { start: !!sDay && sDay < today && movedStart, end: !!eDay && eDay < today && movedEnd };
  }
  const now = Math.floor(Date.now() / 60e3) * 60e3;
  const moved = (k: "start" | "end"): boolean => !was || zoned(d[k], d.tz) !== zoned(was[k], was.tz);
  const start = zoned(d.start, d.tz),
    end = d.end ? zoned(d.end, d.tz) : Number.NaN;
  return { start: start < now && moved("start"), end: end < now && moved("end") };
}

export function whenWhy(t: T, d: Draft, was?: Draft): string {
  const past = pastOf(d, was);
  if (past.start) return t("The start time can’t be in the past.");
  if (endBad(d)) return t("Choose an end time after the start time.");
  if (past.end) return t("The end time can’t be in the past.");
  return "";
}

export function checkDraft(
  t: T,
  d: Draft,
  was?: Draft,
): string | { title: string; place: string; start: number; end: number | null; tz: string } {
  const title = d.title.trim(),
    place = d.place.trim();
  if (!title) return t("Enter an event name first.");
  const { start, end } = draftRange(d);
  if (!Number.isFinite(start)) return t("Enter a start time.");
  const why = whenWhy(t, d, was);
  if (why) return why;
  if (!place) return t("Enter a location first.");
  return { title, place, start, end, tz: d.tz };
}

export function Pills({
  t,
  city,
  scope,
  setScope,
}: {
  readonly t: T;
  readonly city: City | null;
  readonly scope: string;
  readonly setScope?: (s: string) => void;
}): ReactNode {
  const scopes = SCOPES(t);
  const hints = SCOPE_HINTS(t);
  return (
    <div className="ev-pills">
      {city ? (
        <span className="ev-pill" data-locked="">
          <Landmark aria-hidden />
          <span>{city.name}</span>
        </span>
      ) : null}
      {setScope ? (
        <Select value={scope} onValueChange={setScope}>
          <SelectTrigger className="ev-pill" aria-label={t("Visibility")}>
            <CalendarRange aria-hidden />
            <SelectValue />
          </SelectTrigger>
          <SelectContent tone="warm" align="end" className="ev-sheet">
            {Object.entries(scopes).map(([k, name]) => (
              <SelectItem key={k} value={k} disabled={k === "polis" && !city} hint={hints[k]}>
                {name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      ) : (
        <span className="ev-pill" data-locked="">
          <CalendarRange aria-hidden />
          <span>{scopes[scope]}</span>
        </span>
      )}
    </div>
  );
}

type Ask = (q: string, lang: string) => Promise<readonly { readonly label: string; readonly place: string }[]>;
export interface Hints {
  readonly recent: readonly string[];
  readonly common: readonly string[];
  readonly past: readonly string[];
  readonly tags: readonly string[];
  readonly spaces?: readonly CitySpace[];
  readonly spaceHolds?: readonly CityHold[];
  readonly ask?: Ask;
}
/** The place hints for the form; `spacesOn` false (空间 not on this device) leaves the city's spaces and their holds out. */
export function hintsOf(list: readonly Ev[], me: string, city: City | null, ask?: Ask, spacesOn = true): Hints {
  const mine = list.filter((e) => !e.src && e.hosts.includes(me)).sort((a, b) => b.at - a.at);
  const ofCity = city ? list.filter((e) => e.polis === city.id) : [];
  const spaces = spacesOn ? (city?.spaces ?? []) : [];
  return {
    recent: uniq(mine.map((e) => e.place)).slice(0, 5),
    common: spaces.map((s) => s.name),
    past: ofCity.length ? placeCounts(ofCity).map((x) => x.name) : [],
    tags: ofCity.length ? tagCounts(ofCity) : [],
    ...(spaces.length > 0 ? { spaces, spaceHolds: city?.spaceHolds ?? [] } : {}),
    ...(ask ? { ask } : {}),
  };
}

export function uniq(list: readonly string[], skip: readonly string[] = []): string[] {
  const seen = new Set(skip.map(placeKey));
  const out: string[] = [];
  for (const p of list) {
    const k = placeKey(p);
    if (!k || seen.has(k)) continue;
    seen.add(k);
    out.push(String(p).trim().replace(/\s+/g, " "));
  }
  return out;
}

export function Fields({
  t,
  d,
  set,
  hints,
  was,
  eventId,
}: {
  readonly t: T;
  readonly d: Draft;
  readonly set: (p: Partial<Draft>) => void;
  readonly hints: Hints;
  readonly was?: Draft;
  readonly eventId?: string;
}): ReactNode {
  const lang = localeNow();
  const [sDay = "", sTime = ""] = d.start.split("T");
  const endBase =
    d.end || (Number.isFinite(zoned(d.start, d.tz)) ? inputValue(zoned(d.start, d.tz) + DEFAULT_SPACE_HOLD_MS, d.tz) : d.start);
  const [eDay = "", eTime = ""] = d.end.split("T");
  const [bDay = "", bTime = ""] = endBase.split("T");
  const range = draftRange(d);
  const start = (v: string): void => {
    const a = zoned(d.start, d.tz),
      b = zoned(v, d.tz),
      e = d.end ? zoned(d.end, d.tz) : Number.NaN;
    set({ start: v, ...(Number.isFinite(a) && Number.isFinite(b) && Number.isFinite(e) ? { end: inputValue(e + b - a, d.tz) } : {}) });
  };
  const [today = "", nowHm = ""] = inputValue(Date.now(), d.tz).split("T");
  const endDay = eDay || bDay;
  // biome-ignore lint/complexity/useMathMinMax: two days written YYYY-MM-DD, compared as text; Math.max would make them NaN
  const endFrom = sDay > today ? sDay : today;
  const endMin = [endDay === today ? nowHm : "", endDay === sDay ? sTime : ""].sort().pop() || undefined;
  const past = pastOf(d, was);
  const bad = endBad(d) || past.end;
  const why = whenWhy(t, d, was);
  return (
    <>
      <textarea
        className="ev-title-in"
        rows={1}
        value={d.title}
        maxLength={TITLE_MAX}
        autoComplete="off"
        placeholder={t("Event name")}
        aria-label={t("Event name")}
        onChange={(x) => set({ title: x.target.value.replace(/\n/g, " ") })}
        onKeyDown={(x) => {
          if (x.key === "Enter") x.preventDefault();
        }}
      />
      <div className="ev-when">
        <div className="ev-fbox ev-when-rows">
          <div className="ev-when-row" data-bad={past.start ? "" : undefined}>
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
              onChange={(x) => start(`${x}T${sTime}`)}
            />
            <TimePicker
              tone="warm"
              aria-label={t("Start time")}
              lang={lang}
              {...(sDay === today ? { min: nowHm } : {})}
              value={sTime}
              invalid={past.start}
              onChange={(x) => start(`${sDay}T${x}`)}
            />
          </div>
          <div className="ev-when-row" data-bad={bad ? "" : undefined}>
            <span className="ev-dot end" aria-hidden />
            <span className="grow">{t("Ends", { $ctx: "Form: end time" })}</span>
            <DatePicker
              tone="warm"
              aria-label={t("End date")}
              lang={lang}
              timeZone={d.tz}
              from={endFrom}
              value={eDay}
              invalid={bad}
              onChange={(x) => set({ end: `${x}T${eTime || bTime}` })}
            />
            <TimePicker
              tone="warm"
              aria-label={t("End time")}
              lang={lang}
              {...(endMin === undefined ? {} : { min: endMin })}
              value={eTime}
              invalid={bad}
              onChange={(x) => set({ end: `${eDay || bDay}T${x}` })}
            />
          </div>
        </div>
        <ZonePicker
          tone="warm"
          className="ev-tz"
          label={t("Time zone")}
          placeholder={t("Search for a city, time zone or GMT+7")}
          lang={lang}
          value={d.tz}
          onChange={(tz) => set({ tz })}
        />
      </div>
      {why ? (
        <p className="say bad ev-when-why" role="alert">
          {why}
        </p>
      ) : null}
      <Place
        t={t}
        value={d.place}
        {...(d.space === undefined ? {} : { space: d.space })}
        startMs={range.start}
        endMs={effectiveSpaceEnd(range.start, range.end)}
        tz={d.tz}
        {...(eventId === undefined ? {} : { eventId })}
        set={(place, space) => set(space === undefined ? { place, space: "" } : { place, space })}
        hints={hints}
      />
      <About t={t} value={d.about} set={(about) => set({ about })} />
      <Tags t={t} tags={d.tags} set={(tags) => set({ tags })} hints={hints.tags} />
    </>
  );
}

const ONLINE = /^[a-z][\w+.-]*:\/\//i;
const ASK_WAIT = 300;

function Place({
  t,
  value,
  space,
  startMs,
  endMs,
  tz = "UTC",
  eventId,
  set,
  hints,
}: {
  readonly t: T;
  readonly value: string;
  readonly space?: string;
  readonly startMs: number;
  readonly endMs: number;
  readonly tz?: string;
  readonly eventId?: string;
  readonly set: (place: string, space?: string) => void;
  readonly hints: Hints;
}): ReactNode {
  const [open, setOpen] = useState(false);
  const [remote, setRemote] = useState<{ label: string; place: string }[]>([]);
  const id = useId();
  const q = value.trim().replace(/\s+/g, " ");
  const online = ONLINE.test(q);
  const spaceByKey = new Map<string, CitySpace>();
  for (const sp of hints.spaces ?? []) {
    const k = placeKey(sp.name);
    if (k && !spaceByKey.has(k)) spaceByKey.set(k, sp);
  }
  const spaceHint = (sp: CitySpace): string => {
    const hit = findSpaceConflict(t, hints.spaceHolds ?? [], sp, [{ start: startMs, end: endMs }], tz, eventId);
    if (hit) return hit.message;
    const rule = sp.rule === "direct" ? t("Direct booking") : sp.rule === "open" ? t("Open") : t("Review required");
    return [sp.cap > 0 ? t("{n, plural, one {# person} other {# people}}", { n: sp.cap }) : "", rule].filter(Boolean).join(" · ");
  };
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
  const pin = <MapPin aria-hidden />;
  const item = (p: string): ComboboxItem => {
    const sp = spaceByKey.get(placeKey(p));
    const hint = sp ? spaceHint(sp) : undefined;
    return { value: p, label: p, ...(hint ? { hint } : {}), icon: pin };
  };
  let groups: { heading?: string; items: ComboboxItem[] }[];
  if (online) groups = [{ items: [{ value: q, label: q, hint: t("Online link"), icon: <Link2 aria-hidden /> }] }];
  else if (!q)
    groups = [
      { heading: t("Recent", { $ctx: "Place popover group: places used by events I created or hosted" }), items: hints.recent.map(item) },
      { heading: t("Common Places in This City"), items: uniq(hints.common, hints.recent).map(item) },
    ];
  else {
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
    groups = [
      { items: local.map(item) },
      {
        items: far.map((x) => ({
          value: x.place,
          label: x.label,
          hint: x.place.startsWith(`${x.label}, `) ? x.place.slice(x.label.length + 2) : x.place === x.label ? undefined : x.place,
          icon: pin,
        })),
      },
    ];
  }
  const updatePlace = (next: string): void => {
    if (!hints.spaces || hints.spaces.length === 0) {
      set(next);
      return;
    }
    const matched = spaceByKey.get(placeKey(next));
    set(next, matched ? matched.id : "");
  };
  const pick = (p: string): void => {
    updatePlace(p);
    setOpen(false);
  };
  const pickedSpace = matchCitySpace(hints.spaces, value, space);
  const takenNow = findSpaceConflict(t, hints.spaceHolds ?? [], pickedSpace, [{ start: startMs, end: endMs }], tz, eventId);
  return (
    <>
      <Combobox
        tone="warm"
        open={open}
        onOpenChange={setOpen}
        trigger={
          <button
            type="button"
            className="ev-fbox ev-srow"
            data-online={online ? "" : undefined}
            data-bad={takenNow ? "" : undefined}
            aria-label={t("Location")}
            aria-describedby={id}
            aria-invalid={takenNow ? true : undefined}
          >
            {online ? <Link2 className="ev-opt-i" aria-hidden /> : <MapPin className="ev-opt-i" aria-hidden />}
            <span id={id} className={q ? "grow ev-srow-v" : "grow ev-srow-ph"}>
              {q || t("Add Location")}
            </span>
          </button>
        }
        label={t("Location")}
        placeholder={t("Place or online link")}
        maxLength={200}
        text={value}
        onTextChange={updatePlace}
        groups={groups}
        onPick={pick}
        onEnter={() => setOpen(false)}
        footer={!online && q && remote.length ? "© OpenStreetMap" : undefined}
      />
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
        {...(eventId === undefined ? {} : { ignoreEventRef: eventId })}
        {...(takenNow === undefined ? {} : { conflict: takenNow })}
      />
    </>
  );
}

function About({ t, value, set }: { readonly t: T; readonly value: string; readonly set: (about: string) => void }): ReactNode {
  const [open, setOpen] = useState(false);
  const id = useId();
  const shown = value.trim();
  return (
    <>
      <button
        type="button"
        className="ev-fbox ev-srow ev-srow-about"
        aria-label={t("Event Description")}
        aria-describedby={id}
        onClick={() => setOpen(true)}
      >
        <AlignLeft className="ev-opt-i" aria-hidden />
        <span id={id} className={shown ? "grow ev-srow-clamp" : "grow ev-srow-ph"}>
          {shown || t("Add Description")}
        </span>
      </button>
      <Sheet
        tone="warm"
        open={open}
        onOpenChange={setOpen}
        title={t("Event Description")}
        closeLabel={t("Close")}
        className="ev-sheet"
        actions={
          <Button variant="primary" onClick={() => setOpen(false)}>
            {t("Done")}
          </Button>
        }
      >
        <Textarea
          className="ev-about-in"
          aria-label={t("Event Description")}
          maxLength={4000}
          value={value}
          onChange={(x) => set(x.target.value)}
        />
        <p className="ev-about-n">{value.length}/4000</p>
      </Sheet>
    </>
  );
}

function Tags({
  t,
  tags,
  set,
  hints,
}: {
  readonly t: T;
  readonly tags: readonly string[];
  readonly set: (tags: string[]) => void;
  readonly hints: readonly string[];
}): ReactNode {
  return (
    <TagInput
      className="ev-fbox ev-tagrow"
      icon={<Hash className="ev-opt-i" aria-hidden />}
      label={t("Tags")}
      removeLabel={(tag) => t("Remove tag {tag}", { tag })}
      placeholder={t("Add Tag")}
      value={[...tags]}
      onChange={set}
      suggestions={[...hints]}
      max={TAGS_MAX}
      maxLength={TAG_LEN}
    />
  );
}

export function Layout({ cover, children }: { readonly cover: ReactNode; readonly children: ReactNode }): ReactNode {
  return (
    <div className="ev-form">
      <div className="ev-form-l">{cover}</div>
      <div className="ev-form-r">{children}</div>
    </div>
  );
}
