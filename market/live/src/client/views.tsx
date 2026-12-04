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
      ? t("Summarizing…")
      : !view
        ? ""
        : k > 0
          ? t("{k, plural, one {# new thought to summarize} other {# new thoughts to summarize}}", { k })
          : time
            ? t("From {n, plural, one {# thought} other {# thoughts}}, updated {time}", { n: view.n, time })
            : t("Summarized from {n} thoughts", { n: view.n });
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
          {t("How this is counted")}
        </button>
      </PopoverTrigger>
      <PopoverContent tone="warm" className="lv-how-pop">
        <p>
          {t(
            "AI reads every thought and groups those that argue the same thing into a view. It starts once {n} people have written something with a stance, and each view needs at least {k} writers.",
            {
              n: MIN_VOICES,
              k: AUTHORS_MIN,
            },
          )}
        </p>
        <p>
          {t(
            "Each person counts toward one view: where most of what they wrote falls, their likes breaking a tie. Those who only liked count by their likes.",
          )}
        </p>
        <p>
          {t(
            "Questions, chat and the host's topic are not stances. Thoughts with a stance that fit no view yet wait under Unsorted until there are enough to form a new view.",
          )}
        </p>
        <p>{t("What all agree on must be written or liked by people from at least two views.")}</p>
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
            {t("Show {n} more", { n: Math.min(PAGE, more) })}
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
    <section className="lv-agree" aria-label={t("Everyone agrees")}>
      <span className="lv-agree-k" aria-hidden="true">
        <Heart size={16} />
      </span>
      <div className="lv-agree-b">
        <h3>{t("Everyone agrees")}</h3>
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
  const person = t("people", { $ctx: "Large text in a bubble: follows the number of people" });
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
            <div
              key={UNDECIDED}
              className="lv-bub u"
              role="img"
              aria-label={t("{n, plural, one {# person is} other {# people are}} still thinking", { n: s.n })}
              style={at as CSSProperties}
            >
              <span className="lv-bub-in">
                <span className="lv-bub-n">
                  {s.n}
                  <small>{person}</small>
                </span>
                <b>{t("Still thinking")}</b>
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
            aria-label={
              mine
                ? t("{name}: {n, plural, one {# person} other {# people}}, you are here", { name: v.name, n: v.n })
                : t("{name} {n, plural, one {# person} other {# people}}", { name: v.name, n: v.n })
            }
            style={at as CSSProperties}
            onClick={() => onOpen(v.id)}
          >
            {mine ? <span className="lv-bub-me">{t("Me", { $ctx: "Small tag on a bubble corner: I belong to this opinion" })}</span> : null}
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
          <b>{t("{n, plural, one {# person} other {# people}}", { n: v.n })}</b>
        </button>
      ))}
      {room.loose.length ? (
        <button type="button" className="lv-rchip" onClick={() => onOpen("loose")}>
          {t("Unsorted", { $ctx: "Live opinions page: thoughts with a stance that fit no opinion" })}
          <b>{room.loose.length}</b>
        </button>
      ) : null}
      {room.off.length ? (
        <button type="button" className="lv-rchip" onClick={() => onOpen("off")}>
          {t("Questions and chat")}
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
            {room.placed.mine === v.id ? <span className="lv-tag">{t("You", { $ctx: "Tag: I belong to this opinion" })}</span> : null}
            <span>{t("{n, plural, one {# person} other {# people}}", { n: v.n })}</span>
          </button>
          <div className="lv-col-b">
            <Notes says={tops(stance(v.says))} deck={deck} own={v.id} shape="column" />
          </div>
        </section>
      ))}
      {rest.length ? (
        <section className="lv-col u" aria-label={t("Unsorted · Chat")}>
          <div className="lv-col-hd">
            <i aria-hidden="true" />
            <b>{t("Unsorted · Chat")}</b>
            <span>{t("{n, plural, one {# statement} other {# statements}}", { n: rest.length })}</span>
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
      label: t("Unsorted", { $ctx: "Live opinions page: thoughts with a stance that fit no opinion" }),
      n: room.loose.length,
    },
    { key: "off" as const, label: t("Questions and chat"), n: room.off.length },
  ];
  return (
    <nav className="lv-strip" aria-label={t("Views")}>
      <button type="button" className="lv-vchip back" onClick={() => onOpen(null)}>
        <ChevronLeft size={16} aria-hidden="true" />
        {t("All", { $ctx: "Opinions page: back to all opinions" })}
      </button>
      {room.views.length > 1
        ? ranked(room.views).map((v) => (
            <button
              key={v.id}
              type="button"
              className={`lv-vchip ${slotClass(v.slot)}`}
              aria-pressed={open === v.id}
              aria-label={t("{name} {n, plural, one {# person} other {# people}}", { name: v.name, n: v.n })}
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
    <span dir="auto">
      {who.length > 2 ? t("{a}, {b} and others · {n} people", { a, b, n: who.length }) : fmt.list([a, b].slice(0, who.length))}
    </span>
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
        {t(
          "{n, plural, one {# person} other {# people}} · {m, plural, one {# thought} other {# thoughts}} · {k, plural, one {# like} other {# likes}}",
          { n: v.n, m: says.length, k: says.reduce((sum, x) => sum + x.ups, 0) },
        )}
        {room.placed.mine === v.id ? <span className="lv-tag">{t("You are here")}</span> : null}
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
          {t("{n, plural, one {# thought} other {# thoughts}}", { n: says.length })}
        </p>
        <h2>
          {open === "loose"
            ? t("Unsorted", { $ctx: "Live opinions page: thoughts with a stance that fit no opinion" })
            : t("Questions and chat")}
        </h2>
        <p className="lv-hero-say">
          {open === "loose"
            ? t("Thoughts that take a stance but fit none of the views yet")
            : t("Questions, chat, and thoughts marked off-topic: not counted as a stance")}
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
          {t("Collecting")}
        </p>
        <h2>{t("Views are summarised once {m, plural, one {# more person takes} other {# more people take}} a stance", { m })}</h2>
        <div className="lv-slots">
          <Faces who={voiced(room)} most={8} size={36} />
          <span className="lv-slot" aria-hidden="true">
            +{m}
          </span>
        </div>
        <p className="lv-ainote">{t("Writing a thought of your own counts as taking a stance")}</p>
      </section>
      {says.length ? (
        <>
          <h3 className="lv-sub">
            {t("Thoughts so far")}
            <span>{t("{n, plural, one {# statement} other {# statements}}", { n: says.length })}</span>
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
      items: marking && !marks.pick ? [{ label: t("Hide"), onSelect: run(() => hide(e.id, a.id)) }, ...marks.marksOf(a)] : [],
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
        <p className="lv-blank-t">{syncing ? t("Reading…") : t("No one has written a thought yet")}</p>
        {syncing ? null : why ? (
          <p className="lv-blank-s">{why}</p>
        ) : (
          <button type="button" className="lv-btn solid" onClick={() => actions.setTab(e.id, "flow")}>
            <PenLine size={16} aria-hidden="true" />
            {t("Write the first one")}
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
            {!view && ai && room.heard === "idle" && !moderates(e, me)
              ? t("Summarising starts when a host or reviewer opens the room.")
              : t("No views yet")}
          </p>
          <Status e={e} room={room} t={t} />
          {view || (ai && room.heard !== "off") ? null : <Off e={e} city={city} ai={ai} t={t} />}
        </div>
      );
  else if (one)
    body = (
      <>
        <Head
          title={
            one.n > 0
              ? t("So far everyone sees it the same way · {n, plural, one {# person} other {# people}}", { n: one.n })
              : t("So far everyone sees it the same way.")
          }
          e={e}
          room={room}
          t={t}
        />
        <Hero v={one} room={room} useName={useName} t={t} />
        {still > 0 ? (
          <p className="lv-ainote lv-also">
            {t("{n, plural, one {# more person is} other {# more people are}} still thinking", { n: still })}
          </p>
        ) : null}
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
        <Head
          title={t("{n, plural, one {# person} other {# people}}, {k, plural, one {# view} other {# views}}", {
            n: room.placed.people,
            k: views.length,
          })}
          e={e}
          room={room}
          t={t}
        >
          <fieldset className="lv-seg" aria-label={t("View layout")}>
            <button type="button" aria-pressed={mode === "bubbles"} onClick={() => actions.setViewMode(e.id, "bubbles")}>
              <Bubbles size={16} aria-hidden="true" />
              {t("Bubbles")}
            </button>
            <button type="button" aria-pressed={mode === "wall"} onClick={() => actions.setViewMode(e.id, "wall")}>
              <LayoutDashboard size={16} aria-hidden="true" />
              {t("Note wall")}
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
