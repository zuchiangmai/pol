import type { AppEntry, MainProps } from "@pol/ui";
import { forSome, groundOf, hasTile, type Look, markClass, markIcon, tileFor } from "@pol/ui-kit/app-look";
import { AddTile, PageTile } from "@pol/ui-kit/app-tile";
import { Button } from "@pol/ui-kit/button";
import { Icon, PersonAvatar } from "@pol/ui-kit/figures";
import { HomeWidgets } from "@pol/ui-kit/tree";
import { type CSSProperties, type ReactNode, useMemo } from "react";
import { AppTile, Library, usePager } from "./app-tiles.tsx";
import type { DeskFace } from "./face.ts";
import { useCount, usePress, useTurns } from "./now-motion.ts";
import {
  type NowApproval,
  type NowBlock,
  type NowEvent,
  type NowNotice,
  type NowPicture,
  type NowSeats,
  nowOf,
  progressOf,
  type Relation,
  seatsOf,
} from "./now-rules.ts";
import type { DeskStoreProps } from "./store.ts";
import "./now.css";

export { feedNow } from "./now-feed.ts";

type NowProps = MainProps<DeskFace, "pol-shell"> & DeskStoreProps;
type T = NowProps["t"];

const DAY = 86_400_000;
const MY_PAGE = "/garden/edit";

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

function useShownApps({ useApps, useLooks, useCity }: Pick<NowProps, "useApps" | "useLooks" | "useCity">): readonly AppEntry[] {
  const apps = useApps((list) => list);
  const looks = useLooks((v) => v);
  const loaded = useCity((c) => c.loaded);
  const resident = useCity((c) => c.resident);
  const roles = useCity((c) => c.roles);
  return useMemo(() => {
    const here = loaded ? { resident, roles: new Set<string>(roles) } : undefined;
    const keep = (a: AppEntry): boolean => {
      const look = looks[a.id];
      return a.enabled && look !== undefined && hasTile(look) && tileFor(look, here);
    };
    const on = apps.filter(keep);
    return [...on.filter((a) => !forSome(looks[a.id] ?? { for: [] })), ...on.filter((a) => forSome(looks[a.id] ?? { for: [] }))];
  }, [apps, looks, loaded, resident, roles]);
}

export function NowPage(props: NowProps): ReactNode {
  const { renderFactorySlot, useMe, useAvatar, useFile, useCity, useNow, useCanLogin, useLooks, useStore, actions } = props;
  const { go, openApp, openMe, login, signup, words, t } = props;
  const me = useMe((v) => v.did);
  const avatar = useAvatar(me ?? "", (a) => a);
  const canLogin = useCanLogin((up) => up);
  const reviewer = useCity((c) => c.roles.includes("curator") || c.roles.includes("coordinator"));
  const feed = useNow((f) => f);
  const view = useMemo(() => nowOf(feed, me, reviewer), [feed, me, reviewer]);
  const shown = useShownApps(props);
  const { tiles, add } = props.useNavigation((links) => links);
  const named = (name: string): AppEntry | undefined => shown.find((a) => a.name === name);
  const bulletin = named("bulletin");
  const garden = named("garden");
  const archive = named("archive");
  const { page, hold, turned, turn } = usePager({ useStore, actions });
  const now = feed.at;
  const empty =
    view.happening === undefined && view.approvals.length === 0 && view.reviews === 0 && view.next.length === 0 && view.fresh.length === 0;
  const today = new Date(now);
  const tile = { now, go, t, useFile, useAvatar };
  let order = 0;
  const nextIn = (): number => order++;
  const pages = [t("Now"), t("Apps"), t("All Apps")];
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
      <div className="nw-pages" ref={hold} onScroll={turned}>
        <section className="nw-page nw-main" aria-label={pages[0]}>
          {!empty || feed.ready || bulletin || (garden && me !== undefined) ? (
            <div className="nw-feed">
              {view.happening ? <Live event={view.happening} i={nextIn()} {...tile} /> : null}
              {view.approvals.slice(0, 2).map((a) => (
                <Approval key={a.ref} approval={a} i={nextIn()} {...tile} />
              ))}
              {view.reviews > 0 ? <Reviews count={view.reviews} i={nextIn()} go={go} t={t} /> : null}
              {view.next.slice(0, 3).map((e) => (
                <Next key={e.ref} event={e} i={nextIn()} {...tile} />
              ))}
              {view.fresh.slice(0, 4).map((b) => (
                <Fresh key={b.id} block={b} archive={archive} useLooks={useLooks} i={nextIn()} {...tile} />
              ))}
              {feed.ready && empty ? <p className="nw-quiet">{t("Nothing coming up")}</p> : null}
              {bulletin ? (
                <Board app={bulletin} notices={feed.notices} useLooks={useLooks} openApp={openApp} i={nextIn()} now={now} t={t} />
              ) : null}
              {garden && me !== undefined ? <Mine app={garden} me={me} useLooks={useLooks} i={nextIn()} {...tile} /> : null}
            </div>
          ) : null}
          {me !== undefined ? <HomeWidgets hideEmpty useWidgets={props.useWidgets} report={props.report} after={props.after} /> : null}
        </section>
        <nav className="nw-page nw-icons" aria-label={pages[1]}>
          {tiles.map((entry) => (
            <PageTile key={entry.key} tile={entry} open={() => go(entry.path)} />
          ))}
          {shown.map((app) => (
            <AppTile
              key={app.id}
              app={app}
              useLooks={useLooks}
              useTile={props.useTile}
              openApp={openApp}
              warmApp={props.warmApp}
              activateApp={props.activateApp}
            />
          ))}
          {add ? <AddTile {...add} open={() => go(add.path)} /> : null}
        </nav>
        <Library apps={shown} useLooks={useLooks} useStore={useStore} actions={actions} openApp={openApp} t={t} />
      </div>
      <nav className="nw-dots" aria-label={t("Pages")}>
        {pages.map((label, at) => (
          <button
            key={label}
            className="nw-dot"
            type="button"
            aria-label={label}
            aria-current={page === at ? "page" : undefined}
            onClick={() => turn(at)}
          />
        ))}
      </nav>
    </div>
  );
}

interface TileProps {
  readonly i: number;
  readonly now: number;
  readonly go: NowProps["go"];
  readonly t: T;
  readonly useFile: NowProps["useFile"];
  readonly useAvatar: NowProps["useAvatar"];
}

function Picture({ picture, useFile }: { readonly picture: NowPicture; readonly useFile: NowProps["useFile"] }): ReactNode {
  const kept = "cid" in picture ? picture : undefined;
  const file = useFile(kept?.cid ?? "", kept?.type ?? "image/png");
  const src = kept ? file : "url" in picture ? picture.url : undefined;
  return src ? <img className="nw-bg" src={src} alt="" loading="lazy" decoding="async" /> : null;
}

function Face({
  did,
  size,
  useFile,
  useAvatar,
}: Pick<TileProps, "useFile" | "useAvatar"> & { readonly did: string; readonly size: number }): ReactNode {
  const avatar = useAvatar(did, (a) => a);
  return <PersonAvatar did={did} avatar={avatar} useFile={useFile} size={size} className="nw-face" />;
}

function Mark({ look, size }: { readonly look: Look | undefined; readonly size: number }): ReactNode {
  if (look === undefined) return null;
  return (
    <span className={`tile-mark nw-mark-s ${markClass(look)}`} style={{ ...groundOf(look), "--mark": `${size}px` } as CSSProperties}>
      <Icon name={markIcon(look)} />
    </span>
  );
}

const groundClass = (look: Look | undefined): string => {
  const named = look ? markClass(look) : "app";
  return named === "app" ? "" : named;
};

interface TileButtonProps {
  readonly i: number;
  readonly className: string;
  readonly kind?: "event" | "record" | "people" | "notice";
  readonly solid?: boolean;
  readonly picture?: boolean;
  readonly style?: CSSProperties | undefined;
  readonly onClick: () => void;
  readonly onHold?: (held: boolean) => void;
  readonly children: ReactNode;
}

function Tile({ i, className, kind, solid, picture, style, onClick, onHold, children }: TileButtonProps): ReactNode {
  const press = usePress();
  const held = onHold
    ? {
        onPointerEnter: () => onHold(true),
        onFocus: () => onHold(true),
        onBlur: () => onHold(false),
      }
    : {};
  return (
    <button
      type="button"
      className={`nw-t ${className}`}
      data-kind={kind}
      data-solid={solid ? "" : undefined}
      data-picture={picture ? "" : undefined}
      data-pressed={press.pressed ? "" : undefined}
      style={{ "--i": i, ...style, ...press.style } as CSSProperties}
      onClick={onClick}
      {...held}
      {...press.on}
      onPointerLeave={() => {
        press.on.onPointerLeave();
        onHold?.(false);
      }}
    >
      {children}
    </button>
  );
}

function Figure({ n }: { readonly n: number }): ReactNode {
  return <b>{useCount(n)}</b>;
}

function Stat({ n, label }: { readonly n: number; readonly label: string }): ReactNode {
  return (
    <span className="nw-stat">
      <Figure n={n} />
      <small>{label}</small>
    </span>
  );
}

function Live({ event, i, now, go, t, useFile }: TileProps & { readonly event: NowEvent }): ReactNode {
  const left = Math.max(0, Math.ceil((event.end - now) / 60_000));
  const done = progressOf(event, now);
  return (
    <Tile i={i} className="nw-live" kind="event" solid picture={event.cover !== undefined} onClick={() => go(`/events/${event.ref}`)}>
      {event.cover ? <Picture picture={event.cover} useFile={useFile} /> : null}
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
    </Tile>
  );
}

function Seats({ seats, cap, t }: { readonly seats: NowSeats | undefined; readonly cap: number | undefined; readonly t: T }): ReactNode {
  if (seats === undefined || cap === undefined) return <small>{t("Approved {a}", { a: seats?.going ?? 0 })}</small>;
  const open = seats.free - seats.waiting;
  return (
    <span className="nw-span">
      <span className="nw-seats" aria-hidden="true">
        <i style={{ flexGrow: seats.going } as CSSProperties} />
        {seats.waiting > 0 ? <i data-hot="" style={{ flexGrow: seats.waiting } as CSSProperties} /> : null}
        {open > 0 ? <i data-free="" style={{ flexGrow: open } as CSSProperties} /> : null}
      </span>
      <small>{t("Approved {a} · Open {b} · Total {c}", { a: seats.going, b: seats.free, c: cap })}</small>
    </span>
  );
}

function Approval({ approval, i, now, go, t, useFile, useAvatar }: TileProps & { readonly approval: NowApproval }): ReactNode {
  const { going, waiting, cap } = approval;
  const seats = cap === undefined ? { going, waiting, free: 0, over: 0 } : seatsOf(going, waiting, cap);
  return (
    <Tile i={i} className="nw-num nw-ask" kind="people" solid onClick={() => go(`/events/${approval.ref}/manage/guests/pending`)}>
      <span className="nw-sub">
        {approval.title} · {dayOf(approval.start, now, t)}
      </span>
      <span className="nw-figure">
        <Figure n={approval.waiting} />
        <strong>{t("to approve")}</strong>
      </span>
      <span className="nw-faces">
        {approval.people.map((did) => (
          <Face key={did} did={did} size={28} useFile={useFile} useAvatar={useAvatar} />
        ))}
        {seats.over > 0 ? <b className="nw-over">{t("{n} more than seats", { n: seats.over })}</b> : null}
      </span>
      <Seats seats={seats} cap={cap} t={t} />
    </Tile>
  );
}

function Reviews({ count, i, go, t }: Pick<TileProps, "i" | "go" | "t"> & { readonly count: number }): ReactNode {
  return (
    <Tile i={i} className="nw-num" kind="people" solid onClick={() => go("/events")}>
      <span className="nw-sub">{t("Event review")}</span>
      <span className="nw-figure">
        <Figure n={count} />
        <strong>{t("to review")}</strong>
      </span>
      <small>{t("events wait for your review")}</small>
    </Tile>
  );
}

function Next({ event, i, now, go, t }: TileProps & { readonly event: NowEvent }): ReactNode {
  const count = event.cap === undefined ? t("{n} going", { n: event.going }) : t("{a} / {b} people", { a: event.going, b: event.cap });
  return (
    <Tile i={i} className="nw-next" kind="event" onClick={() => go(`/events/${event.ref}`)}>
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
    </Tile>
  );
}

function Fresh({
  block,
  archive,
  useLooks,
  i,
  now,
  go,
  t,
  useFile,
  useAvatar,
}: TileProps & { readonly block: NowBlock; readonly archive: AppEntry | undefined; readonly useLooks: NowProps["useLooks"] }): ReactNode {
  const look = useLooks((looks): Look | undefined => (archive ? looks[archive.id] : undefined));
  const caption = `${archive?.title ?? t("Archive")} · ${agoOf(block.at, now, t)}`;
  if (block.picture) {
    return (
      <Tile i={i} className="nw-shot" kind="record" picture onClick={() => go("/archive")}>
        <Picture picture={block.picture} useFile={useFile} />
        <span className="nw-caption">
          <strong>{block.title}</strong>
          <span className="nw-by">
            <Mark look={look} size={20} />
            <small>{caption}</small>
          </span>
        </span>
      </Tile>
    );
  }
  return (
    <Tile i={i} className="nw-fresh" kind="record" onClick={() => go("/archive")}>
      <strong>{block.title}</strong>
      <span className="nw-by">
        {block.by !== "" ? <Face did={block.by} size={20} useFile={useFile} useAvatar={useAvatar} /> : <Mark look={look} size={20} />}
        <small>{caption}</small>
      </span>
    </Tile>
  );
}

function Board({
  app,
  notices,
  useLooks,
  openApp,
  i,
  now,
  t,
}: Pick<TileProps, "i" | "now" | "t"> & {
  readonly app: AppEntry;
  readonly notices: readonly NowNotice[];
  readonly useLooks: NowProps["useLooks"];
  readonly openApp: NowProps["openApp"];
}): ReactNode {
  const look = useLooks((looks): Look | undefined => looks[app.id]);
  const turns = useTurns(notices.length);
  const notice = notices[turns.at];
  return (
    <Tile i={i} className="nw-pin nw-board" kind="notice" onClick={() => openApp(app.id)} onHold={turns.hold}>
      <Mark look={look} size={40} />
      <span className="nw-turn" key={notice?.id ?? ""}>
        <strong className="nw-said">{notice ? notice.text : t("No notices yet")}</strong>
        <small>{notice ? `${app.title} · ${agoOf(notice.at, now, t)}` : app.title}</small>
      </span>
    </Tile>
  );
}

function Mine({
  app,
  me,
  useLooks,
  i,
  go,
  t,
  useFile,
  useAvatar,
}: TileProps & { readonly app: AppEntry; readonly me: string; readonly useLooks: NowProps["useLooks"] }): ReactNode {
  const look = useLooks((looks): Look | undefined => looks[app.id]);
  return (
    <Tile i={i} className={`nw-pin nw-mine ${groundClass(look)}`} style={look ? groundOf(look) : undefined} onClick={() => go(MY_PAGE)}>
      <Face did={me} size={64} useFile={useFile} useAvatar={useAvatar} />
      <span className="nw-span">
        <strong>{t("Your page")}</strong>
        <span className="nw-by">
          <Mark look={look} size={20} />
          <small>{app.title}</small>
        </span>
      </span>
    </Tile>
  );
}
