import { hostsEvent } from "@pol/app-kit";
import { toneClass } from "@pol/ui-kit/tone";
import { type ReactNode, useMemo } from "react";
import type { Ev, PublicEventView } from "../model.ts";
import { publicEventOf, publicEvOf } from "../select.ts";
import { CheckinPage, SelfCheckinPage } from "./checkin.tsx";
import { EditPage } from "./edit.tsx";
import { FeedbackPage, HostApplyPage } from "./forms.tsx";
import { type Kit, resolveEv } from "./kit.ts";
import { moment, partOf } from "./lib/ev.ts";
import { Manage } from "./manage/index.tsx";
import { NewPage } from "./new.tsx";
import { Missing, type Run } from "./parts.tsx";
import { PublicPage } from "./public.tsx";
import { SeasonPage } from "./season.tsx";
import { TicketSheet } from "./ticket.tsx";

export interface PageProps {
  readonly k: Kit;
  readonly e: Ev;
  readonly m: string;
  readonly now: number;
  readonly role: string;
  readonly run: Run;
  readonly owner: { readonly sub: string };
  /** The event's public page for the person on this device, read from everything this device holds. */
  readonly view: PublicEventView | undefined;
}

export function EventPage({ k, sub, run }: { readonly k: Kit; readonly sub: string; readonly run: Run }): ReactNode {
  const [id = "", page = "", tab = "", part = ""] = sub.split("/");
  const e = id !== "new" && id !== "host-apply" ? resolveEv(k, id) : undefined;
  const canonicalId = e?.id ?? id;
  const owner = useMemo(() => ({ sub: canonicalId }), [canonicalId]);
  const mine = e ? partOf(e, k.me, k.city) : "";
  const host = hostsEvent(mine);
  const shown = page === "self-checkin" ? k.a.query("k") : "";
  const own = useMemo(() => (e && !host ? publicEvOf(e, k.me, shown) : undefined), [e, host, k.me, shown]);
  const ownWorld = useMemo(() => (own ? new Map([[own.id, own]]) : undefined), [own]);
  if (id === "new") {
    const like = page === "copy" ? resolveEv(k, tab) : undefined;
    if (page === "copy" && !like) return <Missing k={k} id={tab} wait={false} />;
    return (
      <div className={`ev-page wide ${toneClass("warm")}`}>
        <NewPage key={like?.id || ""} k={k} like={like} />
      </div>
    );
  }
  if (id === "host-apply") {
    return (
      <div className="ev-page">
        <HostApplyPage k={k} run={run} />
      </div>
    );
  }
  if (!e) return <Missing k={k} id={id} />;
  const now = k.now;
  const m = moment(e, now);
  const view = publicEventOf({ world: k.world, me: k.me, city: k.city }, { city: e.polis, event: e.id }, now);
  const props: PageProps = { k, e, m, now, role: host ? "host" : mine, run, owner, view };
  const seen: PageProps = own && ownWorld ? { ...props, k: { ...k, world: ownWorld }, e: own, role: mine } : { ...props, role: mine };
  const hostOnly = !host && ["manage", "edit", "checkin"].includes(page);
  const pub: PageProps = hostOnly
    ? {
        ...seen,
        k: {
          ...seen.k,
          a: {
            ...seen.k.a,
            join: async (x: Ev) => {
              if (!(await k.a.hostNow(x))) await k.a.join(x);
            },
          },
        },
      }
    : seen;
  let body: ReactNode;
  if (page === "feedback") body = <FeedbackPage {...seen} />;
  else if (e.kind === "season")
    body = page === "edit" && host && k.closed === undefined ? <EditPage {...props} /> : <SeasonPage {...props} />;
  else if (k.closed !== undefined) body = <PublicPage {...seen} />;
  else if (page === "manage" && host) body = <Manage {...props} tab={tab} part={part} />;
  else if (page === "edit" && host) body = <EditPage {...props} />;
  else if (page === "checkin" && host) body = <CheckinPage {...props} />;
  else if (page === "self-checkin") body = <SelfCheckinPage {...seen} />;
  else if (page === "ticket")
    body = (
      <>
        <PublicPage {...seen} />
        <TicketSheet {...seen} />
      </>
    );
  else body = <PublicPage {...pub} />;
  return (
    <div className={`${page === "edit" && host && k.closed === undefined ? "ev-page wide" : "ev-page"} ${toneClass("warm")}`} data-m={m}>
      {body}
    </div>
  );
}
