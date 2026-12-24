import { fmt } from "@pol/ui/helpers";
import { Button } from "@pol/ui-kit/button";
import { Input } from "@pol/ui-kit/input";
import { Unsent } from "@pol/ui-kit/unsent";
import { ianaOf, offsetText, zoneSuffix } from "@pol/ui-kit/zone-picker";
import { Search } from "lucide-react";
import { type MouseEvent, type ReactNode, useMemo, useState } from "react";
import { groupOf, zoneOf } from "../helpers.ts";
import type { Ev } from "../model.ts";
import { Drawer, PEEK } from "./drawer.tsx";
import { NEXT, PIN, Raw } from "./icons.tsx";
import { coverOf, evSlug, type Kit, type T } from "./kit.ts";
import {
  clock,
  dayLabel,
  decisionOf,
  HOUR,
  localTz,
  mdLabel,
  moment,
  monthLabel,
  namedHost,
  over,
  phase,
  tagCounts,
  tally,
  unheld,
  unseenDecisions,
  unseenReviews,
  wall,
  weekday,
  weekStart,
} from "./lib/ev.ts";
import { ALL_TIME, calendarMatches, type HomeScope, homeRole, type SignupDuty, showsDuties, signupDuties } from "./lib/home.ts";
import { statusOf } from "./manage/ui.tsx";
import {
  Count,
  FaceIcon,
  faceKey,
  faceName,
  facesOf,
  LISTED,
  Poster,
  REVIEW,
  type Run,
  rejected,
  reviewOf,
  SpeakerLine,
  STATUS,
  speakersOf,
  tone,
  Unheld,
} from "./parts.tsx";
import { SeasonStrip } from "./season.tsx";

interface HomeProps {
  readonly k: Kit;
  readonly looking: string;
  readonly peek: string;
  readonly run: Run;
}
interface ListProps extends HomeProps {
  readonly now: number;
  readonly tz: string;
  readonly scope: HomeScope;
  readonly setPref: (key: string, value: string) => void;
  readonly open: (id: string) => (x: MouseEvent) => void;
}

export function Home(props: HomeProps): ReactNode {
  const { k } = props;
  const { t, pref, me, city, world, now, nameOf } = k;
  const setPref = (key: string, value: string): void => void k.a.setPref(key, value).catch(() => undefined);
  const guest = !k.me;
  const tab = guest || pref.tab !== "mine" ? "cal" : "mine";
  const open = (id: string) => (x: MouseEvent) => {
    if (!k.a.wide() || x.button !== 0 || x.metaKey || x.ctrlKey || x.shiftKey || x.altKey) return;
    x.preventDefault();
    k.go(`/events/${PEEK}/${id}`);
  };
  const scope = useMemo<HomeScope>(() => ({ me, city, world, now, nameOf }), [me, city, world, now, nameOf]);
  const list: ListProps = { ...props, now, tz: localTz(), scope, setPref, open };
  return (
    <div className="ev-list">
      {guest || k.closed !== undefined ? null : <Duties k={k} scope={scope} />}
      {guest ? null : (
        <div className="ev-tabs" role="tablist">
          {(
            [
              ["cal", t("Community Calendar", { $ctx: "Label: the city's current event calendar, listed before your events" })],
              ["mine", t("Mine", { $ctx: "Label: events you host and events you signed up for" })],
            ] as const
          ).map(([key, n]) => (
            <button
              key={key}
              type="button"
              role="tab"
              className={tab === key ? "on" : ""}
              aria-selected={tab === key}
              onClick={() => setPref("tab", key)}
            >
              {n}
            </button>
          ))}
        </div>
      )}
      {tab === "mine" ? <Mine {...list} /> : <Calendar {...list} />}
    </div>
  );
}

const hosting = (e: Ev, me: string): boolean => namedHost(e, me);
const TAGS_SHOWN = 10;
const joined = (e: Ev, me: string): boolean => e.people.has(me);
const MINE = (t: T): Readonly<Record<string, string>> => ({ ...STATUS(t), going: t("Approved") });
const HOSTED = (t: T): [string, string][] => [
  ["wait", REVIEW(t).wait ?? ""],
  ["on", LISTED(t)],
  ["no", REVIEW(t).no ?? ""],
  ["off", REVIEW(t).off ?? ""],
  ["cancelled", t("Canceled")],
  ["ended", t("Ended")],
];
const GOING = (t: T): [string, string][] => ["pending", "going", "rejected", "checked"].map((key) => [key, MINE(t)[key] ?? ""]);
const stateOf = (t: T, e: Ev, me: string, now: number): string =>
  hosting(e, me) ? statusOf(t, e, moment(e, now))[0] : e.people.get(me)?.status || "";

function Duties({ k, scope }: { readonly k: Kit; readonly scope: HomeScope }): ReactNode {
  const role = useMemo(() => homeRole(scope), [scope]);
  const city = k.city?.id ?? "";
  const owner = useMemo(() => ({ city, role }), [city, role]);
  const signups = useMemo(() => signupDuties(scope, city), [scope, city]);
  if (!showsDuties(role)) return null;
  return (
    <div className="ev-duties">
      <Due k={k} list={signups} />
      {k.renderSlot("events.duties", owner)}
    </div>
  );
}

function Due({ k, list }: { readonly k: Kit; readonly list: readonly SignupDuty[] }): ReactNode {
  const { t } = k;
  const first = list[0];
  if (!first) return null;
  const m = list.reduce((s, x) => s + x.n, 0);
  const to = (e: Ev): string => `/events/${evSlug(k, e)}/manage/guests/pending`;
  if (list.length === 1) {
    const text = t("{m, plural, one {# person is} other {# people are}} waiting for your approval in “{title}”", {
      title: first.e.title || t("No name"),
      m,
    });
    return (
      <a className="ev-due" href={to(first.e)}>
        <b>{text}</b>
        <Raw>{NEXT}</Raw>
      </a>
    );
  }
  const text = t("{m, plural, one {# person is} other {# people are}} waiting for your approval in {n} events", { n: list.length, m });
  return (
    <section className="ev-due" aria-label={text}>
      <b>{text}</b>
      <ul className="plain">
        {list.map(({ e, n }) => (
          <li key={e.id}>
            <a href={to(e)}>
              <span>{e.title || t("No name")}</span>
              <Count n={n} due />
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}

function When({ t, past, set }: { readonly t: T; readonly past: boolean; readonly set: (key: string) => void }): ReactNode {
  return (
    <div className="ev-seg">
      {(
        [
          ["up", t("Upcoming")],
          ["past", t("Past", { $ctx: "Toggle: events that have ended" })],
        ] as const
      ).map(([key, n]) => (
        <button
          key={key}
          type="button"
          className={(past ? "past" : "up") === key ? "on" : ""}
          aria-pressed={(past ? "past" : "up") === key}
          onClick={() => set(key)}
        >
          {n}
        </button>
      ))}
    </div>
  );
}

function Find({ t, q, setQ }: { readonly t: T; readonly q: string; readonly setQ: (q: string) => void }): ReactNode {
  return (
    <div className="ev-find">
      <Search aria-hidden />
      <Input
        type="search"
        value={q}
        placeholder={t("Search events")}
        aria-label={t("Search events")}
        onChange={(x) => setQ(x.target.value)}
      />
    </div>
  );
}

const peekOf = ({ k, peek, run }: ListProps, ids: string[]): ReactNode =>
  peek ? <Drawer k={k} e={k.world.get(peek)} id={peek} ids={ids} run={run} /> : null;

const PAGE = 50;
interface Shown {
  readonly for: string;
  readonly up: number;
  readonly old: number;
}
const shownFor = (was: Shown, key: string): Shown => (was.for === key ? was : { for: key, up: PAGE, old: PAGE });

function More({ t, left, more }: { readonly t: T; readonly left: number; readonly more: () => void }): ReactNode {
  if (left <= 0) return null;
  return (
    <div className="ev-shown">
      <Button onClick={more}>{t("Show {n} More", { n: Math.min(PAGE, left) })}</Button>
    </div>
  );
}

function Mine(props: ListProps): ReactNode {
  const { k, now, tz, scope, setPref } = props;
  const { t, me, pref, world } = k;
  const past = pref.when === "past";
  const chips = [
    ["all", t("All")],
    ["mine", t("Hosting")],
    ["going", t("Signed Up", { $ctx: "Filter: events you signed up for" })],
  ] as const;
  const f = chips.some(([key]) => key === pref.f) ? (pref.f ?? "all") : "all";
  const q = k.ui.mineQuery;
  const setQ = k.uiActions.setMineQuery;
  const sk = k.ui.statusFor === f ? k.ui.statusKey : "";
  const finding = q.trim() !== "";
  const city = k.city?.id ?? "";
  const [upAll, oldAll] = useMemo(() => {
    const kept = (e: Ev): boolean => (f === "mine" ? hosting(e, me) : f === "going" ? !hosting(e, me) && joined(e, me) : true);
    const side = (when: "upcoming" | "past"): Ev[] =>
      calendarMatches(scope, { city, tab: "mine", range: ALL_TIME, filters: { query: q, when } }).filter(kept);
    return [finding || !past ? side("upcoming") : [], finding || past ? side("past") : []];
  }, [scope, city, f, me, q, finding, past]);
  const all = [...upAll, ...oldAll];
  const n = new Map<string, number>();
  for (const e of all) n.set(stateOf(t, e, me, now), (n.get(stateOf(t, e, me, now)) || 0) + 1);
  const states = [...(f === "going" ? [] : HOSTED(t)), ...(f === "mine" ? [] : GOING(t))].filter(([key]) => n.get(key) || key === sk);
  const up = sk ? upAll.filter((e) => stateOf(t, e, me, now) === sk) : upAll;
  const old = sk ? oldAll.filter((e) => stateOf(t, e, me, now) === sk) : oldAll;
  const [shown0, setShown] = useState<Shown>({ for: "", up: PAGE, old: PAGE });
  const shown = shownFor(shown0, `${f}\u0000${sk}\u0000${q}\u0000${past}`);
  const reviews = unseenReviews(world, me, k.reviewSeen);
  const decided = unseenDecisions(world, me, k.joinSeen);
  const notes = [
    ...reviews.map((e) => ({ e, at: e.reviewAt, join: false })),
    ...decided.map((e) => ({ e, at: decisionOf(e, me)?.at ?? 0, join: true })),
  ].sort((a, b) => b.at - a.at);
  const fresh = new Set(notes.map((x) => x.e.id));
  const card = (e: Ev, date = false): ReactNode => <Card key={e.id} {...props} e={e} fresh={fresh.has(e.id)} date={date} />;
  return (
    <>
      {notes.length ? <Reviews k={k} items={notes} /> : null}
      <Find t={t} q={q} setQ={setQ} />
      <div className="ev-bar">
        {finding ? null : <When t={t} past={past} set={(key) => setPref("when", key)} />}
        <select
          className={`ev-f${f === "all" ? "" : " on"}`}
          value={f}
          aria-label={t("Filter Events")}
          onChange={(x) => setPref("f", x.target.value)}
        >
          {chips.map(([key, name]) => (
            <option key={key} value={key}>
              {name}
            </option>
          ))}
        </select>
      </div>
      {all.length ? (
        <fieldset className="ev-bar ev-chips ev-st" aria-label={t("Filter by status")}>
          {[["", t("All")] as [string, string], ...states].map(([key, name]) => (
            <button
              key={key}
              type="button"
              className={`chip${sk === key ? " on" : ""}`}
              aria-pressed={sk === key}
              onClick={() => k.uiActions.setStatusFilter(f, key)}
            >
              {name} <Count n={key ? n.get(key) || 0 : all.length} />
            </button>
          ))}
        </fieldset>
      ) : null}
      {up.length ? <Timeline k={k} items={up.slice(0, shown.up)} tz={tz} now={now} card={card} /> : null}
      <More t={t} left={up.length - shown.up} more={() => setShown({ ...shown, up: shown.up + PAGE })} />
      {old.length ? <Timeline k={k} items={old.slice(0, shown.old)} tz={tz} now={now} card={card} months /> : null}
      <More t={t} left={old.length - shown.old} more={() => setShown({ ...shown, old: shown.old + PAGE })} />
      {up.length || old.length ? null : (
        <p className="empty">{finding || sk ? t("No matching events") : past ? t("No past events") : t("No upcoming events")}</p>
      )}
      {peekOf(
        props,
        [...up, ...old].map((e) => e.id),
      )}
    </>
  );
}

const decisionText = (t: T, d: { readonly ok: boolean; readonly why: string }): string =>
  d.ok ? t("Approved") : d.why ? t("Not approved: {why}", { why: d.why }) : (STATUS(t).rejected ?? "");

function Reviews({ k, items }: { readonly k: Kit; readonly items: readonly { readonly e: Ev; readonly join: boolean }[] }): ReactNode {
  const { t } = k;
  const head = t("Review Results", { $ctx: "Home top bar: the city has reviewed an event you host and you have not seen the result" });
  return (
    <section className="ev-notes" aria-label={head}>
      <h2>{head}</h2>
      {items.map(({ e, join }) => {
        const r = reviewOf(e);
        const d = join ? decisionOf(e, k.me) : null;
        const ok = d ? d.ok : r === "ok";
        const said = d
          ? decisionText(t, d)
          : r === "ok"
            ? LISTED(t)
            : e.why
              ? r === "off"
                ? t("Removed: {why}", { why: e.why })
                : t("Declined: {why}", { why: e.why })
              : REVIEW(t)[r];
        return (
          <a
            key={e.id}
            className={`ev-note ${tone(d ? (d.ok ? "going" : "rejected") : r === "ok" ? "on" : r)}`}
            href={`/events/${evSlug(k, e)}${join ? "" : "/manage"}`}
            onClick={() => void k.a.look(e.id).catch(() => undefined)}
          >
            <Poster k={k} e={e} kind="thumb" cover={coverOf(e)} />
            <span className="ev-note-b">
              <strong>{e.title || t("No name")}</strong>
              <span className={`ev-note-r${ok ? " ok" : " bad"}`}>{said}</span>
            </span>
          </a>
        );
      })}
    </section>
  );
}

function Calendar(props: ListProps): ReactNode {
  const { k, now, tz, scope, setPref } = props;
  const { t, pref } = k;
  const c = k.city;
  const city = c?.id ?? "";
  const zone = useMemo(() => zoneOf([...calendarMatches(scope, { city, tab: "city", range: ALL_TIME })], tz), [scope, city, tz]);
  const q = k.ui.calQuery;
  const setQ = k.uiActions.setCalQuery;
  const past = k.ui.calPast;
  const setPast = k.uiActions.setCalPast;
  const finding = q.trim() !== "";
  const compact = pref.view === "compact";
  const tag = k.ui.tag;
  const setTag = k.uiActions.setTag;
  const more = k.ui.moreTags;
  const setMore = k.uiActions.setMoreTags;
  const sides = useMemo(() => {
    const side = (when: "upcoming" | "past", tags: readonly string[]): readonly Ev[] =>
      calendarMatches(scope, { city, tab: "city", range: ALL_TIME, filters: { query: q, when, tags } });
    const upAll = finding || !past ? side("upcoming", []) : [];
    const oldAll = finding || past ? side("past", []) : [];
    const opts = tagCounts([...upAll, ...oldAll]);
    const on = opts.find((x) => x.toLowerCase() === tag.toLowerCase()) || "";
    if (!on) return { opts, on, up: upAll, old: oldAll };
    return { opts, on, up: upAll.length ? side("upcoming", [on]) : upAll, old: oldAll.length ? side("past", [on]) : oldAll };
  }, [scope, city, q, finding, past, tag]);
  const { opts, on, up, old } = sides;
  const chips = more ? opts : [...opts.slice(0, TAGS_SHOWN), ...(opts.indexOf(on) >= TAGS_SHOWN ? [on] : [])];
  const ws = weekStart();
  const [shown0, setShown] = useState<Shown>({ for: "", up: PAGE, old: PAGE });
  const shown = shownFor(shown0, `${on}\u0000${q}\u0000${past}`);
  const upShown = up.slice(0, shown.up);
  const card = (e: Ev, date = false): ReactNode => <Card key={e.id} {...props} e={e} cal zone={zone} compact={compact} date={date} />;
  const GROUPS: [string, string][] = [
    ["today", t("Today")],
    ["week", t("This Week", { $ctx: "Calendar group: events from today within this week" })],
  ];
  const out: ReactNode[] = [];
  for (const [key, n] of GROUPS) {
    const items = upShown.filter((e) => groupOf(e.start, now, zone, ws) === key);
    if (!items.length) continue;
    out.push(
      <div key={key} className={`ev-day${key === "today" ? " now" : ""}`}>
        <b>{n}</b>
      </div>,
      ...items.map((e) => card(e, key !== "today")),
    );
  }
  let month = "";
  for (const e of upShown.filter((x) => groupOf(x.start, now, zone, ws) === "later")) {
    const m = wall(e.start, zone);
    if (m.key.slice(0, 7) !== month) {
      month = m.key.slice(0, 7);
      out.push(
        <div key={`m${month}`} className="ev-day">
          <b>{monthLabel(m)}</b>
        </div>,
      );
    }
    out.push(card(e, true));
  }
  const VIEWS: [string, string][] = [
    ["list", t("List", { $ctx: "Toggle: one card per event in the calendar, with a cover" })],
    ["compact", t("Compact", { $ctx: "Toggle: one row per event in the calendar, no cover" })],
  ];
  return (
    <>
      <header className="ev-calh">
        <div className="ev-calh-top">{c ? <h2>{c.name}</h2> : null}</div>
        {offsetText(ianaOf(zone), now) === offsetText(ianaOf(tz), now) ? null : (
          <p className="ev-calh-z">{t("Times shown in {zone}", { zone: offsetText(ianaOf(zone), now) })}</p>
        )}
      </header>
      {finding || past ? null : <SeasonStrip k={k} />}
      <Find t={t} q={q} setQ={setQ} />
      <div className="ev-bar">
        {finding ? <span /> : <When t={t} past={past} set={(key) => setPast(key === "past")} />}
        <div className="ev-seg">
          {VIEWS.map(([key, n]) => (
            <button
              key={key}
              type="button"
              className={(compact ? "compact" : "list") === key ? "on" : ""}
              aria-pressed={(compact ? "compact" : "list") === key}
              onClick={() => setPref("view", key)}
            >
              {n}
            </button>
          ))}
        </div>
      </div>
      {opts.length ? (
        <fieldset className="ev-bar ev-chips" aria-label={t("Filter by tag")}>
          {["", ...chips].map((x) => (
            <button key={x} type="button" className={`chip${on === x ? " on" : ""}`} aria-pressed={on === x} onClick={() => setTag(x)}>
              {x || t("All")}
            </button>
          ))}
          {more || opts.length <= TAGS_SHOWN ? null : (
            <button type="button" className="chip" aria-expanded={false} onClick={() => setMore(true)}>
              {t("More", { $ctx: "Button: show the remaining tabs" })}
            </button>
          )}
        </fieldset>
      ) : null}
      {out.length ? <div className={`ev-tl${compact ? " compact" : ""}`}>{out}</div> : null}
      <More t={t} left={up.length - shown.up} more={() => setShown({ ...shown, up: shown.up + PAGE })} />
      {old.length ? <Timeline k={k} items={old.slice(0, shown.old)} tz={zone} now={now} card={card} months compact={compact} /> : null}
      <More t={t} left={old.length - shown.old} more={() => setShown({ ...shown, old: shown.old + PAGE })} />
      {out.length || old.length ? null : (
        <p className="empty">{finding ? t("No matching events") : past ? t("No past events") : t("No upcoming events")}</p>
      )}
      {peekOf(
        props,
        [...up, ...old].map((e) => e.id),
      )}
    </>
  );
}

function Card({
  k,
  e,
  now,
  looking,
  open,
  cal = false,
  date = false,
  fresh = false,
  zone = "",
  compact = false,
}: ListProps & {
  readonly e: Ev;
  readonly cal?: boolean;
  readonly date?: boolean;
  readonly fresh?: boolean;
  readonly zone?: string;
  readonly compact?: boolean;
}): ReactNode {
  const { t, me } = k;
  const w = wall(e.start, e.tz);
  const p = phase(e, now);
  const host = hosting(e, me);
  const status = e.people.get(me)?.status || "";
  const slug = evSlug(k, e);
  const go = `/events/${slug}`;
  const off = offsetText(ianaOf(e.tz), e.start);
  const suffix = zone ? (off === offsetText(ianaOf(zone), e.start) ? "" : ` (${off})`) : zoneSuffix(e.tz, e.start);
  const r = reviewOf(e);
  const [sk, sname] = !cal && host ? statusOf(t, e, moment(e, now)) : ["", ""];
  const why = !cal && e.why && ((host && (sk === "no" || sk === "off")) || (!host && status && r === "off")) ? r : "";
  const d = fresh && !cal ? decisionOf(e, me) : null;
  const said = d && !d.ok && d.why ? d : null;
  const pending = !cal && host ? tally(e).pending : 0;
  const how =
    !cal || k.closed !== undefined
      ? ""
      : [
          e.approve
            ? t("Approval needed", { $ctx: "Calendar card: signing up needs the host's approval" })
            : t("Open sign-up", { $ctx: "Calendar card: signing up counts right away, no approval needed" }),
          ...(e.plan != null ? [t("{n} planned", { n: e.plan })] : []),
        ].join(" · ");
  const tags = [
    e.pending && <Unsent key="u" pending />,
    fresh && (
      <span key="n" className="ev-tag new">
        {t("New", { $ctx: "Small badge: the city reviewed this event and you have not seen the result" })}
      </span>
    ),
    p === "live" && (
      <span key="l" className="ev-tag live">
        {t("Happening now")}
      </span>
    ),
    sk && (
      <span key="s" className={`ev-tag ${tone(sk)}`}>
        {sname}
      </span>
    ),
    !host && p === "cancelled" && (
      <span key="c" className="ev-tag dim">
        {t("Canceled")}
      </span>
    ),
    !cal && !host && status && r === "off" && (
      <span key="r" className="ev-tag pulled">
        {REVIEW(t).off}
      </span>
    ),
    !host && status && (
      <span key="m" className={`ev-tag ${tone(status)}`}>
        {MINE(t)[status]}
      </span>
    ),
    pending > 0 && (
      <span key="p" className="ev-tag wait">
        {t("Pending approval")} <Count n={pending} due />
      </span>
    ),
  ].filter(Boolean);
  const ticket = p !== "cancelled" && e.checkin === "host" && (status === "checked" || (status === "going" && !over(e, now)));
  const acts: [string, string][] | null =
    cal || k.closed !== undefined
      ? null
      : host
        ? [
            [`${go}/manage`, t("Manage", { $ctx: "Link: go to this event's management page" })],
            ...(p === "cancelled" || rejected(e) || e.checkin !== "host"
              ? []
              : [
                  [`${go}/checkin`, t("Check-In", { $ctx: "Link: go to this event's check-in page (host scans tickets)" })] as [
                    string,
                    string,
                  ],
                ]),
            [`/events/new/copy/${slug}`, t("Copy Event")],
          ]
        : ticket
          ? [[`${go}/ticket`, t("Ticket", { $ctx: "Link: view your own ticket (QR code) for this event" })]]
          : null;
  const time = (date ? `${dayLabel(w)} ${clock(w)}` : clock(w)) + suffix;
  const speakers = speakersOf(e);
  const faces = facesOf(e, k.city);
  const by = faces.length ? t("Hosted by {name}", { name: fmt.list(faces.map((f) => faceName(k, f))) }) : "";
  const nh = unheld(e, k.closed);
  const cls = `ev-card${compact ? " compact" : ""}${p === "cancelled" ? " off" : ""}${nh ? " unheld" : ""}${e.id === looking ? " on" : ""}`;
  if (compact)
    return (
      <div className="ev-item">
        <a className={cls} href={go} onClick={open(slug)}>
          <span className="ev-card-t">{time}</span>
          <strong>{e.title || t("No name")}</strong>
          {speakers.length || by ? (
            <span className="ev-card-m">{speakers.length ? <SpeakerLine k={k} people={speakers} links={false} /> : by}</span>
          ) : null}
          {e.place ? (
            <span className="ev-card-m">
              <Raw>{PIN}</Raw>
              {e.place}
            </span>
          ) : null}
          {nh ? <Unheld t={t} /> : null}
          {tags.length ? <span className="ev-tags">{tags}</span> : null}
        </a>
      </div>
    );
  return (
    <div className="ev-item">
      <a className={cls} href={go} onClick={open(slug)}>
        <span className="ev-card-b">
          <span className="ev-card-t">{time}</span>
          <strong>{e.title || t("No name")}</strong>
          {speakers.length || faces.length ? (
            <span className="ev-card-m ev-card-hosts">
              {speakers.length ? (
                <SpeakerLine k={k} people={speakers} links={false} />
              ) : (
                <>
                  {faces.map((f) => (
                    <FaceIcon key={faceKey(f)} f={f} size={18} />
                  ))}
                  {by}
                </>
              )}
            </span>
          ) : null}
          {e.place ? (
            <span className="ev-card-m">
              <Raw>{PIN}</Raw>
              {e.place}
            </span>
          ) : null}
          {nh ? <Unheld t={t} /> : null}
          {how ? <span className="ev-card-m ev-how">{how}</span> : null}
          {tags.length ? <span className="ev-tags">{tags}</span> : null}
          {why ? (
            <span className="ev-card-m ev-why" title={e.why}>
              {why === "off" ? t("Reason for removal: {why}", { why: e.why }) : t("Reason for declining: {why}", { why: e.why })}
            </span>
          ) : null}
          {said ? (
            <span className="ev-card-m ev-why" title={said.why || undefined}>
              {decisionText(t, said)}
            </span>
          ) : null}
        </span>
        <Poster k={k} e={e} kind="thumb" cover={coverOf(e)} />
      </a>
      {acts ? (
        <nav className="ev-acts">
          {acts.map(([href, n]) => (
            <a key={href} href={href}>
              {n}
            </a>
          ))}
        </nav>
      ) : null}
    </div>
  );
}

function Timeline({
  k,
  items,
  tz,
  now,
  card,
  months = false,
  compact = false,
}: {
  readonly k: Kit;
  readonly items: readonly Ev[];
  readonly tz: string;
  readonly now: number;
  readonly card: (e: Ev) => ReactNode;
  readonly months?: boolean;
  readonly compact?: boolean;
}): ReactNode {
  const { t } = k;
  const today = wall(now, tz).key;
  const tomorrow = new Date(Date.parse(`${today}T12:00Z`) + 24 * HOUR).toISOString().slice(0, 10);
  const out: ReactNode[] = [];
  let last = "";
  for (const e of items) {
    const w = wall(e.start, tz);
    if (months && w.key.slice(0, 7) !== last.slice(0, 7))
      out.push(
        <h3 key={`m${w.key.slice(0, 7)}`} className="ev-month">
          {monthLabel(w)}
        </h3>,
      );
    if (w.key !== last) {
      const rel = w.key === today ? t("Today") : w.key === tomorrow ? t("Tomorrow") : "";
      out.push(
        <div key={`d${w.key}`} className={`ev-day${w.key === today ? " now" : ""}`}>
          <b>{rel || mdLabel(w)}</b>
          <span>{rel ? dayLabel(w) : weekday(w.wd)}</span>
        </div>,
      );
      last = w.key;
    }
    out.push(card(e));
  }
  return <div className={`ev-tl${compact ? " compact" : ""}`}>{out}</div>;
}
