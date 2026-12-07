import { EVENT_SPAN_MS } from "@pol/app-kit";
import type { EntryProps } from "@pol/ui";
import type { DeskMark } from "@pol/ui-kit/desk-card";
import { Icon } from "@pol/ui-kit/figures";
import { type CSSProperties, type ReactNode, useMemo, useState } from "react";
import { eventsIn } from "../helpers.ts";
import type { Ev } from "../model.ts";
import {
  CardCover,
  dayWord,
  type EventsCardFace,
  MINE,
  nextEvents,
  nextOnly,
  nextOptions,
  rowState,
  shownSeasons,
  WHOLE_CITY,
  whenWord,
} from "./card.tsx";
import {
  canQuickJoin,
  fmtMinuteClock,
  isRecurring,
  pulseTodayOf,
  quickFeaturedList,
  recurringTitlesOf,
  type SeasonProgress,
  seasonProgressOf,
  venueCode,
  weekBucketsOf,
} from "./card-data.ts";
import { evSlug } from "./kit.ts";
import { clock, isHost, mdLabel, phase, placeKey, seasonSpan, tally, wall, weekday } from "./lib/ev.ts";

type QuickProps = EntryProps<"desk.quick", EventsCardFace, never, "events">;
type Say = QuickProps["t"];

function safeInvoke(fn: ((eventId: string) => Promise<void> | void) | undefined, id: string): void {
  if (!fn) return;
  void Promise.resolve(fn(id)).catch(() => undefined);
}

function QuickBar({
  mark,
  title,
  href = "/events",
  openLabel,
  closeLabel,
  go,
  close,
}: {
  readonly mark: DeskMark;
  readonly title: string;
  readonly href?: string;
  readonly openLabel: string;
  readonly closeLabel: string;
  readonly go: (href: string) => void;
  readonly close: () => void;
}): ReactNode {
  const ground = mark.colors ? ({ "--c": mark.colors.c, "--l": mark.colors.l } as CSSProperties) : undefined;
  return (
    <div className="ev-q-head">
      <span className="ev-q-brand">
        <span className={`dc-mark ${mark.ground}`} style={ground} aria-hidden="true">
          <Icon name={mark.icon} />
        </span>
        <strong className="ev-q-title">{title}</strong>
      </span>
      <span className="ev-q-head-acts">
        <button type="button" className="ev-q-link" onClick={() => go(href)}>
          {openLabel}
        </button>
        <button type="button" className="ev-q-close" aria-label={closeLabel} onClick={close}>
          ✕
        </button>
      </span>
    </div>
  );
}

function QuickJoinAction({
  e,
  me,
  join,
  leave,
  t,
}: {
  readonly e: Ev;
  readonly me: string;
  readonly join?: (id: string) => Promise<void> | void;
  readonly leave?: (id: string) => Promise<void> | void;
  readonly t: Say;
}): ReactNode {
  const state = rowState(e, me);
  if (state === "going") {
    if (leave && !isHost(e, me)) {
      return (
        <button type="button" className="ev-pill-btn" data-variant="ok" onClick={() => safeInvoke(leave, e.id)}>
          {t("Signed up")}
        </button>
      );
    }
    return <span className="ev-tag-ok">{t("Signed up")}</span>;
  }
  if (state === "full") {
    return <span className="ev-tag-muted">{t("List full")}</span>;
  }
  if (join && canQuickJoin(e, me)) {
    return (
      <button type="button" className="ev-pill-btn" data-variant="primary" onClick={() => safeInvoke(join, e.id)}>
        {t("Sign Up", { $ctx: "Button: sign up for this event" })}
      </button>
    );
  }
  return null;
}

function timeRangeOf(e: Ev, t: Say): string {
  if (e.allDay) return t("All day");
  const s = clock(wall(e.start, e.tz));
  const endMs = e.end ?? e.start + EVENT_SPAN_MS;
  const end = clock(wall(endMs, e.tz));
  return `${s}–${end}`;
}

export function BraunRuler({ progress, t }: { readonly progress: SeasonProgress; readonly t: Say }): ReactNode {
  return (
    <div className="ev-braun-ruler">
      <div className="ev-braun-readout">
        {progress.active ? (
          <span className="ev-braun-day">{t("Day {d} of {total}", { d: progress.day, total: progress.total })}</span>
        ) : (
          <span className="ev-braun-day">{t("{n} days", { n: progress.total })}</span>
        )}
      </div>
      <div className="ev-braun-ticks" aria-hidden="true">
        {progress.ticks.map((tk) => (
          <span key={tk.index} className="ev-braun-tick" data-state={tk.state} data-major={tk.major ? "" : undefined} />
        ))}
      </div>
    </div>
  );
}

export function EventsFeaturedQuick({ mark, name, close, go, useEvents, useClock, useFile, join, leave, t }: QuickProps): ReactNode {
  const world = useEvents((snap) => snap.world);
  const city = useEvents((snap) => snap.city);
  const me = useEvents((snap) => snap.me);
  const now = useClock((n) => n);

  const list = useMemo(() => quickFeaturedList(world, city, me, now), [world, city, me, now]);
  const repeated = useMemo(() => recurringTitlesOf(world.values()), [world]);
  const [selectedId, setSelectedId] = useState<string>("");

  const cur = list.find((e) => e.id === selectedId) ?? list[0];

  if (!cur) {
    return (
      <div className="ev-q">
        <QuickBar mark={mark} title={name} openLabel={t("All Events")} closeLabel={t("Close")} go={go} close={close} />
        <p className="ev-q-empty">{t("No upcoming events")}</p>
      </div>
    );
  }

  const slug = evSlug({ world }, cur);
  const href = `/events/${slug}`;
  const curLive = phase(cur, now) === "live" || phase(cur, now) === "due";
  const host = isHost(cur, me);
  const counts = host ? tally(cur) : undefined;
  const about = cur.about.trim();
  const recurring = isRecurring(cur, repeated);

  return (
    <div className="ev-q">
      <QuickBar mark={mark} title={name} href="/events" openLabel={t("All Events")} closeLabel={t("Close")} go={go} close={close} />
      {list.length > 1 ? (
        <div className="ev-q-tabs" role="tablist">
          {list.map((item) => {
            const code = venueCode(item.place) || clock(wall(item.start, item.tz));
            const active = item.id === cur.id;
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={active}
                className="ev-q-tab"
                data-active={active ? "" : undefined}
                onClick={() => setSelectedId(item.id)}
              >
                <span className="ev-q-tab-code">{code}</span>
                <span className="ev-q-tab-name">{item.title || t("No name")}</span>
              </button>
            );
          })}
        </div>
      ) : null}
      <div className="ev-q-hero">
        <div className="ev-q-hero-media">
          <CardCover e={cur} useFile={useFile} />
        </div>
        <div className="ev-q-hero-overlay">
          <div className="ev-q-hero-meta">
            {curLive ? <span className="ev-live-dot" aria-hidden="true" /> : null}
            <span>{`${whenWord(t, cur, now)} · ${timeRangeOf(cur, t)}`}</span>
            {cur.place ? <span>{`· ${cur.place}`}</span> : null}
          </div>
          <div className="ev-q-hero-title">{cur.title || t("No name")}</div>
        </div>
      </div>
      {about ? <p className="ev-q-about">{about}</p> : null}
      <div className="ev-q-meta-bar">
        <div className="ev-q-badges">
          <span className="ev-tag-soft">{t("{n} signed up", { $ctx: "public sign-up count", n: cur.going.size })}</span>
          {recurring ? <span className="ev-tag-muted">{t("Recurring")}</span> : null}
          {counts ? (
            <span className="ev-tag-clay">{`${t("Checked in")} ${counts.checked}/${Math.max(cur.going.size, counts.checked)}`}</span>
          ) : null}
        </div>
        <div className="ev-q-actions">
          {host ? (
            <>
              <button type="button" className="ev-pill-btn" data-variant="primary" onClick={() => go(`${href}/checkin`)}>
                {t("Scan Tickets", { $ctx: "Button: the host scans arriving guests' tickets on the check-in page" })}
              </button>
              <button
                type="button"
                className="ev-pill-btn"
                data-variant="soft"
                onClick={() => go(`${href}/manage/guests${counts && counts.pending > 0 ? "/pending" : ""}`)}
              >
                {t("Guests", { $ctx: "Manage page tab: the people who signed up" })}
              </button>
            </>
          ) : (
            <QuickJoinAction e={cur} me={me} {...(join ? { join } : {})} {...(leave ? { leave } : {})} t={t} />
          )}
          <button type="button" className="ev-pill-btn" data-variant="soft" onClick={() => go(href)}>
            {t("Open Event")}
          </button>
        </div>
      </div>
    </div>
  );
}

export function EventsWeekQuick({ mark, name, close, go, useEvents, useClock, join, leave, t }: QuickProps): ReactNode {
  const world = useEvents((snap) => snap.world);
  const city = useEvents((snap) => snap.city);
  const me = useEvents((snap) => snap.me);
  const now = useClock((n) => n);

  const week = useMemo(() => weekBucketsOf(world, city, now), [world, city, now]);
  const defaultDay = useMemo(() => {
    const todayBucket = week.days.find((d) => d.isToday);
    if (todayBucket && todayBucket.total > 0) return todayBucket.key;
    const peakBucket = week.days[week.peakIndex];
    return peakBucket?.key ?? todayBucket?.key ?? week.days[0]?.key ?? "";
  }, [week]);

  const [pickedKey, setPickedKey] = useState<string>("");
  const [hideRecurring, setHideRecurring] = useState(false);

  const activeDay = week.days.find((d) => d.key === pickedKey) ?? week.days.find((d) => d.key === defaultDay) ?? week.days[0];
  const items = useMemo(
    () => (activeDay ? activeDay.items.filter((item) => !hideRecurring || !item.recurring) : []),
    [activeDay, hideRecurring],
  );

  return (
    <div className="ev-q">
      <QuickBar mark={mark} title={name} href="/events" openLabel={t("All Events")} closeLabel={t("Close")} go={go} close={close} />
      <div className="ev-q-week-strip" role="tablist">
        {week.days.map((d) => {
          const active = d.key === activeDay?.key;
          return (
            <button
              key={d.key}
              type="button"
              role="tab"
              aria-selected={active}
              className="ev-q-day-btn"
              data-active={active ? "" : undefined}
              data-today={d.isToday ? "" : undefined}
              onClick={() => setPickedKey(d.key)}
            >
              <span className="ev-q-day-wd">{weekday(d.wd, "short")}</span>
              <span className="ev-q-day-num">{d.dayOfMonth}</span>
              <span className="ev-q-day-cnt">{d.total}</span>
            </button>
          );
        })}
      </div>
      <div className="ev-q-filter-bar">
        <button
          type="button"
          className="ev-q-chip-toggle"
          aria-pressed={hideRecurring}
          data-active={hideRecurring ? "" : undefined}
          onClick={() => setHideRecurring((v) => !v)}
        >
          {t("Hide Recurring")}
        </button>
        <span className="ev-tag-soft">{t("{n, plural, one {# event} other {# events}}", { n: items.length })}</span>
      </div>
      {items.length > 0 ? (
        <div className="ev-q-list">
          {items.map(({ ev: item, recurring }) => {
            const href = `/events/${evSlug({ world }, item)}`;
            return (
              <div key={item.id} className="ev-q-row">
                <span className="ev-q-row-time">{timeRangeOf(item, t)}</span>
                <button type="button" className="ev-q-row-main" onClick={() => go(href)}>
                  <span className="ev-q-row-title">{recurring ? `↻ ${item.title || t("No name")}` : item.title || t("No name")}</span>
                  {item.place ? <span className="ev-q-row-sub">{item.place}</span> : null}
                </button>
                <QuickJoinAction e={item} me={me} {...(join ? { join } : {})} {...(leave ? { leave } : {})} t={t} />
              </div>
            );
          })}
        </div>
      ) : (
        <p className="ev-q-empty">{t("No events on this day.")}</p>
      )}
    </div>
  );
}

export function EventsTimelineQuick({ mark, name, close, go, useEvents, useClock, join, leave, t }: QuickProps): ReactNode {
  const world = useEvents((snap) => snap.world);
  const city = useEvents((snap) => snap.city);
  const me = useEvents((snap) => snap.me);
  const now = useClock((n) => n);

  const pulse = useMemo(() => pulseTodayOf(world, city, now), [world, city, now]);
  const [venueFilter, setVenueFilter] = useState<string>("");
  const [hideRecurring, setHideRecurring] = useState(false);

  const venues = useMemo(() => {
    const seen = new Map<string, string>();
    for (const s of pulse.sessions) {
      const clean = s.ev.place.trim().replace(/\s+/g, " ");
      if (!clean) continue;
      const k = placeKey(clean);
      if (k && !seen.has(k)) seen.set(k, clean);
    }
    return [...seen.entries()].map(([key, label]) => ({ key, label }));
  }, [pulse.sessions]);

  const activeVenue = venues.some((v) => v.key === venueFilter) ? venueFilter : "";
  const shown = useMemo(
    () =>
      pulse.sessions.filter((s) => {
        if (hideRecurring && s.recurring) return false;
        if (activeVenue && placeKey(s.ev.place) !== activeVenue) return false;
        return true;
      }),
    [pulse.sessions, hideRecurring, activeVenue],
  );

  return (
    <div className="ev-q">
      <QuickBar mark={mark} title={name} href="/events" openLabel={t("All Events")} closeLabel={t("Close")} go={go} close={close} />
      <div className="ev-q-filter-bar">
        <div className="ev-q-tabs">
          <button
            type="button"
            className="ev-q-chip-toggle"
            aria-pressed={activeVenue === ""}
            data-active={activeVenue === "" ? "" : undefined}
            onClick={() => setVenueFilter("")}
          >
            {t("All Venues")}
          </button>
          {venues.map((v) => (
            <button
              key={v.key}
              type="button"
              className="ev-q-chip-toggle"
              aria-pressed={activeVenue === v.key}
              data-active={activeVenue === v.key ? "" : undefined}
              onClick={() => setVenueFilter(v.key)}
            >
              {v.label}
            </button>
          ))}
        </div>
        <button
          type="button"
          className="ev-q-chip-toggle"
          aria-pressed={hideRecurring}
          data-active={hideRecurring ? "" : undefined}
          onClick={() => setHideRecurring((v) => !v)}
        >
          {t("Hide Recurring")}
        </button>
      </div>
      {shown.length > 0 ? (
        <div className="ev-q-list">
          {shown.map((s) => {
            const href = `/events/${evSlug({ world }, s.ev)}`;
            const isLive = phase(s.ev, now) === "live" || phase(s.ev, now) === "due";
            const range = s.ev.allDay ? t("All day") : `${fmtMinuteClock(s.startMin)}–${fmtMinuteClock(s.endMin)}`;
            return (
              <div key={s.ev.id} className="ev-q-row">
                <span className="ev-q-row-time">
                  {isLive ? <span className="ev-live-dot" aria-hidden="true" /> : null}
                  {range}
                </span>
                <button type="button" className="ev-q-row-main" onClick={() => go(href)}>
                  <span className="ev-q-row-title">{s.recurring ? `↻ ${s.ev.title || t("No name")}` : s.ev.title || t("No name")}</span>
                  {s.ev.place ? <span className="ev-q-row-sub">{s.ev.place}</span> : null}
                </button>
                <QuickJoinAction e={s.ev} me={me} {...(join ? { join } : {})} {...(leave ? { leave } : {})} t={t} />
              </div>
            );
          })}
        </div>
      ) : (
        <p className="ev-q-empty">{t("No events today.")}</p>
      )}
    </div>
  );
}

export function EventsSeasonsQuick({ mark, name, close, go, useEvents, useClock, join, leave, t }: QuickProps): ReactNode {
  const world = useEvents((snap) => snap.world);
  const city = useEvents((snap) => snap.city);
  const me = useEvents((snap) => snap.me);
  const now = useClock((n) => n);

  const seasons = useMemo(() => shownSeasons(world, city, now), [world, city, now]);
  const [pickedId, setPickedId] = useState<string>("");
  const cur = seasons.find((s) => s.id === pickedId) ?? seasons[0];

  if (!cur) {
    return (
      <div className="ev-q">
        <QuickBar mark={mark} title={name} openLabel={t("All Events")} closeLabel={t("Close")} go={go} close={close} />
        <p className="ev-q-empty">{t("No Seasons on now or coming")}</p>
      </div>
    );
  }

  const seasonHref = `/events/${evSlug({ world }, cur)}`;
  const progress = seasonProgressOf(world, city, cur, now);
  const children = eventsIn({ world, city }, cur.id);

  return (
    <div className="ev-q">
      <QuickBar
        mark={mark}
        title={cur.title || name}
        href={seasonHref}
        openLabel={t("Open Season")}
        closeLabel={t("Close")}
        go={go}
        close={close}
      />
      {seasons.length > 1 ? (
        <div className="ev-q-tabs" role="tablist">
          {seasons.map((s) => {
            const active = s.id === cur.id;
            return (
              <button
                key={s.id}
                type="button"
                role="tab"
                aria-selected={active}
                className="ev-q-tab"
                data-active={active ? "" : undefined}
                onClick={() => setPickedId(s.id)}
              >
                <span className="ev-q-tab-name">{s.title || t("No name")}</span>
              </button>
            );
          })}
        </div>
      ) : null}
      <div className="ev-q-season-box">
        <div className="ev-q-season-top">
          <span className="ev-q-season-span">{seasonSpan(cur)}</span>
          <span className="ev-tag-soft">{t("{n, plural, one {# event} other {# events}}", { n: children.length })}</span>
        </div>
        <BraunRuler progress={progress} t={t} />
      </div>
      {children.length > 0 ? (
        <div className="ev-q-list">
          {children.slice(0, 8).map((item) => {
            const href = `/events/${evSlug({ world }, item)}`;
            const at = wall(item.start, item.tz);
            const dt = `${mdLabel(at)} · ${item.allDay ? t("All day") : clock(at)}`;
            return (
              <div key={item.id} className="ev-q-row">
                <span className="ev-q-row-time">{dt}</span>
                <button type="button" className="ev-q-row-main" onClick={() => go(href)}>
                  <span className="ev-q-row-title">{item.title || t("No name")}</span>
                  {item.place ? <span className="ev-q-row-sub">{item.place}</span> : null}
                </button>
                <QuickJoinAction e={item} me={me} {...(join ? { join } : {})} {...(leave ? { leave } : {})} t={t} />
              </div>
            );
          })}
        </div>
      ) : (
        <p className="ev-q-empty">{t("No events in this Season yet.")}</p>
      )}
    </div>
  );
}

export function EventsNextQuick({ mark, name, choice, close, go, useEvents, useClock, join, leave, t }: QuickProps): ReactNode {
  const world = useEvents((snap) => snap.world);
  const city = useEvents((snap) => snap.city);
  const me = useEvents((snap) => snap.me);
  const now = useClock((n) => n);

  const options = useMemo(() => nextOptions({ world, city }, now, (s) => t(s)), [world, city, now, t]);
  const [scope, setScope] = useState<string>(choice ?? WHOLE_CITY);
  const activeScope = options.some((o) => o.value === scope) ? scope : WHOLE_CITY;

  const only = useMemo(() => nextOnly(world, city, me, activeScope), [world, city, me, activeScope]);
  const items = useMemo(() => nextEvents(world, city, now, undefined, only), [world, city, now, only]);

  return (
    <div className="ev-q">
      <QuickBar mark={mark} title={name} href="/events" openLabel={t("All Events")} closeLabel={t("Close")} go={go} close={close} />
      <div className="ev-q-tabs" role="tablist">
        {options.map((opt) => {
          const active = opt.value === activeScope;
          return (
            <button
              key={opt.value}
              type="button"
              role="tab"
              aria-selected={active}
              className="ev-q-chip-toggle"
              data-active={active ? "" : undefined}
              onClick={() => setScope(opt.value)}
            >
              {opt.value === MINE ? t("My Events") : opt.label}
            </button>
          );
        })}
      </div>
      {items.length > 0 ? (
        <div className="ev-q-list">
          {items.map((item) => {
            const href = `/events/${evSlug({ world }, item)}`;
            const at = wall(item.start, item.tz);
            const when = `${dayWord(t, item, now)} · ${item.allDay ? t("All day") : clock(at)}`;
            return (
              <div key={item.id} className="ev-q-row">
                <span className="ev-q-row-time">{when}</span>
                <button type="button" className="ev-q-row-main" onClick={() => go(href)}>
                  <span className="ev-q-row-title">{item.title || t("No name")}</span>
                  {item.place ? <span className="ev-q-row-sub">{item.place}</span> : null}
                </button>
                <QuickJoinAction e={item} me={me} {...(join ? { join } : {})} {...(leave ? { leave } : {})} t={t} />
              </div>
            );
          })}
        </div>
      ) : (
        <p className="ev-q-empty">{t("No upcoming events")}</p>
      )}
    </div>
  );
}
