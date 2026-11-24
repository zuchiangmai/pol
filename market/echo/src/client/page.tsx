// 回声's page (EVENTS.md「回声」): every event as a small theatre on a wall, or
// a table; one event's theatre and numbers (event.tsx); and the sheets over
// them (sheets.tsx): a count, the review, the share card, the settings. Only
// a coordinator of the city sees it. Where on the page it is comes as `sub`:
// "" for all events, e/<ref> for one, e/<ref>/<sheet> for a sheet over it,
// settings for the settings over all.
//
// Every component here is given props and nothing else: the model's sources
// as hooks (useEcho, usePref), the standard kit (useApps, useName, useFile,
// go, toast), the actions, and `t` for 回声's words.

import { fmt } from "@pol/ui/helpers";
import { Chevron } from "@pol/ui-kit/chevron";
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import type { EchoTheatre } from "../model.ts";
import { Event } from "./event.tsx";
import type { EchoProps, T } from "./face.ts";
import { endOf, mdLabel, over, wall } from "./lib/ev.ts";
import { GEO } from "./lib/theatre.ts";
import { CityMark, Mini, markOf, Tag } from "./parts.tsx";
import { Settings } from "./sheets.tsx";
import { Table } from "./table.tsx";
import "@pol/ui-kit/kiln.css";
import "./echo.css";

const DAY = 86_400_000;

export function EchoPage(props: EchoProps): ReactNode {
  const { useEcho, useApps, sub, t } = props;
  const c = useEcho((s) => s.city);
  const ok = useEcho((s) => s.city !== null && s.steward);
  const use = useEcho((s) => s.service?.usage);
  // The app's name as the city calls it, as on its tile.
  const title = useApps((apps) => apps.find((a) => a.name === "echo")?.title ?? "echo");
  const [kind = "", id = "", panel = ""] = (sub || "").split("/");
  const frame = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    void kind;
    void id;
    if (frame.current) frame.current.scrollTop = 0;
  }, [kind, id]);
  const body = !c ? (
    <p className="ec-none">{t("请先进入一座城")}</p>
  ) : !ok ? (
    <p className="ec-none">{t("回声仅限本城协调者使用")}</p>
  ) : kind === "e" ? (
    <Event key={id} {...props} id={id} panel={panel} />
  ) : (
    <Home {...props} />
  );
  return (
    <div className="frame ec-frame" ref={frame}>
      <header className="ec-bar">
        <button type="button" className="home" data-home="" aria-label={t("返回桌面")}>
          <Chevron />
        </button>
        <h1>
          <a href="/echo">{title}</a>
        </h1>
        {c ? (
          <span className="ec-city">
            <CityMark id={c.id} size={18} />
            {c.name}
          </span>
        ) : null}
        <span className="grow" />
        {ok && use ? <span className="ec-use">{t("{month} 调用 {n} 次", { month: fmt.date(Date.now()), n: use.calls })}</span> : null}
        {ok ? (
          <a className="ec-btn" href="/echo/settings">
            {t("设置")}
          </a>
        ) : null}
      </header>
      <div className="ec">{body}</div>
      {ok && kind === "settings" ? <Settings {...props} /> : null}
    </div>
  );
}

const said = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** All events: what waits to be done, the categories, and each event as a small theatre, or a row of the table. */
function Home({ useEcho, usePref, setPref, toast, t }: EchoProps): ReactNode {
  const events = useEcho((s) => s.events);
  const theatres = useEcho((s) => s.theatres);
  const err = useEcho((s) => s.service?.err);
  const look = usePref((p) => (p.view === "table" ? "table" : "wall"));
  const models = events.flatMap((e) => theatres.get(e.id) ?? []);
  const [cat, setCat] = useState("");
  const cats = [...new Set(models.map((m) => m.cat).filter(Boolean))];
  const shown = models.filter((m) => !cat || m.cat === cat);
  // To do: those that wait to be confirmed; those ended within a month and not counted (not those only a link shows).
  const todo = [
    ...models
      .filter((m) => m.sum.unsure)
      .slice(0, 3)
      .map((m) => ({ m, kind: "check" })),
    ...models
      .filter((m) => !m.heard && m.e.scope !== "link" && over(m.e) && Date.now() - endOf(m.e) < 30 * DAY)
      .slice(0, 3)
      .map((m) => ({ m, kind: "hear" })),
  ].slice(0, 3);
  const choose = (view: "wall" | "table") => (): void => void setPref("view", view).catch((x: unknown) => toast(said(x), true));
  return (
    <>
      {err ? <p className="ec-say bad">{err}</p> : null}
      {todo.length ? (
        <div className="ec-todo">
          {todo.map(({ m, kind }) => (
            <a
              key={kind + m.e.id}
              className={`ec-todo-c${kind === "check" ? " check" : ""}`}
              href={`/echo/e/${m.e.id}${kind === "check" ? "/check" : "/listen"}`}
            >
              <span>
                <b>{m.e.title}</b>
                <span>{mdLabel(wall(m.e.start, m.e.tz))}</span>
              </span>
              {/* pol: one primary per screen; these are the same step on several events, so none is the primary */}
              {kind === "check" ? (
                <Tag tone="warn">{t("待确认 {n}", { n: m.sum.unsure })}</Tag>
              ) : (
                <span className="ec-btn">{t("开始统计")}</span>
              )}
            </a>
          ))}
        </div>
      ) : null}
      <div className="ec-tools">
        {cats.length ? (
          // biome-ignore lint/a11y/useSemanticElements: a segmented control, as on the rest of the page; a fieldset would bring its own frame
          <div className="ec-seg" role="group" aria-label={t("类别")}>
            {["", ...cats].map((x) => (
              <button key={x || "all"} type="button" className={x === cat ? "on" : ""} aria-pressed={x === cat} onClick={() => setCat(x)}>
                {x || t("全部")}
              </button>
            ))}
          </div>
        ) : null}
        <span className="grow" />
        {/* biome-ignore lint/a11y/useSemanticElements: a segmented control (see above) */}
        <div className="ec-seg" role="group" aria-label={t("视图")}>
          <button type="button" className={look === "wall" ? "on" : ""} aria-pressed={look === "wall"} onClick={choose("wall")}>
            {t("剧场")}
          </button>
          <button type="button" className={look === "table" ? "on" : ""} aria-pressed={look === "table"} onClick={choose("table")}>
            {t("表格")}
          </button>
        </div>
      </div>
      {!models.length ? (
        <p className="ec-none">{t("暂无活动")}</p>
      ) : look === "wall" ? (
        <div className="ec-wall">
          {shown.map((m) => (
            <Cell key={m.e.id} m={m} t={t} />
          ))}
        </div>
      ) : (
        <Table shown={shown} cat={cat} t={t} />
      )}
    </>
  );
}

/** One event on the wall. */
function Cell({ m, t }: { readonly m: EchoTheatre; readonly t: T }): ReactNode {
  const [mark, tone] = markOf(t, m);
  // pol: an event never counted, with no seats and nothing said in the city, has nothing to draw: one plain 未统计
  // where the theatre would be, no empty arc, no zeros or dashes. Numbers are shown when there are some.
  const blank = !m.heard && !m.seats.n && !m.pts.length;
  const nums = m.heard
    ? [
        t("签到人数 {n}", { n: fmt.number(m.seats.came) }),
        t("提及 {n}", { n: fmt.number(m.sum.items) }),
        t("互动 {n}", { n: fmt.number(m.sum.eng) }),
      ]
    : m.seats.came
      ? [t("签到人数 {n}", { n: fmt.number(m.seats.came) })]
      : [];
  return (
    <a className="ec-cell" href={`/echo/e/${m.e.id}`}>
      <span className="ec-cell-th">
        {blank ? (
          <span className="ec-th-none" style={{ width: GEO.wall.w, height: GEO.wall.h }}>
            {mark}
          </span>
        ) : (
          <Mini m={m} g={GEO.wall} label={m.e.title} />
        )}
      </span>
      <span className="ec-cell-h">
        <span>{mdLabel(wall(m.e.start, m.e.tz))}</span>
        {blank ? null : <Tag tone={tone}>{mark}</Tag>}
      </span>
      <b className="ec-cell-t">{m.e.title}</b>
      {nums.length ? (
        <span className="ec-cell-n">
          {nums.map((x) => (
            <span key={x}>{x}</span>
          ))}
        </span>
      ) : null}
    </a>
  );
}
