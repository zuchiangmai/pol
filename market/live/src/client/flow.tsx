import { fmt } from "@pol/ui/helpers";
import { ArrowDown } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import type { Thought } from "../model.ts";
import { moderates, over } from "../phase.ts";
import { Compose, useWhy } from "./compose.tsx";
import type { LiveProps, RoomProps, T } from "./face.ts";
import { runner, Slip } from "./parts.tsx";
import type { Show } from "./store.ts";

const PAGE = 100;

/**
 * The room's flow: everyone's thoughts oldest first, the newest at the foot, or only the person's own, or (for those
 * who moderate) the hidden ones. Opened, it shows the foot; while the person is at the foot a new thought brings it
 * along, and once they have read up the new ones are counted on a pill that takes them down. The earlier ones come a
 * hundred at a time; who may write writes at the foot.
 */
export function Flow(props: RoomProps): ReactNode {
  const { e, room, useLive, useNow, useCity, useName, useStore, actions, like, hide, restore, toast, t } = props;
  const me = useLive((l) => l.me);
  const syncing = useLive((l) => l.syncing);
  const closed = useCity((c) => c.closed !== undefined);
  const ended = useNow((n) => over(e, n)) || closed;
  const why = useWhy(props);
  const mod = moderates(e, me);
  const asked = useStore((st) => st.shows[e.id] ?? "all");
  const show: Show = asked === "hidden" && !mod ? "all" : asked;
  const run = runner(toast);
  const [shown, setShown] = useState(PAGE);
  const [fresh, setFresh] = useState(0);
  const end = useRef<HTMLDivElement>(null);
  const foot = useRef(true);
  const known = useRef<ReadonlySet<string> | null>(null);
  const { flow } = room;
  const mine = me === "" ? [] : flow.filter((x) => x.by === me);
  const hidden = mod ? room.hidden : [];
  const picked = show === "mine" ? mine : flow;
  const list = picked.slice(Math.max(0, picked.length - shown));
  const earlier = picked.length - list.length;
  const down = (): void => {
    end.current?.scrollIntoView({ block: "end" });
    setFresh(0);
  };

  useEffect(() => {
    const node = end.current;
    if (!node || typeof IntersectionObserver === "undefined") return undefined;
    const io = new IntersectionObserver((xs) => {
      const at = xs.some((x) => x.isIntersecting);
      foot.current = at;
      if (at) setFresh(0);
    });
    io.observe(node);
    return () => io.disconnect();
  }, []);

  useEffect(() => {
    const was = known.current;
    known.current = new Set(flow.map((x) => x.id));
    if (was === null) {
      if (flow.length) end.current?.scrollIntoView({ block: "end" });
      return;
    }
    const added = flow.filter((x) => !was.has(x.id));
    if (!added.length || show === "hidden") return;
    if (foot.current || added.some((x) => x.by === me && x.pending)) {
      end.current?.scrollIntoView({ block: "end" });
      setFresh(0);
    } else setFresh((n) => n + added.length);
  }, [flow, me, show]);

  return (
    <>
      <main className="lv-flow">
        <fieldset className="lv-shows" aria-label={t("显示哪些想法")}>
          <button type="button" aria-pressed={show === "all"} onClick={() => actions.setShow(e.id, "all")}>
            {t("全部", { $ctx: "筛选：全场所有人的想法" })}
            <span>{flow.length}</span>
          </button>
          {me ? (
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
        {show === "hidden" ? (
          hidden.length ? (
            <ul className="lv-feed">
              {hidden.map((a) => (
                <Hidden key={a.id} a={a} onRestore={closed ? undefined : run(() => restore(e.id, a.id))} useName={useName} t={t} />
              ))}
            </ul>
          ) : (
            <p className="lv-empty">{t("没有隐藏的想法")}</p>
          )
        ) : (
          <>
            {earlier > 0 ? (
              <div className="lv-shown lv-earlier">
                <button type="button" className="lv-btn quiet sm" onClick={() => setShown(shown + PAGE)}>
                  {t("显示更早的 {n} 条", { n: Math.min(PAGE, earlier) })}
                </button>
              </div>
            ) : null}
            {list.length ? (
              <ol className="lv-feed lv-stream">
                {list.map((a) => (
                  <Slip
                    key={a.id}
                    a={a}
                    me={me}
                    ended={ended}
                    still={why !== ""}
                    time={fmt.clock(a.at, e.tz)}
                    mod={mod}
                    onLike={(on) => run(() => like(e.id, a.id, on))}
                    onHide={run(() => hide(e.id, a.id))}
                    useName={useName}
                    t={t}
                  />
                ))}
              </ol>
            ) : (
              <p className="lv-empty">{syncing ? t("正在读取…") : show === "mine" ? t("你还没有发过想法") : t("暂无想法")}</p>
            )}
          </>
        )}
        <div ref={end} className="lv-end" aria-hidden="true" />
      </main>
      <div className="lv-foot">
        {fresh > 0 ? (
          <button type="button" className="lv-new" onClick={down}>
            <ArrowDown size={16} aria-hidden="true" />
            {t("{n} 条新想法", { n: fresh })}
          </button>
        ) : null}
        {why ? <p className="lv-why">{why}</p> : <Compose {...props} />}
      </div>
    </>
  );
}

function Hidden({
  a,
  onRestore,
  useName,
  t,
}: {
  readonly a: Thought;
  readonly onRestore: (() => void) | undefined;
  readonly useName: LiveProps["useName"];
  readonly t: T;
}): ReactNode {
  const name = useName(a.by);
  return (
    <li className="lv-slip dim">
      <p dir="auto">{a.text}</p>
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
