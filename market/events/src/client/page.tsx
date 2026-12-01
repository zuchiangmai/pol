import { type InternalRoute, isSafeInternalRoute } from "@pol/contract/routes";
import { PageBar } from "@pol/ui-kit/page-bar";
import { toneClass } from "@pol/ui-kit/tone";
import { type ReactNode, type UIEvent, useEffect, useLayoutEffect, useRef, useState } from "react";
import { besidePeek, PEEK } from "./drawer.tsx";
import { EventPage } from "./event.tsx";
import { Home } from "./home.tsx";
import { PLUS, Raw, SCAN, SHARE } from "./icons.tsx";
import { type EventsProps, type Kit, useEventsUi } from "./kit.ts";
import { type SheetSpec, Sheets } from "./sheets.tsx";
import "@pol/ui-kit/kiln.css";
import "@pol/ui-kit/form-renderer.css";
import "./events.css";

const PICTURE = { app: { icon: "p-theatre", color: "rose" } } as const;

const ID = /^[^/~\s]+~[^/\s]+$/;
const OLD_ID = /^[0-9a-f]{64}$/;

function backOf(from: string, id: string, page: string): InternalRoute {
  if (isSafeInternalRoute(from)) return from;
  return ID.test(id) && page === "feedback" ? `/events/${id}` : "/events";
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
  const apps = useApps((list) => list);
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
    apps,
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
  const back = backOf(props.query("from"), looking, sid);

  useLayoutEffect(() => {
    void props.look(looking || peek).catch(() => undefined);
  }, [looking, peek, props.look]);
  const leaves = !!looking && !tail.replace(/^\/+/, "");
  useEffect(() => (leaves ? props.onEscape(() => go(back)) : undefined), [leaves, back, go, props.onEscape]);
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
      : back === "/curate" || back.startsWith("/curate/")
        ? t("返回策展")
        : t("返回活动")
    : t("返回桌面");
  const onBack = one ? () => go(back) : () => go("/");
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
        ...(one ? { goBack: () => go(back) } : {}),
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
            <Home k={k} looking={looking || peek} peek={peek} run={run} />
          </section>
          <section className="ev-onecol">{one ? <EventPage k={k} sub={resolvedSub} run={run} /> : null}</section>
        </div>
      </div>
      <Sheets k={k} spec={sheet} close={() => setSheet(null)} />
    </div>
  );
}
