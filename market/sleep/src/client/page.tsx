/* 睡眠的整页。手机上两页：「我」是夜空色的一块（选中那一夜的指数、时长、几点到几点、阶段）加上近七天、分享、导入；
   「城里」是这座城的居民分享的指数，点进一条看评论、写一句。宽的时候左边是我、右边是城里。
   明细只在这台设备上，顶上一个「本机」的小标记；发出去的只有分享那一行写着的几个数，旁边写明发到哪座城。
   pol: the page only draws. Each night's index, its week and what a share of either says are the model's (useMine);
   the residents' shares are the model's too (useFeed); reading an export is the interface plugin's (importer.ts),
   given as the source useJob and the action importFile. V0.2's links within the app (/sleep/city, /sleep/s/…) are
   followed by the root. Each screen keeps the HTML V0.2's view drew (test/screens/). */

import type { MainProps, Source } from "@pol/ui";
import { fmt } from "@pol/ui/helpers";
import { Sigil } from "@pol/ui-kit/figures";
import { Unsent } from "@pol/ui-kit/unsent";
import { type CSSProperties, type DragEvent, type FormEvent, type ReactNode, useEffect, useRef, useState } from "react";
import {
  SAY_MAX,
  type SleepDay,
  type SleepFeed,
  type SleepMine,
  type SleepModel,
  type SleepSay,
  type SleepShare,
  type SleepShareBody,
} from "../model.ts";
import type { Importer, Job } from "./importer.ts";
import "./sleep.css";

/** What 睡眠's registration hands its page (index.ts). */
export interface SleepFace {
  readonly hooks: { readonly mine: Source<SleepMine>; readonly feed: Source<SleepFeed>; readonly job: Source<Job | null> };
  readonly importFile: Importer["importFile"];
  readonly wipe: SleepModel["wipe"];
  readonly share: SleepModel["share"];
  readonly say: SleepModel["say"];
  readonly off: SleepModel["off"];
}

export type SleepProps = MainProps<SleepFace, "sleep">;
type T = SleepProps["t"];
type UseName = SleepProps["useName"];
type UseMine = SleepProps["useMine"];
type UseFeed = SleepProps["useFeed"];
/** An action as the page runs it: what it throws is said at the foot of the page, and it answers false. */
type Run = <A extends unknown[]>(fn: (...args: A) => Promise<unknown>) => (...args: A) => Promise<unknown>;

/** The city the person is in, as V0.2's view read it; null when in none. */
interface Here {
  readonly id: string;
  readonly name: string;
  readonly member: boolean;
}

/* 记录时的时区里的钟点、日期：先挪到那个时区，再按 UTC 写 */
const clock = (ms: number, off: number): string => fmt.dateTime(ms + off * 60000, { hour: "2-digit", minute: "2-digit", timeZone: "UTC" });
const noon = (day: string): number => Date.parse(`${day}T12:00:00Z`);
const dayLong = (day: string): string => fmt.dateTime(noon(day), { month: "long", day: "numeric", weekday: "short", timeZone: "UTC" });
const dayShort = (day: string): string => fmt.dateTime(noon(day), { month: "numeric", day: "numeric", timeZone: "UTC" });
const weekday = (day: string): string => fmt.dateTime(noon(day), { weekday: "narrow", timeZone: "UTC" });
/** The date `n` days after `day` (before, when negative). */
const shift = (day: string, n: number): string => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const hm = (min: number, t: T): string => {
  const h = Math.floor(min / 60);
  const m = min % 60;
  return h ? (m ? t("{h} 小时 {m} 分", { h, m }) : t("{h} 小时", { h })) : t("{m} 分", { m });
};
const band = (s: number): string => (s >= 85 ? "a" : s >= 70 ? "b" : s >= 50 ? "c" : "d");
const period = (b: SleepShareBody): string => (b.span === "week" ? `${dayShort(shift(b.day, -6))} – ${dayShort(b.day)}` : dayShort(b.day));
const STAGES = (t: T): readonly (readonly ["deep" | "rem" | "light" | "awake", string, number])[] => [
  ["deep", t("深睡"), 2],
  ["rem", t("快速眼动"), 3],
  ["light", t("浅睡"), 1],
  ["awake", t("清醒"), 0],
];
/* pol: a shared night's or week's hours (half hours) in the same words as a night's length */
const hours = (h: number, t: T): string => hm(Math.round(h * 60), t);

/** What wraps an SVG so that it takes no room of its own, as V0.2's Raw did. */
function Contents({ children }: { readonly children: ReactNode }): ReactNode {
  return <span style={{ display: "contents" }}>{children}</span>;
}

const Back = (): ReactNode => (
  <Contents>
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M14 6l-6 6 6 6" />
    </svg>
  </Contents>
);
const Lock = (): ReactNode => (
  <Contents>
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="5" y="11" width="14" height="9" rx="2" />
      <path d="M8 11V8a4 4 0 0 1 8 0v3" />
    </svg>
  </Contents>
);
const Next = (): ReactNode => (
  <Contents>
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M10 6l6 6-6 6" />
    </svg>
  </Contents>
);
const Talk = (): ReactNode => (
  <Contents>
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" aria-hidden="true">
      <path d="M4 5h16v11H9l-5 4z" />
    </svg>
  </Contents>
);
const Mark = ({ did, size }: { readonly did: string; readonly size: number }): ReactNode => (
  <Contents>
    <Sigil value={did} size={size} />
  </Contents>
);

/** The residents' shares in `here`; none while the feed read is another city's. */
const sharesIn = (feed: SleepFeed, here: Here | null): readonly SleepShare[] => (here && feed.city === here.id ? feed.shares : []);

export function SleepPage({
  sub,
  useMine,
  useFeed,
  useJob,
  useMe,
  useCity,
  useApps,
  useName,
  importFile,
  wipe,
  share,
  say,
  off,
  go,
  toast,
  t,
}: SleepProps): ReactNode {
  const parts = (sub || "").split("/");
  const tab = parts[0] === "city" || parts[0] === "s" ? "city" : "me";
  const title = useApps((apps) => apps.find((a) => a.name === "sleep")?.title ?? "sleep");
  const me = useMe((m) => m.did) ?? "";
  const id = useCity((c) => c.did);
  const name = useCity((c) => c.name);
  const member = useCity((c) => c.resident);
  const here: Here | null = id === "" ? null : { id, name, member };
  /* pol: when the city side has nothing to show (no share, no city, no share opened), a wide page is one column and
     the city's note sits under the person's own, instead of a column of blank (sleep.css) */
  const shares = useFeed((f) => sharesIn(f, here).length);
  const quiet = !(parts[0] === "s" && parts[1]) && shares === 0;
  const [drag, setDrag] = useState(false);
  const run: Run =
    (fn) =>
    async (...args) => {
      try {
        return await fn(...args);
      } catch (e) {
        toast(e instanceof Error ? e.message : String(e), true);
        return false;
      }
    };
  /** Reads an export and keeps its nights; says how many were new, or why it could not. */
  const take = (file: File): void => {
    importFile(file).then(
      (added) => {
        if (added === null) return;
        toast(added ? t("已导入 {n} 夜", { n: added }) : t("没有新数据"));
      },
      (e: unknown) => toast(e instanceof Error ? e.message : String(e), true),
    );
  };
  const hasFiles = (e: DragEvent): boolean => [...(e.dataTransfer?.types ?? [])].includes("Files");
  const kit = { useMine, useFeed, useName, t };
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: a file dropped anywhere on the page is imported, as in V0.2
    <div
      className="frame sl-frame"
      onDragOver={(e) => {
        if (hasFiles(e)) {
          e.preventDefault();
          setDrag(true);
        }
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setDrag(false);
      }}
      onDrop={(e) => {
        if (!hasFiles(e)) return;
        e.preventDefault();
        setDrag(false);
        const file = e.dataTransfer.files[0];
        if (file) take(file);
      }}
    >
      <div className="sl" data-tab={tab} data-quiet={quiet ? "" : undefined}>
        <header className="sl-top">
          <button type="button" className="home" data-home aria-label={t("返回桌面")}>
            <Back />
          </button>
          <h1>{title}</h1>
          <nav className="sl-tabs">
            <a href="/sleep" className={tab === "me" ? "on" : ""}>
              {t("个人")}
            </a>
            <a href="/sleep/city" className={tab === "city" ? "on" : ""}>
              {t("城内")}
            </a>
          </nav>
          <span className="sl-lock" title={t("明细仅存于本机")}>
            <Lock />
            {t("本机")}
          </span>
        </header>
        <section className="sl-me">
          <Mine {...kit} useJob={useJob} me={me} here={here} take={take} wipe={wipe} share={share} off={off} run={run} />
        </section>
        <section className="sl-city">
          {parts[0] === "s" && parts[1] ? (
            <Detail key={parts[1]} {...kit} id={parts[1]} me={me} here={here} say={say} off={off} go={go} run={run} />
          ) : (
            <Feed {...kit} here={here} />
          )}
        </section>
      </div>
      {drag ? <div className="sl-drop">{t("松开以导入")}</div> : null}
    </div>
  );
}

interface Kit {
  readonly useMine: UseMine;
  readonly useFeed: UseFeed;
  readonly useName: UseName;
  readonly t: T;
}

/* ---------- 我 ---------- */
function Mine({
  useMine,
  useFeed,
  useJob,
  me,
  here,
  take,
  wipe,
  share,
  off,
  run,
  t,
}: Kit & {
  readonly useJob: SleepProps["useJob"];
  readonly me: string;
  readonly here: Here | null;
  readonly take: (file: File) => void;
  readonly wipe: SleepFace["wipe"];
  readonly share: SleepFace["share"];
  readonly off: SleepFace["off"];
  readonly run: Run;
}): ReactNode {
  const loaded = useMine((m) => m.loaded);
  const broken = useMine((m) => m.broken);
  const days = useMine((m) => m.days);
  const nights = useMine((m) => m.nights);
  const [pick, setPick] = useState("");
  const day = pick && nights.has(pick) ? pick : days.at(-1) || "";
  if (!loaded) return <div className="sl-hero" />;
  /* pol: with no night there is no index to show: no empty dial, no 「– 指数」 */
  if (!day) {
    return (
      <>
        <div className="sl-hero sl-blank">
          <p className="sl-say-one">{broken ? t("无法打开已保存的数据") : t("暂无睡眠数据")}</p>
          <Import useMine={useMine} useJob={useJob} take={take} primary t={t} />
        </div>
        <div className="sl-body">
          <More useMine={useMine} wipe={wipe} run={run} t={t} />
        </div>
      </>
    );
  }
  const i = days.indexOf(day);
  const shown = nights.get(day) as SleepDay;
  return (
    <>
      <Hero shown={shown} prev={days[i - 1]} next={days[i + 1]} setPick={setPick} t={t} />
      <div className="sl-body">
        <Week nights={nights} day={day} setPick={setPick} t={t} />
        <Share useFeed={useFeed} me={me} here={here} shown={shown} share={share} off={off} run={run} t={t} />
        <Import useMine={useMine} useJob={useJob} take={take} t={t} />
        <More useMine={useMine} wipe={wipe} run={run} t={t} />
      </div>
    </>
  );
}

function Dial({ score, size = 168, t }: { readonly score: number | null; readonly size?: number; readonly t: T }): ReactNode {
  const r = 70;
  const len = 2 * Math.PI * r;
  const on = score === null ? 0 : Math.max(0.02, score / 100);
  return (
    <div className={`sl-dial${score === null ? "" : ` ${band(score)}`}`} style={{ "--s": `${size}px` } as CSSProperties}>
      <svg viewBox="0 0 160 160" aria-hidden="true">
        <circle cx="80" cy="80" r={r} className="track" />
        {score === null ? null : (
          <circle cx="80" cy="80" r={r} className="arc" strokeDasharray={`${len * on} ${len}`} transform="rotate(-90 80 80)" />
        )}
      </svg>
      <span className={`n${score === null ? " none" : ""}`}>{score === null ? "–" : score}</span>
      <span className="l">{t("指数")}</span>
    </div>
  );
}

function Hero({
  shown,
  prev,
  next,
  setPick,
  t,
}: {
  readonly shown: SleepDay;
  readonly prev: string | undefined;
  readonly next: string | undefined;
  readonly setPick: (day: string) => void;
  readonly t: T;
}): ReactNode {
  const n = shown.night;
  const s = shown.score;
  const staged = n.deep + n.rem + n.light > 0;
  const total = Math.max(1, Math.round((n.e - n.s) / 60000));
  return (
    <div className="sl-hero">
      <div className="sl-daynav">
        <button type="button" disabled={!prev} onClick={() => prev && setPick(prev)} aria-label={t("前一夜")}>
          <Back />
        </button>
        <span>{dayLong(n.day)}</span>
        <button type="button" disabled={!next} onClick={() => next && setPick(next)} aria-label={t("后一夜")}>
          <Next />
        </button>
      </div>
      <Dial score={s.score} t={t} />
      <p className="sl-dur">{hm(n.asleep, t)}</p>
      <p className="sl-span">
        {clock(n.s, n.off)} – {clock(n.e, n.off)}
      </p>
      <div className={`sl-hypno${staged ? "" : " flat"}`} aria-hidden="true">
        {n.segs.map(([at = 0, len = 0, code], k) => (
          <i key={k} className={`k${code}`} style={{ left: `${(at / total) * 100}%`, width: `${Math.max(0.3, (len / total) * 100)}%` }} />
        ))}
      </div>
      {staged ? (
        <ul className="sl-stages">
          {/* pol: a stage the source did not record (no REM from some watches) is left out, not written as 0 分 */}
          {STAGES(t)
            .filter(([k]) => n[k] > 0)
            .map(([k, label, code]) => (
              <li key={k}>
                <i className={`k${code}`} />
                {label}
                <b>{hm(n[k], t)}</b>
              </li>
            ))}
        </ul>
      ) : null}
      <p className="sl-parts">
        <span>
          {t("时长")} <b>{s.duration}</b>
        </span>
        <span>
          {t("规律")} <b>{s.regular ?? "—"}</b>
        </span>
        <span>
          {t("连续")} <b>{s.continuity ?? "—"}</b>
        </span>
      </p>
    </div>
  );
}

function Week({
  nights,
  day,
  setPick,
  t,
}: {
  readonly nights: ReadonlyMap<string, SleepDay>;
  readonly day: string;
  readonly setPick: (day: string) => void;
  readonly t: T;
}): ReactNode {
  const w = nights.get(day)?.week ?? null;
  const list = Array.from({ length: 7 }, (_, i) => shift(day, i - 6));
  return (
    <div className="sl-card">
      <div className="sl-cardhead">
        <h3>{t("近 7 天")}</h3>
        {w ? <span className={`sl-badge ${band(w.score)}`}>{w.score}</span> : null}
      </div>
      <div className="sl-bars">
        {list.map((d) => {
          const n = nights.get(d);
          return (
            /* pol: a bar's length is said, not written under it: the night picked shows it above, in the one way lengths are written */
            <button
              type="button"
              key={d}
              className={`sl-bar${d === day ? " on" : ""}`}
              disabled={!n}
              onClick={() => setPick(d)}
              aria-label={n ? `${dayLong(d)} ${hm(n.night.asleep, t)}` : dayLong(d)}
            >
              <span className="col">
                {n ? (
                  <i className={band(n.score.score)} style={{ height: `${Math.min(100, (n.night.asleep / 600) * 100)}%` }} />
                ) : (
                  <i className="none" />
                )}
              </span>
              <span className="d">{weekday(d)}</span>
            </button>
          );
        })}
      </div>
      {w ? (
        <p className="meta">
          {t("平均 {time}", { time: hm(w.asleep, t) })}
          {w.regular !== null ? ` · ${t("规律 {n}", { n: w.regular })}` : ""}
        </p>
      ) : null}
    </div>
  );
}

/* 分享：只有这一行写着的几个数出去，发到现在这座城 */
function Share({
  useFeed,
  me,
  here,
  shown,
  share,
  off,
  run,
  t,
}: {
  readonly useFeed: UseFeed;
  readonly me: string;
  readonly here: Here | null;
  readonly shown: SleepDay;
  readonly share: SleepFace["share"];
  readonly off: SleepFace["off"];
  readonly run: Run;
  readonly t: T;
}): ReactNode {
  const [span, setSpan] = useState<"night" | "week">("night");
  const [busy, setBusy] = useState(false);
  const day = shown.night.day;
  const mine = useFeed((f) => sharesIn(f, here).find((r) => r.by === me && r.body.span === span && r.body.day === day));
  if (!here) return null;
  if (!here.member) return <p className="sl-note">{t("仅本城居民可分享")}</p>;
  const weekBody = shown.share.week;
  const body = span === "week" ? weekBody : shown.share.night;
  const act = (fn: () => Promise<unknown>) => async (): Promise<void> => {
    setBusy(true);
    try {
      await run(fn)();
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="sl-card sl-share">
      <div className="sl-seg" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={span === "night"}
          className={span === "night" ? "on" : ""}
          onClick={() => setSpan("night")}
        >
          {t("当夜")}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={span === "week"}
          className={span === "week" ? "on" : ""}
          disabled={!weekBody}
          onClick={() => setSpan("week")}
        >
          {t("本周")}
        </button>
      </div>
      {body ? (
        <p className="sl-preview">
          <b className={band(body.score)}>{body.score}</b>
          <span>{hours(body.hours, t)}</span>
          {body.regular !== undefined ? <span>{t("规律 {n}", { n: body.regular })}</span> : null}
          {body.nights ? <span>{t("{n} 夜", { n: body.nights })}</span> : null}
        </p>
      ) : null}
      <div className="sl-act">
        {mine ? (
          <>
            <span className="chip ok">{t("已分享")}</span>
            <button type="button" className="link danger" disabled={busy} onClick={act(() => off(mine.id))}>
              {t("撤回")}
            </button>
          </>
        ) : (
          <button type="button" className="btn primary" disabled={!body || busy} onClick={act(() => share(span, day))}>
            {t("分享")}
          </button>
        )}
        <span className="sl-to">{t("发送至「{city}」", { city: here.name })}</span>
      </div>
    </div>
  );
}

function Import({
  useMine,
  useJob,
  take,
  primary = false,
  t,
}: {
  readonly useMine: UseMine;
  readonly useJob: SleepProps["useJob"];
  readonly take: (file: File) => void;
  readonly primary?: boolean;
  readonly t: T;
}): ReactNode {
  const input = useRef<HTMLInputElement>(null);
  const job = useJob((j) => j);
  const meta = useMine((m) => m.meta);
  return (
    <div className="sl-import">
      <input
        ref={input}
        type="file"
        hidden
        accept=".zip,.xml,.db,.sqlite,application/zip,text/xml,application/x-sqlite3,application/vnd.sqlite3"
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (f) take(f);
        }}
      />
      {job ? (
        <div className="sl-prog" role="progressbar" aria-valuenow={Math.round(job.p * 100)} aria-valuemin={0} aria-valuemax={100}>
          <i style={{ width: `${job.p * 100}%` }} />
          <span>{t("读取 {p}%", { p: Math.round(job.p * 100) })}</span>
        </div>
      ) : (
        <button type="button" className={`btn${primary ? " primary sl-moon" : ""}`} onClick={() => input.current?.click()}>
          {t("导入")}
        </button>
      )}
      {meta && !job && !primary ? (
        <span className="meta">
          {fmt.date(meta.at)} · {meta.kind === "hc" ? "Health Connect" : t("Apple 健康")}
        </span>
      ) : null}
    </div>
  );
}

function More({
  useMine,
  wipe,
  run,
  t,
}: {
  readonly useMine: UseMine;
  readonly wipe: SleepFace["wipe"];
  readonly run: Run;
  readonly t: T;
}): ReactNode {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const x = setTimeout(() => setArmed(false), 4000);
    return () => clearTimeout(x);
  }, [armed]);
  const n = useMine((m) => m.days.length);
  return (
    <>
      <details className="sl-more">
        <summary>{t("导出方法")}</summary>
        <p>
          <b>iPhone</b> {t("健康 → 右上角头像 → 导出所有健康数据 → 存储到「文件」")}
        </p>
        <p>
          <b>{t("安卓")}</b> {t("Health Connect → 管理数据 → 备份和恢复 → 导出")}
        </p>
      </details>
      <details className="sl-more">
        <summary>{t("指数算法")}</summary>
        <ul>
          <li>{t("时长占 50%：睡眠 7–9 小时为满分")}</li>
          <li>{t("规律占 30%：睡眠中点与前几夜相差半小时以内为满分")}</li>
          <li>{t("连续占 20%：睡眠时间占比 90% 以上为满分")}</li>
        </ul>
      </details>
      {n ? (
        <details className="sl-more">
          <summary>{t("本机明细")}</summary>
          <p className="sl-wipe">
            <span className="chip">{t("{n} 夜 · 加密", { n })}</span>
            <button
              type="button"
              className="link danger"
              onClick={
                armed
                  ? run(async () => {
                      await wipe();
                      setArmed(false);
                    })
                  : () => setArmed(true)
              }
            >
              {armed ? t("再次点击以清除") : t("清除")}
            </button>
          </p>
          <p className="meta">{t("清除后需重新导入；已分享的内容不受影响")}</p>
        </details>
      ) : null}
    </>
  );
}

/* ---------- 城里 ---------- */
function Feed({ useFeed, useName, here, t }: Kit & { readonly here: Here | null }): ReactNode {
  const list = useFeed((f) => sharesIn(f, here));
  if (!here) return <p className="empty sl-pad">{t("尚未加入城")}</p>;
  return (
    <div className="sl-pad">
      <header className="sl-ch">
        <h2>{here.name}</h2>
        {here.member ? null : <span className="chip sm">{t("参观")}</span>}
      </header>
      {list.length ? (
        <div className="sl-feed">
          {list.map((r) => (
            <Row key={r.id} r={r} useName={useName} t={t} />
          ))}
        </div>
      ) : (
        <p className="empty">{t("城内暂无分享")}</p>
      )}
    </div>
  );
}

function Row({ r, useName, t }: { readonly r: SleepShare; readonly useName: UseName; readonly t: T }): ReactNode {
  const name = useName(r.by);
  return (
    <a className="sl-row" href={`/sleep/s/${r.id}`}>
      <Mark did={r.by} size={44} />
      <span className="grow">
        <strong>
          {name} <Unsent pending={r.pending} />
        </strong>
        <span>
          {period(r.body)} · {hours(r.body.hours, t)}
          {r.body.regular !== undefined ? ` · ${t("规律 {n}", { n: r.body.regular })}` : ""}
        </span>
      </span>
      {r.says.length ? (
        <span className="sl-n">
          <Talk />
          {r.says.length}
        </span>
      ) : null}
      <span className={`sl-badge ${band(r.body.score)}`}>{r.body.score}</span>
    </a>
  );
}

function Detail({
  useFeed,
  useName,
  id,
  me,
  here,
  say,
  off,
  go,
  run,
  t,
}: Kit & {
  readonly id: string;
  readonly me: string;
  readonly here: Here | null;
  readonly say: SleepFace["say"];
  readonly off: SleepFace["off"];
  readonly go: SleepProps["go"];
  readonly run: Run;
}): ReactNode {
  const r = useFeed((f) => sharesIn(f, here).find((x) => x.id === id));
  const back = (
    <a className="home ghost sl-back" href="/sleep/city" aria-label={t("返回城内列表")}>
      <Back />
    </a>
  );
  if (!r) {
    return (
      <div className="sl-pad">
        {back}
        <p className="empty">{t("此分享已不存在")}</p>
      </div>
    );
  }
  const b = r.body;
  return (
    <div className="sl-pad">
      {back}
      <div className="sl-dcard">
        <Mark did={r.by} size={56} />
        <Name did={r.by} useName={useName} />
        <p className="meta">{b.span === "week" ? t("{range} 当周", { range: period(b) }) : dayLong(b.day)}</p>
        <Dial score={b.score} size={132} t={t} />
        <p className="sl-stats">
          <span>{hours(b.hours, t)}</span>
          {b.regular !== undefined ? <span>{t("规律 {n}", { n: b.regular })}</span> : null}
          {b.nights ? <span>{t("{n} 夜", { n: b.nights })}</span> : null}
        </p>
        {r.by === me ? (
          <button
            type="button"
            className="link danger"
            onClick={run(async () => {
              await off(r.id);
              go("/sleep/city");
            })}
          >
            {t("撤回")}
          </button>
        ) : null}
      </div>
      <div className="sl-says">
        {r.says.map((s) => (
          <SayRow key={s.id} s={s} me={me} useName={useName} off={off} run={run} t={t} />
        ))}
      </div>
      {here?.member ? <Say say={say} run={run} id={r.id} here={here} t={t} /> : null}
    </div>
  );
}

function Name({ did, useName }: { readonly did: string; readonly useName: UseName }): ReactNode {
  return <h2>{useName(did)}</h2>;
}

function SayRow({
  s,
  me,
  useName,
  off,
  run,
  t,
}: {
  readonly s: SleepSay;
  readonly me: string;
  readonly useName: UseName;
  readonly off: SleepFace["off"];
  readonly run: Run;
  readonly t: T;
}): ReactNode {
  const name = useName(s.by);
  return (
    <div className="sl-say">
      <Mark did={s.by} size={32} />
      <div className="grow">
        <b>{name}</b> <span className="meta">{fmt.ago(s.at)}</span> <Unsent pending={s.pending} />
        <p>{s.body.text}</p>
      </div>
      {s.by === me ? (
        <button type="button" className="sl-x" aria-label={t("撤回")} onClick={run(() => off(s.id))}>
          ×
        </button>
      ) : null}
    </div>
  );
}

function Say({
  say,
  run,
  id,
  here,
  t,
}: {
  readonly say: SleepFace["say"];
  readonly run: Run;
  readonly id: string;
  readonly here: Here;
  readonly t: T;
}): ReactNode {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const send = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (!text.trim() || busy) return;
    setBusy(true);
    const ok = await run(() => say(id, text))();
    setBusy(false);
    if (ok !== false) setText("");
  };
  return (
    <form className="sl-sayform" onSubmit={send}>
      <textarea
        className="field"
        rows={2}
        value={text}
        maxLength={SAY_MAX}
        placeholder={t("发表评论")}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) void send(e);
        }}
      />
      <div className="sl-act">
        <button type="submit" className="btn primary" disabled={!text.trim() || busy}>
          {t("发送")}
        </button>
        <span className="sl-to">{t("发送至「{city}」", { city: here.name })}</span>
      </div>
    </form>
  );
}
