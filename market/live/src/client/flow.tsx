import { fmt } from "@pol/ui/helpers";
import { Sigil } from "@pol/ui-kit/figures";
import type { MenuItem } from "@pol/ui-kit/menu";
import { ArrowUp, Eye, MessagesSquare, PenLine, PenOff } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import type { LiveEvent, Thought } from "../model.ts";
import { moderates, over } from "../phase.ts";
import { Compose, Primer, useWhy } from "./compose.tsx";
import type { LiveProps, RoomProps, T } from "./face.ts";
import { quoteOf, runner, Slip } from "./parts.tsx";
import type { Show } from "./store.ts";

const PAGE = 20;
const AHEAD = "0px 0px 600px 0px";
const calm = (): boolean => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
const jump = (node: HTMLElement | null): void => node?.scrollIntoView({ block: "start", behavior: calm() ? "auto" : "smooth" });

/**
 * The room's timeline: everyone's thoughts newest first, or only the person's own, or (for those who moderate) the
 * hidden ones. Who may write writes at its head, once they have read the room's primer there if they have not yet
 * written or liked in it; who may not is told why there. While the person is at the head new
 * thoughts arrive on top; once they have read down, others' new ones wait, counted on a pill that shows them and takes
 * the person back up, so what they read does not move. Twenty show at first, the earlier ones twenty at a time as the
 * person nears the foot, or presses the button there. A reply quotes the thought it answers; the quote (or 观点, by the
 * store's aim) brings that thought into view, loading down to it and back on everyone's thoughts where it must. Those
 * who moderate mark a thought off the point, or a repeat of another they then pick on the timeline, from its menu; a
 * marked one keeps its place.
 */
export function Flow(props: RoomProps): ReactNode {
  const { e, room, useLive, useNow, useCity, useName, useStore, actions, like, hide, restore, mark, unmark, toast, t } = props;
  const me = useLive((l) => l.me);
  const syncing = useLive((l) => l.syncing);
  const closed = useCity((c) => c.closed !== undefined);
  const ended = useNow((n) => over(e, n)) || closed;
  const why = useWhy(props);
  const mod = moderates(e, me);
  const asked = useStore((st) => st.shows[e.id] ?? "all");
  const started = useStore((st) => st.started[e.id] ?? false);
  const [opened, setOpened] = useState(false);
  const primed = why === "" && !started && room.primer.length > 0;
  const begin = (): void => {
    actions.start(e.id);
    setOpened(true);
  };
  const show: Show = asked === "hidden" && !mod ? "all" : asked;
  const picking = useStore((st) => st.picks[e.id] ?? "");
  const run = runner(toast);
  const [shown, setShown] = useState(PAGE);
  const [up, setUp] = useState(true);
  const [seen, setSeen] = useState<ReadonlySet<string>>(() => new Set(room.flow.map((x) => x.id)));
  const replying = useStore((st) => st.replies[e.id] ?? "");
  const aim = useStore((st) => st.aims[e.id] ?? "");
  const [hit, setHit] = useState("");
  const nodes = useRef(new Map<string, HTMLLIElement>());
  const head = useRef<HTMLDivElement>(null);
  const foot = useRef<HTMLDivElement>(null);
  const known = useRef<ReadonlySet<string> | null>(null);
  const born = useRef<ReadonlySet<string> | null>(null);
  const { flow } = room;
  const byId = useMemo(() => new Map(flow.map((x) => [x.id, x])), [flow]);
  if (born.current === null && !syncing) born.current = new Set(flow.map((x) => x.id));
  const first = born.current;
  const waiting = up ? [] : flow.filter((x) => !seen.has(x.id) && x.by !== me);
  const held = new Set(waiting.map((x) => x.id));
  const open = held.size ? flow.filter((x) => !held.has(x.id)) : flow;
  const mine = me === "" ? [] : flow.filter((x) => x.by === me);
  const hidden = mod ? room.hidden : [];
  const picked = show === "mine" ? mine : open;
  const list = picked.slice(Math.max(0, picked.length - shown)).reverse();
  const earlier = picked.length - list.length;
  const fresh = show === "all" ? waiting.length : 0;
  const more = show !== "hidden" && earlier > 0;
  const marking = mod && !closed;
  const pick = marking ? picking : "";
  const marksOf = (a: Thought): MenuItem[] =>
    !marking || pick
      ? []
      : a.mark
        ? [{ label: t("取消标记"), onSelect: run(() => unmark(e.id, a.id)) }]
        : [
            { label: t("标为无关"), onSelect: run(() => mark(e.id, a.id, "off")) },
            { label: t("标为重复…"), onSelect: () => actions.setPick(e.id, a.id) },
          ];
  const pickOf = (a: Thought): (() => void) | undefined =>
    pick && a.id !== pick
      ? run(async () => {
          actions.setPick(e.id, "");
          await mark(e.id, pick, "dup", a.id);
        })
      : undefined;
  const rise = (): void => {
    setSeen(new Set(flow.map((x) => x.id)));
    jump(head.current);
  };
  const anchor =
    (id: string) =>
    (node: HTMLLIElement | null): void => {
      if (node) nodes.current.set(id, node);
      else nodes.current.delete(id);
    };
  const write = (): void => {
    jump(head.current);
    if (primed) begin();
    else head.current?.parentElement?.querySelector<HTMLTextAreaElement>(".lv-tx")?.focus({ preventScroll: true });
  };

  useEffect(() => {
    if (!aim) return;
    if (show === "hidden" || (show === "mine" && !mine.some((x) => x.id === aim))) {
      actions.setShow(e.id, "all");
      return;
    }
    if (held.has(aim)) {
      setSeen(new Set(flow.map((x) => x.id)));
      return;
    }
    const at = picked.findIndex((x) => x.id === aim);
    const node = nodes.current.get(aim);
    if (at >= 0 && picked.length - at > shown) setShown(picked.length - at);
    else if (at < 0 || node) {
      node?.scrollIntoView({ block: "center", behavior: calm() ? "auto" : "smooth" });
      setHit(at < 0 ? "" : aim);
      actions.setAim(e.id, "");
    }
  });

  useEffect(() => {
    const node = head.current;
    if (!node || typeof IntersectionObserver === "undefined") return undefined;
    const io = new IntersectionObserver((xs) => setUp(xs.some((x) => x.isIntersecting)));
    io.observe(node);
    return () => io.disconnect();
  }, []);

  useEffect(() => {
    if (up) setSeen(new Set(flow.map((x) => x.id)));
  }, [up, flow]);

  useEffect(() => {
    const node = foot.current;
    if (!more || !node || typeof IntersectionObserver === "undefined") return undefined;
    const io = new IntersectionObserver(
      (xs) => {
        if (xs.some((x) => x.isIntersecting)) setShown((n) => (n === shown ? n + PAGE : n));
      },
      { rootMargin: AHEAD },
    );
    io.observe(node);
    return () => io.disconnect();
  }, [more, shown]);

  useEffect(() => {
    const was = known.current;
    known.current = new Set(flow.map((x) => x.id));
    if (was === null) return;
    if (up || show === "hidden" || !flow.some((x) => !was.has(x.id) && x.by === me && x.pending)) return;
    setSeen(new Set(flow.map((x) => x.id)));
    jump(head.current);
  }, [flow, me, show, up]);

  return (
    <main className="lv-flow">
      <div ref={head} className="lv-head" aria-hidden="true" />
      {why ? (
        <p className="lv-why">
          <PenOff size={18} aria-hidden="true" />
          <span>{why}</span>
        </p>
      ) : primed ? (
        <Primer {...props} onStart={begin} />
      ) : (
        <Compose {...props} focus={opened} />
      )}
      <fieldset className="lv-shows" aria-label={t("显示哪些想法")}>
        <button type="button" aria-pressed={show === "all"} onClick={() => actions.setShow(e.id, "all")}>
          {t("全部", { $ctx: "筛选：全场所有人的想法" })}
          <span>{flow.length}</span>
        </button>
        {me && (!why || mine.length) ? (
          <button type="button" aria-pressed={show === "mine"} onClick={() => actions.setShow(e.id, "mine")}>
            {t("我发的")}
            <span>{mine.length}</span>
          </button>
        ) : null}
        {hidden.length ? (
          <button type="button" aria-pressed={show === "hidden"} onClick={() => actions.setShow(e.id, "hidden")}>
            {t("已隐藏")}
            <span>{hidden.length}</span>
          </button>
        ) : null}
      </fieldset>
      {fresh > 0 ? (
        <div className="lv-newbar" role="status">
          <button type="button" className="lv-new" onClick={rise}>
            <ArrowUp size={16} aria-hidden="true" />
            {t("{n} 条新想法", { n: fresh })}
          </button>
        </div>
      ) : null}
      {pick ? (
        <div className="lv-picking" role="status">
          <span>{t("选出它重复的那条想法")}</span>
          <button type="button" className="lv-btn quiet sm" onClick={() => actions.setPick(e.id, "")}>
            {t("取消")}
          </button>
        </div>
      ) : null}
      {show === "hidden" ? (
        hidden.length ? (
          <ul className="lv-feed lv-stack">
            {hidden.map((a) => (
              <Hidden key={a.id} a={a} e={e} onRestore={closed ? undefined : run(() => restore(e.id, a.id))} useName={useName} t={t} />
            ))}
          </ul>
        ) : (
          <Empty text={t("没有隐藏的想法")} />
        )
      ) : list.length ? (
        <ol className="lv-feed lv-stack lv-stream">
          {list.map((a) => (
            <Slip
              key={a.id}
              a={a}
              me={me}
              ended={ended}
              still={why !== ""}
              time={fmt.clock(a.at, e.tz)}
              arrive={first !== null && !first.has(a.id)}
              hit={hit === a.id}
              mod={mod && !closed}
              onLike={(on) => run(() => like(e.id, a.id, on))}
              onHide={run(() => hide(e.id, a.id))}
              onDiffer={() => actions.setReply(e.id, replying === a.id ? "" : a.id)}
              quote={quoteOf(byId, a)}
              onQuote={a.re === undefined ? undefined : () => actions.setAim(e.id, a.re ?? "")}
              anchor={anchor(a.id)}
              marks={marksOf(a)}
              same={a.dupOf ? byId.get(a.dupOf) : undefined}
              onPick={pickOf(a)}
              useName={useName}
              t={t}
            >
              {replying === a.id && !why ? <Compose {...props} re={a} /> : null}
            </Slip>
          ))}
        </ol>
      ) : (
        <Empty text={syncing ? t("正在读取…") : show === "mine" ? t("你还没有发过想法") : t("暂无想法")} />
      )}
      {more ? (
        <div ref={foot} className="lv-earlier">
          <button type="button" className="lv-btn quiet sm" onClick={() => setShown(shown + PAGE)}>
            {t("显示更早的 {n} 条", { n: Math.min(PAGE, earlier) })}
          </button>
        </div>
      ) : null}
      {why || up ? null : (
        <button type="button" className="lv-fab" aria-label={t("写想法")} onClick={write}>
          <PenLine size={20} aria-hidden="true" />
        </button>
      )}
    </main>
  );
}

function Empty({ text }: { readonly text: string }): ReactNode {
  return (
    <div className="lv-empty lv-nothing">
      <MessagesSquare size={28} aria-hidden="true" />
      <p>{text}</p>
    </div>
  );
}

function Hidden({
  a,
  e,
  onRestore,
  useName,
  t,
}: {
  readonly a: Thought;
  readonly e: LiveEvent;
  readonly onRestore: (() => void) | undefined;
  readonly useName: LiveProps["useName"];
  readonly t: T;
}): ReactNode {
  const name = useName(a.by);
  return (
    <li className="lv-slip dim">
      <span className="lv-av" aria-hidden="true">
        <Sigil value={a.by} size={40} />
      </span>
      <div className="lv-post">
        <div className="lv-by">
          <span className="lv-who" dir="auto">
            {name}
          </span>
          <span className="lv-dotsep" aria-hidden="true">
            ·
          </span>
          <time className="lv-time">{fmt.clock(a.at, e.tz)}</time>
        </div>
        <p dir="auto">{a.text}</p>
        {onRestore ? (
          <div className="lv-acts">
            <button type="button" className="lv-act" onClick={onRestore}>
              <Eye size={16} aria-hidden="true" />
              {t("恢复")}
            </button>
          </div>
        ) : null}
      </div>
    </li>
  );
}
