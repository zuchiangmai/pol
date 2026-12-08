import type { EntryProps, Source } from "@pol/ui";
import { DeskCard, DeskCardLead, DeskHead, DeskMore } from "@pol/ui-kit/desk-card";
import type { WidgetOption } from "@pol/ui-widgets/model";
import { type ReactNode, useMemo, useState } from "react";
import { eventsIn, seasonsOf } from "../helpers.ts";
import type { Ev, EvCity, EventsSnap } from "../model.ts";
import { canQuickJoin, liveVenuesOf, seasonProgressOf, venueCode } from "./card-data.ts";
import { BraunRuler } from "./card-quick.tsx";
import { coverOf, evSlug } from "./kit.ts";
import { clock, dayLabel, inCity, isHost, over, phase, seasonSpan, tally, wall, wallFmt, weekday } from "./lib/ev.ts";
import "./card.css";

export {
  canQuickJoin,
  curveYForX,
  fmtMinuteClock,
  isRecurring,
  listedInCity,
  liveAtMinute,
  liveVenuesOf,
  PULSE_END_MIN,
  PULSE_SPAN_MIN,
  PULSE_START_MIN,
  type PulseLane,
  type PulsePill,
  type PulsePoint,
  type PulseSummary,
  pulseTodayOf,
  quickFeaturedList,
  recurringTitlesOf,
  type SeasonProgress,
  type SeasonTick,
  type SeasonTickState,
  seasonProgressOf,
  type VenueColumn,
  type VenueSession,
  venueCode,
  type WeekDayBucket,
  type WeekSession,
  type WeekSummary,
  weekBucketsOf,
} from "./card-data.ts";
export { EventsTimeline, EventsWeek } from "./card-insights.tsx";
export {
  BraunRuler,
  EventsFeaturedQuick,
  EventsNextQuick,
  EventsSeasonsQuick,
  EventsTimelineQuick,
  EventsWeekQuick,
} from "./card-quick.tsx";

export interface EventsCardFace {
  readonly hooks: { readonly events: Source<EventsSnap>; readonly clock: Source<number> };
  readonly join?: (eventId: string) => Promise<void> | void;
  readonly leave?: (eventId: string) => Promise<void> | void;
}

type Props = EntryProps<"desk.widget", EventsCardFace, never, "events">;
type Say = Props["t"];

export const NEXT_ROWS = 5;

const listed = (e: Ev, city: EvCity | null): boolean => e.kind !== "season" && e.scope !== "link" && inCity(e, city);

export function nextEvents(
  world: ReadonlyMap<string, Ev>,
  city: EvCity | null,
  now: number,
  shown?: Ev,
  only?: (e: Ev) => boolean,
): readonly Ev[] {
  const shows = only ?? ((e: Ev) => listed(e, city));
  return [...world.values()]
    .filter((e) => e !== shown && e.kind !== "season" && shows(e) && e.state !== "cancelled" && !over(e, now))
    .sort((a, b) => a.start - b.start || a.id.localeCompare(b.id))
    .slice(0, NEXT_ROWS);
}

export const WHOLE_CITY = "all";

export const MINE = "mine";

const mineOf =
  (me: string) =>
  (e: Ev): boolean =>
    me !== "" && (e.going.has(me) || isHost(e, me));

export function nextOnly(
  world: ReadonlyMap<string, Ev>,
  city: EvCity | null,
  me: string,
  choice: string | undefined,
): ((e: Ev) => boolean) | undefined {
  if (choice === MINE) return mineOf(me);
  const season = choice === undefined ? undefined : world.get(choice);
  if (season?.kind !== "season" || season.state === "cancelled") return undefined;
  return (e) => e.season === season.id && listed(e, city);
}

export function nextOptions(
  { world, city }: Pick<EventsSnap, "world" | "city">,
  now: number,
  say: (s: string) => string,
): readonly WidgetOption[] {
  return [
    { value: WHOLE_CITY, label: say("Whole City"), note: say("What is on next across the city") },
    { value: MINE, label: say("My Events"), note: say("Ones you signed up for or host") },
    ...seasonsOf({ world, city })
      .filter((s) => !over(s, now))
      .map((s) => ({ value: s.id, label: s.title || say("No name"), note: seasonSpan(s) })),
  ];
}

export type RowState = "going" | "full" | "";

export function rowState(e: Pick<Ev, "going" | "cap">, me: string): RowState {
  if (me !== "" && e.going.has(me)) return "going";
  if (e.cap !== null && e.going.size >= e.cap) return "full";
  return "";
}

export function featuredEvent(world: ReadonlyMap<string, Ev>, city: EvCity | null, me: string, now: number): Ev | undefined {
  const mine = (e: Ev): number => (me !== "" && (e.going.has(me) || isHost(e, me)) ? 0 : 1);
  const on = (e: Ev): number => {
    const p = phase(e, now);
    return p === "live" || p === "due" ? 0 : 1;
  };
  const rank = (e: Ev): readonly number[] => (on(e) === 0 ? [0, mine(e), e.start] : [1, e.start, mine(e)]);
  const before = (a: Ev, b: Ev): boolean => {
    const x = rank(a);
    const y = rank(b);
    const i = x.findIndex((n, k) => n !== y[k]);
    return i >= 0 ? (x[i] ?? 0) < (y[i] ?? 0) : a.id.localeCompare(b.id) < 0;
  };
  let best: Ev | undefined;
  for (const e of world.values()) {
    if (e.kind === "season" || e.removed || e.state === "cancelled" || over(e, now)) continue;
    if (mine(e) !== 0 && !listed(e, city)) continue;
    if (!best || before(e, best)) best = e;
  }
  return best;
}

export function dayWord(t: Say, e: Pick<Ev, "start" | "tz">, now: number): string {
  const at = wall(e.start, e.tz);
  if (at.key === wall(now, e.tz).key) return t("Today");
  if (at.key === wall(now + 86_400_000, e.tz).key) return t("Tomorrow");
  return dayLabel(at);
}

export function whenWord(t: Say, e: Ev, now: number): string {
  const p = phase(e, now);
  if (p === "live" || p === "due") return t("Happening now");
  return `${dayWord(t, e, now)} ${e.allDay ? t("All day") : clock(wall(e.start, e.tz))}`;
}

export function EventsCard({ mark, name, choice, useEvents, useClock, t }: Props): ReactNode {
  const world = useEvents((snap) => snap.world);
  const city = useEvents((snap) => snap.city);
  const me = useEvents((snap) => snap.me);
  const loaded = useEvents((snap) => snap.loaded);
  const now = useClock((n) => n);
  const only = useMemo(() => nextOnly(world, city, me, choice), [world, city, me, choice]);
  const next = useMemo(
    () => (only ? nextEvents(world, city, now, undefined, only) : nextEvents(world, city, now, featuredEvent(world, city, me, now))),
    [world, city, me, now, only],
  );
  const season = only && choice !== MINE && choice !== undefined ? world.get(choice) : undefined;
  const head = season ? (
    <DeskHead mark={mark} name={season.title || t("No name")} href={`/events/${evSlug({ world }, season)}`} />
  ) : (
    <DeskHead mark={mark} name={only ? t("My Events") : name} href="/events" />
  );
  const more = <DeskMore href="/events">{t("All Events")}</DeskMore>;
  if (next.length === 0) {
    return (
      <DeskCard>
        {head}
        <DeskCardLead href="/events" title={loaded ? t("No upcoming events") : undefined} />
        {more}
      </DeskCard>
    );
  }
  const today = (e: Ev): boolean => wall(e.start, e.tz).key === wall(now, e.tz).key;
  const top = (e: Ev): string => {
    const at = wall(e.start, e.tz);
    if (today(e)) return t("Today");
    const from = wall(now, e.tz);
    const days = (Date.UTC(at.y, at.mo - 1, at.d) - Date.UTC(from.y, from.mo - 1, from.d)) / 86_400_000;
    return days < 7 ? weekday(at.wd) : wallFmt(at, { month: "short" });
  };
  return (
    <DeskCard>
      {head}
      <div className="ev-w-rows">
        {next.map((e) => {
          const at = wall(e.start, e.tz);
          const state = rowState(e, me);
          const time = e.allDay ? t("All day") : clock(at);
          return (
            <a key={e.id} className="ev-w-row" href={`/events/${evSlug({ world }, e)}`}>
              <span className="ev-w-date" data-today={today(e) ? "" : undefined}>
                <span className="ev-w-wd">{top(e)}</span>
                <span className="ev-w-d">{at.d}</span>
              </span>
              <span className="ev-w-what">
                <span className="ev-w-name">{e.title || t("No name")}</span>
                <span className="ev-w-meta">{e.place ? `${time} · ${e.place}` : time}</span>
              </span>
              {state === "going" ? <span className="ev-w-state ok">{t("Signed up")}</span> : null}
              {state === "full" ? <span className="ev-w-state">{t("List full")}</span> : null}
            </a>
          );
        })}
      </div>
      {more}
    </DeskCard>
  );
}

function KeptCover({ cid, type, useFile }: { readonly cid: string; readonly type: string; readonly useFile: Props["useFile"] }): ReactNode {
  return <CoverImage src={useFile(cid, type) ?? ""} />;
}

function CoverImage({ src }: { readonly src: string }): ReactNode {
  const [failed, setFailed] = useState(false);
  if (!src || failed) return <span className="ev-w-ground" />;
  return (
    <img
      className="ev-w-img"
      src={src}
      alt=""
      draggable={false}
      loading="lazy"
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
    />
  );
}

export function CardCover({ e, useFile }: { readonly e: Ev; readonly useFile: Props["useFile"] }): ReactNode {
  const c = coverOf(e);
  if (c && "cid" in c) return <KeptCover cid={c.cid} type={c.type} useFile={useFile} />;
  return <CoverImage src={c && "url" in c ? c.url : ""} />;
}

export const SEASON_TILES = 4;

export function shownSeasons(world: ReadonlyMap<string, Ev>, city: EvCity | null, now: number): readonly Ev[] {
  return seasonsOf({ world, city })
    .filter((e) => !over(e, now))
    .slice(0, SEASON_TILES);
}

export function EventsSeasons({ mark, name, useEvents, useClock, useFile, t }: Props): ReactNode {
  const world = useEvents((snap) => snap.world);
  const city = useEvents((snap) => snap.city);
  const loaded = useEvents((snap) => snap.loaded);
  const now = useClock((n) => n);
  const list = useMemo(() => shownSeasons(world, city, now), [world, city, now]);
  const lead = useMemo(
    () =>
      list.find((s) => {
        const p = phase(s, now);
        return p === "live" || p === "due";
      }) ?? list[0],
    [list, now],
  );
  const progress = useMemo(() => (lead ? seasonProgressOf(world, city, lead, now) : undefined), [world, city, lead, now]);
  const head = <DeskHead mark={mark} name={name} href="/events" />;
  if (list.length === 0) {
    return (
      <DeskCard>
        {head}
        <p className="ev-w-none">{loaded ? t("No Seasons on now or coming") : null}</p>
      </DeskCard>
    );
  }
  return (
    <DeskCard>
      {head}
      <div className="ev-w-seasons">
        {list.map((e) => {
          const on = phase(e, now);
          const count = t("{n, plural, one {# event} other {# events}}", { n: eventsIn({ world, city }, e.id).length });
          return (
            <a key={e.id} className="ev-w-season" href={`/events/${evSlug({ world }, e)}`} data-quick-item={e.id}>
              <span className="ev-w-season-cover">
                <CardCover e={e} useFile={useFile} />
                {on === "live" || on === "due" ? <span className="ev-w-season-on">{t("Happening now")}</span> : null}
              </span>
              <span className="ev-w-what">
                <span className="ev-w-name">{e.title || t("No name")}</span>
                <span className="ev-w-meta">{`${seasonSpan(e)} · ${count}`}</span>
              </span>
            </a>
          );
        })}
      </div>
      {progress ? <BraunRuler progress={progress} t={t} /> : null}
    </DeskCard>
  );
}

function Stat({ label, n, due = false }: { readonly label: string; readonly n: number; readonly due?: boolean }): ReactNode {
  return (
    <span className="ev-w-stat" data-due={due ? "" : undefined}>
      <span className="ev-w-stat-l">{label}</span>
      <span className="ev-w-stat-n">{n}</span>
    </span>
  );
}

function HostCheckRing({ pct }: { readonly pct: number }): ReactNode {
  const r = 23;
  const c = 2 * Math.PI * r;
  const clamped = Math.max(0, Math.min(100, pct));
  const offset = c * (1 - clamped / 100);
  return (
    <span className="ev-host-ring" role="img" aria-label={`${clamped}%`}>
      <svg viewBox="0 0 58 58" aria-hidden="true">
        <circle className="ev-host-ring-track" cx="29" cy="29" r={r} strokeWidth="5" fill="none" />
        <circle
          className="ev-host-ring-arc"
          cx="29"
          cy="29"
          r={r}
          strokeWidth="5"
          fill="none"
          strokeDasharray={c.toFixed(1)}
          strokeDashoffset={offset.toFixed(1)}
          transform="rotate(-90 29 29)"
        />
      </svg>
      <span className="ev-host-ring-pct">{`${clamped}%`}</span>
    </span>
  );
}

function VenueFacadeArt({ kind }: { readonly kind: number }): ReactNode {
  const variant = kind % 3;
  if (variant === 0) {
    return (
      <svg className="ev-bldg-art" viewBox="0 0 160 56" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
        <polygon points="10,20 80,4 150,20" fill="currentColor" opacity="0.24" />
        <rect x="24" y="20" width="112" height="36" fill="currentColor" opacity="0.14" />
        <rect x="36" y="26" width="14" height="22" rx="2" fill="currentColor" opacity="0.28" />
        <rect x="58" y="26" width="14" height="22" rx="2" fill="currentColor" opacity="0.28" />
        <rect x="88" y="26" width="14" height="22" rx="2" fill="currentColor" opacity="0.28" />
        <rect x="110" y="26" width="14" height="22" rx="2" fill="currentColor" opacity="0.28" />
      </svg>
    );
  }
  if (variant === 1) {
    return (
      <svg className="ev-bldg-art" viewBox="0 0 160 56" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
        <polygon points="4,22 80,2 156,22" fill="currentColor" opacity="0.25" />
        <polygon points="22,26 80,10 138,26" fill="currentColor" opacity="0.16" />
        <rect x="34" y="26" width="8" height="30" fill="currentColor" opacity="0.26" />
        <rect x="76" y="26" width="8" height="30" fill="currentColor" opacity="0.26" />
        <rect x="118" y="26" width="8" height="30" fill="currentColor" opacity="0.26" />
        <circle cx="58" cy="36" r="4" fill="var(--ui-clay)" opacity="0.72" />
        <circle cx="102" cy="36" r="4" fill="var(--ui-clay)" opacity="0.72" />
      </svg>
    );
  }
  return (
    <svg className="ev-bldg-art" viewBox="0 0 160 56" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
      <rect x="18" y="14" width="124" height="42" rx="4" fill="currentColor" opacity="0.15" />
      <path d="M40 56 V30 A16 16 0 0 1 72 30 V56 Z" fill="currentColor" opacity="0.26" />
      <path d="M88 56 V30 A16 16 0 0 1 120 30 V56 Z" fill="currentColor" opacity="0.26" />
    </svg>
  );
}

function CalmCampusResting({ loading, children }: { readonly loading: boolean; readonly children: ReactNode }): ReactNode {
  const codes = ["LIB", "CMN", "LNG"] as const;
  return (
    <div className="ev-calm-wrap" data-loading={loading ? "" : undefined}>
      <div className="ev-calm-campus" aria-hidden="true">
        {codes.map((code, idx) => (
          <div key={code} className="ev-calm-col">
            <div className="ev-calm-roof">
              <VenueFacadeArt kind={idx} />
              <span className="ev-calm-code">{code}</span>
            </div>
            <div className="ev-calm-lines">
              <span className="ev-calm-bar" />
              <span className="ev-calm-bar" data-short="" />
            </div>
          </div>
        ))}
      </div>
      {children}
    </div>
  );
}

export function EventsFeatured({ size, mark, name, useEvents, useClock, useFile, join, t }: Props): ReactNode {
  const world = useEvents((snap) => snap.world);
  const city = useEvents((snap) => snap.city);
  const me = useEvents((snap) => snap.me);
  const loaded = useEvents((snap) => snap.loaded);
  const syncing = useEvents((snap) => snap.syncing === true);
  const now = useClock((n) => n);
  const e = useMemo(() => featuredEvent(world, city, me, now), [world, city, me, now]);
  const host = e !== undefined && isHost(e, me);
  const venues = useMemo(() => (size === "large" && !host ? liveVenuesOf(world, city, me, now) : []), [size, host, world, city, me, now]);
  const upcomingRows = useMemo(
    () => (size === "large" && e !== undefined ? nextEvents(world, city, now, e).slice(0, 3) : []),
    [size, world, city, now, e],
  );

  if (e === undefined) {
    const ready = loaded && !syncing;
    return (
      <DeskCard>
        <DeskHead mark={mark} name={name} href="/events" />
        <CalmCampusResting loading={!ready}>
          <p className="ev-w-none">{ready ? t("No upcoming events") : null}</p>
        </CalmCampusResting>
        <DeskMore href="/events">{t("All Events")}</DeskMore>
      </DeskCard>
    );
  }

  const href = `/events/${evSlug({ world }, e)}`;
  const when = whenWord(t, e, now);
  const title = e.title || t("No name");
  const going = me !== "" && e.going.has(me);

  if (host) {
    const { checked, pending } = tally(e);
    const pct = Math.min(100, Math.round((checked / Math.max(1, e.going.size)) * 100));
    return (
      <DeskCard tinted>
        <DeskHead mark={mark} name={name} href={`${href}/manage`} />
        <div className="ev-w-host-top">
          <a className="ev-w-host" href={`${href}/manage`}>
            <span className="ev-w-kicker">{t("{when} · You host", { when })}</span>
            <span className="ev-w-title">{title}</span>
            {e.place ? <span className="ev-w-place">{e.place}</span> : null}
          </a>
          <HostCheckRing pct={pct} />
        </div>
        <span className="ev-w-stats">
          <Stat label={t("Signed up")} n={e.going.size} />
          <Stat label={t("Checked in")} n={checked} />
          {e.approve || pending > 0 ? <Stat label={t("Pending approval")} n={pending} due={pending > 0} /> : null}
        </span>
        <span className="ev-w-acts">
          <a className="ev-w-btn" data-on="" data-no-quick="" href={`${href}/checkin`}>
            {t("Scan Tickets", { $ctx: "Button: the host scans arriving guests' tickets on the check-in page" })}
          </a>
          <a className="ev-w-btn" data-no-quick="" href={`${href}/manage/guests${pending > 0 ? "/pending" : ""}`}>
            {t("Guests", { $ctx: "Manage page tab: the people who signed up" })}
          </a>
        </span>
      </DeskCard>
    );
  }

  if (venues.length >= 2) {
    return (
      <DeskCard>
        <DeskHead
          mark={mark}
          name={name}
          href="/events"
          aside={<span className="ev-tag-clay">{t("{n} venues active", { n: venues.length })}</span>}
        />
        <div className="ev-campus-grid" data-cols={venues.length}>
          {venues.map((col, colIdx) => (
            <div key={col.key} className="ev-bldg-col">
              <div className="ev-bldg-head" data-tone={colIdx % 3}>
                {col.coverEvent ? (
                  <span className="ev-bldg-bg">
                    <CardCover e={col.coverEvent} useFile={useFile} />
                  </span>
                ) : (
                  <VenueFacadeArt kind={colIdx} />
                )}
                <span className="ev-bldg-bar">
                  <span className="ev-bldg-name">{col.name}</span>
                  {col.code ? <span className="ev-bldg-code">{col.code}</span> : null}
                </span>
              </div>
              {col.sessions.map((s) => {
                const sHref = `/events/${evSlug({ world }, s.ev)}`;
                const sTime = s.ev.allDay ? t("All day") : clock(wall(s.ev.start, s.ev.tz));
                if (s.live) {
                  return (
                    <a
                      key={s.ev.id}
                      className="ev-floor-slot"
                      data-lit={colIdx === 0 ? "clay" : "blue"}
                      data-quick-item={s.ev.id}
                      href={sHref}
                    >
                      <span className="ev-floor-tag">
                        <span>{sTime}</span>
                        <span>{`${s.pct}%`}</span>
                      </span>
                      <span className="ev-floor-ev">
                        <span className="ev-live-dot" aria-hidden="true" />
                        {s.ev.title || t("No name")}
                      </span>
                      <span className="ev-mini-prog">
                        <i style={{ width: `${s.pct}%` }} />
                      </span>
                    </a>
                  );
                }
                return (
                  <a key={s.ev.id} className="ev-floor-slot" data-quick-item={s.ev.id} href={sHref}>
                    <span className="ev-floor-tag">
                      <span>{sTime}</span>
                      <span>{t("Up Next")}</span>
                    </span>
                    <span className="ev-floor-ev">{s.ev.title || t("No name")}</span>
                  </a>
                );
              })}
            </div>
          ))}
        </div>
      </DeskCard>
    );
  }

  const p = phase(e, now);
  const liveNow = p === "live" || p === "due";
  const stubClock = liveNow ? t("Happening now") : e.allDay ? t("All day") : clock(wall(e.start, e.tz));
  const code = venueCode(e.place);
  const showJoin = !going && join !== undefined && canQuickJoin(e, me);

  return (
    <DeskCard>
      <DeskHead mark={mark} name={name} href="/events" aside={code ? <span className="ev-bldg-code">{code}</span> : undefined} />
      <div className="ev-boarding-stub" data-solo={upcomingRows.length === 0 ? "" : undefined}>
        <div className="ev-stub-top">
          <a className="ev-w-said" href={href}>
            <span className="ev-w-kicker">
              {liveNow ? <span className="ev-live-dot" aria-hidden="true" /> : null}
              <span className="ev-w-when">{when}</span>
              {going ? <span className="ev-w-chip">{t("Signed up")}</span> : null}
            </span>
            <span className="ev-stub-clock" data-live={liveNow ? "" : undefined}>
              {stubClock}
            </span>
            <span className="ev-w-title">{title}</span>
          </a>
          <a className="ev-w-cover" href={href} tabIndex={-1} aria-label={title}>
            <CardCover e={e} useFile={useFile} />
          </a>
        </div>
        <div className="ev-stub-perf" aria-hidden="true" />
        <div className="ev-stub-foot">
          {e.place ? <span className="ev-w-place">{e.place}</span> : <span className="ev-stub-meta">{dayWord(t, e, now)}</span>}
          <span className="ev-stub-acts">
            {going ? (
              <a className="ev-w-ticket" data-no-quick="" href={`${href}/ticket`}>
                {t("Ticket", { $ctx: "Link: view your own ticket (QR code) for this event" })}
              </a>
            ) : showJoin ? (
              <button type="button" className="ev-join-btn" onClick={() => void Promise.resolve(join(e.id)).catch(() => undefined)}>
                {t("Sign Up", { $ctx: "Button: sign up for this event" })}
              </button>
            ) : null}
          </span>
        </div>
      </div>
      {upcomingRows.length > 0 ? (
        <div className="ev-stub-next">
          {upcomingRows.map((u) => (
            <a key={u.id} className="ev-stub-row" data-quick-item={u.id} href={`/events/${evSlug({ world }, u)}`}>
              <span className="ev-stub-row-t">{u.allDay ? t("All day") : clock(wall(u.start, u.tz))}</span>
              <span className="ev-stub-row-name">{u.title || t("No name")}</span>
              {u.place ? <span className="ev-stub-row-place">{u.place}</span> : null}
            </a>
          ))}
        </div>
      ) : null}
    </DeskCard>
  );
}
