import { fmt } from "@pol/ui/helpers";
import { PageBar } from "@pol/ui-kit/page-bar";
import { ChartPie, ChevronDown, ChevronRight, ChevronUp, MessagesSquare, ThumbsUp } from "lucide-react";
import { type ReactNode, useEffect } from "react";
import type { LiveEvent, Room, RoomView, Thought } from "../model.ts";
import { going, isHost, listed, moderates, over } from "../phase.ts";
import { MIN_VOICES } from "../summary.ts";
import { useWhy } from "./compose.tsx";
import type { LivePageProps, LiveProps, RoomProps, T } from "./face.ts";
import { Flow } from "./flow.tsx";
import { slotClass } from "./lib/seats.ts";
import { Arc, Back, Legend, Off, quoteOf, type Run, runner, Slip, type Thread } from "./parts.tsx";
import "@pol/ui-kit/kiln.css";
import "./live.css";

const ID = /^[^/~]+~[^/]+$/;
const BEST_FROM = 8;
const hhmm = (e: LiveEvent, at: number): string => (Number.isNaN(new Date(at).getTime()) ? "" : fmt.clock(at, e.tz));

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
          e.amGoing ||
          e.amHere ||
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
          : hhmm(e, view.t)
            ? t("依据 {n} 条想法归纳，{time} 更新", { n: view.n, time: hhmm(e, view.t) })
            : t("依据 {n} 条想法归纳", { n: view.n });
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
  thread,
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
  readonly thread: (a: Thought) => Thread;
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
        <span className="lv-ct">{t("{n} 条想法 · {k} 人", { n: v.says.length, k: v.n })}</span>
        {mine ? <span className="lv-tag">{t("你", { $ctx: "小标记：我算在这一种观点" })}</span> : null}
        <span className="lv-chev">{open ? <ChevronUp size={18} aria-hidden="true" /> : <ChevronDown size={18} aria-hidden="true" />}</span>
      </button>
      {v.say ? (
        <p className="lv-say" dir="auto">
          {v.say}
        </p>
      ) : null}
      {v.says.length ? (
        <ul className="lv-feed lv-stack lv-of">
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
              {...thread(a)}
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
          <span>{t("{n} 人参与 · {m} 人签到", { n: room.placed.people, m: e.here })}</span>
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

function Views(props: RoomProps): ReactNode {
  const { e, room, useLive, useNow, useCity, useName, like, hide, toast, actions, t } = props;
  const me = useLive((l) => l.me);
  const city = useLive((l) => l.city);
  const ai = useLive((l) => l.ai);
  const closed = useCity((c) => c.closed !== undefined);
  const ended = useNow((n) => over(e, n)) || closed;
  const still = useWhy(props) !== "";
  const run = runner(toast);
  const { placed, view, views, agree } = room;
  const most = Math.max(0, ...placed.views.map((x) => x.n));
  const byId = new Map(room.flow.map((x) => [x.id, x]));
  const toFlow = (id: string, answer: boolean) => (): void => {
    if (answer) actions.setReply(e.id, id);
    actions.setAim(e.id, id);
    actions.setTab(e.id, "flow");
  };
  const thread = (a: Thought): Thread => ({
    onDiffer: toFlow(a.id, true),
    quote: quoteOf(byId, a),
    onQuote: a.re === undefined ? undefined : toFlow(a.re, false),
  });
  return (
    <>
      <div className="lv-top">
        <div className="lv-hemibox">
          {placed.total ? (
            <>
              <Arc placed={placed} view={view} t={t} />
              {view ? <Legend placed={placed} view={view} t={t} /> : null}
            </>
          ) : null}
          <Status e={e} room={room} t={t} />
          {views.length === 1 ? <p className="lv-ainote">{t("目前大家看法一致")}</p> : null}
          {view ? (
            <p className="lv-ainote lv-how">{t("每人按自己写的和赞过的想法，算进其中最多的一种观点；发起人写的是话题，不算立场")}</p>
          ) : null}
          {views.length > 0 ? null : (
            <p className="lv-empty">
              {ai && room.heard !== "off" && room.voices < MIN_VOICES
                ? t("已有 {n} 人发表看法，再有 {m} 人就开始归纳观点", { n: room.voices, m: MIN_VOICES - room.voices })
                : !view && ai && room.heard === "idle" && !moderates(e, me)
                  ? t("等发起人或审核人打开现场后开始归纳")
                  : t("暂无观点")}
            </p>
          )}
          {view || (ai && room.heard !== "off") ? null : <Off e={e} city={city} ai={ai} t={t} />}
        </div>
        {agree ? (
          <section className="lv-blk">
            <span className="lv-lab">{t("共识")}</span>
            <ul className="lv-feed lv-stack">
              <Slip
                a={agree}
                me={me}
                ended={ended}
                still={still}
                mod={false}
                onLike={(on) => run(() => like(e.id, agree.id, on))}
                onHide={run(() => hide(e.id, agree.id))}
                {...thread(agree)}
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
              thread={thread}
              props={props}
            />
          ))}
        </div>
      ) : null}
      {room.loose.length || room.off.length ? (
        <div className="lv-rests">
          <Rest
            label={t("未归类", { $ctx: "现场观点页：有立场但归不进任何一种观点的想法" })}
            says={room.loose}
            {...{ e, me, ended, still, run, thread, props }}
          />
          <Rest label={t("提问与闲聊")} says={room.off} {...{ e, me, ended, still, run, thread, props }} />
        </div>
      ) : null}
    </>
  );
}

function Rest({
  label,
  says,
  e,
  me,
  ended,
  still,
  run,
  thread,
  props,
}: {
  readonly label: string;
  readonly says: readonly Thought[];
  readonly e: LiveEvent;
  readonly me: string;
  readonly ended: boolean;
  readonly still: boolean;
  readonly run: Run;
  readonly thread: (a: Thought) => Thread;
  readonly props: LivePageProps;
}): ReactNode {
  const { like, hide, useName, t } = props;
  if (!says.length) return null;
  return (
    <details className="lv-rest">
      <summary>
        <span>{label}</span>
        <span className="lv-ct">{t("{n} 条", { n: says.length })}</span>
        <ChevronDown size={16} aria-hidden="true" />
      </summary>
      <ul className="lv-feed lv-stack">
        {says.map((a) => (
          <Slip
            key={a.id}
            a={a}
            me={me}
            ended={ended}
            still={still}
            mod={false}
            onLike={(on) => run(() => like(e.id, a.id, on))}
            onHide={run(() => hide(e.id, a.id))}
            {...thread(a)}
            useName={useName}
            t={t}
          />
        ))}
      </ul>
    </details>
  );
}
