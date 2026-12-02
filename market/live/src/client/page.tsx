import { recordCodeMap, recordSlug, resolveRecordSlug } from "@pol/app-kit";
import { fmt } from "@pol/ui/helpers";
import { PageBar } from "@pol/ui-kit/page-bar";
import { ChevronDown, ChevronRight, ChevronUp } from "lucide-react";
import { type FormEvent, type ReactNode, useEffect, useMemo, useState } from "react";
import { type LiveEvent, type Room, type RoomView, SAY_MAX } from "../model.ts";
import type { LivePageProps, LiveProps, T } from "./face.ts";
import { going, isHost, listed, moderates, over } from "./lib/ev.ts";
import { slotClass } from "./lib/seats.ts";
import { Mini, Off, type Run, runner, Seats, Slip } from "./parts.tsx";
import "@pol/ui-kit/kiln.css";
import "./live.css";

const LIVE_PICTURE = { app: { icon: "p-bema", color: "ink" } } as const;
const hhmm = (e: LiveEvent, at: number): string => fmt.clock(at, e.tz);
const said = (x: unknown): string => (x instanceof Error ? x.message : String(x));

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
        backHref
          ? { label: t("返回"), go: () => (props.up ? props.up(backHref) : go(backHref)) }
          : { label: t("返回桌面"), go: () => go("/") }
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
  const [head = "", rest] = (sub ?? "").split("/");
  const all = rest === "all" || rest === "where";
  const events = useLive((l) => l.events);
  const codes = useMemo(() => recordCodeMap(events.keys()), [events]);
  const e = useMemo(
    () =>
      head
        ? (events.get(head) ??
          resolveRecordSlug(
            head,
            events.values(),
            (x) => x.id,
            (x) => x.title,
            codes,
          ))
        : undefined,
    [head, events, codes],
  );
  const room = useLive((l) => (e ? l.rooms.get(e.id) : head ? l.rooms.get(head) : undefined));
  const read = useLive((l) => l.read);
  const shown = e?.live ? e.id : "";
  const slug = e ? recordSlug(e.id, e.title, codes) : head;
  useEffect(() => (shown ? follow(shown) : undefined), [shown, follow]);
  let body: ReactNode;
  if (!head) body = <Picker {...props} title={title} />;
  else if (!e || !room)
    body = (
      <div className="lv">
        <LiveBar props={props} title={title} backHref="/live" />
        <p className="lv-empty">{read ? t("未找到活动") : t("正在查找活动…")}</p>
      </div>
    );
  else if (!e.live)
    body = (
      <div className="lv">
        <LiveBar props={props} title={title} backHref="/live" />
        <p className="lv-empty">{t("本场活动未开启现场")}</p>
      </div>
    );
  else
    body = all ? (
      <All {...props} title={title} e={e} room={room} slug={slug} />
    ) : (
      <Write {...props} title={title} e={e} room={room} slug={slug} />
    );
  return <div className="frame lv-frame">{body}</div>;
}

function Picker(props: LiveProps & { readonly title: string }): ReactNode {
  const { useLive, useNow, t, title } = props;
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
          e.going.has(me) ||
          e.here.has(me) ||
          (city.id !== "" && e.polis === city.id && listed(e) && (e.scope === "public" || (e.scope === "polis" && city.resident)))),
    )
    .sort((a, b) => a.start - b.start);
  return (
    <div className="lv">
      <LiveBar props={props} title={title} />
      <div className="lv-list">
        {list.length ? (
          list.map((e) => (
            <a key={e.id} className="lv-card" href={`/live/${recordSlug(e.id, e.title, codes)}`}>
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

type RoomProps = LivePageProps & { readonly e: LiveEvent; readonly room: Room; readonly slug: string };

const PAGE = 100;

function Write(props: RoomProps & { readonly title: string }): ReactNode {
  const { e, room, slug, title, useLive, useNow, useCity, useName, useStore, actions, like, hide, restore, toast, t } = props;
  const me = useLive((l) => l.me);
  const resident = useLive((l) => l.city.resident);
  const closed = useCity((c) => c.closed !== undefined);
  const past = useNow((n) => over(e, n));
  const ended = past || closed;
  const mod = moderates(e, me);
  const peek = useStore((s) => s.peekHidden[e.id] ?? false);
  const [shown, setShown] = useState(PAGE);
  const run = runner(toast);
  const hidden = mod ? room.hidden : [];
  const allLink = (
    <a className="lv-btn lv-all" href={`/live/${slug}/all`}>
      {room.view ? <Mini placed={room.placed} /> : null}
      {t("全场")}
      <ChevronRight size={18} aria-hidden="true" />
    </a>
  );
  return (
    <div className="lv lv-p1">
      <LiveBar props={props} title={title} named={false} backHref="/live" actions={allLink} />
      <h1 className="lv-ev" dir="auto">
        {e.title || t("未命名")}
      </h1>
      {past || !resident ? null : closed ? <p className="lv-empty">{t("这座城已关闭，不能再写想法。")}</p> : <Compose {...props} />}
      <main className="lv-main">
        {room.open.length ? (
          <ul className="lv-feed">
            {room.open.slice(0, shown).map((a) => (
              <Slip
                key={a.id}
                a={a}
                me={me}
                mySeat={room.mySeat ?? ""}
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
                    anon={a.anon}
                    seed={a.seed === true}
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

function Hidden({
  by,
  anon,
  seed,
  text,
  onRestore,
  useName,
  t,
}: {
  readonly by: string;
  readonly anon: boolean;
  readonly seed: boolean;
  readonly text: string;
  readonly onRestore: (() => void) | undefined;
  readonly useName: LiveProps["useName"];
  readonly t: T;
}): ReactNode {
  const name = useName(anon ? "" : by);
  const who = anon ? t("匿名") : seed ? t("发起人") : name;
  return (
    <li className="lv-slip dim">
      <p dir="auto">{text}</p>
      <div className="lv-by">
        <span>{who}</span>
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

function Compose({ e, useLive, say, toast, t, useStore, actions }: RoomProps): ReactNode {
  const text = useStore((s) => s.drafts[e.id] ?? "");
  const anonOn = useLive((l) => l.anon === true);
  const [named, setNamed] = useState(false);
  const [focus, setFocus] = useState(false);
  const [busy, setBusy] = useState(false);
  const send = async (ev: FormEvent): Promise<void> => {
    ev.preventDefault();
    if (!text.trim() || busy) return;
    setBusy(true);
    try {
      if (anonOn && named) await say(e.id, text, { named: true });
      else await say(e.id, text);
      actions.setDraft(e.id, "");
      setNamed(false);
    } catch (x) {
      toast(said(x), true);
    }
    setBusy(false);
  };
  const keep = (ev: { preventDefault(): void }): void => ev.preventDefault();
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
          {anonOn ? (
            <fieldset className="lv-seg" aria-label={t("署名方式")}>
              <button type="button" className={named ? "" : "on"} aria-pressed={!named} onMouseDown={keep} onClick={() => setNamed(false)}>
                {t("匿名")}
              </button>
              <button type="button" className={named ? "on" : ""} aria-pressed={named} onMouseDown={keep} onClick={() => setNamed(true)}>
                {t("署名")}
              </button>
            </fieldset>
          ) : null}
          {text.length >= SAY_MAX - 40 ? (
            <span className="lv-r">
              {text.length}/{SAY_MAX}
            </span>
          ) : null}
        </div>
        <button type="submit" className="lv-btn solid lv-go" disabled={busy} onMouseDown={keep}>
          {t("发布")}
        </button>
      </div>
    </form>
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
  mySeat,
  ended,
  run,
  props,
}: {
  readonly e: LiveEvent;
  readonly v: RoomView;
  readonly most: number;
  readonly mine: boolean;
  readonly me: string;
  readonly mySeat: string;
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
              mySeat={mySeat}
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

function All(props: RoomProps & { readonly title: string }): ReactNode {
  const { e, room, slug, title, useLive, useNow, useCity, useName, like, hide, toast, t } = props;
  const me = useLive((l) => l.me);
  const city = useLive((l) => l.city);
  const ai = useLive((l) => l.ai);
  const closed = useCity((c) => c.closed !== undefined);
  const ended = useNow((n) => over(e, n)) || closed;
  const run = runner(toast);
  const { placed, view, views, agree } = room;
  const most = Math.max(0, ...placed.views.map((x) => x.n));
  const subTitle = e.title ? `${e.title} · ${t("全场")}` : t("全场");
  return (
    <div className="lv lv-p2">
      <LiveBar
        props={props}
        title={title}
        subTitle={subTitle}
        backHref={`/live/${slug}`}
        actions={<span className="lv-presence">{t("{n} 人在场", { n: placed.total })}</span>}
      />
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
                mySeat={room.mySeat ?? ""}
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
            <ViewCard
              key={v.id}
              e={e}
              v={v}
              most={most}
              mine={placed.mine === v.id}
              me={me}
              mySeat={room.mySeat ?? ""}
              ended={ended}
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
    </div>
  );
}
