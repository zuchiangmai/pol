import { hostsEvent } from "@pol/app-kit";
import { fmt } from "@pol/ui/helpers";
import { ChevronDown, ChevronUp, ExternalLink, Link2, X } from "lucide-react";
import { type MouseEvent, type ReactNode, useEffect, useMemo, useRef } from "react";
import type { Ev } from "../model.ts";
import { eventPhase, eventRole, publicEventOf, publicEvOf, slotOwnerOf } from "../select.ts";
import type { PageProps } from "./event.tsx";
import { coverOf, evSlug, type Kit } from "./kit.ts";
import { moment, partOf, phase, unheld } from "./lib/ev.ts";
import {
  Box,
  FaceIcon,
  faceKey,
  faceName,
  facesOf,
  kickerOf,
  Mark,
  Missing,
  Poster,
  type Run,
  rejected,
  SpeakerLine,
  speakersOf,
  Unheld,
  WhenWhere,
} from "./parts.tsx";
import { Join, Steward } from "./public.tsx";

export const PEEK = "peek";

const QUIET = "a, button, input, select, textarea, label, summary, [role], [contenteditable], .ev-drawer";

function shutPeek(k: Kit): void {
  if (!k.a.leavePeek()) k.go("/events");
}

export function besidePeek(k: Kit, x: MouseEvent<HTMLElement>): void {
  const el = x.target;
  if (x.button !== 0 || !(el instanceof Element) || !x.currentTarget.contains(el) || el.closest(QUIET)) return;
  shutPeek(k);
}

interface DrawerProps {
  readonly k: Kit;
  readonly e: Ev | undefined;
  readonly id: string;
  readonly ids: readonly string[];
  readonly run: Run;
}

export function Drawer({ k, e, id, ids, run }: DrawerProps): ReactNode {
  const { t } = k;
  const i = ids.indexOf(id);
  const prev = i > 0 ? (ids[i - 1] ?? "") : "";
  const next = i >= 0 && i < ids.length - 1 ? (ids[i + 1] ?? "") : "";
  const slug = e ? evSlug(k, e) : id;
  const close = (): void => shutPeek(k);
  const closeRef = useRef(close);
  closeRef.current = close;
  const to = (x: string) => () => {
    const target = k.world.get(x);
    k.go(`/events/${PEEK}/${target ? evSlug(k, target) : x}`);
  };
  useEffect(() => k.a.onEscape(() => closeRef.current()), [k.a]);
  const copy = async (): Promise<void> => {
    if (await k.a.copyText(k.a.publicUrl(`/events/${slug}`))) k.toast(t("Copied"));
    else k.toast(t("Couldn’t copy."), true);
  };
  const head = t("Event Details", { $ctx: "Accessible name of the right-hand drawer on the home page: an opened event" });
  return (
    <aside className="ev-drawer" aria-label={head}>
      <div className="ev-drawer-bar">
        <button type="button" className="ev-dbtn" onClick={copy}>
          <Link2 aria-hidden />
          {t("Copy Link")}
        </button>
        <a className="ev-dbtn" href={`/events/${slug}`}>
          {t("Event Page", { $ctx: "Button: from the home drawer, go to this event's full page" })}
          <ExternalLink aria-hidden />
        </a>
        <span className="grow" />
        <button
          type="button"
          className="ev-dbtn ico"
          aria-label={t("Previous Event", { $ctx: "Button: in the drawer, switch to the previous event in the list" })}
          disabled={!prev}
          onClick={to(prev)}
        >
          <ChevronUp aria-hidden />
        </button>
        <button
          type="button"
          className="ev-dbtn ico"
          aria-label={t("Next Event", { $ctx: "Button: in the drawer, switch to the next event in the list" })}
          disabled={!next}
          onClick={to(next)}
        >
          <ChevronDown aria-hidden />
        </button>
        <button type="button" className="ev-dbtn ico" aria-label={t("Close")} onClick={close}>
          <X aria-hidden />
        </button>
      </div>
      {e ? (
        <Body k={k} e={e} run={run} />
      ) : (
        <div className="ev-drawer-b">
          <Missing k={k} id={id} />
        </div>
      )}
    </aside>
  );
}

function Body({ k, e, run }: { readonly k: Kit; readonly e: Ev; readonly run: Run }): ReactNode {
  const { t } = k;
  const now = k.now;
  const m = moment(e, now);
  const role = partOf(e, k.me, k.city);
  const host = hostsEvent(role);
  const owner = useMemo(() => ({ sub: e.id }), [e.id]);
  const own = useMemo(() => (host ? undefined : publicEvOf(e, k.me)), [e, host, k.me]);
  const ownWorld = useMemo(() => (own ? new Map([[own.id, own]]) : undefined), [own]);
  const access = eventRole(e, k.me, k.city);
  const when = eventPhase(e, now);
  const slotOwner = useMemo(() => slotOwnerOf(e, "drawer", access, when, `/events/${PEEK}/${e.id}`), [e, access, when]);
  const view = publicEventOf({ world: k.world, me: k.me, city: k.city }, { city: e.polis, event: e.id }, now);
  const props: PageProps = { k, e, m, now, role, run, owner, view };
  const seen: PageProps = own && ownWorld ? { ...props, k: { ...k, world: ownWorld }, e: own } : props;
  const p = phase(e, now);
  const nh = unheld(e, k.closed);
  const kicker = nh ? "" : kickerOf(t, p, m, e);
  const speakers = speakersOf(e);
  const hosts = e.hosts.length ? e.hosts : [e.host];
  const go = `/events/${evSlug(k, e)}`;
  const faces = e.src ? facesOf(e) : [];
  const only = faces.length === 1 ? faces[0] : undefined;
  const byline = t("Hosted by {name}", { name: fmt.list(faces.map((f) => faceName(k, f))) });
  const theirs = only && !("who" in only) ? only.url : "";
  return (
    <div className="ev-drawer-b">
      {k.renderSlot("events.banner", slotOwner)}
      <Poster k={k} e={e} kind="big" cover={coverOf(e)} />
      {kicker ? <p className={`ev-kicker ${p}`}>{kicker}</p> : null}
      <h2 className="ev-drawer-t">{e.title || t("No name")}</h2>
      {speakers.length ? (
        <p className="ev-card-m ev-drawer-hosts">
          <SpeakerLine k={k} people={speakers} />
        </p>
      ) : e.src ? (
        <p className="ev-card-m ev-drawer-hosts">
          {faces.map((f) => (
            <FaceIcon key={faceKey(f)} f={f} size={18} />
          ))}
          {theirs ? (
            <a className="link" href={theirs} target="_blank" rel="noopener">
              {byline}
            </a>
          ) : (
            byline
          )}
        </p>
      ) : (
        <p className="ev-card-m ev-drawer-hosts">
          {hosts.map((h) => (
            <Mark key={h} who={h} size={18} />
          ))}
          {t("Hosted by {name}", { name: fmt.list(hosts.map((h) => k.nameOf(h))) })}
        </p>
      )}
      <WhenWhere k={k} e={e} />
      {k.closed === undefined ? <div className="ev-strip">{k.renderSlot("events.strip", slotOwner)}</div> : null}
      {nh ? <Unheld t={t} /> : null}
      {role === "host" && k.closed !== undefined ? (
        <Join {...props} />
      ) : role === "host" ? (
        <Box head={t("You’re hosting")}>
          <div className="ev-drawer-acts">
            <a className="btn primary" href={`${go}/manage`}>
              {t("Manage", { $ctx: "Link: go to this event's management page" })}
            </a>
            {m === "cancelled" || rejected(e) ? null : e.checkin === "host" ? (
              <a className="btn" href={`${go}/checkin`}>
                {t("Check-In", { $ctx: "Link: go to this event's check-in page (host scans tickets)" })}
              </a>
            ) : e.checkin === "self" ? (
              <button type="button" className="btn" onClick={() => k.open({ kind: "checkin-qr", e })}>
                {t("Venue Check-in QR")}
              </button>
            ) : null}
          </div>
        </Box>
      ) : (
        <>
          <Join {...seen} />
          {role === "steward" ? <Steward k={k} e={e} m={m} /> : null}
        </>
      )}
      {e.about ? (
        <>
          <h4 className="ev-sec">
            {t("About the event", { $ctx: "Heading: event description section, used in the drawer and on the public page" })}
          </h4>
          <div className="ev-about" dir="auto">
            {e.about}
          </div>
        </>
      ) : null}
    </div>
  );
}
