import { PageBar } from "@pol/ui-kit/page-bar";
import { type ReactNode, type UIEvent, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Ev } from "../model.ts";
import { PEEK } from "./drawer.tsx";
import { EventPage } from "./event.tsx";
import { Home } from "./home.tsx";
import { PLUS, Raw, SCAN, SHARE } from "./icons.tsx";
import { cityOf, curates, type EventsProps, evCodeMap, evSlug, type Kit, resolveEv, useEventsUi } from "./kit.ts";
import { partOf } from "./lib/ev.ts";
import { type SheetSpec, Sheets } from "./sheets.tsx";
import "@pol/ui-kit/kiln.css";
import "@pol/ui-kit/form-renderer.css";
import "./events.css";

const PICTURE = { app: { icon: "p-theatre", color: "rose" } } as const;
const RESERVED = new Set(["", "new", "host-apply", PEEK]);

function backOf(k: Kit, e: Ev | undefined, page: string, spage: string, from: string, id: string): string {
  if (id === "host-apply") return "events";
  if (id === "new" && page === "copy" && spage) {
    const copyEv = resolveEv(k, spage);
    if (copyEv) {
      const role = partOf(copyEv, k.me);
      if (role === "host" || role === "steward") return `events/${evSlug(k, copyEv)}/manage`;
    }
    return "events";
  }
  if (e) {
    const slug = evSlug(k, e);
    const role = partOf(e, k.me);
    const canManage = role === "host" || role === "steward";
    if (page === "feedback") return from === "manage" && canManage ? `events/${slug}/manage` : `events/${slug}`;
    if (page === "edit") return canManage ? `events/${slug}/manage` : `events/${slug}`;
    if (page === "checkin") return from === "manage" && canManage ? `events/${slug}/manage` : `events/${slug}`;
    if (page === "self-checkin" || page === "ticket" || page === "manage") return `events/${slug}`;
  }
  return /^curate\/[\w/-]+$/.test(from) && e && curates(k, cityOf(k, e)) ? from : "events";
}

export function EventsPage(props: EventsProps): ReactNode {
  const { useEvents, useForms, useNames, useClock, useApps, useCity, useFile, go, toast, renderSlot, sub, t } = props;
  const world = useEvents((s) => s.world);
  const codes = useMemo(() => evCodeMap(world), [world]);
  const forms = useForms((s) => s);
  const me = useEvents((s) => s.me);
  const city = useEvents((s) => s.city);
  const gone = useEvents((s) => s.gone);
  const pref = useEvents((s) => s.pref);
  const reviewSeen = useEvents((s) => s.reviewSeen);
  const joinSeen = useEvents((s) => s.joinSeen);
  const nameOf = useNames((n) => n);
  const now = useClock((n) => n);
  const closed = useCity((c) => c.closed);
  const appName = useApps((apps) => apps.find((a) => a.name === "events")?.title ?? "events");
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
    pref,
    ui,
    uiActions,
    reviewSeen,
    joinSeen,
    now,
    closed,
    nameOf,
    useFile,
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
  const back = backOf(k, world.get(looking), sid, spage, props.query("from"), id);
  const backAddress = `/${back}`;

  useLayoutEffect(() => {
    void props.look(looking || peek).catch(() => undefined);
  }, [looking, peek, props.look]);
  useEffect(
    () => (looking ? props.onEscape(() => (props.up ? props.up(backAddress) : go(backAddress))) : undefined),
    [looking, backAddress, go, props.up, props.onEscape],
  );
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
  const newLabel = t("新建活动");
  const open = looking ? world.get(looking) : undefined;
  const subTitle = id === "new" ? newLabel : hostApply ? t("申请发起活动") : open && sid !== "" ? open.title || appName : undefined;
  const backLabel = one
    ? back.endsWith("/manage")
      ? t("返回管理")
      : back === "events" || back.startsWith("events/")
        ? t("返回活动")
        : t("返回策展")
    : t("返回桌面");
  const onBack = one ? () => (props.up ? props.up(backAddress) : go(backAddress)) : () => go("/");
  const barActions = (
    <>
      {open && sid === "" ? (
        <button
          type="button"
          className="ev-ico"
          aria-label={t("邀请")}
          title={t("邀请")}
          onClick={() => setSheet({ kind: "invite", e: open })}
        >
          <Raw>{SHARE}</Raw>
        </button>
      ) : null}
      {!one ? (
        <>
          <button type="button" className="ev-ico" aria-label={t("扫码")} onClick={() => setSheet({ kind: "scan" })}>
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
        ...(one ? { goBack: backAddress, backLabel } : {}),
        actions: barActions,
      },
      { fallback: plain },
    ) ?? plain;
  const line = props.renderFactorySlot("city.line", {});
  return (
    <div className="frame" ref={frame} onScroll={onScroll}>
      <div className="ev ev-app" data-at={one ? "one" : ""} data-peek={peek ? "" : undefined}>
        {bar}
        {line}
        <div className="ev-cols">
          <section className="ev-listcol">
            <Home k={k} looking={looking || peek} peek={peek} run={run} />
          </section>
          <section className="ev-onecol">{one ? <EventPage k={k} sub={resolvedSub} run={run} /> : null}</section>
        </div>
      </div>
      <Sheets k={k} spec={sheet} close={() => setSheet(null)} />
    </div>
  );
}
