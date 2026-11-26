/* 活动的页：顶栏、按地址挑哪一页。只有首页（/events）是日历那一栏；别的地址（新建、编辑、管理、签到、门票、公开页）都占满整个宽度，
   顶栏左边一个返回键回首页。记录变了、到了下一分钟，只重画变了的那几块；日历滚到哪儿、正在改的标题都留着。布局见 events.css。
   地址（sub）和页面，一页一个文件：
     events                         首页            home.tsx
     events/peek/<一场>              首页，右边抽屉开着这一场（宽屏上点卡）  drawer.tsx
     events/<一场>…                  按地址挑一页    event.tsx
     events/new                     新建活动        new.tsx（表和编辑页共用 form.tsx）
     events/<一场>                   公开页          public.tsx
     events/<一场>/edit              编辑活动        edit.tsx（只给主办）
     events/<一场>/manage[/<标签>[/<筛选>]]  管理页    manage/index.tsx 和 manage/ 下每个标签一个文件（只给主办）
   各页共用的零件在 parts.tsx，各页的纸在 sheets.tsx，每一块拿到的 kit 在 kit.ts。
   pol: every component here is given props and nothing else: the registration's face (the model's source as useEvents,
   the names as useNames, the minute as useClock, the actions and what the page asks of the browser), the standard kit
   (useApps, useFile, go, toast), renderSlot for the places left to other apps, and `t` for 活动's words */

import { Sigil } from "@pol/ui-kit/figures";
import { type ReactNode, type UIEvent, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Ev } from "../model.ts";
import { PEEK } from "./drawer.tsx";
import { EventPage } from "./event.tsx";
import { Home } from "./home.tsx";
import { CHEVRON, PLUS, Raw, SCAN, SHARE } from "./icons.tsx";
import { cityOf, curates, type EventsProps, type Kit } from "./kit.ts";
import { partOf } from "./lib/ev.ts";
import { type SheetSpec, Sheets } from "./sheets.tsx";
import "@pol/ui-kit/kiln.css";
import "./events.css";

/* pol: an event's id is its ref, <host DID>~<key> (V0.2: a 64-hex fingerprint) */
const ID = /^[^/~\s]+~[^/\s]+$/;
/* pol: V0.2's id of an event, as old links carry it (/events/<64 hex>) */
const OLD_ID = /^[0-9a-f]{64}$/;

/* 从管理页进签到或编辑（?from=manage）：主办的返回键、Esc 回到管理页；
   从策展点进来的（?from=curate/<城>/<区>/<一场>）：能审这一场那座城的人，回到策展里那一场；
   其余回活动首页 */
function backOf(k: Kit, e: Ev | undefined, page: string, from: string): string {
  if (from === "manage" && e && ["checkin", "edit"].includes(page)) {
    const role = partOf(e, k.me);
    if (role === "host" || role === "steward") return `events/${e.id}/manage`;
  }
  return /^curate\/[\w/-]+$/.test(from) && e && curates(k, cityOf(k, e)) ? from : "events";
}

export function EventsPage(props: EventsProps): ReactNode {
  const { useEvents, useNames, useClock, useApps, useCity, useFile, go, toast, renderSlot, sub, t } = props;
  const world = useEvents((s) => s.world);
  const me = useEvents((s) => s.me);
  const city = useEvents((s) => s.city);
  const gone = useEvents((s) => s.gone);
  const pref = useEvents((s) => s.pref);
  const reviewSeen = useEvents((s) => s.reviewSeen);
  const joinSeen = useEvents((s) => s.joinSeen);
  const nameOf = useNames((n) => n);
  const now = useClock((n) => n);
  /* pol: a closed city (zumind 0184) is only viewed: no 新建活动, and no page that adds or changes anything (event.tsx) */
  const closed = useCity((c) => c.closed);
  const appName = useApps((apps) => apps.find((a) => a.name === "events")?.title ?? "events");
  const [sheet, setSheet] = useState<SheetSpec | null>(null);
  const k: Kit = {
    t,
    me,
    city,
    world,
    gone,
    pref,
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
  const [id = "", sid = ""] = (sub || "").split("/");
  /* pol: an old link to an event leads to that event as it is now. V0.2's id: kept by the city, signed again by its host, or
     taken in again by the city itself. The ref it had while the city kept it: the record that took its place since.
     The rest of the address (…/manage) comes along. Not found (deleted, never public): the calendar, as for any unknown address. */
  const old = (OLD_ID.test(id) || ID.test(id)) && !world.has(id);
  const moved = old ? [...world.values()].find((e) => e.was === id || e.also?.includes(id)) : undefined;
  const movedId = moved?.id;
  const tail = (sub || "").slice(id.length);
  useLayoutEffect(() => {
    if (movedId) go(`/events/${movedId}${tail}`);
  }, [movedId, tail, go]);
  const looking = ID.test(id) ? id : "";
  /* 首页右边抽屉里开着的那一场（events/peek/<一场>）：列表还在，不算开着一页 */
  const peek = id === PEEK && ID.test(sid) ? sid : "";
  /* 开着一页：看着一场，或者在新建。日历那一栏还挂着（藏起来），回来时滚到哪儿还在哪儿。
     pol: in a closed city events/new (and new/copy/…) is the calendar */
  const one = looking || (id === "new" && closed === undefined);
  const back = backOf(k, world.get(looking), sid, props.query("from"));

  /* 看哪一场（整页或抽屉里），也算看过它的审核结果、报名结果 */
  useLayoutEffect(() => {
    void props.look(looking || peek).catch(() => undefined);
  }, [looking, peek, props.look]);
  /* 看着一场时按 Esc：先回日历（从策展点进来的回策展），再按一下才回桌面（正在打字、弹出的纸开着时不管，由它们自己处理） */
  useEffect(() => (looking ? props.onEscape(() => go(`/${back}`)) : undefined), [looking, back, go, props.onEscape]);
  /* 整屏一起滚：点进一场从顶上看起，回来时日历还在原来的地方。名单换筛选（地址最后一段）不算换页，不滚回顶上 */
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
  return (
    <div className="frame" ref={frame} onScroll={onScroll}>
      <div className="ev ev-app" data-at={one ? "one" : ""} data-peek={peek ? "" : undefined}>
        <header className="ev-appbar">
          {one ? (
            <a
              className="home ghost ev-back"
              href={`/${back}`}
              aria-label={back.endsWith("/manage") ? t("返回管理") : back === "events" ? t("返回活动") : t("返回策展")}
            >
              <Raw>{CHEVRON}</Raw>
            </a>
          ) : null}
          {(() => {
            const fallbackHead = (
              <>
                <button type="button" className={`home${one ? " ev-home" : ""}`} data-home aria-label={t("返回桌面")}>
                  <Raw>{CHEVRON}</Raw>
                </button>
                <h1 data-long={[...appName].length > 5 ? "" : undefined}>{appName}</h1>
              </>
            );
            return (
              props.renderFactorySlot(
                "city.switcher",
                { title: appName, picture: { app: { icon: "p-theatre", color: "rose" } } },
                { fallback: fallbackHead },
              ) ?? fallbackHead
            );
          })()}
          {city ? (
            <span className="ev-city">
              <Raw>
                <Sigil value={city.id} size={18} />
              </Raw>
              <span>{city.name}</span>
            </span>
          ) : null}
          <span className="grow" />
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
          {/* pol: not on the new page itself, whose 发布 / 提交审核 is the one primary button there */}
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
        </header>
        <div className="ev-cols">
          <section className="ev-listcol">
            <Home k={k} looking={looking || peek} peek={peek} run={run} />
          </section>
          <section className="ev-onecol">{one ? <EventPage k={k} sub={sub || ""} run={run} /> : null}</section>
        </div>
      </div>
      <Sheets k={k} spec={sheet} close={() => setSheet(null)} />
    </div>
  );
}
