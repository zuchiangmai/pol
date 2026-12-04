import { fmt } from "@pol/ui/helpers";
import { Popover, PopoverContent, PopoverTrigger } from "@pol/ui-kit/popover";
import { Bubbles, ChartPie, ChevronLeft, CircleHelp, Heart, Hourglass, LayoutDashboard, MessageCircle, PenLine } from "lucide-react";
import { type CSSProperties, type ReactNode, useState } from "react";
import { type LiveEvent, type Room, type RoomView, type Thought, UNDECIDED } from "../model.ts";
import { moderates } from "../phase.ts";
import { AUTHORS_MIN, MIN_VOICES } from "../summary.ts";
import { Compose, useWhy } from "./compose.tsx";
import type { LiveProps, RoomProps, T } from "./face.ts";
import { type Bubble, cloud, NARROW, WIDE } from "./lib/bubbles.ts";
import { slotClass } from "./lib/seats.ts";
import { answersOf, leaners, ranked, stance, thinking, tops, voiced } from "./lib/views.ts";
import { Faces, Foot, type Lean, Note, type NoteActs } from "./note.tsx";
import { clockOf, type Marking, markingOf, Off, Picking, quoteOf, runner } from "./parts.tsx";
import type { Mode, Open } from "./store.ts";

const PAGE = 20;
const QUOTED = 0.6;
const round = (x: number): number => Math.round(x * 100) / 100;

interface Deck {
  readonly props: RoomProps;
  readonly me: string;
  readonly why: string;
  readonly replying: string;
  readonly byId: ReadonlyMap<string, Thought>;
  readonly answers: ReadonlyMap<string, readonly Thought[]>;
  readonly leans: ReadonlyMap<number, Lean>;
  readonly actsOf: (a: Thought) => NoteActs;
  readonly toFlow: (id: string) => () => void;
}

function Status({ e, room, t }: { readonly e: LiveEvent; readonly room: Room; readonly t: T }): ReactNode {
  const { view, pending: k } = room;
  const time = view ? clockOf(e, view.t) : "";
  const text =
    room.heard === "busy"
      ? t("正在归纳")
      : !view
        ? ""
        : k > 0
          ? t("{k} 条新想法待归纳", { k })
          : time
            ? t("依据 {n} 条想法归纳，{time} 更新", { n: view.n, time })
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

function How({ t }: { readonly t: T }): ReactNode {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button type="button" className="lv-how">
          <CircleHelp size={14} aria-hidden="true" />
          {t("怎么算的")}
        </button>
      </PopoverTrigger>
      <PopoverContent tone="warm" className="lv-how-pop">
        <p>
          {t("AI 读全场的想法，把主张相同的归成一种观点：至少 {n} 人写下有立场的想法才开始归纳，每种观点至少有 {k} 人写过", {
            n: MIN_VOICES,
            k: AUTHORS_MIN,
          })}
        </p>
        <p>{t("每人只算进一种观点：看你写的想法大多在哪一种，写得一样多再看你赞的；只赞没写的，按赞的算")}</p>
        <p>{t("提问、闲聊和发起人的话题不算立场；有立场但还归不进的放在「未归类」，攒够了会归纳出新的观点")}</p>
        <p>{t("「大家都认同」的那条，要有至少两种观点的人写过或赞过")}</p>
      </PopoverContent>
    </Popover>
  );
}

function Head({
  title,
  e,
  room,
  t,
  children,
}: {
  readonly title: string;
  readonly e: LiveEvent;
  readonly room: Room;
  readonly t: T;
  readonly children?: ReactNode;
}): ReactNode {
  return (
    <div className="lv-vhead">
      <div className="lv-vbig">
        <h2>{title}</h2>
        <div className="lv-vmeta">
          <Status e={e} room={room} t={t} />
          <How t={t} />
        </div>
      </div>
      {children}
    </div>
  );
}

function Notes({
  says,
  deck,
  own,
  shape,
  tint = "",
}: {
  readonly says: readonly Thought[];
  readonly deck: Deck;
  readonly own?: number;
  readonly shape: "column" | "masonry";
  readonly tint?: string;
}): ReactNode {
  const [shown, setShown] = useState(PAGE);
  const { props, me, why, replying, byId, answers, leans, actsOf, toFlow } = deck;
  const { room, useName, t } = props;
  const within = new Set(says.map((x) => x.id));
  const more = says.length - Math.min(says.length, shown);
  const leanOf = (by: string): Lean | undefined => {
    const at = room.placed.of.get(by);
    return at === undefined || at === own ? undefined : leans.get(at);
  };
  return (
    <>
      <ul className={`lv-notes ${shape}${tint ? ` ${tint}` : ""}`}>
        {says.slice(0, shown).map((a) => (
          <Note
            key={a.id}
            a={a}
            me={me}
            still={why !== ""}
            quote={a.re === undefined || within.has(a.re) ? undefined : quoteOf(byId, a)}
            onQuote={a.re === undefined ? undefined : toFlow(a.re)}
            answers={answers.get(a.id) ?? []}
            leanOf={leanOf}
            {...actsOf(a)}
            useName={useName}
            t={t}
          >
            {replying === a.id && !why ? <Compose {...props} re={a} /> : null}
          </Note>
        ))}
      </ul>
      {more > 0 ? (
        <div className="lv-earlier">
          <button type="button" className="lv-btn quiet sm" onClick={() => setShown(shown + PAGE)}>
            {t("再看 {n} 条", { n: Math.min(PAGE, more) })}
          </button>
        </div>
      ) : null}
    </>
  );
}

function Agree({ a, deck }: { readonly a: Thought; readonly deck: Deck }): ReactNode {
  const { props, me, why, replying, actsOf } = deck;
  const { useName, t } = props;
  return (
    <section className="lv-agree" aria-label={t("大家都认同")}>
      <span className="lv-agree-k" aria-hidden="true">
        <Heart size={16} />
      </span>
      <div className="lv-agree-b">
        <h3>{t("大家都认同")}</h3>
        <p dir="auto">{a.text}</p>
        <Foot a={a} me={me} still={why !== ""} {...actsOf(a)} useName={useName} t={t} />
        {replying === a.id && !why ? <Compose {...props} re={a} /> : null}
      </div>
    </section>
  );
}

function Cloud({ room, onOpen, t }: { readonly room: Room; readonly onOpen: (open: Open) => void; readonly t: T }): ReactNode {
  const { views, placed } = room;
  const items: Bubble<number | typeof UNDECIDED>[] = [
    ...views.map((v) => ({ key: v.id, n: v.n })),
    { key: UNDECIDED, n: thinking(room), quiet: true },
  ];
  const narrow = cloud(items, NARROW);
  const wide = cloud(items, WIDE);
  if (!narrow.spots.length) return null;
  const top = Math.max(0, ...views.map((v) => v.n));
  const person = t("人", { $ctx: "Large text in a bubble: follows the number of people" });
  return (
    <div className="lv-cloud" style={{ "--nr": round(narrow.ratio), "--wr": round(wide.ratio) } as CSSProperties}>
      {narrow.spots.map((s) => {
        const w = wide.spots.find((x) => x.key === s.key) ?? s;
        const at = {
          "--nx": round(s.x),
          "--ny": round(s.y),
          "--nd": round(s.d),
          "--wx": round(w.x),
          "--wy": round(w.y),
          "--wd": round(w.d),
        };
        const v = views.find((x) => x.id === s.key);
        if (!v)
          return (
            <div key={UNDECIDED} className="lv-bub u" role="img" aria-label={t("还在想 {n} 人", { n: s.n })} style={at as CSSProperties}>
              <span className="lv-bub-in">
                <span className="lv-bub-n">
                  {s.n}
                  <small>{person}</small>
                </span>
                <b>{t("还在想")}</b>
              </span>
            </div>
          );
        const mine = placed.mine === v.id;
        const said = v.n >= top * QUOTED ? stance(v.says)[0] : undefined;
        return (
          <button
            key={v.id}
            type="button"
            className={`lv-bub ${slotClass(v.slot)}`}
            aria-label={mine ? t("{name} {n} 人，你在这里", { name: v.name, n: v.n }) : t("{name} {n} 人", { name: v.name, n: v.n })}
            style={at as CSSProperties}
            onClick={() => onOpen(v.id)}
          >
            {mine ? <span className="lv-bub-me">{t("我", { $ctx: "Small tag on a bubble corner: I belong to this opinion" })}</span> : null}
            <span className="lv-bub-in">
              <span className="lv-bub-n">
                {v.n}
                <small>{person}</small>
              </span>
              <b dir="auto">{v.name}</b>
              {said ? (
                <span className="lv-bub-q" dir="auto">
                  {said.text}
                </span>
              ) : null}
            </span>
          </button>
        );
      })}
    </div>
  );
}

function Rests({ room, onOpen, t }: { readonly room: Room; readonly onOpen: (open: Open) => void; readonly t: T }): ReactNode {
  const none = room.views.length > 1 ? room.views.filter((v) => v.n === 0) : [];
  if (!none.length && !room.loose.length && !room.off.length) return null;
  return (
    <div className="lv-rests">
      {none.map((v) => (
        <button key={v.id} type="button" className={`lv-rchip ${slotClass(v.slot)}`} onClick={() => onOpen(v.id)}>
          <i aria-hidden="true" />
          <span dir="auto">{v.name}</span>
          <b>{t("{n} 人", { n: v.n })}</b>
        </button>
      ))}
      {room.loose.length ? (
        <button type="button" className="lv-rchip" onClick={() => onOpen("loose")}>
          {t("未归类", { $ctx: "Live opinions page: thoughts with a stance that fit no opinion" })}
          <b>{room.loose.length}</b>
        </button>
      ) : null}
      {room.off.length ? (
        <button type="button" className="lv-rchip" onClick={() => onOpen("off")}>
          {t("提问与闲聊")}
          <b>{room.off.length}</b>
        </button>
      ) : null}
    </div>
  );
}

function Wall({
  room,
  deck,
  onOpen,
  t,
}: {
  readonly room: Room;
  readonly deck: Deck;
  readonly onOpen: (open: Open) => void;
  readonly t: T;
}): ReactNode {
  const rest = [...room.loose, ...room.off];
  return (
    <div className="lv-wall">
      {ranked(room.views).map((v) => (
        <section key={v.id} className={`lv-col ${slotClass(v.slot)}`} aria-label={v.name}>
          <button type="button" className="lv-col-hd" onClick={() => onOpen(v.id)}>
            <i aria-hidden="true" />
            <b dir="auto">{v.name}</b>
            {room.placed.mine === v.id ? <span className="lv-tag">{t("你", { $ctx: "Tag: I belong to this opinion" })}</span> : null}
            <span>{t("{n} 人", { n: v.n })}</span>
          </button>
          <div className="lv-col-b">
            <Notes says={tops(stance(v.says))} deck={deck} own={v.id} shape="column" />
          </div>
        </section>
      ))}
      {rest.length ? (
        <section className="lv-col u" aria-label={t("未归类 · 闲聊")}>
          <div className="lv-col-hd">
            <i aria-hidden="true" />
            <b>{t("未归类 · 闲聊")}</b>
            <span>{t("{n} 条", { n: rest.length })}</span>
          </div>
          <div className="lv-col-b">
            <Notes says={tops(rest)} deck={deck} shape="column" />
          </div>
        </section>
      ) : null}
    </div>
  );
}

function Strip({
  room,
  open,
  onOpen,
  t,
}: {
  readonly room: Room;
  readonly open: Open;
  readonly onOpen: (open: Open | null) => void;
  readonly t: T;
}): ReactNode {
  const rests = [
    {
      key: "loose" as const,
      label: t("未归类", { $ctx: "Live opinions page: thoughts with a stance that fit no opinion" }),
      n: room.loose.length,
    },
    { key: "off" as const, label: t("提问与闲聊"), n: room.off.length },
  ];
  return (
    <nav className="lv-strip" aria-label={t("观点")}>
      <button type="button" className="lv-vchip back" onClick={() => onOpen(null)}>
        <ChevronLeft size={16} aria-hidden="true" />
        {t("全部", { $ctx: "Opinions page: back to all opinions" })}
      </button>
      {room.views.length > 1
        ? ranked(room.views).map((v) => (
            <button
              key={v.id}
              type="button"
              className={`lv-vchip ${slotClass(v.slot)}`}
              aria-pressed={open === v.id}
              aria-label={t("{name} {n} 人", { name: v.name, n: v.n })}
              onClick={() => onOpen(v.id)}
            >
              <i>{v.n}</i>
              <span dir="auto">{v.name}</span>
            </button>
          ))
        : null}
      {rests.map((x) =>
        x.n ? (
          <button key={x.key} type="button" className="lv-vchip u" aria-pressed={open === x.key} onClick={() => onOpen(x.key)}>
            <i>{x.n}</i>
            <span>{x.label}</span>
          </button>
        ) : null,
      )}
    </nav>
  );
}

function Names({ who, useName, t }: { readonly who: readonly string[]; readonly useName: LiveProps["useName"]; readonly t: T }): ReactNode {
  const a = useName(who[0] ?? "");
  const b = useName(who[1] ?? "");
  return (
    <span dir="auto">{who.length > 2 ? t("{a}、{b} 等 {n} 人", { a, b, n: who.length }) : fmt.list([a, b].slice(0, who.length))}</span>
  );
}

function Hero({
  v,
  room,
  useName,
  t,
}: {
  readonly v: RoomView;
  readonly room: Room;
  readonly useName: LiveProps["useName"];
  readonly t: T;
}): ReactNode {
  const says = stance(v.says);
  const who = leaners(room, v);
  return (
    <section className={`lv-hero ${slotClass(v.slot)}`}>
      <p className="lv-hero-k">
        <i aria-hidden="true" />
        {t("{n} 人 · {m} 条想法 · 获赞 {k}", { n: v.n, m: says.length, k: says.reduce((sum, x) => sum + x.ups, 0) })}
        {room.placed.mine === v.id ? <span className="lv-tag">{t("你在这里")}</span> : null}
      </p>
      <h2 dir="auto">{v.name}</h2>
      {v.say ? (
        <p className="lv-hero-say" dir="auto">
          {v.say}
        </p>
      ) : null}
      {who.length ? (
        <div className="lv-hero-who">
          <Faces who={who} />
          <Names who={who} useName={useName} t={t} />
        </div>
      ) : null}
    </section>
  );
}

function Aside({
  open,
  room,
  deck,
  t,
}: {
  readonly open: "loose" | "off";
  readonly room: Room;
  readonly deck: Deck;
  readonly t: T;
}): ReactNode {
  const says = open === "loose" ? room.loose : room.off;
  return (
    <>
      <section className="lv-hero u">
        <p className="lv-hero-k">
          <i aria-hidden="true" />
          {t("{n} 条想法", { n: says.length })}
        </p>
        <h2>
          {open === "loose" ? t("未归类", { $ctx: "Live opinions page: thoughts with a stance that fit no opinion" }) : t("提问与闲聊")}
        </h2>
        <p className="lv-hero-say">
          {open === "loose" ? t("有立场、但还归不进哪一种观点的想法") : t("提问、闲聊，和被标为无关的想法：不算立场")}
        </p>
      </section>
      <Notes key={open} says={tops(says)} deck={deck} shape="masonry" />
    </>
  );
}

function Gather({ room, deck, t }: { readonly room: Room; readonly deck: Deck; readonly t: T }): ReactNode {
  const m = MIN_VOICES - room.voices;
  const says = stance(room.open);
  return (
    <>
      <section className="lv-gather">
        <p className="lv-kick">
          <Hourglass size={14} aria-hidden="true" />
          {t("收集中")}
        </p>
        <h2>{t("再有 {m} 人表态，就开始归纳观点", { m })}</h2>
        <div className="lv-slots">
          <Faces who={voiced(room)} most={8} size={36} />
          <span className="lv-slot" aria-hidden="true">
            +{m}
          </span>
        </div>
        <p className="lv-ainote">{t("写下一条自己的想法，就算表态")}</p>
      </section>
      {says.length ? (
        <>
          <h3 className="lv-sub">
            {t("已经写下的想法")}
            <span>{t("{n} 条", { n: says.length })}</span>
          </h3>
          <Notes says={tops(says)} deck={deck} shape="masonry" />
        </>
      ) : null}
    </>
  );
}

/**
 * 观点: what the room thinks, as the city's AI summarised it. All the views show as bubbles sized by their people (the
 * most liked words on the largest, those who lean nowhere yet as an outline, the person's own marked 我), or as a wall
 * of notes with a column a view; the event remembers which. A bubble, a column's head or a chip opens one view: its
 * claim, who leans to it, and its thoughts as notes, twenty at a time, with chips across the top to the others and back
 * to all. What the room agrees on stands first under the views; the thoughts that fit no view, and the questions and
 * chat, open from their chips. A note carries the like, 我有不同看法 with its box under the note, and for those who
 * moderate the menu to hide or mark. Before there are views it says how many more people it waits for; with one view,
 * that the room agrees; with no thought at all, the way to write the first.
 */
export function Views(props: RoomProps): ReactNode {
  const { e, room, useLive, useCity, useName, useStore, actions, like, hide, toast, t } = props;
  const me = useLive((l) => l.me);
  const city = useLive((l) => l.city);
  const ai = useLive((l) => l.ai);
  const syncing = useLive((l) => l.syncing);
  const closed = useCity((c) => c.closed !== undefined);
  const why = useWhy(props);
  const asked = useStore((s) => s.openView[e.id] ?? null);
  const mode: Mode = useStore((s) => s.viewMode[e.id] ?? "bubbles");
  const replying = useStore((s) => s.replies[e.id] ?? "");
  const picking = useStore((s) => s.picks[e.id] ?? "");
  const run = runner(toast);
  const marking = moderates(e, me) && !closed;
  const marks: Marking = markingOf(props, marking, picking, run);
  const { views, view, agree, flow } = room;
  const deck: Deck = {
    props,
    me,
    why,
    replying,
    byId: new Map(flow.map((x) => [x.id, x])),
    answers: answersOf(flow),
    leans: new Map(views.map((v) => [v.id, { name: v.name, slot: v.slot }])),
    actsOf: (a) => ({
      onLike: (on) => run(() => like(e.id, a.id, on)),
      onDiffer: () => actions.setReply(e.id, replying === a.id ? "" : a.id),
      onPick: marks.pickOf(a),
      items: marking && !marks.pick ? [{ label: t("隐藏"), onSelect: run(() => hide(e.id, a.id)) }, ...marks.marksOf(a)] : [],
    }),
    toFlow: (id) => () => {
      actions.setAim(e.id, id);
      actions.setTab(e.id, "flow");
    },
  };
  const onOpen = (open: Open | null): void => actions.setOpenView(e.id, open);
  const one = views.length === 1 ? views[0] : undefined;
  const shown = typeof asked === "number" ? (views.length > 1 ? views.find((v) => v.id === asked) : undefined) : undefined;
  const aside = asked === "loose" ? (room.loose.length ? asked : null) : asked === "off" ? (room.off.length ? asked : null) : null;
  const still = thinking(room);
  let body: ReactNode;
  if (!flow.length)
    body = (
      <div className="lv-blank">
        <span className="lv-blank-i" aria-hidden="true">
          <MessageCircle size={26} />
        </span>
        <p className="lv-blank-t">{syncing ? t("正在读取…") : t("还没有人写想法")}</p>
        {syncing ? null : why ? (
          <p className="lv-blank-s">{why}</p>
        ) : (
          <button type="button" className="lv-btn solid" onClick={() => actions.setTab(e.id, "flow")}>
            <PenLine size={16} aria-hidden="true" />
            {t("去写第一条")}
          </button>
        )}
      </div>
    );
  else if (aside)
    body = (
      <>
        <Strip room={room} open={aside} onOpen={onOpen} t={t} />
        <Aside open={aside} room={room} deck={deck} t={t} />
      </>
    );
  else if (!views.length)
    body =
      ai && room.heard !== "off" && room.voices < MIN_VOICES ? (
        <Gather room={room} deck={deck} t={t} />
      ) : (
        <div className="lv-blank">
          <span className="lv-blank-i" aria-hidden="true">
            <ChartPie size={26} />
          </span>
          <p className="lv-empty">
            {!view && ai && room.heard === "idle" && !moderates(e, me) ? t("等发起人或审核人打开现场后开始归纳") : t("暂无观点")}
          </p>
          <Status e={e} room={room} t={t} />
          {view || (ai && room.heard !== "off") ? null : <Off e={e} city={city} ai={ai} t={t} />}
        </div>
      );
  else if (one)
    body = (
      <>
        <Head title={one.n > 0 ? t("目前大家看法一致 · {n} 人", { n: one.n }) : t("目前大家看法一致")} e={e} room={room} t={t} />
        <Hero v={one} room={room} useName={useName} t={t} />
        {still > 0 ? <p className="lv-ainote lv-also">{t("另有 {n} 人还在想", { n: still })}</p> : null}
        {agree ? <Agree a={agree} deck={deck} /> : null}
        <Notes says={tops(stance(one.says))} deck={deck} own={one.id} shape="masonry" tint={slotClass(one.slot)} />
        <Rests room={room} onOpen={onOpen} t={t} />
      </>
    );
  else if (shown)
    body = (
      <>
        <Strip room={room} open={shown.id} onOpen={onOpen} t={t} />
        <Hero v={shown} room={room} useName={useName} t={t} />
        <Notes key={shown.id} says={tops(stance(shown.says))} deck={deck} own={shown.id} shape="masonry" tint={slotClass(shown.slot)} />
      </>
    );
  else
    body = (
      <>
        <Head title={t("{n} 人，{k} 种观点", { n: room.placed.people, k: views.length })} e={e} room={room} t={t}>
          <fieldset className="lv-seg" aria-label={t("观点的排法")}>
            <button type="button" aria-pressed={mode === "bubbles"} onClick={() => actions.setViewMode(e.id, "bubbles")}>
              <Bubbles size={16} aria-hidden="true" />
              {t("气泡")}
            </button>
            <button type="button" aria-pressed={mode === "wall"} onClick={() => actions.setViewMode(e.id, "wall")}>
              <LayoutDashboard size={16} aria-hidden="true" />
              {t("便签墙")}
            </button>
          </fieldset>
        </Head>
        {mode === "bubbles" ? (
          <>
            <Cloud room={room} onOpen={onOpen} t={t} />
            {agree ? <Agree a={agree} deck={deck} /> : null}
            <Rests room={room} onOpen={onOpen} t={t} />
          </>
        ) : (
          <>
            {agree ? <Agree a={agree} deck={deck} /> : null}
            <Wall room={room} deck={deck} onOpen={onOpen} t={t} />
          </>
        )}
      </>
    );
  return (
    <main className="lv-vmain">
      {marks.pick ? <Picking onCancel={() => actions.setPick(e.id, "")} t={t} /> : null}
      {body}
    </main>
  );
}
