// What 现场 puts into other apps' pages, each told the event by the place's
// owner as `sub`: on an event's page, 想法 (events.says), the thoughts a host
// writes before it starts, and 现场 (events.live), the recap once it is over,
// where a host also puts thoughts into the archive (收入档案馆, a sheet); in
// 策展, one line for an event opened there (curate.review). V0.2's markup and
// class names (live.css). Each is given props and nothing else.

import { Sheet } from "@pol/ui-kit/sheet";
import { ChevronRight } from "lucide-react";
import { type ChangeEvent, type FormEvent, type ReactNode, useRef, useState } from "react";
import { type LiveEvent, type Room, SAY_MAX, type Thought } from "../model.ts";
import type { LiveProps } from "./face.ts";
import { after, moderates, over } from "./lib/ev.ts";
import { Mini, SeatsSvg } from "./parts.tsx";
import "./live.css";

/** What an action threw, already in the person's words (withSaid). */
const said = (x: unknown): string => (x instanceof Error ? x.message : String(x));
/** Most liked first; equal ones, the earlier first. */
const byUps = (a: Thought, b: Thought): number => b.ups - a.ups || a.at - b.at;

/* ---------- An event's page, 想法 (events.says): the thoughts a host writes before it ---------- */
export function LiveSays({ sub, useLive, useNow, useCity, seed, hide, toast, t }: LiveProps): ReactNode {
  const id = sub ?? "";
  const e = useLive((l) => l.events.get(id));
  const room = useLive((l) => l.rooms.get(id));
  const me = useLive((l) => l.me);
  const ended = useNow((n) => (e ? over(e, n) : false));
  // A closed city (zumind 0184): the host's thoughts stay, with no × and no field to add one.
  const closed = useCity((c) => c.closed !== undefined);
  // The field is the page's own (what is half written stays as the list is drawn again); read and cleared by its ref.
  const field = useRef<HTMLInputElement>(null);
  const shown = e !== undefined && !!e.live && room !== undefined && moderates(e, me) && !ended;
  const mine = shown ? room.open.filter((x) => moderates(e, x.by)).sort((a, b) => a.at - b.at) : [];
  const add = async (ev: FormEvent): Promise<void> => {
    ev.preventDefault();
    const input = field.current;
    const text = input?.value ?? "";
    if (!e || !input || !text.trim()) return;
    input.value = "";
    try {
      await seed(e.id, text);
    } catch (x) {
      input.value = text;
      toast(said(x), true);
    }
  };
  const drop = (thought: string) => (): void => {
    if (e) void hide(e.id, thought).catch((x: unknown) => toast(said(x), true));
  };
  return (
    <div>
      <div className="lv-seeds" hidden={!shown}>
        <div className="lv-seeds-h">
          <h4 className="ev-sec">{t("想法", { $ctx: "活动页上一格的标题：主办会前写好的几条想法" })}</h4>
          <span data-n="">{mine.length ? String(mine.length) : ""}</span>
        </div>
        <ol data-list="">
          {mine.map((x) => (
            <li key={x.id}>
              <span>{x.text}</span>
              {closed ? null : (
                <button type="button" aria-label={t("移除此条")} data-drop={x.id} onClick={drop(x.id)}>
                  ×
                </button>
              )}
            </li>
          ))}
        </ol>
        {closed ? (
          <p className="lv-sheet-meta">{t("这座城已关闭，不能再写想法。")}</p>
        ) : (
          <form data-add="" onSubmit={add}>
            <input
              ref={field}
              className="field"
              maxLength={SAY_MAX}
              placeholder={t("添加")}
              aria-label={t("添加想法")}
              autoComplete="off"
            />
          </form>
        )}
      </div>
    </div>
  );
}

/* ---------- An event's page, 现场 (events.live): once it is over, the seats, how many thoughts and people, what the room agreed on; a host puts it into the archive here ---------- */
export function LiveRecap(props: LiveProps): ReactNode {
  const { sub, useLive, useNow, useCity, t } = props;
  const id = sub ?? "";
  const e = useLive((l) => l.events.get(id));
  const room = useLive((l) => l.rooms.get(id));
  const me = useLive((l) => l.me);
  // Over by the clock too, with no host pressing 结束: the minute tells.
  const shown = useNow((n) => (e ? after(e, n) : false));
  // A closed city (zumind 0184): the recap stays, and a host can no longer put it into the archive.
  const closed = useCity((c) => c.closed !== undefined);
  const [collecting, setCollecting] = useState(false);
  if (!e?.live || !room || !shown || !room.open.length) return <div />;
  const { placed, agree } = room;
  return (
    <div>
      <section className="lv-recap lv-fill">
        <h4 className="ev-sec">{t("现场")}</h4>
        <a className="lv-recap-c" href={`/live/${e.id}/all`}>
          <span className="lv-recap-st">
            <SeatsSvg placed={placed} />
          </span>
          <span className="lv-recap-t">
            <b>{t("{n} 条想法", { n: room.open.length })}</b>
            <span>{t("{n} 人", { n: placed.total })}</span>
          </span>
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M9 6l6 6-6 6" />
          </svg>
        </a>
        {agree ? (
          <div className="lv-recap-agree">
            <span className="lv-lab">{t("共识")}</span>
            <div className="lv-slip">
              <p dir="auto">{agree.text}</p>
            </div>
          </div>
        ) : null}
        {moderates(e, me) && closed ? (
          <p className="lv-sheet-meta">{t("这座城已关闭，不能再收入档案馆。")}</p>
        ) : moderates(e, me) ? (
          <div className="lv-recap-row">
            <button type="button" className="btn" data-collect="" onClick={() => setCollecting(true)}>
              {t("收入档案馆")}
            </button>
          </div>
        ) : null}
      </section>
      {collecting && !closed ? <Collect {...props} e={e} room={room} close={() => setCollecting(false)} /> : null}
    </div>
  );
}

/**
 * 收入档案馆: pick thoughts to become the event's archive (most liked first, those liked already ticked); with the room's
 * summary, the whole room too.
 */
function Collect({
  e,
  room,
  close,
  collect,
  toast,
  t,
}: LiveProps & { readonly e: LiveEvent; readonly room: Room; readonly close: () => void }): ReactNode {
  const list = [...room.open].sort(byUps);
  const { view } = room;
  const [picked, setPicked] = useState<ReadonlySet<string>>(
    () => new Set([...(view ? ["map"] : []), ...list.filter((a) => a.ups > 0).map((a) => a.id)]),
  );
  const [err, setErr] = useState("");
  const tick =
    (key: string) =>
    (ev: ChangeEvent<HTMLInputElement>): void => {
      const on = ev.target.checked;
      setPicked((was) => {
        const next = new Set(was);
        if (on) next.add(key);
        else next.delete(key);
        return next;
      });
    };
  const take = async (): Promise<void> => {
    const ids = list.filter((a) => picked.has(a.id)).map((a) => a.id);
    const map = view !== null && picked.has("map");
    if (!ids.length && !map) {
      setErr(t("至少选择一项"));
      return;
    }
    try {
      const n = await collect(e.id, ids, map);
      close();
      toast(t("已收入档案馆 {n} 件", { n }));
    } catch (x) {
      setErr(said(x));
    }
  };
  return (
    <Sheet
      open
      onOpenChange={(on) => {
        if (!on) close();
      }}
      title={t("收入档案馆")}
      closeLabel={t("关闭")}
      {...(err ? { error: err } : {})}
    >
      {view ? (
        <ul className="lv-pick">
          <li>
            <label>
              <input type="checkbox" value="map" checked={picked.has("map")} onChange={tick("map")} />
              <span>{t("全场")}</span>
              <span className="lv-sheet-meta">{t("{n} 人 · {k} 种观点", { n: room.placed.total, k: view.views.length })}</span>
            </label>
          </li>
        </ul>
      ) : null}
      {list.length ? (
        <ul className="lv-pick">
          {list.map((a) => (
            <li key={a.id}>
              <label>
                <input type="checkbox" value={a.id} checked={picked.has(a.id)} onChange={tick(a.id)} />
                <span>{a.text}</span>
                <span className="lv-sheet-meta">{t("{n} 个赞", { n: a.ups })}</span>
              </label>
            </li>
          ))}
        </ul>
      ) : (
        <p className="lv-sheet-meta">{t("暂无想法")}</p>
      )}
      <div className="lv-sheet-acts">
        {list.length ? (
          <button type="button" className="lv-sheet-btn primary" onClick={() => void take()}>
            {t("收入")}
          </button>
        ) : null}
        <button type="button" className="lv-sheet-btn" onClick={close}>
          {t("取消")}
        </button>
      </div>
      <p className="lv-sheet-meta">{t("发送至本场活动", { $key: true })}</p>
    </Sheet>
  );
}

/* ---------- 策展, one event opened (curate.review): the small strip, how many thoughts and people, what the room agreed on; it leads to 全场. Nothing for an event with no thoughts ---------- */
export function LiveReview({ sub, useLive, t }: LiveProps): ReactNode {
  const id = sub ?? "";
  const e = useLive((l) => l.events.get(id));
  const room = useLive((l) => l.rooms.get(id));
  if (!e || !room?.open.length) return null;
  const { view, placed, agree } = room;
  return (
    <div className="lv-fill lv-cu">
      <dl className="cu-dl">
        <dt>{t("现场")}</dt>
        <dd>
          <a className="lv-cu-a" href={`/live/${e.id}/all`}>
            {view ? <Mini placed={placed} /> : null}
            <span>{t("{n} 条想法，{k} 人", { n: room.open.length, k: placed.total })}</span>
            <ChevronRight size={18} aria-hidden="true" />
          </a>
        </dd>
        {agree ? (
          <>
            <dt>{t("共识")}</dt>
            <dd className="lv-cu-agree" dir="auto">
              {agree.text}
            </dd>
          </>
        ) : null}
      </dl>
    </div>
  );
}
