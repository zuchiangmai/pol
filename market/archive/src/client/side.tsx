import { fmt } from "@pol/ui/helpers";
import { CalendarDays, ChevronRight, Folder, FolderInput, LayoutGrid, Plus, UserRound } from "lucide-react";
import { type ReactNode, useMemo } from "react";
import type { Archive } from "../model.ts";
import type { ArchiveProps, T } from "./face.ts";
import { mdLabel, wall, weekday } from "./lib/ev.ts";
import { eventOf } from "./lib/items.ts";
import { chanHref } from "./lib/routes.ts";
import { cityBlocks, cityRows, personBlocks } from "./lib/shelf.ts";

type SideAt = { readonly to: "all" | "loose" | "events" } | { readonly to: "u" | "c"; readonly id: string } | { readonly to: "" };

const RECENT = 6;

/** The archive's side list on a wide screen: all items, the person's own, those of no event, all events; the latest events with items (and the one open), and the topics. */
export function Side({
  w,
  at,
  canNew,
  onNew,
  actions,
  t,
}: {
  readonly w: Archive;
  readonly at: SideAt;
  readonly canNew: boolean;
  readonly onNew: () => void;
  readonly actions: ArchiveProps["actions"];
  readonly t: T;
}): ReactNode {
  const here = w.here;
  const hereId = here?.id ?? "";
  const member = !!here?.member;
  const { all, loose, mine, events, topics } = useMemo(() => {
    const h = hereId ? { id: hereId, member } : null;
    const blocks = cityBlocks(w, h);
    const rows = cityRows(w, { here: h, me: w.me });
    return {
      all: blocks.length,
      loose: blocks.filter((b) => !eventOf(w, b)).length,
      mine: w.me ? personBlocks(w, w.me).length : 0,
      events: rows.filter((r) => !r.topic && r.chan.ev).sort((x, y) => (y.chan.ev?.start ?? 0) - (x.chan.ev?.start ?? 0)),
      topics: rows.filter((r) => r.topic),
    };
  }, [w, hereId, member]);
  const on = (to: string, id = ""): string => ("id" in at ? (at.to === to && at.id === id ? "on" : "") : at.to === to ? "on" : "");
  const openId = at.to === "c" && "id" in at ? at.id : "";
  const recent = events.filter((r, i) => i < RECENT || r.chan.id === openId);
  const show = (loose: boolean) => (): void => actions.setLook({ view: "blocks", kind: "all", loose });
  return (
    <nav className="ar-nav" aria-label={t("档案馆")}>
      <a href="/archive" className={on("all")} aria-current={on("all") ? "page" : undefined} onClick={show(false)}>
        <LayoutGrid aria-hidden="true" />
        <span>{t("全部资料")}</span>
        <span className="n">{fmt.number(all)}</span>
      </a>
      {w.me ? (
        <a href={`/archive/u/${w.me}`} className={on("u", w.me)} aria-current={on("u", w.me) ? "page" : undefined}>
          <UserRound aria-hidden="true" />
          <span>{t("我上传的")}</span>
          <span className="n">{fmt.number(mine)}</span>
        </a>
      ) : null}
      <a href="/archive" className={on("loose")} aria-current={on("loose") ? "page" : undefined} onClick={show(true)}>
        <FolderInput aria-hidden="true" />
        <span>{t("未归入活动")}</span>
        <span className="n">{fmt.number(loose)}</span>
      </a>
      <a href="/archive/events" className={on("events")} aria-current={on("events") ? "page" : undefined}>
        <CalendarDays aria-hidden="true" />
        <span>{t("全部活动")}</span>
        <span className="n">{fmt.number(events.length)}</span>
      </a>
      <h3 className="ar-nav-h">
        <span>{t("最近活动")}</span>
      </h3>
      {recent.length ? (
        recent.map((r) => {
          const e = r.chan.ev;
          const day = e ? wall(e.start, e.tz) : null;
          return (
            <a
              key={r.chan.id}
              href={chanHref(w, r.chan)}
              className={`ev ${on("c", r.chan.id)}`}
              aria-current={on("c", r.chan.id) ? "page" : undefined}
            >
              <span className="ar-nav-ev">
                <span className="ar-nav-t">{r.chan.title || t("未命名")}</span>
                {day ? <small>{`${mdLabel(day)} ${weekday(day.wd)}`}</small> : null}
              </span>
              <span className="n">{fmt.number(r.items.length)}</span>
            </a>
          );
        })
      ) : (
        <p className="ar-nav-none">{t("还没有带资料的活动")}</p>
      )}
      {events.length > recent.length ? (
        <a href="/archive/events" className="ar-nav-all">
          <span>{t("查看全部 {n} 场", { n: events.length })}</span>
          <ChevronRight aria-hidden="true" />
        </a>
      ) : null}
      <h3 className="ar-nav-h">
        <span>{t("专题")}</span>
        {canNew ? (
          <button type="button" className="ar-nav-new" aria-label={t("新建专题")} title={t("新建专题")} onClick={onNew}>
            <Plus aria-hidden="true" />
          </button>
        ) : null}
      </h3>
      {topics.length ? (
        topics.map((r) => (
          <a
            key={r.chan.id}
            href={chanHref(w, r.chan)}
            className={on("c", r.chan.id)}
            aria-current={on("c", r.chan.id) ? "page" : undefined}
          >
            <Folder aria-hidden="true" />
            <span className="ar-nav-t">{r.chan.title || t("未命名")}</span>
            <span className="n">{fmt.number(r.items.length)}</span>
          </a>
        ))
      ) : (
        <p className="ar-nav-none">{t("还没有专题")}</p>
      )}
    </nav>
  );
}
