import { hostsEvent } from "@pol/app-kit";
import { type InternalRoute, isSafeInternalRoute } from "@pol/contract/routes";
import { PageBar } from "@pol/ui-kit/page-bar";
import { toneClass } from "@pol/ui-kit/tone";
import { type ReactNode, type UIEvent, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Ev } from "../model.ts";
import { besidePeek, PEEK } from "./drawer.tsx";
import { EventPage, EventSection } from "./event.tsx";
import { PLUS, Raw, SCAN, SHARE } from "./icons.tsx";
import { type EventsProps, evCodeMap, evSlug, type Kit, resolveEv, useEventsUi } from "./kit.ts";
import { partOf } from "./lib/ev.ts";
import { type SheetSpec, Sheets } from "./sheets.tsx";
import "@pol/ui-kit/kiln.css";
import "@pol/ui-kit/form-renderer.css";
import "./events.css";

const loadHome = async () => (await import("./home.tsx")).Home;

const PICTURE = { app: { icon: "p-theatre", color: "rose" } } as const;
const RESERVED = new Set(["", "new", "host-apply", PEEK]);

function backOf(k: Kit, e: Ev | undefined, page: string, spage: string, from: string, id: string): InternalRoute {
  if (isSafeInternalRoute(from)) return from;
  if (id === "host-apply") return "/events";
  if (id === "new" && page === "copy" && spage) {
    const copy = resolveEv(k, spage);
    return copy && hostsEvent(partOf(copy, k.me, k.city)) ? `/events/${evSlug(k, copy)}/manage` : "/events";
  }
  if (!e) return "/events";
  const slug = evSlug(k, e);
  if (page === "edit" && hostsEvent(partOf(e, k.me, k.city))) return `/events/${slug}/manage`;
  return page === "" ? "/events" : `/events/${slug}`;
}

export function EventsPage(props: EventsProps): ReactNode {
  const { useEvents, useForms, useNames, useClock, useApps, useCity, useFile, go, toast, renderSlot, sub, t } = props;
  const world = useEvents((s) => s.world);
  const codes = useMemo(() => evCodeMap(world), [world]);
  const forms = useForms((s) => s);
  const me = useEvents((s) => s.me);
  const city = useEvents((s) => s.city);
  const gone = useEvents((s) => s.gone);
  const syncing = useEvents((s) => !s.loaded || s.syncing === true);
  const pref = useEvents((s) => s.pref);
  const reviewSeen = useEvents((s) => s.reviewSeen);
  const joinSeen = useEvents((s) => s.joinSeen);
  const nameOf = useNames((n) => n);
  const now = useClock((n) => n);
  const closed = useCity((c) => c.closed);
  const routeCity = useCity((c) => c.did);
  const appName = useApps((apps) => apps.find((a) => a.name === "events")?.title ?? "events");
  const apps = useApps((list) => list);
  const { ui, uiActions } = useEventsUi(props.useStore, props.actions);
  const [sheet, setSheet] = useState<SheetSpec | null>(null);
  const k: Kit = {
    t,
    me,
    city,
    world,
    codes,
    forms,
    gone,
    syncing,
    routeCity,
    pref,
    ui,
    uiActions,
    reviewSeen,
    joinSeen,
    now,
    closed,
    nameOf,
    useFile,
    apps,
    go,
    toast,
    renderSlot,
    a: props,
    open: setSheet,
  };
  const [id = "", sid = "", spage = ""] = (sub || "").split("/");
  const moved = !RESERVED.has(id) && !world.has(id) ? [...world.values()].find((e) => e.was === id || e.also?.includes(id)) : undefined;
  const hit = !RESERVED.has(id) && !moved ? resolveEv(k, id) : undefined;
  const movedSlug = moved ? evSlug(k, moved) : undefined;
  const tail = (sub || "").slice(id.length);
  const peekHit = id === PEEK && sid !== "" ? resolveEv(k, sid) : undefined;
  const peekId = peekHit?.id ?? sid;
  const peekSub = id === PEEK && sid !== "" && spage !== "";
  const peekRest = peekSub ? (sub || "").slice(PEEK.length + 1 + sid.length) : "";
  const resolvedSub = peekSub ? `${peekHit ? evSlug(k, peekHit) : sid}${peekRest}` : sub || "";
  useLayoutEffect(() => {
    if (movedSlug) go(`/events/${movedSlug}${tail}`, { replace: true });
    else if (peekSub) go(`/events/${resolvedSub}`, { replace: true });
  }, [movedSlug, tail, peekSub, resolvedSub, go]);
  const looking = peekSub ? peekId : !RESERVED.has(id) ? (hit?.id ?? id) : "";
  const peek = !peekSub && id === PEEK && sid !== "" ? peekId : "";
  const hostApply = id === "host-apply";
  const one = looking || hostApply || (id === "new" && closed === undefined);
  const [visitedList, setVisitedList] = useState(!one);
  useEffect(() => {
    if (!one) setVisitedList(true);
  }, [one]);
  const back = backOf(k, world.get(looking), sid, spage, props.query("from"), id);
  const goUp = (): void => (props.up ? props.up(back) : go(back));

  useLayoutEffect(() => {
    void props.look(looking || peek).catch(() => undefined);
  }, [looking, peek, props.look]);
  const leaves = !!looking && !tail.replace(/^\/+/, "");
  const up = props.up;
  useEffect(() => (leaves ? props.onEscape(() => (up ? up(back) : go(back))) : undefined), [leaves, back, go, up, props.onEscape]);
  const frame = useRef<HTMLDivElement>(null);
  const kept = useRef(0);
  const at = (sub || "").split("/").slice(0, 3).join("/");
  useLayoutEffect(() => {
    void at;
    const f = frame.current;
    if (!f) return;
    f.scrollTop = one ? 0 : kept.current;
  }, [at, one]);
  const onScroll = (x: UIEvent<HTMLDivElement>): void => {
    if (!one) kept.current = x.currentTarget.scrollTop;
  };

  const run = (fn: () => unknown) => async (): Promise<void> => {
    try {
      await fn();
    } catch (x) {
      toast((x as Error).message, true);
    }
  };
  const newLabel = t("New Event");
  const open = looking ? world.get(looking) : undefined;
  const subTitle = id === "new" ? newLabel : hostApply ? t("Host an Event") : open && sid !== "" ? open.title || appName : undefined;
  const backLabel = one
    ? back.endsWith("/manage")
      ? t("Back to Manage")
      : back === "/curate" || back.startsWith("/curate/")
        ? t("Back to Curation")
        : t("Back to Events")
    : t("Home");
  const onBack = one ? goUp : () => go("/");
  const barActions = (
    <>
      {open && sid === "" ? (
        <button
          type="button"
          className="ev-ico"
          aria-label={t("Invite")}
          title={t("Invite")}
          onClick={() => setSheet({ kind: "invite", e: open })}
        >
          <Raw>{SHARE}</Raw>
        </button>
      ) : null}
      {!one ? (
        <>
          <button type="button" className="ev-ico" aria-label={t("Scan Code")} onClick={() => setSheet({ kind: "scan" })}>
            <Raw>{SCAN}</Raw>
          </button>
          {closed !== undefined ? null : (
            <button
              type="button"
              className="ev-new"
              data-long={[...newLabel].length > 5 ? "" : undefined}
              aria-label={newLabel}
              onClick={() => go("/events/new")}
            >
              <Raw>{PLUS}</Raw>
              <span>{newLabel}</span>
            </button>
          )}
        </>
      ) : null}
    </>
  );
  const plain = <PageBar title={subTitle ?? appName} picture={null} back={{ label: backLabel, go: onBack }} actions={barActions} />;
  const bar =
    props.renderFactorySlot(
      "city.bar",
      {
        title: appName,
        ...(subTitle ? { subTitle } : {}),
        picture: PICTURE,
        ...(one ? { goBack: back, backLabel } : {}),
        actions: barActions,
      },
      { fallback: plain },
    ) ?? plain;
  const line = props.renderFactorySlot("city.line", {});
  return (
    <div className="frame" ref={frame} onScroll={onScroll}>
      <div className={`ev ev-app ${toneClass("warm")}`} data-at={one ? "one" : ""} data-peek={peek ? "" : undefined}>
        {bar}
        {line}
        {/* biome-ignore lint/a11y/useKeyWithClickEvents lint/a11y/noStaticElementInteractions: a click on the list's empty space puts the drawer away; the keyboard does it with Escape and the close button */}
        <div className="ev-cols" onClick={peek ? (x) => besidePeek(k, x) : undefined}>
          <section className="ev-listcol">
            {!one || visitedList ? <EventSection load={loadHome} input={{ k, looking: looking || peek, peek, run }} /> : null}
          </section>
          <section className="ev-onecol">{one ? <EventPage k={k} sub={resolvedSub} run={run} /> : null}</section>
        </div>
      </div>
      <Sheets k={k} spec={sheet} close={() => setSheet(null)} />
    </div>
  );
}
