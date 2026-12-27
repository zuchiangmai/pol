import { hostsEvent } from "@pol/app-kit";
import { Button } from "@pol/ui-kit/button";
import { SectionSkeleton } from "@pol/ui-kit/page-state";
import { toneClass } from "@pol/ui-kit/tone";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import type { PublicPreview } from "../commands.ts";
import type { Ev, PublicEventView } from "../model.ts";
import { publicEventOf, publicEvOf } from "../select.ts";
import { hasApp } from "./jit.ts";
import { acceptsGuestUploads, type Kit, resolveEv } from "./kit.ts";
import { moment, partOf } from "./lib/ev.ts";
import { Missing, type Run } from "./parts.tsx";
import { PublicPage } from "./public.tsx";
import { SeasonPage } from "./season.tsx";

type View<Props> = (props: Props) => ReactNode;

export function EventSection<Props extends { readonly k: Kit }>({
  load,
  input,
}: {
  readonly load: () => Promise<View<Props>>;
  readonly input: Props;
}): ReactNode {
  const [state, set] = useState<{ load: typeof load; view: View<Props> | "failed" }>();
  const View = state?.load === load ? state.view : undefined;
  useEffect(() => {
    if (View) return;
    let active = true;
    void load().then(
      (view) => {
        if (active) set({ load, view });
      },
      () => {
        if (active) set({ load, view: "failed" });
      },
    );
    return () => {
      active = false;
    };
  }, [View, load]);
  if (View === "failed") return <Button onClick={() => set(undefined)}>{input.k.t("Try Again")}</Button>;
  return View ? <View {...input} /> : <SectionSkeleton variant="cards" label={input.k.t("Looking for the event…")} />;
}

const loadCheckinPage = async () => (await import("./checkin.tsx")).CheckinPage;
const loadSelfCheckinPage = async () => (await import("./checkin.tsx")).SelfCheckinPage;
const loadEditPage = async () => (await import("./edit.tsx")).EditPage;
const loadFeedbackPage = async () => (await import("./forms.tsx")).FeedbackPage;
const loadHostApplyPage = async () => (await import("./forms.tsx")).HostApplyPage;
const loadManage = async () => (await import("./manage/index.tsx")).Manage;
const loadNewPage = async () => (await import("./new.tsx")).NewPage;
const loadTicketSheet = async () => (await import("./ticket.tsx")).TicketSheet;

export interface PageProps {
  readonly k: Kit;
  readonly e: Ev;
  readonly m: string;
  readonly now: number;
  readonly role: string;
  readonly run: Run;
  readonly owner: { readonly sub: string };
  readonly view: PublicEventView | undefined;
  readonly materials?: "available" | "upload";
}

function usePublicPreview(k: Kit, slug: string, city: string) {
  const { previewEvent } = k.a;
  const [snapshot, setSnapshot] = useState<{ slug: string; city: string; data: PublicPreview }>();
  useEffect(() => {
    setSnapshot(undefined);
    if (!slug || !city || !previewEvent) return;
    let active = true;
    void previewEvent(slug).then(
      (data) => {
        if (active) setSnapshot({ slug, city, data });
      },
      () => undefined,
    );
    return () => {
      active = false;
    };
  }, [slug, city, previewEvent]);
  return snapshot?.slug === slug && snapshot.city === city && !k.gone.has(snapshot.data.event) ? snapshot.data : undefined;
}

export function EventPage({ k, sub, run }: { readonly k: Kit; readonly sub: string; readonly run: Run }): ReactNode {
  const [id = "", page = "", tab = "", part = ""] = sub.split("/");
  const e = id !== "new" && id !== "host-apply" ? resolveEv(k, id) : undefined;
  const upload = page === "upload" && !tab && !part;
  const detail = sub === id || upload;
  const city = k.routeCity || k.city?.id || "";
  const preview = usePublicPreview(
    k,
    !e &&
      detail &&
      id !== "new" &&
      id !== "host-apply" &&
      k.closed === undefined &&
      !k.gone.has(id) &&
      hasApp(k.apps, "archive") &&
      /^[a-z0-9_-]+$/i.test(id)
      ? id
      : "",
    city,
  );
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
        <EventSection key={like?.id || ""} load={loadNewPage} input={{ k, like }} />
      </div>
    );
  }
  if (id === "host-apply") {
    return (
      <div className="ev-page">
        <EventSection load={loadHostApplyPage} input={{ k, run }} />
      </div>
    );
  }
  if (!e) {
    if (!preview) return <Missing k={k} id={id} />;
    const { event, title, details } = preview;
    const entry = { ...details, title, id: event, polis: city, end: details.end ?? null, stateAt: details.start };
    return (
      <div className={`ev-page ${toneClass("warm")}`}>
        <PublicPage key={event} k={k} preview={entry} from={`/events/${id}`} upload={upload} />
      </div>
    );
  }
  const now = k.now;
  const m = moment(e, now);
  const view = publicEventOf({ world: k.world, me: k.me, city: k.city }, { city: e.polis, event: e.id }, now);
  const props: PageProps = {
    k,
    e,
    m,
    now,
    role: host ? "host" : mine,
    run,
    owner,
    view,
    ...(acceptsGuestUploads(k, e) ? { materials: upload ? "upload" : "available" } : {}),
  };
  const seen: PageProps = own && ownWorld ? { ...props, k: { ...k, world: ownWorld }, e: own, role: mine } : { ...props, role: mine };
  const hostOnly = !host && ["manage", "edit", "checkin"].includes(page);
  const pub: PageProps = hostOnly
    ? {
        ...seen,
        k: {
          ...seen.k,
          a: {
            ...seen.k.a,
            join: async (eventId: string) => {
              if (!(await k.a.hostNow(eventId))) await k.a.join(eventId);
            },
          },
        },
      }
    : seen;
  let body: ReactNode;
  if (page === "feedback") body = <EventSection load={loadFeedbackPage} input={seen} />;
  else if (e.kind === "season")
    body =
      page === "edit" && host && k.closed === undefined ? <EventSection load={loadEditPage} input={props} /> : <SeasonPage {...props} />;
  else if (k.closed !== undefined) body = <PublicPage key={e.id} {...seen} />;
  else if (page === "manage" && host) body = <EventSection load={loadManage} input={{ ...props, tab, part }} />;
  else if (page === "edit" && host) body = <EventSection load={loadEditPage} input={props} />;
  else if (page === "checkin" && host) body = <EventSection load={loadCheckinPage} input={props} />;
  else if (page === "self-checkin") body = <EventSection load={loadSelfCheckinPage} input={seen} />;
  else if (page === "ticket")
    body = (
      <>
        <PublicPage {...seen} />
        <EventSection load={loadTicketSheet} input={seen} />
      </>
    );
  else body = <PublicPage key={e.id} {...pub} />;
  return (
    <div className={`${page === "edit" && host && k.closed === undefined ? "ev-page wide" : "ev-page"} ${toneClass("warm")}`} data-m={m}>
      {upload && !props.materials ? <p role="status">{k.t("Uploads aren’t available for this event.")}</p> : null}
      {body}
    </div>
  );
}
