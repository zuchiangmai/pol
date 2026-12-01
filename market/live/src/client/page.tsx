import { PageBar } from "@pol/ui-kit/page-bar";
import { toneClass } from "@pol/ui-kit/tone";
import { ChartPie, ChevronRight, MessagesSquare, ThumbsUp } from "lucide-react";
import { type ReactNode, useEffect } from "react";
import type { Thought } from "../model.ts";
import { going, isHost, listed, moderates } from "../phase.ts";
import type { LivePageProps, LiveProps, RoomProps, T } from "./face.ts";
import { Flow } from "./flow.tsx";
import { Arc, Back, clockOf, Legend } from "./parts.tsx";
import { Views } from "./views.tsx";
import "@pol/ui-kit/kiln.css";
import "./live.css";

const ID = /^[^/~]+~[^/]+$/;
const BEST_FROM = 8;
const LV = `lv ${toneClass("warm")}`;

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
      <div className={LV}>
        <header className="lv-bar">
          <Back href={props.backTo("/live")} t={t} />
        </header>
        <p className="lv-empty">{read ? t("未找到活动") : t("正在查找活动…")}</p>
      </div>
    );
  else if (!e.live)
    body = (
      <div className={LV}>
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
          e.amGoing ||
          e.amHere ||
          (city.id !== "" && e.polis === city.id && listed(e) && (e.scope === "public" || (e.scope === "polis" && city.resident)))),
    )
    .sort((a, b) => a.start - b.start);
  return (
    <div className={LV}>
      {bar}
      {line}
      <div className="lv-list">
        {list.length ? (
          list.map((e) => (
            <a key={e.id} className="lv-card" href={`/live/${e.id}`}>
              <span className="lv-card-t">
                <b>{e.title || t("未命名")}</b>
                <span>
                  {clockOf(e, e.start)}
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

function All(props: RoomProps): ReactNode {
  const { e, room, useStore, actions, t } = props;
  const tab = useStore((s) => s.tabs[e.id] ?? "flow");
  return (
    <div className={`${LV} ${tab === "flow" ? "lv-p3" : "lv-p2"}`}>
      <header className="lv-bar">
        <Back href={props.backTo(`/events/${e.id}`)} t={t} />
        <span className="lv-tt">
          <b dir="auto">{e.title || t("未命名")}</b>
          <span>{t("{m} 人签到 · {n} 人发言或点赞", { n: room.placed.people, m: e.here })}</span>
        </span>
        <fieldset className="lv-tabs" aria-label={t("现场")}>
          <button type="button" aria-pressed={tab === "flow"} onClick={() => actions.setTab(e.id, "flow")}>
            <MessagesSquare size={16} aria-hidden="true" />
            {t("想法", { $ctx: "现场页签：全场的想法时间线" })}
          </button>
          <button type="button" aria-pressed={tab === "views"} onClick={() => actions.setTab(e.id, "views")}>
            <ChartPie size={16} aria-hidden="true" />
            {t("观点")}
          </button>
        </fieldset>
      </header>
      {tab === "flow" ? (
        <div className="lv-room">
          <Flow {...props} />
          <Side {...props} />
        </div>
      ) : (
        <Views {...props} />
      )}
    </div>
  );
}

const liked = (flow: readonly Thought[]): Thought | undefined =>
  flow.length < BEST_FROM
    ? undefined
    : flow.reduce<Thought | undefined>((best, x) => (x.ups > 0 && (!best || x.ups > best.ups) ? x : best), undefined);

function Side(props: RoomProps): ReactNode {
  const { e, room, useName, actions, t } = props;
  const { placed, view, flow } = room;
  const top = liked(flow);
  return (
    <aside className="lv-side" aria-label={t("现场")}>
      <section className="lv-card2">
        <h2 className="lv-h">{t("现场")}</h2>
        <dl className="lv-stats">
          <div>
            <dt>{t("想法", { $ctx: "统计：现场一共写了几条想法" })}</dt>
            <dd>{flow.length}</dd>
          </div>
          <div>
            <dt>{t("参与", { $ctx: "统计：现场有几个人写过或赞过" })}</dt>
            <dd>{placed.people}</dd>
          </div>
          <div>
            <dt>{t("签到", { $ctx: "统计：活动有几个人签到" })}</dt>
            <dd>{e.here}</dd>
          </div>
        </dl>
      </section>
      {view && placed.total ? (
        <section className="lv-card2">
          <h2 className="lv-h">{t("观点")}</h2>
          <Arc placed={placed} view={view} t={t} />
          <Legend placed={placed} view={view} t={t} />
          <button type="button" className="lv-more" onClick={() => actions.setTab(e.id, "views")}>
            {t("查看观点")}
            <ChevronRight size={16} aria-hidden="true" />
          </button>
        </section>
      ) : null}
      {top ? <Top a={top} useName={useName} t={t} /> : null}
    </aside>
  );
}

function Top({ a, useName, t }: { readonly a: Thought; readonly useName: LiveProps["useName"]; readonly t: T }): ReactNode {
  const name = useName(a.by);
  return (
    <section className="lv-card2 lv-best">
      <h2 className="lv-h">{t("最多赞", { $ctx: "现场侧栏：赞最多的一条想法" })}</h2>
      <blockquote dir="auto">{a.text}</blockquote>
      <p className="lv-best-by">
        <span dir="auto">{name}</span>
        <span className="lv-best-n">
          <ThumbsUp size={14} aria-hidden="true" />
          {a.ups}
        </span>
      </p>
    </section>
  );
}
