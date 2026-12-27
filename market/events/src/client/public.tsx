import { hostsEvent, isStandIn } from "@pol/app-kit";
import { type InternalRoute, withFrom } from "@pol/contract/routes";
import { shortName } from "@pol/ui";
import { ButtonLink } from "@pol/ui-kit/button";
import { Unsent } from "@pol/ui-kit/unsent";
import { Link2 } from "lucide-react";
import { Fragment, type ReactNode, useMemo, useState } from "react";
import type { Ev, PublicEventView } from "../model.ts";
import { eventPhase, slotOwnerOf } from "../select.ts";
import type { PageProps } from "./event.tsx";
import { CAL, Raw } from "./icons.tsx";
import { coverOf, evSlug, handleOf, isAccountHost, type Kit, type T } from "./kit.ts";
import { ics, phase, unheld } from "./lib/ev.ts";
import { StatusBadge } from "./manage/ui.tsx";
import {
  Agenda,
  Box,
  FaceIcon,
  faceKey,
  faceName,
  facesOf,
  kickerOf,
  Mark,
  MeetingLink,
  Poster,
  personHref,
  reviewOf,
  SpeakerLine,
  speakersOf,
  Unheld,
  WhenWhere,
} from "./parts.tsx";
import { SeasonLink } from "./season.tsx";

type Detail = Pick<Ev, "id" | "polis" | "title" | "start" | "end" | "tz" | "state" | "stateAt" | "place" | "allDay"> &
  Partial<Pick<Ev, "cover" | "coverType" | "image" | "tint" | "motif" | "src">>;

function EventHeading({
  k,
  e,
  at,
  phaseName,
  kicker,
}: {
  k: Kit;
  e: Detail;
  at: PublicEventView["phase"];
  phaseName: string;
  kicker: string;
}) {
  const [expanded, setExpanded] = useState(false);
  const cover = coverOf(e);
  const poster = <Poster k={k} e={e} kind="big" cover={cover} />;
  const heading = (
    <>
      {kicker ? <p className={`ev-kicker ${phaseName}`}>{kicker}</p> : null}
      <h2 className="ev-title" data-len={[...e.title].length > 16 ? "long" : undefined}>
        {e.title || k.t("No name")}
      </h2>
    </>
  );
  return at === "after" ? (
    <div className="ev-past-heading">
      <div>{heading}</div>
      {cover && (
        <button
          type="button"
          className="ev-past-poster"
          aria-label={k.t("Poster")}
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {poster}
        </button>
      )}
    </div>
  ) : (
    <>
      <div className="ev-cover">{poster}</div>
      {heading}
    </>
  );
}

function About({ t, about }: { t: T; about: string }) {
  if (!about.trim()) return null;
  return (
    <>
      <h4 className="ev-sec">
        {t("About the event", { $ctx: "Heading: event description section, used in the drawer and on the public page" })}
      </h4>
      <div className="ev-about">{about}</div>
    </>
  );
}

type PreviewProps = { k: Kit; preview: Detail; from: InternalRoute; upload: boolean };

export function PublicPage(props: PageProps | PreviewProps): ReactNode {
  const [uploadRequest, requestUpload] = useState(0);
  const { k } = props;
  const full = "preview" in props ? undefined : props;
  const e = "preview" in props ? props.preview : props.e;
  if (full && !full.view) return null;
  const from: InternalRoute = "preview" in props ? props.from : `/events/${evSlug(k, props.e)}`;
  const materials = !full || !!full.materials;
  const upload = "preview" in props ? props.upload : props.materials === "upload";
  const at = full?.view?.phase ?? eventPhase(e, k.now);
  const status = full ? phase(full.e, k.now) : e.state || (at === "after" ? "past" : k.now >= e.start ? "due" : "upcoming");
  const kicker = full && unheld(full.e, k.closed) ? "" : kickerOf(k.t, status, at, e);
  const owner = slotOwnerOf(e, "public", full?.view?.role ?? "visitor", at, from);
  return (
    <div className="ev-pub">
      <EventHeading k={k} e={e} at={at} phaseName={status} kicker={kicker} />
      <WhenWhere k={k} e={e} hideLink />
      {materials && (
        <div className="ev-strip ev-materials">
          <ButtonLink
            href={`${from}/upload`}
            target="_blank"
            rel="noopener"
            aria-haspopup="dialog"
            onClick={(event) => {
              if (event.button !== 0 || event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
              event.preventDefault();
              requestUpload((n) => n + 1);
            }}
          >
            {k.t("Upload Materials")}
          </ButtonLink>
          {k.renderSlot("events.strip", {
            ...owner,
            guestUpload: true,
            uploadTitle: e.title,
            ...(uploadRequest ? { uploadRequest } : {}),
            ...(upload ? { upload: true } : {}),
          })}
        </div>
      )}
      {full && <PublicBody {...full} />}
    </div>
  );
}

function PublicBody(props: PageProps): ReactNode {
  const { k, e, m, run, owner, view } = props;
  const { t } = k;
  const role = view?.role ?? "visitor";
  const at = view?.phase ?? "before";
  const slotOwner = useMemo(() => slotOwnerOf(e, "public", role, at, `/events/${evSlug(k, e)}`), [k, e, role, at]);
  if (!view) return null;
  const nh = unheld(e, k.closed);
  const speakers = speakersOf(e);
  const speaking = new Set(speakers.flatMap((p) => p.did ?? []));
  const hosts = facesOf(e, k.city).filter((face) => !("who" in face && speaking.has(face.who)));
  const strip = () => k.renderSlot("events.strip", slotOwner);
  const hosting = hostsEvent(view.role);
  const showPastFeedbackBar = props.role === "host" && m === "after" && !e.archived && k.closed === undefined;
  const copyFeedbackLink = run(async () => {
    const url = k.a.publicUrl(`/events/${evSlug(k, e)}/feedback`);
    if (await k.a.copyText(url)) k.toast(t("Copied"));
    else k.toast(t("Couldn’t copy."), true);
  });
  return (
    <>
      {showPastFeedbackBar ? (
        <div className="ev-past-feedback-bar">
          <span className="ev-past-feedback-txt">{t("Event ended")}</span>
          <button type="button" className="ev-past-feedback-btn" onClick={copyFeedbackLink}>
            <Link2 aria-hidden />
            <span>{t("Copy Feedback Link")}</span>
          </button>
        </div>
      ) : null}
      <RoleBanner
        view={view}
        own={
          hostsEvent(view.role) || view.role === "crew" ? (
            <BannerMe k={k} e={e} m={m} view={view} />
          ) : view.access.canEdit ? (
            <Steward k={k} e={e} m={m} />
          ) : undefined
        }
        slot={() => k.renderSlot("events.banner", slotOwner)}
      />
      {e.link && <MeetingLink t={t} link={e.link} />}
      {speakers.length > 0 && <SpeakerLine k={k} people={speakers} />}
      <SeasonLink k={k} e={e} />
      {nh ? <Unheld t={t} /> : null}
      {at === "after" && (
        <div className="ev-after">
          <div className="ev-recap">{k.renderSlot("events.recap", slotOwner)}</div>
        </div>
      )}
      <ActionCard
        t={t}
        view={view}
        signedIn={k.me !== ""}
        here={`/events/${evSlug(k, e)}`}
        closed={k.closed !== undefined}
        acts={{
          join: run(() => k.a.join(e.id)),
          leave: run(() => k.a.leave(e.id)),
          calendar: () => saveIcs(k, e),
          scan: () => k.open({ kind: "scan" }),
        }}
        strip={props.materials ? undefined : strip}
      />
      {!props.materials && hosting && (at === "day" || at === "after") && k.closed === undefined ? <Strip slot={strip} /> : null}
      <About t={t} about={e.about} />
      {e.agenda.length ? <Agenda k={k} e={e} host={false} run={run} /> : null}
      {hosts.length > 0 && (
        <>
          <h4 className="ev-sec">{t("Hosts")}</h4>
          <div className="ev-people">
            {hosts.map((f) => {
              if ("who" in f && isAccountHost(f.who) && !isStandIn(f.who)) {
                const handle = handleOf(k, f.who);
                const fallback = (
                  <a className="ev-who ev-who-link" href={personHref(k, f.who)}>
                    <Mark who={f.who} size={28} />
                    <span>{k.nameOf(f.who)}</span>
                    <span className="ev-handle">@{handle ?? shortName(f.who)}</span>
                  </a>
                );
                return (
                  <Fragment key={f.who}>
                    {k.renderSlot("events.person", { did: f.who, variant: "host" }, { fallback }) ?? fallback}
                  </Fragment>
                );
              }
              return (
                <div key={faceKey(f)} className="ev-who">
                  <FaceIcon f={f} size={28} ph />
                  {"who" in f || !f.url ? (
                    <span>{faceName(k, f)}</span>
                  ) : (
                    <a className="link" href={f.url} target="_blank" rel="noopener">
                      {f.name}
                    </a>
                  )}
                </div>
              );
            })}
          </div>
        </>
      )}
      {!e.src ? k.renderSlot("events.out", owner) : null}
    </>
  );
}

interface CardActs {
  readonly join: () => void;
  readonly leave: () => void;
  readonly calendar?: () => void;
  readonly scan?: () => void;
}

interface ActionCardProps {
  readonly t: T;
  readonly view: PublicEventView;
  readonly signedIn: boolean;
  readonly closed: boolean;
  readonly acts: CardActs;
  readonly strip: (() => ReactNode) | undefined;
  readonly here: InternalRoute;
}

function countOf(t: T, view: PublicEventView): string {
  const n = view.event.going;
  return view.event.plan != null
    ? t("{n} signed up · {m} planned", { n, m: view.event.plan })
    : n
      ? t("{n} signed up", { $ctx: "public sign-up count", n })
      : t("Sign-Up", { $ctx: "Heading: sign-up section, shown while nobody has signed up" });
}

function Card({ at, head, children }: { readonly at: string; readonly head: ReactNode; readonly children: ReactNode }): ReactNode {
  return (
    <section className="ev-box ev-act" data-phase={at}>
      <h4>
        <span>{head}</span>
      </h4>
      {children === null || children === undefined || children === false ? null : <div className="in">{children}</div>}
    </section>
  );
}

function Strip({ slot }: { readonly slot: () => ReactNode }): ReactNode {
  return <div className="ev-strip">{slot()}</div>;
}

export function ActionCard({ t, view, signedIn, closed, acts, strip, here: from }: ActionCardProps): ReactNode {
  const { role, phase: at, event } = view;
  if (hostsEvent(role)) return null;
  const checked = view.myCheckedIn === true;
  const going = checked || view.mySignup === "going";
  const signed = going || view.mySignup === "pending";
  const sync = <Unsent pending={view.mySync === "pending"} />;
  const here = <span className="ev-tag ok">{t("Checked in", { $ctx: "Small badge: the host checked me in" })}</span>;
  if (at === "cancelled")
    return (
      <Card at={at} head={t("This event was canceled.")}>
        {signed ? (
          <p className="ev-shut">
            <b>{t("You signed up for this event.")}</b>
          </p>
        ) : null}
      </Card>
    );
  if (at === "after") {
    if (!checked) return strip ? <Strip slot={strip} /> : null;
    return (
      <Card at={at} head={t("Attendance")}>
        <div className="ev-line">
          {here}
          {sync}
        </div>
        {strip && <Strip slot={strip} />}
      </Card>
    );
  }
  if (closed)
    return (
      <Card at={at} head={countOf(t, view)}>
        <p className="ev-shut">
          {signed ? <b>{t("You signed up for this event.")}</b> : null}
          <span>{t("This city has closed. You can no longer sign up or cancel.")}</span>
        </p>
      </Card>
    );
  const leave = (
    <button type="button" className="link" onClick={acts.leave}>
      {t("Cancel Sign-Up")}
    </button>
  );
  const join = (name: string): ReactNode => (
    <button type="button" className="btn primary wide" onClick={acts.join}>
      {name}
    </button>
  );
  let body: ReactNode;
  if (going)
    body = (
      <>
        <div className="ev-line">
          {checked ? here : <span className="ev-tag ok">{t("Signed up")}</span>}
          {sync}
          <span className="grow" />
          {checked ? null : leave}
        </div>
        {at === "day" && !checked && acts.scan ? (
          event.checkin === "host" ? (
            <a className="btn primary wide" href={`${from}/ticket`}>
              {t("Ticket", { $ctx: "Link: view your own ticket (QR code) for this event" })}
            </a>
          ) : event.checkin === "self" ? (
            <button type="button" className="btn primary wide" onClick={acts.scan}>
              {t("Scan to Check In", { $ctx: "Button: guests scan the on-site QR code to check themselves in" })}
            </button>
          ) : null
        ) : null}
        {at === "before" && acts.calendar ? (
          <button type="button" className="btn wide ev-ic" onClick={acts.calendar}>
            <Raw>{CAL}</Raw>
            {t("Add to Calendar")}
          </button>
        ) : null}
      </>
    );
  else if (view.mySignup === "pending")
    body = (
      <div className="ev-line">
        <span className="ev-tag wait">
          {t("Awaiting approval", { $ctx: "Tag: I applied to sign up and the host hasn't approved yet" })}
        </span>
        {sync}
        <span className="grow" />
        {leave}
      </div>
    );
  else if (view.mySignup === "rejected")
    body = (
      <>
        <div className="ev-line">
          <span className="ev-tag bad">{t("Not approved", { $ctx: "Tag: the host didn't approve my sign-up" })}</span>
          {sync}
        </div>
        {view.myDecline ? (
          <p className="ev-no-said">
            <span className="m">{t("Note from the host")}</span>
            <span dir="auto">{view.myDecline}</span>
          </p>
        ) : null}
        {join(t("Sign Up Again", { $ctx: "Button: sign-up wasn't approved; sign up again (goes back to pending approval)" }))}
      </>
    );
  else if (signedIn && event.scope === "polis" && role === "visitor")
    body = (
      <p className="ev-handoff">
        <span className="m">{t("Only residents of this city can register.")}</span>
        <a className="link" href={withFrom("/passport", from)}>
          {t("Apply to join this city")}
        </a>
      </p>
    );
  else if (!signedIn)
    body = (
      <a className="btn primary wide" href={withFrom("/receive", from)}>
        {t("Sign in to register")}
      </a>
    );
  else
    body = join(
      event.approve
        ? t("Apply to Attend", { $ctx: "Button: sign up for an event that needs host approval" })
        : t("Sign Up", { $ctx: "Button: sign up for this event" }),
    );
  return (
    <Card at={at} head={countOf(t, view)}>
      {body}
      {at === "day" && strip ? <Strip slot={strip} /> : null}
    </Card>
  );
}

interface RoleBannerProps {
  readonly view: PublicEventView;
  readonly own?: ReactNode;
  readonly slot: () => ReactNode;
}

export function RoleBanner({ view, own, slot }: RoleBannerProps): ReactNode {
  if (view.role === "attendee" || view.role === "visitor") return null;
  return (
    <div className="ev-banner" data-role={view.role}>
      {own ? <div className="ev-banner-me">{own}</div> : null}
      {slot()}
    </div>
  );
}

function BannerMe({ k, e, m, view }: { readonly k: Kit; readonly e: Ev; readonly m: string; readonly view: PublicEventView }): ReactNode {
  const { t } = k;
  const shut = k.closed !== undefined;
  if (view.role === "crew")
    return (
      <>
        <span className="ev-banner-who">{t("You’re keeping the record for this event")}</span>
        <span className="grow" />
      </>
    );
  return (
    <>
      <span className="ev-banner-who">{view.role === "host" ? t("You’re hosting") : t("You’re a co-host")}</span>
      {view.phase === "after" ? null : <StatusBadge t={t} e={e} m={m} />}
      <span className="grow" />
      {shut ? (
        <span className="m">{t("This city has closed. You can no longer manage this event.")}</span>
      ) : (
        <>
          {view.phase !== "day" ? null : e.checkin === "host" ? (
            <a className="btn sm" href={`/events/${evSlug(k, e)}/checkin`}>
              {t("Check-In", { $ctx: "Link: go to this event's check-in page (host scans tickets)" })}
            </a>
          ) : e.checkin === "self" ? (
            <button type="button" className="btn sm" onClick={() => k.open({ kind: "checkin-qr", e })}>
              {t("Venue Check-in QR")}
            </button>
          ) : null}
          <a className="btn sm primary" href={`/events/${evSlug(k, e)}/manage`}>
            {t("Manage", { $ctx: "Link: go to this event's management page" })}
          </a>
        </>
      )}
      <Why t={t} e={e} />
    </>
  );
}

function Why({ t, e }: { readonly t: T; readonly e: Ev }): ReactNode {
  const r = reviewOf(e);
  return e.why && (r === "no" || r === "off") ? (
    <p className="ev-no-said">
      <span className="m">{r === "off" ? t("Reason Closed") : t("Reason for declining")}</span>
      <span dir="auto">{e.why}</span>
    </p>
  ) : null;
}

function headOf(t: T, e: Ev): string {
  const n = e.going.size;
  return e.plan != null
    ? t("{n} signed up · {m} planned", { n, m: e.plan })
    : n
      ? t("{n} signed up", { $ctx: "public sign-up count", n })
      : t("Sign-Up", { $ctx: "Heading: sign-up section, shown while nobody has signed up" });
}

export function Join({ k, e, m, run, role }: PageProps): ReactNode {
  const { t } = k;
  if (m === "cancelled") return null;
  if (k.closed !== undefined && (role === "host" || m !== "after" || unheld(e, k.closed))) return <Closed k={k} e={e} m={m} role={role} />;
  const slug = evSlug(k, e);
  if (role === "host") {
    return (
      <Box head={t("You’re hosting")} right={m === "after" ? null : <StatusBadge t={t} e={e} m={m} />}>
        <Why t={t} e={e} />
        <a className="btn primary wide" href={`/events/${slug}/manage`}>
          {t("Manage", { $ctx: "Link: go to this event's management page" })}
        </a>
      </Box>
    );
  }
  if (m === "after")
    return e.here.has(k.me) ? (
      <Box head={t("Attendance")}>
        <div className="ev-line">
          <span className="ev-tag ok">{t("Checked in", { $ctx: "Small badge: the host checked me in" })}</span>
        </div>
      </Box>
    ) : null;
  const mine = e.people.get(k.me);
  const status = mine?.status || "";
  const head = headOf(t, e);
  const leave = (
    <button type="button" className="link" onClick={run(() => k.a.leave(e.id))}>
      {t("Cancel Sign-Up")}
    </button>
  );
  const join = (name: string): ReactNode => (
    <button type="button" className="btn primary wide" onClick={run(() => k.a.join(e.id))}>
      {name}
    </button>
  );
  let body: ReactNode;
  if (status === "going" || status === "checked")
    body = (
      <>
        <div className="ev-line">
          <span className="ev-tag ok">
            {status === "checked" ? t("Checked in", { $ctx: "Small badge: the host checked me in" }) : t("Signed up")}
          </span>
          <span className="grow" />
          {e.going.has(k.me) ? leave : null}
        </div>
        {e.checkin === "host" ? (
          <a className="btn primary wide" href={`/events/${slug}/ticket`}>
            {t("Ticket", { $ctx: "Link: view your own ticket (QR code) for this event" })}
          </a>
        ) : e.checkin === "self" && status !== "checked" ? (
          <button type="button" className="btn primary wide" onClick={() => k.open({ kind: "scan" })}>
            {t("Scan to Check In", { $ctx: "Button: guests scan the on-site QR code to check themselves in" })}
          </button>
        ) : null}
        <button type="button" className="btn wide ev-ic" onClick={() => saveIcs(k, e)}>
          <Raw>{CAL}</Raw>
          {t("Add to Calendar")}
        </button>
      </>
    );
  else if (status === "pending")
    body = (
      <div className="ev-line">
        <span className="ev-tag wait">
          {t("Awaiting approval", { $ctx: "Tag: I applied to sign up and the host hasn't approved yet" })}
        </span>
        <span className="grow" />
        {leave}
      </div>
    );
  else if (status === "rejected")
    body = (
      <>
        <div className="ev-line">
          <span className="ev-tag bad">{t("Not approved", { $ctx: "Tag: the host didn't approve my sign-up" })}</span>
        </div>
        {mine?.why ? (
          <p className="ev-no-said">
            <span className="m">{t("Note from the host")}</span>
            <span dir="auto">{mine.why}</span>
          </p>
        ) : null}
        {join(t("Sign Up Again", { $ctx: "Button: sign-up wasn't approved; sign up again (goes back to pending approval)" }))}
      </>
    );
  else if (k.me === "")
    body = (
      <a className="btn primary wide" href={withFrom("/receive", `/events/${evSlug(k, e)}`)}>
        {t("Sign in to register")}
      </a>
    );
  else
    body = join(
      e.approve
        ? t("Apply to Attend", { $ctx: "Button: sign up for an event that needs host approval" })
        : t("Sign Up", { $ctx: "Button: sign up for this event" }),
    );
  return <Box head={head}>{body}</Box>;
}

function Closed({ k, e, m, role }: Pick<PageProps, "k" | "e" | "m" | "role">): ReactNode {
  const { t } = k;
  if (role === "host")
    return (
      <Box head={t("You’re hosting")} right={m === "after" ? null : <StatusBadge t={t} e={e} m={m} />}>
        <Why t={t} e={e} />
        <p className="ev-shut">
          <span>{t("This city has closed. You can no longer manage this event.")}</span>
        </p>
      </Box>
    );
  const status = e.people.get(k.me)?.status || "";
  return (
    <Box head={headOf(t, e)}>
      <p className="ev-shut">
        {status && status !== "rejected" ? <b>{t("You signed up for this event.")}</b> : null}
        <span>{t("This city has closed. You can no longer sign up or cancel.")}</span>
      </p>
    </Box>
  );
}

function saveIcs(k: PageProps["k"], e: Ev): void {
  const name = `${(e.title || k.t("This event"))
    .replace(/[\\/:*?"<>|]+/g, " ")
    .trim()
    .slice(0, 60)}.ics`;
  const dump = k.a.save(name, ics(e, k.a.publicUrl(`/events/${evSlug(k, e)}`), k.now), "text/calendar");
  if (dump) k.open({ kind: "dump", dump });
}

export function Steward({ k, e, m }: Pick<PageProps, "k" | "e" | "m">): ReactNode {
  const { t } = k;
  const slug = evSlug(k, e);
  return (
    <p className="ev-steward">
      <span className="m">{t("Managed by this city")}</span>
      {k.closed !== undefined ? null : (
        <a className="link" href={`/events/${slug}/manage`}>
          {t("Manage", { $ctx: "Link: go to this event's management page" })}
        </a>
      )}
      {m === "cancelled" || k.closed !== undefined ? null : e.checkin === "host" ? (
        <a className="link" href={`/events/${slug}/checkin`}>
          {t("Check-In", { $ctx: "Link: go to this event's check-in page (host scans tickets)" })}
        </a>
      ) : e.checkin === "self" ? (
        <button type="button" className="link" onClick={() => k.open({ kind: "checkin-qr", e })}>
          {t("Venue Check-in QR")}
        </button>
      ) : null}
    </p>
  );
}
