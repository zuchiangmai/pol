import { PageBar } from "@pol/ui-kit/page-bar";
import { type ReactNode, type UIEvent, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Ev } from "../model.ts";
import { PEEK } from "./drawer.tsx";
import { EventPage } from "./event.tsx";
import { Home } from "./home.tsx";
import { PLUS, Raw, SCAN, SHARE } from "./icons.tsx";
import { cityOf, curates, type EventsProps, type Kit, useEventsUi } from "./kit.ts";
import { partOf } from "./lib/ev.ts";
import { type SheetSpec, Sheets } from "./sheets.tsx";
import "@pol/ui-kit/kiln.css";
import "@pol/ui-kit/form-renderer.css";
import "./events.css";

const PICTURE = { app: { icon: "p-theatre", color: "rose" } } as const;

const ID = /^[^/~\s]+~[^/\s]+$/;
const OLD_ID = /^[0-9a-f]{64}$/;

function backOf(k: Kit, e: Ev | undefined, page: string, from: string, id: string): string {
  if (id === "host-apply") return "events";
  if (e && page === "feedback") {
    if (from === "manage") {
      const role = partOf(e, k.me);
      if (role === "host" || role === "steward") return `events/${e.id}/manage`;
    }
    return `events/${e.id}`;
  }
  if (from === "manage" && e && ["checkin", "edit"].includes(page)) {
    const role = partOf(e, k.me);
    if (role === "host" || role === "steward") return `events/${e.id}/manage`;
  }
  return /^curate\/[\w/-]+$/.test(from) && e && curates(k, cityOf(k, e)) ? from : "events";
}

export function EventsPage(props: EventsProps): ReactNode {
  const { useEvents, useForms, useNames, useClock, useApps, useCity, useFile, go, toast, renderSlot, sub, t } = props;
  const world = useEvents((s) => s.world);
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
  const old = (OLD_ID.test(id) || ID.test(id)) && !world.has(id);
  const moved = old ? [...world.values()].find((e) => e.was === id || e.also?.includes(id)) : undefined;
  const movedId = moved?.id;
  const tail = (sub || "").slice(id.length);
  const peekSub = id === PEEK && ID.test(sid) && spage !== "";
  const resolvedSub = peekSub ? (sub || "").slice(PEEK.length + 1) : sub || "";
  useLayoutEffect(() => {
    if (movedId) go(`/events/${movedId}${tail}`);
    else if (peekSub) go(`/events/${resolvedSub}`);
  }, [movedId, tail, peekSub, resolvedSub, go]);
  const looking = peekSub ? sid : ID.test(id) ? id : "";
  const peek = !peekSub && id === PEEK && ID.test(sid) ? sid : "";
  const hostApply = id === "host-apply";
  const one = looking || hostApply || (id === "new" && closed === undefined);
  const back = backOf(k, world.get(looking), sid, props.query("from"), id);

  useLayoutEffect(() => {
    void props.look(looking || peek).catch(() => undefined);
  }, [looking, peek, props.look]);
  useEffect(() => (looking ? props.onEscape(() => go(`/${back}`)) : undefined), [looking, back, go, props.onEscape]);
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
  const backLabel = one
    ? back.endsWith("/manage")
      ? t("返回管理")
      : back === "events" || back.startsWith("events/")
        ? t("返回活动")
        : t("返回策展")
    : t("返回桌面");
  const onBack = one ? () => go(`/${back}`) : () => go("/");
  const barActions = (
    <>
      {open ? (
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
      <button type="button" className="ev-ico" aria-label={t("扫码")} onClick={() => setSheet({ kind: "scan" })}>
        <Raw>{SCAN}</Raw>
      </button>
      {id === "new" || closed !== undefined ? null : (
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
  );
  const plain = <PageBar title={appName} picture={null} back={{ label: backLabel, go: onBack }} actions={barActions} />;
  const bar =
    props.renderFactorySlot(
      "city.bar",
      {
        title: appName,
        picture: PICTURE,
        ...(one ? { goBack: () => go(`/${back}`) } : {}),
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
