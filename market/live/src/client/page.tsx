import { fmt } from "@pol/ui/helpers";
import { PageBar } from "@pol/ui-kit/page-bar";
import { ChevronDown, ChevronRight, ChevronUp } from "lucide-react";
import { type ReactNode, useEffect } from "react";
import type { LiveEvent, Room, RoomView } from "../model.ts";
import { going, isHost, listed, moderates, over } from "../phase.ts";
import { useWhy } from "./compose.tsx";
import type { LivePageProps, LiveProps, RoomProps, T } from "./face.ts";
import { Flow } from "./flow.tsx";
import { slotClass } from "./lib/seats.ts";
import { Back, Off, type Run, runner, Seats, Slip } from "./parts.tsx";
import "@pol/ui-kit/kiln.css";
import "./live.css";

const ID = /^[^/~]+~[^/]+$/;
const hhmm = (e: LiveEvent, at: number): string => fmt.clock(at, e.tz);

export function LivePage(props: LivePageProps): ReactNode {
  const { sub, useLive, follow, t } = props;
  const [head = ""] = (sub ?? "").split("/");
  const id = ID.test(head) ? head : "";
  const e = useLive((l) => (id ? l.events.get(id) : undefined));
  const room = useLive((l) => (id ? l.rooms.get(id) : undefined));
  const read = useLive((l) => l.read);
  const shown = e?.live ? e.id : "";
  useEffect(() => (shown ? follow(shown) : undefined), [shown, follow]);
  let body: ReactNode;
  if (!id) body = <Picker {...props} />;
  else if (!e || !room)
    body = (
      <div className="lv">
        <header className="lv-bar">
          <Back href={props.backTo("/live")} t={t} />
        </header>
        <p className="lv-empty">{read ? t("未找到活动") : t("正在查找活动…")}</p>
      </div>
    );
  else if (!e.live)
    body = (
      <div className="lv">
        <header className="lv-bar">
          <Back href={props.backTo(`/events/${e.id}`)} t={t} />
        </header>
        <p className="lv-empty">{t("本场活动未开启现场")}</p>
      </div>
    );
  else body = <All {...props} e={e} room={room} />;
  return <div className="frame lv-frame">{body}</div>;
}

function Picker({ useLive, useNow, useApps, renderFactorySlot, go, backTo, t }: LiveProps): ReactNode {
  const now = useNow((n) => n);
  const me = useLive((l) => l.me);
  const city = useLive((l) => l.city);
  const events = useLive((l) => l.events);
  const settled = useLive((l) => l.settled);
  const title = useApps((apps) => apps.find((a) => a.name === "live")?.title ?? "live");
  const plain = <PageBar title={title} picture={null} back={{ label: t("返回桌面"), go: () => go(backTo("/")) }} />;
  const bar = renderFactorySlot("city.bar", { title, picture: { app: { icon: "p-bema", color: "ink" } } }, { fallback: plain });
  const line = renderFactorySlot("city.line", {});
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
              {isHost(e, me) ? <span className="lv-tag">{t("发起人")}</span> : null}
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

function ViewCard({
  e,
  v,
  most,
  mine,
  me,
  ended,
  still,
  run,
  props,
}: {
  readonly e: LiveEvent;
  readonly v: RoomView;
  readonly most: number;
  readonly mine: boolean;
  readonly me: string;
  readonly ended: boolean;
  readonly still: boolean;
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
              still={still}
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
  const { e, room, useStore, actions, t } = props;
  const tab = useStore((s) => s.tabs[e.id] ?? "flow");
  return (
    <div className={`lv ${tab === "flow" ? "lv-p3" : "lv-p2"}`}>
      <header className="lv-bar">
        <Back href={props.backTo(`/events/${e.id}`)} t={t} />
        <span className="lv-tt">
          <b dir="auto">{e.title || t("未命名")}</b>
          <span>{t("{n} 人参与 · {m} 人签到", { n: room.placed.people, m: e.here.size })}</span>
        </span>
        <div className="lv-tabs">
          <button type="button" aria-pressed={tab === "flow"} onClick={() => actions.setTab(e.id, "flow")}>
            {t("动态")}
          </button>
          <button type="button" aria-pressed={tab === "views"} onClick={() => actions.setTab(e.id, "views")}>
            {t("观点")}
          </button>
        </div>
      </header>
      {tab === "flow" ? <Flow {...props} /> : <Views {...props} />}
    </div>
  );
}

function Views(props: RoomProps): ReactNode {
  const { e, room, useLive, useNow, useCity, useName, like, hide, toast, t } = props;
  const me = useLive((l) => l.me);
  const city = useLive((l) => l.city);
  const ai = useLive((l) => l.ai);
  const closed = useCity((c) => c.closed !== undefined);
  const ended = useNow((n) => over(e, n)) || closed;
  const still = useWhy(props) !== "";
  const run = runner(toast);
  const { placed, view, views, agree } = room;
  const most = Math.max(0, ...placed.views.map((x) => x.n));
  return (
    <>
      <div className="lv-top">
        <div className="lv-hemibox">
          <Seats placed={placed} view={view} ring t={t} />
          <Status e={e} room={room} t={t} />
          {view ? null : <p className="lv-empty">{t("暂无观点")}</p>}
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
                still={still}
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
            <ViewCard
              key={v.id}
              e={e}
              v={v}
              most={most}
              mine={placed.mine === v.id}
              me={me}
              ended={ended}
              still={still}
              run={run}
              props={props}
            />
          ))}
        </div>
      ) : null}
      {view ? (
        <p className="lv-und">
          <i className="lv-dot u" />
          {t("未定 {n} 人", { n: placed.undecided })}
        </p>
      ) : null}
    </>
  );
}
