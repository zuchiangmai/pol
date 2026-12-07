import { recordCodeMap, recordSlug, resolveRecordSlug } from "@pol/app-kit";
import type { InternalRoute } from "@pol/contract/routes";
import type { MainProps, Source } from "@pol/ui";
import { PageBar } from "@pol/ui-kit/page-bar";
import { toneClass } from "@pol/ui-kit/tone";
import { ChartPie, ChevronRight, MessagesSquare, ThumbsUp } from "lucide-react";
import { type ReactNode, useEffect, useMemo } from "react";
import type { Live, LiveEvent, Room, Thought } from "../model.ts";
import { going, isHost, listed, moderates } from "../phase.ts";
import { Flow } from "./flow.tsx";
import { Arc, clockOf, Legend, useWho } from "./parts.tsx";
import type { LiveStoreProps } from "./store.ts";
import { Views } from "./views.tsx";
import "@pol/ui-kit/kiln.css";
import "./live.css";

export interface LiveFace {
  readonly hooks: {
    readonly live: Source<Live>;
    readonly now: Source<number>;
  };
  say(event: string, text: string, options?: { readonly named?: boolean; readonly re?: string }): Promise<void>;
  like(event: string, thought: string, on: boolean): Promise<void>;
  hide(event: string, thought: string): Promise<void>;
  restore(event: string, thought: string): Promise<void>;
  mark(event: string, thought: string, as: "off" | "dup", of?: string): Promise<void>;
  unmark(event: string, thought: string): Promise<void>;
  seal(event: string, input?: { readonly title?: string; readonly about?: string }): Promise<void>;
  draftAbout(event: string): Promise<string>;
  follow(id: string): () => void;
  backTo(fallback: InternalRoute): InternalRoute;
}

export type LiveProps = MainProps<LiveFace, "live">;
export type LivePageProps = LiveProps & LiveStoreProps;
export type RoomProps = LivePageProps & { readonly e: LiveEvent; readonly room: Room };
export type T = LiveProps["t"];

const BEST_FROM = 8;
const LIVE_PICTURE = { app: { icon: "p-bema", color: "ink" } } as const;
const LV = `lv ${toneClass("warm")}`;

function LiveBar({
  props,
  title,
  subTitle,
  named = true,
  backHref,
  actions,
}: {
  readonly props: LiveProps;
  readonly title: string;
  readonly subTitle?: string;
  readonly named?: boolean;
  readonly backHref?: string;
  readonly actions?: ReactNode;
}): ReactNode {
  const { renderFactorySlot, go, t } = props;
  const plain = (
    <PageBar
      title={subTitle ?? title}
      named={named}
      picture={null}
      back={
        backHref ? { label: t("Back"), go: () => (props.up ? props.up(backHref) : go(backHref)) } : { label: t("Home"), go: () => go("/") }
      }
      {...(actions ? { actions } : {})}
    />
  );
  const bar = renderFactorySlot(
    "city.bar",
    {
      title,
      ...(subTitle ? { subTitle } : {}),
      named,
      picture: LIVE_PICTURE,
      ...(backHref ? { goBack: backHref } : {}),
      ...(actions ? { actions } : {}),
    },
    { fallback: plain },
  );
  const line = renderFactorySlot("city.line", {});
  return (
    <>
      {bar}
      {line}
    </>
  );
}

export function LivePage(props: LivePageProps): ReactNode {
  const { sub, useLive, useApps, follow, t } = props;
  const title = useApps((apps) => apps.find((a) => a.name === "live")?.title ?? "live");
  const [head = ""] = (sub ?? "").split("/");
  const events = useLive((l) => l.events);
  const codes = useMemo(() => recordCodeMap(events.keys()), [events]);
  const e = useMemo(() => (head ? eventAt(head, events, codes) : undefined), [head, events, codes]);
  const room = useLive((l) => (e ? l.rooms.get(e.id) : undefined));
  const read = useLive((l) => l.read);
  const shown = e?.live ? e.id : "";
  const slug = e ? recordSlug(e.id, e.title, codes) : head;
  useEffect(() => (shown ? follow(shown) : undefined), [shown, follow]);
  let body: ReactNode;
  if (!head) body = <Picker {...props} title={title} />;
  else if (!e || !room)
    body = (
      <div className={LV}>
        <LiveBar props={props} title={title} backHref={props.backTo("/live")} />
        <p className="lv-empty">{read ? t("Couldn’t find the event.") : t("Looking for the event…")}</p>
      </div>
    );
  else if (!e.live)
    body = (
      <div className={LV}>
        <LiveBar props={props} title={title} backHref={props.backTo(`/events/${slug}`)} />
        <p className="lv-empty">{t("Live isn’t turned on for this event.")}</p>
      </div>
    );
  else body = <All {...props} e={e} room={room} title={title} slug={slug} />;
  return <div className="frame lv-frame">{body}</div>;
}

function eventAt(head: string, events: ReadonlyMap<string, LiveEvent>, codes: ReadonlyMap<string, string>): LiveEvent | undefined {
  return (
    events.get(head) ??
    resolveRecordSlug(
      head,
      events.values(),
      (x) => x.id,
      (x) => x.title,
      codes,
    )
  );
}

function Picker(props: LiveProps & { readonly title: string }): ReactNode {
  const { useLive, useNow, title, t } = props;
  const now = useNow((n) => n);
  const me = useLive((l) => l.me);
  const city = useLive((l) => l.city);
  const events = useLive((l) => l.events);
  const codes = useMemo(() => recordCodeMap(events.keys()), [events]);
  const settled = useLive((l) => l.settled);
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
      <LiveBar props={props} title={title} />
      <div className="lv-list">
        {list.length ? (
          list.map((e) => (
            <a key={e.id} className="lv-card" href={`/live/${recordSlug(e.id, e.title, codes)}`}>
              <span className="lv-card-t">
                <b>{e.title || t("No name")}</b>
                <span>
                  {clockOf(e, e.start)}
                  {e.place ? ` · ${e.place}` : ""}
                </span>
              </span>
              {isHost(e, me) ? <span className="lv-tag">{t("Hosting")}</span> : null}
              <ChevronRight size={18} aria-hidden="true" />
            </a>
          ))
        ) : (
          <p className="lv-empty">{settled ? t("No events happening now") : t("Loading…")}</p>
        )}
      </div>
    </div>
  );
}

function All(props: RoomProps & { readonly title: string; readonly slug: string }): ReactNode {
  const { e, room, title, slug, useStore, actions, t } = props;
  const tab = useStore((s) => s.tabs[e.id] ?? "flow");
  return (
    <div className={`${LV} ${tab === "flow" ? "lv-p3" : "lv-p2"}`}>
      <LiveBar props={props} title={title} named={false} backHref={props.backTo(`/events/${slug}`)} />
      <header className="lv-bar">
        <span className="lv-tt">
          <h1 dir="auto">{e.title || t("No name")}</h1>
          <span>{t("{m} checked in · {n} wrote or liked", { n: room.placed.people, m: e.here })}</span>
        </span>
        <fieldset className="lv-tabs" aria-label={t("Live")}>
          <button type="button" aria-pressed={tab === "flow"} onClick={() => actions.setTab(e.id, "flow")}>
            <MessagesSquare size={16} aria-hidden="true" />
            {t("Thoughts", { $ctx: "Live tab: timeline of everyone's thoughts at the event" })}
          </button>
          <button type="button" aria-pressed={tab === "views"} onClick={() => actions.setTab(e.id, "views")}>
            <ChartPie size={16} aria-hidden="true" />
            {t("Views")}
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
    <aside className="lv-side" aria-label={t("Live")}>
      <section className="lv-card2">
        <h2 className="lv-h">{t("Live")}</h2>
        <dl className="lv-stats">
          <div>
            <dt>{t("Thoughts", { $ctx: "Statistic: how many thoughts were written at the event" })}</dt>
            <dd>{flow.length}</dd>
          </div>
          <div>
            <dt>{t("Taking part", { $ctx: "Statistic: how many people wrote or liked at the event" })}</dt>
            <dd>{placed.people}</dd>
          </div>
          <div>
            <dt>{t("Checked in", { $ctx: "Statistic: how many people checked in to the event" })}</dt>
            <dd>{e.here}</dd>
          </div>
        </dl>
      </section>
      {view && placed.total ? (
        <section className="lv-card2">
          <h2 className="lv-h">{t("Views")}</h2>
          <Arc placed={placed} view={view} t={t} />
          <Legend placed={placed} view={view} t={t} />
          <button type="button" className="lv-more" onClick={() => actions.setTab(e.id, "views")}>
            {t("See Views")}
            <ChevronRight size={16} aria-hidden="true" />
          </button>
        </section>
      ) : null}
      {top ? <Top a={top} useName={useName} t={t} /> : null}
    </aside>
  );
}

function Top({ a, useName, t }: { readonly a: Thought; readonly useName: LiveProps["useName"]; readonly t: T }): ReactNode {
  const name = useWho(a, useName, t);
  return (
    <section className="lv-card2 lv-best">
      <h2 className="lv-h">{t("Most liked", { $ctx: "Live sidebar: the most liked thought" })}</h2>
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
