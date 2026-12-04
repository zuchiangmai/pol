import type { AppEntry, MainProps } from "@pol/ui";
import { Button } from "@pol/ui-kit/button";
import { PersonAvatar } from "@pol/ui-kit/figures";
import { type CSSProperties, type ReactNode, useMemo } from "react";
import { forSome, hasTile, tileFor } from "../tiles.ts";
import { type NowApproval, type NowBlock, type NowEvent, nowOf, progressOf, type Relation } from "./now-rules.ts";
import type { DeskFace } from "./page.tsx";
import "./now.css";

export { feedNow } from "./now-feed.ts";

type NowProps = MainProps<DeskFace, "pol-shell">;
type T = NowProps["t"];
type Kind = "event" | "record" | "people" | "notice" | "city";

const DAY = 86_400_000;
const APP_KIND: Readonly<Record<string, Kind>> = {
  events: "event",
  curate: "event",
  echo: "event",
  spaces: "city",
  archive: "record",
  podcast: "record",
  "podcast-r2": "record",
  zutalk: "record",
  bulletin: "notice",
  plaza: "people",
  garden: "people",
  post: "people",
  embassy: "city",
};

const weekdayOf = (day: number, t: T): string => [t("Sun"), t("Mon"), t("Tue"), t("Wed"), t("Thu"), t("Fri"), t("Sat")][day] ?? "";

function relationWord(relation: Relation, t: T): string {
  if (relation === "host") return t("Host");
  if (relation === "going") return t("Going");
  if (relation === "pending") return t("Awaiting approval");
  return t("Public");
}

const two = (n: number): string => String(n).padStart(2, "0");
const clockOf = (at: number): string => {
  const d = new Date(at);
  return `${two(d.getHours())}:${two(d.getMinutes())}`;
};
const midnight = (at: number): number => {
  const d = new Date(at);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
};
const dateOf = (d: Date, t: T): string => t("{m}/{d}", { m: d.getMonth() + 1, d: d.getDate() });

function dayOf(at: number, now: number, t: T): string {
  const days = Math.round((midnight(at) - midnight(now)) / DAY);
  if (days === 0) return t("Today");
  if (days === 1) return t("Tomorrow");
  const d = new Date(at);
  return days > 1 && days < 7 ? weekdayOf(d.getDay(), t) : dateOf(d, t);
}

function agoOf(at: number, now: number, t: T): string {
  const minutes = Math.floor((now - at) / 60_000);
  if (minutes < 1) return t("Just now");
  if (minutes < 60) return t("{n} min ago", { n: minutes });
  if (minutes < 1440) return t("{n} h ago", { n: Math.floor(minutes / 60) });
  const days = Math.round((midnight(now) - midnight(at)) / DAY);
  return days <= 1 ? t("Yesterday") : t("{n} days ago", { n: days });
}

/**
 * 此刻: the home as what is happening, what waits for the person, what comes next and what is new, each as figures and
 * labelled bars, then the apps.
 */
export function NowPage(props: NowProps): ReactNode {
  const { renderFactorySlot, useMe, useAvatar, useFile, useCity, useNow, useCanLogin, go, openMe, login, signup, words, t } = props;
  const me = useMe((v) => v.did);
  const avatar = useAvatar(me ?? "", (a) => a);
  const canLogin = useCanLogin((up) => up);
  const reviewer = useCity((c) => c.roles.includes("curator") || c.roles.includes("coordinator"));
  const feed = useNow((f) => f);
  const view = useMemo(() => nowOf(feed, me, reviewer), [feed, me, reviewer]);
  const now = feed.at;
  const empty = view.happening === undefined && view.approvals.length === 0 && view.reviews === 0 && view.next.length === 0;
  const today = new Date(now);
  return (
    <div id="desk-now" className="nw">
      <header className="nw-top">
        <div className="nw-place">
          {renderFactorySlot("city.button", {})}
          {feed.ready ? (
            <span className="nw-clock">
              {dateOf(today, t)} {weekdayOf(today.getDay(), t)} {clockOf(now)}
            </span>
          ) : null}
        </div>
        <div className="nw-me">
          {me !== undefined ? (
            <button className="nw-avatar" title={words.hall("Identity")} aria-label={words.hall("Identity")} type="button" onClick={openMe}>
              <PersonAvatar did={me} avatar={avatar} useFile={useFile} size={40} />
            </button>
          ) : canLogin ? (
            <>
              <Button onClick={login}>{words.kernel("Sign In")}</Button>
              <Button variant="primary" onClick={signup ?? (() => go("/new"))}>
                {t("Sign Up")}
              </Button>
            </>
          ) : null}
        </div>
      </header>
      <div className="nw-body">
        <div className="nw-main">
          {view.happening ? <Live event={view.happening} now={now} go={go} t={t} /> : null}
          {view.approvals.slice(0, 2).map((a) => (
            <Approval key={a.ref} approval={a} now={now} go={go} t={t} />
          ))}
          {view.reviews > 0 ? <Reviews count={view.reviews} go={go} t={t} /> : null}
          {view.next.slice(0, 3).map((e) => (
            <Next key={e.ref} event={e} now={now} go={go} t={t} />
          ))}
          {view.fresh.slice(0, 4).map((b) => (
            <Fresh key={b.id} block={b} now={now} go={go} t={t} />
          ))}
          {feed.ready && empty ? <p className="nw-quiet">{t("Nothing coming up")}</p> : null}
        </div>
        <Apps {...props} />
      </div>
    </div>
  );
}

interface TileProps {
  readonly now: number;
  readonly go: NowProps["go"];
  readonly t: T;
}

function Stat({ n, label }: { readonly n: number; readonly label: string }): ReactNode {
  return (
    <span className="nw-stat">
      <b>{n}</b>
      <small>{label}</small>
    </span>
  );
}

function Live({ event, now, go, t }: TileProps & { readonly event: NowEvent }): ReactNode {
  const left = Math.max(0, Math.ceil((event.end - now) / 60_000));
  const done = progressOf(event, now);
  return (
    <button type="button" className="nw-t nw-live" data-kind="event" data-solid="" onClick={() => go(`/events/${event.ref}`)}>
      <span className="nw-row">
        <span className="nw-sub">{event.place}</span>
        <b className="nw-mark">{relationWord(event.relation, t)}</b>
      </span>
      <strong className="nw-title">{event.title}</strong>
      <span className="nw-stats">
        <Stat n={event.going} label={t("going")} />
        <Stat n={event.seen} label={t("here")} />
        <Stat n={left} label={t("min left")} />
      </span>
      <span className="nw-span">
        <span className="nw-bar" role="img" aria-label={t("{n}% through", { n: Math.round(done * 100) })}>
          <i style={{ width: `${done * 100}%` }} />
        </span>
        <span className="nw-row nw-ends">
          <small>{clockOf(event.start)}</small>
          <small>{clockOf(event.end)}</small>
        </span>
      </span>
    </button>
  );
}

function Seats({
  going,
  waiting,
  cap,
  t,
}: {
  readonly going: number;
  readonly waiting: number;
  readonly cap: number | undefined;
  readonly t: T;
}): ReactNode {
  const free = cap === undefined ? 0 : Math.max(0, cap - going - waiting);
  return (
    <span className="nw-span">
      <span className="nw-seats" aria-hidden="true">
        <i style={{ flexGrow: going } as CSSProperties} />
        <i data-hot="" style={{ flexGrow: waiting } as CSSProperties} />
        {free > 0 ? <i data-free="" style={{ flexGrow: free } as CSSProperties} /> : null}
      </span>
      <small>
        {cap === undefined ? t("Approved {a}", { a: going }) : t("Approved {a} · Open {b} · Total {c}", { a: going, b: free, c: cap })}
      </small>
    </span>
  );
}

function Approval({ approval, now, go, t }: TileProps & { readonly approval: NowApproval }): ReactNode {
  return (
    <button
      type="button"
      className="nw-t nw-num"
      data-kind="people"
      data-solid=""
      onClick={() => go(`/events/${approval.ref}/manage/guests/pending`)}
    >
      <span className="nw-sub">
        {approval.title} · {dayOf(approval.start, now, t)}
      </span>
      <span className="nw-figure">
        <b>{approval.waiting}</b>
        <strong>{t("to approve")}</strong>
      </span>
      <Seats going={approval.going} waiting={approval.waiting} cap={approval.cap} t={t} />
    </button>
  );
}

function Reviews({ count, go, t }: Omit<TileProps, "now"> & { readonly count: number }): ReactNode {
  return (
    <button type="button" className="nw-t nw-num" data-kind="people" data-solid="" onClick={() => go("/events")}>
      <span className="nw-sub">{t("Event review")}</span>
      <span className="nw-figure">
        <b>{count}</b>
        <strong>{t("to review")}</strong>
      </span>
      <small>{t("events wait for your review")}</small>
    </button>
  );
}

function Next({ event, now, go, t }: TileProps & { readonly event: NowEvent }): ReactNode {
  const count = event.cap === undefined ? t("{n} going", { n: event.going }) : t("{a} / {b} people", { a: event.going, b: event.cap });
  return (
    <button type="button" className="nw-t nw-next" data-kind="event" onClick={() => go(`/events/${event.ref}`)}>
      <span className="nw-when">
        <b>{clockOf(event.start)}</b>
        <small>{dayOf(event.start, now, t)}</small>
      </span>
      <span className="nw-what">
        <strong>{event.title}</strong>
        <small>{event.place}</small>
      </span>
      <span className="nw-state">
        <b>{relationWord(event.relation, t)}</b>
        <small>{count}</small>
      </span>
      {event.cap !== undefined ? (
        <span className="nw-seats nw-only-wide" aria-hidden="true">
          <i style={{ flexGrow: event.going } as CSSProperties} />
          {event.cap > event.going ? <i data-free="" style={{ flexGrow: event.cap - event.going } as CSSProperties} /> : null}
        </span>
      ) : null}
    </button>
  );
}

function Fresh({ block, now, go, t }: TileProps & { readonly block: NowBlock }): ReactNode {
  return (
    <button type="button" className="nw-t nw-fresh" data-kind="record" onClick={() => go("/archive")}>
      <strong>{block.title}</strong>
      <small>
        {t("Archive")} · {agoOf(block.at, now, t)}
      </small>
    </button>
  );
}

function Apps({ useApps, useLooks, useCity, openApp, warmApp, activateApp, go, words, t }: NowProps): ReactNode {
  const apps = useApps((list) => list);
  const looks = useLooks((v) => v);
  const loaded = useCity((c) => c.loaded);
  const resident = useCity((c) => c.resident);
  const roles = useCity((c) => c.roles);
  const shownApps = useMemo(() => {
    const here = loaded ? { resident, roles: new Set<string>(roles) } : undefined;
    const keep = (a: AppEntry): boolean => {
      const look = looks[a.id];
      return a.enabled && look !== undefined && hasTile(look) && tileFor(look, here);
    };
    const on = apps.filter(keep);
    return [...on.filter((a) => !forSome(looks[a.id] ?? { for: [] })), ...on.filter((a) => forSome(looks[a.id] ?? { for: [] }))];
  }, [apps, looks, loaded, resident, roles]);
  return (
    <nav className="nw-apps" aria-label={t("Apps")}>
      <button type="button" className="nw-t nw-cell" data-kind="people" onClick={() => go("/passport")}>
        {words.passport("Passport")}
      </button>
      {shownApps.map((app) => (
        <button
          key={app.id}
          type="button"
          className="nw-t nw-cell"
          data-kind={APP_KIND[app.name] ?? "city"}
          onPointerEnter={warmApp ? () => warmApp(app.id) : undefined}
          onPointerDown={activateApp ? () => activateApp(app.id) : undefined}
          onFocus={warmApp ? () => warmApp(app.id) : undefined}
          onClick={() => openApp(app.id)}
        >
          {app.title}
        </button>
      ))}
      <button type="button" className="nw-t nw-cell" data-kind="city" onClick={() => go("/workshop")}>
        {words.os("Add Apps")}
      </button>
    </nav>
  );
}
