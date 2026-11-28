// 录制's page. Not recording: the event to record (pressed, the next one),
// the red key, and the takes made. Recording: the timer, the level, the words
// heard, 标重点, 停止 and a photo. The look is tape.css: a dark ground and one
// red key; while recording the whole page does one thing. Where the city does
// not transcribe, a resident reads the city's line in place of the words
// (V0.2's city-off.js); pol's host runs no key to set for it, so the line has
// no 前往配置. In a closed city (zumind 0184) every take, mark and photo
// would sign a record to the city, which it takes no more: the red key, 标重点,
// a photo and 重试 are not there, one line says why, and 停止 stays so that a
// take under way when the city closed can still turn the microphone off.
//
// Every component here is given props and nothing else: the desk, the take
// under way, the clock and whether the browser is online as hooks (useDesk,
// useRec, useClock, useOnline), the standard kit (useApps, useCity, toast),
// the recorder's actions, and `t` for 录制's words.

import type { MainProps, Source } from "@pol/ui";
import { fmt } from "@pol/ui/helpers";
import { Chevron } from "@pol/ui-kit/chevron";
import { PageBar } from "@pol/ui-kit/page-bar";
import { type ChangeEvent, type ReactNode, useMemo, useRef } from "react";
import type { TapeDesk, TapeEvent } from "../model.ts";
import { candidatesOf, isHost, moderates, nowIn, phase, storable, sttOn, timeOf, wall } from "./lib/ev.ts";
import { clock, timer } from "./lib/tape.ts";
import type { Rec } from "./recorder.ts";
import type { TapeStoreProps } from "./store.ts";
import "./tape.css";

const LEVEL_BARS: readonly number[] = Array.from({ length: 48 }, (_, n) => n);

/** What 录制's registration hands its page (index.ts): the desk, the recorder's state and its actions. */
export interface TapeFace {
  readonly hooks: {
    readonly desk: Source<TapeDesk>;
    readonly rec: Source<Rec | null>;
    readonly clock: Source<number>;
    readonly online: Source<boolean>;
  };
  start(e: TapeEvent): Promise<void>;
  stop(): Promise<void>;
  mark(): Promise<void>;
  photo(file: File): Promise<void>;
  retry(): void;
}

export type TapeProps = MainProps<TapeFace, "tape"> & TapeStoreProps;
type T = TapeProps["t"];

const ROW_COLORS = ["#8FC1EA", "#E09A5F", "#B9A6F0", "#8CC98A", "#F0A6C8"];
const colorOf = (sp: string): string => ROW_COLORS[(Number.parseInt(sp, 10) || 0) % ROW_COLORS.length] ?? "";

/* keep：这一场存得到城的服务器（属于一座城、我住在那里）。存不到的，录音只在这台设备上，开录之前就写明 */
const destination = (t: T, on: boolean, keep: boolean): string =>
  !keep
    ? on
      ? t("声音将发送至 Soniox 转写 · 录音仅存于本机", { $key: true })
      : t("录音仅存于本机", { $key: true })
    : on
      ? t("声音将发送至 Soniox 转写 · 录音保存至城的服务器", { $key: true })
      : t("录音保存至城的服务器", { $key: true });

/** The city's line that it does not transcribe, for one who lives there (V0.2's cityOff); null when nothing is to be said. */
function offLine(
  t: T,
  desk: TapeDesk,
  city: { readonly did: string; readonly name: string; readonly resident: boolean },
  e: TapeEvent | null,
): string | null {
  if (!e?.polis || sttOn(desk, e) || city.did === "" || !city.resident) return null;
  return t("{city}尚未启用{what}", {
    city: city.name,
    what: t("转写", { $ctx: "功能的名字：录音时把声音转成文字" }),
    $note: "city 是城的名字，what 是功能的名字（设计助手、转写、画纪念章……）",
  });
}

const Off = ({ off, className }: { readonly off: string | null; readonly className: string }): ReactNode =>
  off ? <p className={`meta city-off ${className}`}>{off}</p> : null;

const Flag = (): ReactNode => (
  <span style={{ display: "contents" }}>
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M6 21V4M6 4h11l-2 4 2 4H6" />
    </svg>
  </span>
);

const Cam = (): ReactNode => (
  <span style={{ display: "contents" }}>
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinejoin="round" aria-hidden="true">
      <path d="M4 8h3l2-2.5h6L17 8h3v11H4z" />
      <circle cx="12" cy="13" r="3.5" />
    </svg>
  </span>
);

export function TapePage(props: TapeProps): ReactNode {
  const { useRec, toast } = props;
  const recording = useRec((r) => r !== null);
  const run = (fn: () => Promise<void>) => async (): Promise<void> => {
    try {
      await fn();
    } catch (x) {
      toast(x instanceof Error ? x.message : String(x), true);
    }
  };
  return <div className="frame tp-frame">{recording ? <Recording {...props} run={run} /> : <Home {...props} run={run} />}</div>;
}

type Run = (fn: () => Promise<void>) => () => Promise<void>;

/* ---------- 没在录：选一场、红键、录过的 ---------- */
function Home({
  useDesk,
  useClock,
  useApps,
  useCity,
  useStore,
  actions,
  renderFactorySlot,
  go,
  start,
  sub,
  run,
  t,
}: TapeProps & { readonly run: Run }): ReactNode {
  const desk = useDesk((d) => d);
  const now = useClock((n) => n);
  const city = useCity((c) => c);
  const title = useApps((apps) => apps.find((a) => a.name === "tape")?.title ?? "tape");
  const plain = <PageBar title={title} picture={null} back={{ label: t("返回桌面"), go: () => go("/") }} />;
  const bar = renderFactorySlot("city.bar", { title, picture: { app: { icon: "p-tablet", color: "rose" } } }, { fallback: plain });
  const line = renderFactorySlot("city.line", {});
  const list = useMemo(() => candidatesOf(desk, now), [desk, now]);
  const { takes, events: w, me } = desk;
  /* 从活动里点「录制」进来的：地址上带着那一场（the event's ref, <host>~<key>） */
  const at = (sub || "").split("/")[0] ?? "";
  const from = /^did:[^/~]+~[^/]+$/.test(at) ? at : "";
  const pickedEvent = useStore((s) => s.pickedEvent);
  const pickedFrom = useStore((s) => s.pickedFrom);
  const pick = from && pickedFrom !== from ? from : pickedEvent || from;
  const e = list.find((x) => x.id === pick) ?? list[0] ?? null;
  const choose = (): void => {
    if (list.length < 2 || e === null) return;
    const i = list.indexOf(e);
    actions.pickEvent(list[(i + 1) % list.length]?.id ?? "", from);
  };
  const on = e !== null && sttOn(desk, e);
  const closed = city.closed !== undefined;
  return (
    <div className="tp tp-home">
      {from ? null : (
        <>
          {bar}
          {line}
        </>
      )}
      <aside className="tp-side">
        {from ? (
          <header className="tp-top">
            <a className="tp-home-b" href={`/events/${from}`} aria-label={t("返回活动")}>
              <Chevron />
            </a>
            <h1>{title}</h1>
          </header>
        ) : null}
        {e ? (
          <button type="button" className="tp-ev on" onClick={choose} aria-label={list.length > 1 ? t("切换活动") : e.title}>
            <span className="tp-ev-t">
              <b>{e.title || t("未命名")}</b>
              <span>
                {timeOf(wall(e.start, e.tz))}
                {e.place ? ` · ${e.place}` : ""} ·{" "}
                {isHost(e, me)
                  ? t("发起人")
                  : e.crew.includes(me)
                    ? t("记录员")
                    : t("居民", { $ctx: "录制的活动列表里我和这一场的关系：住在它所属的城里（不是主办、记录员），单数" })}
              </span>
            </span>
            {["live", "due"].includes(phase(e, now)) ? <span className="tp-chip live">{t("进行中")}</span> : null}
            {list.length > 1 ? <span className="tp-more">{t("切换活动")}</span> : null}
          </button>
        ) : (
          <p className="tp-empty">{t("暂无可录制的活动")}</p>
        )}
        {takes.length ? (
          <section className="tp-takes">
            <h4>{t("已录制")}</h4>
            {takes.map((tk) => {
              const ev = w.get(tk.event);
              const row = (
                <>
                  <span className="tp-take-t">
                    <b>{ev?.title || t("一段录音")}</b>
                    <span>{`${fmt.dateTime(tk.at, { month: "short", day: "numeric" })} · ${clock(tk.dur)}`}</span>
                  </span>
                  <span className={`tp-chip ${tk.left ? "warn" : "ok"}`}>
                    {tk.left ? t("{n} 段未上传", { n: tk.left }) : tk.block ? t("已添加至本场活动") : t("已上传")}
                  </span>
                </>
              );
              return tk.block ? (
                <a key={tk.id} className="tp-take" href={`/archive/b/${tk.block}`}>
                  {row}
                </a>
              ) : (
                <div key={tk.id} className="tp-take">
                  {row}
                </div>
              );
            })}
          </section>
        ) : null}
      </aside>
      {closed ? (
        <main className="tp-main">
          <p className="tp-quiet">{t("这座城已关闭，不能再录制。")}</p>
        </main>
      ) : (
        <main className="tp-main">
          {e ? <span className="tp-for">{e.title}</span> : null}
          <button
            type="button"
            className="tp-rec"
            disabled={!e}
            aria-label={t("开始录制")}
            onClick={run(async () => {
              if (e) await start(e);
            })}
          >
            <i />
          </button>
          <Off off={offLine(t, desk, city, e)} className="tp-off" />
          <span className="tp-to">{destination(t, on, e === null || storable(desk, e))}</span>
        </main>
      )}
    </div>
  );
}

/* ---------- 在录 ---------- */
function Recording({
  useDesk,
  useRec,
  useClock,
  useOnline,
  useCity,
  stop,
  mark,
  photo,
  retry,
  toast,
  run,
  t,
}: TapeProps & { readonly run: Run }): ReactNode {
  const file = useRef<HTMLInputElement>(null);
  const rec = useRec((r) => r);
  const desk = useDesk((d) => d);
  const now = useClock((n) => n);
  const online = useOnline((o) => o);
  const city = useCity((c) => c);
  if (rec === null) return null;
  const el = now - rec.started;
  const sent = desk.takes.find((tk) => tk.id === rec.take)?.sent ?? 0;
  /* 流程单讲到哪一段：录的人看得到，录音在档案馆里也按它分章 */
  const ev = desk.events.get(rec.e.id) ?? rec.e;
  const i = nowIn(ev, now);
  const seg = i >= 0 ? ev.agenda[i] : undefined;
  const on = sttOn(desk, rec.e);
  const off = offLine(t, desk, city, rec.e);
  const closed = city.closed !== undefined;
  const shot = async (event: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const f = event.target.files?.[0];
    event.target.value = "";
    if (f)
      try {
        await photo(f);
      } catch (x) {
        toast(x instanceof Error ? x.message : String(x), true);
      }
  };
  return (
    <div className="tp tp-live">
      <aside className="tp-side">
        <span className="tp-for">
          {rec.e.title}
          {moderates(desk, ev) ? (
            <a className="tp-go" href={`/live/${rec.e.id}`}>
              {t("进入现场", { $ctx: "录制时的链接：去这一场的现场，录制在后台照录" })}
            </a>
          ) : null}
        </span>
        {seg ? (
          <span className="tp-seg">
            <b>{t("现在", { $ctx: "录制时：流程单正在讲的这一段" })}</b>
            {seg.title || t("未命名")}
            {seg.who ? ` · ${seg.who}` : ""}
          </span>
        ) : null}
        <div className="tp-chips">
          <span className="tp-chip rec">
            <i />
            {rec.closing ? t("正在保存") : t("录制中")}
          </span>
          <span className="tp-chip">{t("已上传至 {time}", { time: clock(sent) })}</span>
          {online ? null : <span className="tp-chip warn">{t("离线")}</span>}
          {rec.stt === "failed" ? (
            <span className="tp-chip warn">{t("转写已停止")}</span>
          ) : rec.stt === "retry" ? (
            <span className="tp-chip warn">{t("转写重连中")}</span>
          ) : null}
        </div>
        {closed ? <p className="tp-why">{t("这座城已关闭，不能再录制。")}</p> : null}
        {/* 转写停了、在等着重连：原因一行，停了的后面跟「重试」 */}
        {!closed && (rec.stt === "failed" || rec.stt === "retry") && (rec.why || rec.stt === "failed") ? (
          <p className="tp-why">
            {rec.why}
            {rec.stt === "failed" && !rec.closing ? (
              <button type="button" className="tp-why-b" onClick={() => retry()}>
                {t("重试")}
              </button>
            ) : null}
          </p>
        ) : null}
        <span className="tp-clock">{timer(el)}</span>
        <div className="tp-level" aria-hidden="true">
          {LEVEL_BARS.map((n) => {
            const v = rec.levels[rec.levels.length - 48 + n] ?? 0;
            return <span key={n} style={{ height: `${Math.round(10 + v * 90)}%` }} />;
          })}
        </div>
        <div className="tp-ctl">
          {closed ? null : (
            <button type="button" className="tp-round" aria-label={t("标记重点")} disabled={rec.closing} onClick={run(mark)}>
              <Flag />
              <span>{rec.marks}</span>
            </button>
          )}
          <button type="button" className="tp-rec stop" aria-label={t("停止")} disabled={rec.closing} onClick={run(stop)}>
            <i />
          </button>
          {closed ? null : (
            <button type="button" className="tp-round" aria-label={t("拍照")} disabled={rec.closing} onClick={() => file.current?.click()}>
              <Cam />
            </button>
          )}
          <input ref={file} type="file" accept="image/*" capture="environment" hidden onChange={(event) => void shot(event)} />
        </div>
        {rec.photos.length ? (
          <div className="tp-photos">
            {rec.photos.map((s) => (
              <img key={s} src={s} alt="" />
            ))}
          </div>
        ) : null}
        {closed ? null : <span className="tp-to">{destination(t, on, storable(desk, rec.e))}</span>}
      </aside>
      <main className="tp-text" aria-live="polite">
        {rec.shown.length ? (
          rec.shown.map((s, n) => (
            <p key={s.t} className={n < rec.shown.length - 2 ? "old" : ""}>
              <b style={{ color: colorOf(s.sp) }}>
                {s.sp ? t("说话人 {sp}", { sp: s.sp }) : ""} {clock(s.t)}
              </b>
              {s.text}
            </p>
          ))
        ) : off ? (
          <Off off={off} className="tp-quiet" />
        ) : (
          <p className="tp-quiet">{on && rec.stt !== "failed" ? t("开始说话后显示文字") : ""}</p>
        )}
      </main>
    </div>
  );
}
