// 现场's page. /live lists the events under way and about to start; /live/<event>
// is the first page, 写 (everyone's thoughts, liked, and one to write);
// /live/<event>/all the second, 全场 (the seats, the views, what the room
// agrees on). Everyone has the same two pages; those who moderate the event
// also have 隐藏 on each thought, and 已隐藏 at the foot.
//
// The first page is ink only; colour marks only the views (the seats, each
// view's bar, the small strip on the 全场 key). What people wrote is on slips
// in a brush face; the interface and what was summarised are in the plain
// one (live.css). V0.2's markup and class names.
//
// Every component here is given props and nothing else: the model's source
// and the time as hooks (useLive, useNow), the standard kit (useApps,
// useName, toast), the actions, and `t` for 现场's words. While an event's
// room is shown the page tells the plugin (follow), which keeps its summary
// fresh (index.ts).

import { fmt } from "@pol/ui/helpers";
import { PageBar } from "@pol/ui-kit/page-bar";
import { ChevronDown, ChevronRight, ChevronUp } from "lucide-react";
import { type FormEvent, type ReactNode, useEffect, useState } from "react";
import { type LiveEvent, type Room, type RoomView, SAY_MAX } from "../model.ts";
import type { LivePageProps, LiveProps, T } from "./face.ts";
import { going, isHost, listed, moderates, over } from "./lib/ev.ts";
import { slotClass } from "./lib/seats.ts";
import { Back, Mini, Off, type Run, runner, Seats, Slip } from "./parts.tsx";
import "@pol/ui-kit/kiln.css";
import "./live.css";

// pol: an event's id is its ref (<host DID>~<key>), not V0.2's 64-hex fingerprint.
const ID = /^[^/~]+~[^/]+$/;
const hhmm = (e: LiveEvent, at: number): string => fmt.clock(at, e.tz);
/** What an action threw, already in the person's words (withSaid). */
const said = (x: unknown): string => (x instanceof Error ? x.message : String(x));

export function LivePage(props: LivePageProps): ReactNode {
  const { sub, useLive, follow, t } = props;
  const [head = "", rest] = (sub ?? "").split("/");
  const id = ID.test(head) ? head : "";
  // V0.2's 我在哪 (/where) is the whole room now.
  const all = rest === "all" || rest === "where";
  const e = useLive((l) => (id ? l.events.get(id) : undefined));
  const room = useLive((l) => (id ? l.rooms.get(id) : undefined));
  const read = useLive((l) => l.read);
  // Whichever page of a room is open, its summary is kept fresh (V0.2's watch).
  const shown = e?.live ? e.id : "";
  useEffect(() => (shown ? follow(shown) : undefined), [shown, follow]);
  let body: ReactNode;
  if (!id) body = <Picker {...props} />;
  else if (!e || !room)
    body = (
      <div className="lv">
        <header className="lv-bar">
          <Back href="/live" t={t} />
        </header>
        <p className="lv-empty">{read ? t("未找到活动") : t("正在查找活动…")}</p>
      </div>
    );
  else if (!e.live)
    body = (
      <div className="lv">
        <header className="lv-bar">
          <Back href={`/events/${e.id}`} t={t} />
        </header>
        <p className="lv-empty">{t("本场活动未开启现场")}</p>
      </div>
    );
  else body = all ? <All {...props} e={e} room={room} /> : <Write {...props} e={e} room={room} />;
  return <div className="frame lv-frame">{body}</div>;
}

/* ---------- No event in the address: those under way now, and those about to start ---------- */
function Picker({ useLive, useNow, useApps, renderFactorySlot, go, t }: LiveProps): ReactNode {
  const now = useNow((n) => n);
  const me = useLive((l) => l.me);
  const city = useLive((l) => l.city);
  const events = useLive((l) => l.events);
  const settled = useLive((l) => l.settled);
  const title = useApps((apps) => apps.find((a) => a.name === "live")?.title ?? "live");
  const plain = <PageBar title={title} picture={null} back={{ label: t("返回桌面"), go: () => go("/") }} />;
  const bar = renderFactorySlot("city.bar", { title, picture: { app: { icon: "p-bema", color: "ink" } } }, { fallback: plain });
  const line = renderFactorySlot("city.line", {});
  // On this city's calendar: a visitor sees the public ones, residents those for the city too (as 活动, 档案馆, 护照).
  const list = [...events.values()]
    .filter(
      (e) =>
        !!e.live &&
        going(e, now) &&
        (moderates(e, me) ||
          e.going.has(me) ||
          e.here.has(me) ||
          (city.id !== "" && e.polis === city.id && listed(e) && (e.scope === "public" || (e.scope === "polis" && city.resident)))),
    )
    .sort((a, b) => a.start - b.start);
  return (
    <div className="lv">
      {bar}
      {line}
      <div className="lv-list">
        {list.length ? (
          list.map((e) => (
            <a key={e.id} className="lv-card" href={`/live/${e.id}`}>
              <span className="lv-card-t">
                <b>{e.title || t("未命名")}</b>
                <span>
                  {hhmm(e, e.start)}
                  {e.place ? ` · ${e.place}` : ""}
                </span>
              </span>
              {isHost(e, me) ? <span className="lv-tag">{t("主办", { $ctx: "小标记：我在这一场的角色" })}</span> : null}
              <ChevronRight size={18} aria-hidden="true" />
            </a>
          ))
        ) : (
          <p className="lv-empty">{settled ? t("当前没有进行中的活动") : t("正在载入…")}</p>
        )}
      </div>
    </div>
  );
}

type RoomProps = LivePageProps & { readonly e: LiveEvent; readonly room: Room };

const PAGE = 100;

/* ---------- The first page: 写 ---------- */
function Write(props: RoomProps): ReactNode {
  const { e, room, useLive, useNow, useCity, useName, useStore, actions, like, hide, restore, toast, t } = props;
  const me = useLive((l) => l.me);
  const resident = useLive((l) => l.city.resident);
  // A closed city (zumind 0184) can be viewed and not changed: its rooms read as rooms that are over, and nothing is restored.
  const closed = useCity((c) => c.closed !== undefined);
  const past = useNow((n) => over(e, n));
  const ended = past || closed;
  const mod = moderates(e, me);
  const peek = useStore((s) => s.peekHidden[e.id] ?? false);
  const [shown, setShown] = useState(PAGE);
  const run = runner(toast);
  const hidden = mod ? room.hidden : [];
  return (
    <div className="lv lv-p1">
      <header className="lv-bar">
        <Back href={`/events/${e.id}`} t={t} />
        <span className="lv-sp" />
        <a className="lv-btn lv-all" href={`/live/${e.id}/all`}>
          {room.view ? <Mini placed={room.placed} /> : null}
          {t("全场")}
          <ChevronRight size={18} aria-hidden="true" />
        </a>
      </header>
      <h1 className="lv-ev" dir="auto">
        {e.title || t("未命名")}
      </h1>
      {/* pol: only those who may write here get the slip to write on (residents) */}
      {past || !resident ? null : closed ? <p className="lv-empty">{t("这座城已关闭，不能再写想法。")}</p> : <Compose {...props} />}
      <main className="lv-main">
        {room.open.length ? (
          <ul className="lv-feed">
            {room.open.slice(0, shown).map((a) => (
              <Slip
                key={a.id}
                a={a}
                me={me}
                ended={ended}
                mod={mod}
                onLike={(on) => run(() => like(e.id, a.id, on))}
                onHide={run(() => hide(e.id, a.id))}
                useName={useName}
                t={t}
              />
            ))}
          </ul>
        ) : (
          <p className="lv-empty">{t("暂无想法")}</p>
        )}
        {room.open.length > shown ? (
          <div className="lv-shown">
            <button type="button" className="lv-btn quiet sm" onClick={() => setShown(shown + PAGE)}>
              {t("再显示 {n} 条", { n: Math.min(PAGE, room.open.length - shown) })}
            </button>
          </div>
        ) : null}
        {hidden.length ? (
          <section className="lv-hid">
            <div className="lv-hid-h">
              <span>{t("已隐藏 {n} 条", { n: hidden.length })}</span>
              <button type="button" className="lv-btn quiet sm" aria-expanded={peek} onClick={() => actions.togglePeekHidden(e.id)}>
                {peek ? t("收起") : t("查看")}
              </button>
            </div>
            {peek ? (
              <ul className="lv-feed">
                {hidden.map((a) => (
                  <Hidden
                    key={a.id}
                    by={a.by}
                    text={a.text}
                    onRestore={closed ? undefined : run(() => restore(e.id, a.id))}
                    useName={useName}
                    t={t}
                  />
                ))}
              </ul>
            ) : null}
          </section>
        ) : null}
      </main>
    </div>
  );
}

/** A hidden thought, dimmed, with 恢复 where it can still be restored. */
function Hidden({
  by,
  text,
  onRestore,
  useName,
  t,
}: {
  readonly by: string;
  readonly text: string;
  readonly onRestore: (() => void) | undefined;
  readonly useName: LiveProps["useName"];
  readonly t: T;
}): ReactNode {
  const name = useName(by);
  return (
    <li className="lv-slip dim">
      <p dir="auto">{text}</p>
      <div className="lv-by">
        <span>{name}</span>
        {onRestore ? (
          <span className="lv-rt">
            <button type="button" className="lv-btn quiet sm" onClick={onRestore}>
              {t("恢复")}
            </button>
          </span>
        ) : null}
      </div>
    </li>
  );
}

/**
 * Writing one: a blank slip. Narrow, it sits on the bottom edge, one line, and opens upward when entered (发布); wide,
 * it is open at the top. pol: every thought is under the writer's name; V0.2's 匿名 / 署名 is left out until pol has an
 * alias per event.
 */
function Compose({ e, say, toast, t, useStore, actions }: RoomProps): ReactNode {
  const text = useStore((s) => s.drafts[e.id] ?? "");
  const [focus, setFocus] = useState(false);
  const [busy, setBusy] = useState(false);
  const send = async (ev: FormEvent): Promise<void> => {
    ev.preventDefault();
    if (!text.trim() || busy) return;
    setBusy(true);
    try {
      await say(e.id, text);
      actions.setDraft(e.id, "");
    } catch (x) {
      toast(said(x), true);
    }
    setBusy(false);
  };
  return (
    <form
      className={`lv-dock${focus || text ? " open" : ""}`}
      onSubmit={send}
      onFocus={() => setFocus(true)}
      onBlur={(ev) => {
        if (!ev.currentTarget.contains(ev.relatedTarget as Node | null)) setFocus(false);
      }}
    >
      <div className="lv-write">
        <textarea
          className="lv-tx"
          dir="auto"
          rows={1}
          value={text}
          maxLength={SAY_MAX}
          placeholder={t("添加想法")}
          aria-label={t("添加想法")}
          onChange={(ev) => actions.setDraft(e.id, ev.target.value)}
        />
        <div className="lv-line">
          {text.length >= SAY_MAX - 40 ? (
            <span className="lv-r">
              {text.length}/{SAY_MAX}
            </span>
          ) : null}
        </div>
        {/* Pressing it leaves the text in the field: the field keeps the focus (narrow, the slip would close first, and the press would miss). */}
        <button type="submit" className="lv-btn solid lv-go" disabled={busy} onMouseDown={(ev) => ev.preventDefault()}>
          {t("发布")}
        </button>
      </div>
    </form>
  );
}

/* ---------- The second page: 全场 ---------- */

/** How far the summary is: being summarised; how many new thoughts wait for it; how many it rests on, and when. */
function Status({ e, room, t }: { readonly e: LiveEvent; readonly room: Room; readonly t: T }): ReactNode {
  const { view, pending: k } = room;
  const text =
    room.heard === "busy"
      ? t("正在归纳")
      : !view
        ? ""
        : k > 0
          ? t("{k} 条新想法待归纳", { k })
          : t("依据 {n} 条想法归纳，{time} 更新", { n: view.n, time: hhmm(e, view.t) });
  return text ? (
    <p className="lv-ainote" aria-live="polite">
      <span className="lv-ai" aria-hidden="true">
        AI
      </span>
      {text}
    </p>
  ) : null;
}

/**
 * One view: its bar's length is how many lean to it; its name and sentence were summarised, and sit on the ground.
 * Opened, it shows the thoughts it rests on in place (wide, they are always shown).
 */
function ViewCard({
  e,
  v,
  most,
  mine,
  me,
  ended,
  run,
  props,
}: {
  readonly e: LiveEvent;
  readonly v: RoomView;
  readonly most: number;
  readonly mine: boolean;
  readonly me: string;
  readonly ended: boolean;
  readonly run: Run;
  readonly props: LivePageProps;
}): ReactNode {
  const { like, hide, useName, useStore, actions, t } = props;
  const open = useStore((s) => s.openViews[`${e.id}:${v.id}`] ?? false);
  return (
    <section className={`lv-view ${slotClass(v.slot)}${open ? " open" : ""}`}>
      <i className="lv-len" style={{ width: `${most ? Math.max(4, (100 * v.n) / most) : 4}%` }} />
      <button type="button" className="lv-hd" aria-expanded={open} onClick={() => actions.toggleView(e.id, v.id)}>
        <span className="lv-nm" dir="auto">
          {v.name}
        </span>
        <span className="lv-ct">{t("{n} 人", { n: v.n })}</span>
        {mine ? <span className="lv-tag">{t("你", { $ctx: "小标记：我算在这一种观点" })}</span> : null}
        <span className="lv-chev">{open ? <ChevronUp size={18} aria-hidden="true" /> : <ChevronDown size={18} aria-hidden="true" />}</span>
      </button>
      {v.say ? (
        <p className="lv-say" dir="auto">
          {v.say}
        </p>
      ) : null}
      {v.says.length ? (
        <ul className="lv-feed lv-of">
          {v.says.map((a) => (
            <Slip
              key={a.id}
              a={a}
              me={me}
              ended={ended}
              mod={false}
              onLike={(on) => run(() => like(e.id, a.id, on))}
              onHide={run(() => hide(e.id, a.id))}
              useName={useName}
              t={t}
            />
          ))}
        </ul>
      ) : null}
    </section>
  );
}

function All(props: RoomProps): ReactNode {
  const { e, room, useLive, useNow, useCity, useName, like, hide, toast, t } = props;
  const me = useLive((l) => l.me);
  const city = useLive((l) => l.city);
  const ai = useLive((l) => l.ai);
  // In a closed city the thoughts show their likes as a room that is over does: counted, not pressed.
  const closed = useCity((c) => c.closed !== undefined);
  const ended = useNow((n) => over(e, n)) || closed;
  const run = runner(toast);
  const { placed, view, views, agree } = room;
  const most = Math.max(0, ...placed.views.map((x) => x.n));
  return (
    <div className="lv lv-p2">
      <header className="lv-bar">
        <Back href={`/live/${e.id}`} t={t} />
        <span className="lv-tt">
          <b>{t("全场")}</b>
          <span>{t("{n} 人在场", { n: placed.total })}</span>
        </span>
      </header>
      <div className="lv-top">
        <div className="lv-hemibox">
          <Seats placed={placed} view={view} ring t={t} />
          <Status e={e} room={room} t={t} />
          {view ? null : <p className="lv-empty">{t("暂无观点")}</p>}
          {/* The city makes no summary of this room: said where the city's AI is not here, or says it is off. */}
          {view || (ai && room.heard !== "off") ? null : <Off e={e} city={city} ai={ai} t={t} />}
        </div>
        {agree ? (
          <section className="lv-blk">
            <span className="lv-lab">{t("共识")}</span>
            <ul className="lv-feed">
              <Slip
                a={agree}
                me={me}
                ended={ended}
                mod={false}
                onLike={(on) => run(() => like(e.id, agree.id, on))}
                onHide={run(() => hide(e.id, agree.id))}
                useName={useName}
                t={t}
              />
            </ul>
          </section>
        ) : null}
      </div>
      {views.length ? (
        <div className="lv-views" data-n={views.length}>
          {views.map((v) => (
            <ViewCard key={v.id} e={e} v={v} most={most} mine={placed.mine === v.id} me={me} ended={ended} run={run} props={props} />
          ))}
        </div>
      ) : null}
      {view ? (
        <p className="lv-und">
          <i className="lv-dot u" />
          {t("未定 {n} 人", { n: placed.undecided })}
        </p>
      ) : null}
    </div>
  );
}
