// 收入, a tab of Social Layer's section in 策展: on the left the groups the
// city follows, each with its automatic intake (on, where it has got to, and
// its sheets); on the right a month's calendar of the followed groups' events,
// how many each day and how many taken in, past days too; a day picked lists
// all of it, to take in or skip one by one, or a whole series. Events taken in
// that changed or were cancelled there since are offered to follow, in one
// line at the top.

import { dir } from "@pol/locale/words";
import { fmt } from "@pol/ui/helpers";
import { Switch } from "@pol/ui-kit/switch";
import { type KeyboardEvent, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { FROM, type SolaDrift, type SolaEvent, type SolaFollow, type SolaLayer, type SolaRemote } from "../model.ts";
import { bindOf, here, reviews, statusAt, useRun } from "./common.tsx";
import type { Names, SolaPageProps, SolaProps } from "./face.ts";
import { clock, dayLabel, localTz, mdLabel, wall, wallFmt, wallOf, weekday, weekStart } from "./lib/ev.ts";
import { dayOf, drift, monthCells, type PullContext, type PullState, pullState, seriesRest, shiftMonth } from "./lib/sola.ts";
import { AutoSheet, FollowSheet, StopSheet } from "./sheets.tsx";

/** The city as the pane passes it on. */
interface Here {
  readonly c: { readonly id: string; readonly name: string };
}

/** A group's coming events: undefined while they are read, null where they could not be. */
type Got = Readonly<Record<string, readonly SolaRemote[] | null | undefined>>;

/** How a group's automatic intake stands, as its row says it. */
export interface AutoState {
  readonly key: "off" | "stopped" | "away" | "bad" | "ok" | "wait";
  readonly by?: string;
  readonly since?: string;
  readonly host?: string;
  readonly next?: number;
  readonly at?: number;
}

/**
 * How a followed group's intake stands (the newest grant of it, sola/auto): off; stopped, its giver left office;
 * away, its key is not this city's host's; on this city's host: ok (taken in), bad (could not reach Social Layer),
 * wait (no round yet). `by` gave it, `since` is its first day.
 */
export function autoState(l: SolaLayer, cid: string, f: SolaFollow): AutoState {
  const g = here(l, cid) ? l.autos.get(f.group.id) : undefined;
  if (!g?.auto) return { key: "off" };
  const who = { by: g.by, since: g.auto.since };
  if (!(here(l, cid) && l.reviewers.has(g.by))) return { key: "stopped", ...who };
  const st = statusAt(l, cid)?.auto;
  if (!st || st.key !== g.auto.key) return { key: "away", host: g.host, ...who };
  if (st.ok === false) return { key: "bad", next: st.next || 0, ...who };
  return st.at ? { key: "ok", at: st.at, ...who } : { key: "wait", ...who };
}

/** A day's label from its key. */
export const sinceLabel = (k: string): string => mdLabel(wallOf(k));
/** The day it is today here (YYYY-MM-DD). */
export const todayKey = (now: number): string => wall(now, localTz()).key;

/** Runs `fn` over `list`, at most `n` at once. */
async function pool<T, U>(list: readonly T[], fn: (x: T) => Promise<U>, n = 6): Promise<U[]> {
  const out: U[] = new Array(list.length);
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, list.length) }, async () => {
      while (i < list.length) {
        const k = i++;
        out[k] = await fn(list[k] as T);
      }
    }),
  );
  return out;
}

export function Pull(props: SolaPageProps & Here): ReactNode {
  const { c, useLayer, useNow, useCity, upcoming, peek, follow2, ours, toast, t } = props;
  const [run, busy] = useRun(toast);
  // A closed city (zumind 0184) takes nothing in: what it follows and what it took are shown, and nothing is followed, taken or skipped.
  const closed = useCity((x) => x.closed !== undefined);
  const [following, setFollowing] = useState(false);
  const follows = useLayer((l) => (here(l, c.id) ? l.follows : []));
  const skips = useLayer((l) => (here(l, c.id) ? l.skips : new Set<string>()));
  const events = useLayer((l) => l.events);
  const autos = useLayer((l) => l.autos);
  const sent = useLayer((l) => statusAt(l, c.id)?.events);
  const now = useNow((n) => n);
  const [got, setGot] = useState<Got>({});
  const [fixes, setFixes] = useState<readonly (readonly [SolaEvent, SolaDrift])[]>([]);
  const key = follows.map((f) => `${f.group.id}:${f.tags.join(",")}`).join(" ");
  const followsRef = useRef(follows);
  followsRef.current = follows;
  useEffect(() => {
    void key;
    let live = true;
    for (const f of followsRef.current)
      upcoming(f.group.id, f.tags).then(
        (list) => {
          if (live) setGot((g) => ({ ...g, [f.group.id]: list }));
        },
        () => {
          if (live) setGot((g) => ({ ...g, [f.group.id]: null }));
        },
      );
    return () => {
      live = false;
    };
  }, [key, upcoming]);
  const mine = useMemo(() => [...events.values()].filter((e) => e.polis === c.id), [events, c.id]);
  const taken = useMemo(() => new Map(mine.flatMap((e): [string, SolaEvent][] => (e.src?.from === FROM ? [[e.src.id, e]] : []))), [mine]);
  /* 收进来的每一场（结束了的、取消了的也算）：去那边看一眼改没改、取没取消、恢复没恢复。最近的先看 */
  useEffect(() => {
    void now;
    let live = true;
    const all = [...taken.values()].sort((a, b) => b.start - a.start);
    /* 开着自动收入的组由主机跟着改；它跟不上的只有一样——那边后来增减联合主办（列表里看不出来）：这几场只列主办名单那一项，
       由能审的人按一下。还没补上名单的（主机正在补）不列 */
    const covered = (e: SolaEvent): boolean => {
      const g = e.src?.gid ? autos.get(e.src.gid) : undefined;
      return !!g?.auto && g.auto.key === c.id;
    };
    const ours = (e: SolaEvent, d: SolaDrift | null): SolaDrift | null =>
      !d || !covered(e) ? d : d.srcHosts && e.srcHosts.length ? { srcHosts: d.srcHosts } : null;
    pool(all, (e) =>
      peek(e.src?.id ?? "").then(
        (x): readonly [SolaEvent, SolaDrift | null] => [e, ours(e, drift(e, x))],
        (): readonly [SolaEvent, SolaDrift | null] => [e, null],
      ),
    ).then((xs) => {
      if (live) setFixes(xs.filter((x): x is readonly [SolaEvent, SolaDrift] => x[1] !== null));
    });
    return () => {
      live = false;
    };
  }, [taken, autos, c.id, peek, now]);
  /* 本城发出去的：主机说发到了哪一场，或者回链指着本城的活动页 */
  const ctx = useMemo((): PullContext => {
    const pushed = new Set(
      Object.values(sent ?? {})
        .map((x) => (x.url || "").split("/").pop())
        .filter(Boolean),
    );
    const back = (u: string): boolean => {
      try {
        return ours(u) && new URL(u).pathname.startsWith("/events/");
      } catch {
        return false;
      }
    };
    return { taken, skips, ours: (x) => pushed.has(x.id) || back(x.external) };
  }, [taken, skips, sent, ours]);
  const sync = async (): Promise<void> => {
    await follow2(c, fixes);
    toast(t("已同步更新 {n} 场", { n: fixes.length }));
    setFixes([]);
  };
  return (
    <>
      {fixes.length && !closed ? (
        <div className="cu-note warn sl-fix">
          <span className="grow">{t("已收入的 {n} 场在 Social Layer 上有改动", { n: fixes.length })}</span>
          <button type="button" className="cu-b sm" disabled={busy} onClick={run(sync)}>
            {t("同步更新")}
          </button>
        </div>
      ) : null}
      <div className="sl-pull">
        <section className="cu-card">
          <h3>
            {t("已订阅的组")}
            <span className="grow" />
            {closed ? null : (
              <button type="button" className="cu-b sm" onClick={() => setFollowing(true)}>
                {t("订阅")}
              </button>
            )}
          </h3>
          {follows.length ? (
            <ul className="cu-rows">
              {follows.map((f) => (
                <FollowRow
                  key={f.group.id}
                  {...props}
                  f={f}
                  busy={busy}
                  run={run}
                  got={got[f.group.id]}
                  n={mine.filter((e) => e.src?.gid === f.group.id).length}
                />
              ))}
            </ul>
          ) : (
            <p className="cu-quiet">{t("尚未订阅组")}</p>
          )}
        </section>
        <Cal {...props} follows={follows} got={got} ctx={ctx} run={run} busy={busy} />
      </div>
      {following ? (
        <FollowSheet
          c={c}
          searchGroups={props.searchGroups}
          follow={props.follow}
          toast={toast}
          onClose={() => setFollowing(false)}
          t={t}
        />
      ) : null}
    </>
  );
}

type Run = ReturnType<typeof useRun>[0];

/* 收入页上订阅的组那一行：组名、接下来几场或自动收入到哪了、自动收入的开关、一个状态小标记（几点已同步、无法连接、已停止、
   在别的主机上运行），和设置、取消订阅。开关、设置打开两张纸；能审的人才点得了 */
function FollowRow(
  props: SolaProps &
    Here & {
      readonly f: SolaFollow;
      readonly got: readonly SolaRemote[] | null | undefined;
      readonly n: number;
      readonly busy: boolean;
      readonly run: Run;
    },
): ReactNode {
  const { c, f, got, n, busy, run, useLayer, useCity, useNames, unfollow, t } = props;
  const [sheet, setSheet] = useState<"auto" | "stop" | null>(null);
  const s = useLayer((l) => autoState(l, c.id, f));
  const closed = useCity((x) => x.closed !== undefined);
  const can = useLayer((l) => reviews(l, c.id)) && !closed;
  const bound = useLayer((l) => bindOf(l, c.id)?.group.id);
  const names: Names = useNames((x) => x);
  const on = s.key !== "off" && s.key !== "stopped";
  const at = (ms: number): string => clock(wall(ms, localTz()));
  const ours = f.group.id === bound ? ` · ${t("本城的组")}` : "";
  const line =
    s.key === "off"
      ? (got === null ? t("无法连接") : t("即将举行 {n} 场", { n: got?.length || 0 })) + ours
      : s.key === "stopped"
        ? `${t("{name} 已卸任", { name: names.of(s.by ?? "") })} · ${t("已收入 {n} 场", { n })}`
        : `${t("自 {date} 起", { date: sinceLabel(s.since ?? "") })} · ${t("已收入 {n} 场", { n })}`;
  const tag =
    s.key === "ok" ? (
      <i className="cu-tag ok">{t("{time} 已同步", { time: at(s.at ?? 0) })}</i>
    ) : s.key === "bad" ? (
      <>
        <i className="cu-tag warn">{t("无法连接 Social Layer")}</i>
        {s.next ? <span className="cu-quiet sl-small">{t("{time} 重试", { time: at(s.next) })}</span> : null}
      </>
    ) : s.key === "wait" ? (
      <i className="cu-tag soft">{t("排队中")}</i>
    ) : s.key === "away" ? (
      <i className="cu-tag">{s.host ? t("在 {host} 上运行", { host: s.host }) : t("在其他服务器上运行")}</i>
    ) : s.key === "stopped" ? (
      <i className="cu-tag bad">{t("已停止", { $ctx: "小标记：开启自动收入的人卸任了，自动收入停了" })}</i>
    ) : null;
  return (
    <li className="sl-follow">
      <div className="sl-frow">
        <span className="grow">
          <b>{f.group.nickname}</b>
          <span className="m">{line}</span>
        </span>
        {closed ? null : (
          <Switch
            className="sl-switch"
            aria-label={t("自动收入")}
            checked={on}
            disabled={busy || !can}
            onCheckedChange={() => setSheet(on ? "stop" : "auto")}
          />
        )}
      </div>
      <div className="sl-frow">
        {tag}
        <span className="grow" />
        {s.key === "stopped" && can ? (
          <button type="button" className="cu-b sm primary" disabled={busy} onClick={() => setSheet("auto")}>
            {t("重新开启")}
          </button>
        ) : null}
        {on && can ? (
          <button type="button" className="cu-b sm ghost" disabled={busy} onClick={() => setSheet("auto")}>
            {t("设置", { $ctx: "按钮：改自动收入的起始日期、范围" })}
          </button>
        ) : null}
        {!on && can ? (
          <button type="button" className="cu-b sm ghost" disabled={busy} onClick={run(() => unfollow(c, f))}>
            {t("取消订阅")}
          </button>
        ) : null}
      </div>
      {sheet === "auto" ? <AutoSheet {...props} onClose={() => setSheet(null)} /> : null}
      {sheet === "stop" ? <StopSheet c={c} f={f} n={n} autoOff={props.autoOff} onClose={() => setSheet(null)} t={t} /> : null}
    </li>
  );
}

/** The dots' order: taken first, then open, then the faint ones (skipped, sent by the city, cancelled). */
const DOT: Readonly<Record<PullState, number>> = { taken: 0, open: 1, skipped: 2, ours: 3, cancelled: 4 };

/* 月历和那一天：日子由人挑，过去的也能挑；同一天的几场按时间排 */
function Cal(
  props: SolaPageProps &
    Here & {
      readonly follows: readonly SolaFollow[];
      readonly got: Got;
      readonly ctx: PullContext;
      readonly run: Run;
      readonly busy: boolean;
    },
): ReactNode {
  const { c, follows, got, ctx, run, busy, useLayer, useNow, useCity, useStore, actions, month: monthOf, take, skip, toast, t } = props;
  const now = useNow((n) => n);
  const closed = useCity((x) => x.closed !== undefined);
  const today = todayKey(now);
  const storeDay = useStore((s) => s.day);
  const day = storeDay || today;
  const [again, setAgain] = useState(0);
  const [data, setData] = useState<Got>({});
  const grid = useRef<HTMLDivElement>(null);
  const keyed = useRef(false);
  const month = day.slice(0, 7);
  const ws = useMemo(weekStart, []);
  const { cells, from, to } = useMemo(() => monthCells(month, ws), [month, ws]);
  /* 订的组连同只要的标签：标签变了算另一份 */
  const keys = useMemo(() => follows.map((f) => `${f.group.id}:${f.tags.join(",")}`), [follows]);
  const keysKey = keys.join(" ");
  const multi = keys.length > 1;
  const followsRef = useRef(follows);
  followsRef.current = follows;
  const keysRef = useRef(keys);
  keysRef.current = keys;
  useEffect(() => {
    void keysKey;
    void again;
    let live = true;
    followsRef.current.forEach((f, i) => {
      const k = `${keysRef.current[i]}|${from}`;
      monthOf(f.group.id, from, to, f.tags).then(
        (xs) => {
          if (live) setData((d) => ({ ...d, [k]: xs }));
        },
        () => {
          if (live) setData((d) => ({ ...d, [k]: null }));
        },
      );
    });
    return () => {
      live = false;
    };
  }, [keysKey, from, to, again, monthOf]);
  const lists = useMemo(() => keys.map((k) => data[`${k}|${from}`]), [keys, data, from]);
  const loading = lists.some((x) => x === undefined);
  const failed = lists.length > 0 && lists.every((x) => x === null);
  /* 几个组里有取不到的（不是全部）：写出是哪几个，能重试；取到的照常列 */
  const missing = failed ? [] : follows.filter((_, i) => lists[i] === null).map((f) => f.group.nickname);
  const byDay = useMemo(() => {
    const m = new Map<string, SolaRemote[]>();
    const seen = new Set<string>();
    for (const xs of lists)
      for (const x of xs || []) {
        if (seen.has(x.id)) continue;
        seen.add(x.id);
        const k = dayOf(x);
        m.set(k, [...(m.get(k) ?? []), x]);
      }
    for (const xs of m.values()) xs.sort((a, b) => a.start - b.start);
    return m;
  }, [lists]);
  /* 方向键换了日子：焦点跟过去（翻到别的月也一样） */
  useEffect(() => {
    if (keyed.current) {
      keyed.current = false;
      grid.current?.querySelector<HTMLElement>(`[data-day="${day}"]`)?.focus();
    }
  }, [day]);
  const step = (k: string, n: number): string =>
    new Date(Date.UTC(Number(k.slice(0, 4)), Number(k.slice(5, 7)) - 1, Number(k.slice(8, 10)) + n)).toISOString().slice(0, 10);
  const toMonth = (n: number): void => {
    const m = shiftMonth(month, n);
    const last = new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)), 0)).getUTCDate();
    actions.setDay(`${m}-${String(Math.min(Number(day.slice(8, 10)), last)).padStart(2, "0")}`);
  };
  const onKey = (ev: KeyboardEvent): void => {
    const n = ({ ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 } as Readonly<Record<string, number>>)[ev.key];
    if (n) {
      ev.preventDefault();
      keyed.current = true;
      actions.setDay(step(day, dir() === "rtl" && Math.abs(n) === 1 ? -n : n));
    } else if (ev.key === "PageUp" || ev.key === "PageDown") {
      ev.preventDefault();
      keyed.current = true;
      toMonth(ev.key === "PageUp" ? -1 : 1);
    }
  };
  const xs = byDay.get(day) || [];
  /* 开始了的（过去的、正在进行的）只能收入，不再给「跳过」「整个系列」 */
  const rows = xs.map((x) => ({ x, s: pullState(x, ctx), started: now >= x.start }));
  const open = rows.filter((r) => r.s === "open").map((r) => r.x);
  const have = rows.filter((r) => r.s === "taken").length;
  const all = [...Object.values(got).flatMap((g) => g || []), ...lists.flatMap((l) => l || [])];
  /* 自动收入：开着的几个组里最早的起始日期（那以后的日子铺一层淡色） */
  const autoFrom = useLayer(
    (l) =>
      follows
        .map((f) => autoState(l, c.id, f))
        .filter((s) => ["ok", "bad", "wait", "away"].includes(s.key))
        .map((s) => s.since ?? "")
        .sort()[0] || "",
  );
  const takeIn = (list: readonly SolaRemote[]) => async (): Promise<void> => {
    await take(c, list);
    toast(
      list.length > 1 ? t("{n} 场已收入 {city} 的日历", { n: list.length, city: c.name }) : t("已收入 {city} 的日历", { city: c.name }),
    );
  };
  return (
    <section className="cu-card sl-cal-card">
      <div className="sl-cal-in">
        <div className="sl-cal">
          <div className="sl-cal-top">
            <b>{wallFmt(wallOf(`${month}-01`), { year: "numeric", month: "long" })}</b>
            {day !== today ? (
              <button type="button" className="cu-b sm ghost" onClick={() => actions.setDay(today)}>
                {t("今天")}
              </button>
            ) : null}
            <button type="button" className="sl-nav" aria-label={t("上个月")} onClick={() => toMonth(-1)}>
              ‹
            </button>
            <button type="button" className="sl-nav" aria-label={t("下个月")} onClick={() => toMonth(1)}>
              ›
            </button>
          </div>
          <div className="sl-cal-wd" aria-hidden="true">
            {[0, 1, 2, 3, 4, 5, 6].map((d) => (
              <span key={d}>{weekday((d + ws) % 7, "narrow")}</span>
            ))}
          </div>
          {/* biome-ignore lint/a11y/noStaticElementInteractions: the arrow keys move between the days, each a button */}
          <div className="sl-cal-g" ref={grid} onKeyDown={onKey} aria-busy={loading}>
            {cells.map((cell) => {
              const ys = byDay.get(cell.key) || [];
              const ss = ys.map((x) => pullState(x, ctx)).sort((a, b) => DOT[a] - DOT[b]);
              const k = ss.filter((s) => s === "taken").length;
              const date = mdLabel(wallOf(cell.key));
              return (
                <button
                  key={cell.key}
                  type="button"
                  data-day={cell.key}
                  tabIndex={cell.key === day ? 0 : -1}
                  aria-pressed={cell.key === day}
                  aria-label={ys.length ? t("{date}，{n} 场，已收入 {k} 场", { date, n: ys.length, k }) : date}
                  className={`sl-cal-d${cell.out ? " out" : ""}${cell.key === today ? " now" : ""}${cell.key === day ? " on" : ""}${autoFrom && cell.key >= autoFrom ? " auto" : ""}`}
                  onClick={() => actions.setDay(cell.key)}
                >
                  <span>{cell.d}</span>
                  <i className="sl-dots">
                    {ys
                      .slice()
                      .sort((a, b) => DOT[pullState(a, ctx)] - DOT[pullState(b, ctx)])
                      .slice(0, 5)
                      .map((x) => (
                        <u key={x.id} className={pullState(x, ctx)} />
                      ))}
                  </i>
                </button>
              );
            })}
          </div>
          <p className="sl-legend" aria-hidden="true">
            <u className="taken" />
            {t("已收入", { $ctx: "小标记：这一场已收进城的日历" })}
            <u className="open" />
            {t("未收入")}
            {autoFrom ? (
              <>
                <u className="auto" />
                {t("自动收入")}
              </>
            ) : null}
          </p>
        </div>
        <div className="sl-day">
          <div className="sl-day-h">
            <h3>{dayLabel(wallOf(day))}</h3>
            {xs.length ? (
              <span className="cu-quiet">
                {t("{n} 场", { n: xs.length })}
                {have ? ` · ${t("已收入 {n}", { n: have })}` : ""}
              </span>
            ) : null}
            <span className="grow" />
            {open.length > 1 && !closed ? (
              <button type="button" className="cu-b sm primary" disabled={busy} onClick={run(takeIn(open))}>
                {t("收入这一天的 {n} 场", { n: open.length })}
              </button>
            ) : null}
          </div>
          {!follows.length ? (
            <p className="cu-empty">{t("暂无订阅的组")}</p>
          ) : failed ? (
            <p className="cu-empty sl-retry">
              {t("无法连接 Social Layer")}
              <button type="button" className="cu-b sm ghost" onClick={() => setAgain((n) => n + 1)}>
                {t("重试")}
              </button>
            </p>
          ) : (
            <>
              {missing.length ? (
                <p className="cu-quiet sl-retry">
                  {`${fmt.list(missing)} · ${t("无法连接")}`}
                  <button type="button" className="cu-b sm ghost" onClick={() => setAgain((n) => n + 1)}>
                    {t("重试")}
                  </button>
                </p>
              ) : null}
              {!xs.length ? (
                <p className="cu-empty">{loading ? t("正在读取") : t("这一天暂无活动")}</p>
              ) : (
                <ul className="cu-rows sl-evs">
                  {rows.map(({ x, s, started }) => {
                    const rest = s === "open" && !started ? seriesRest(x, all, ctx) : [];
                    const meta = [multi ? x.group.nickname : "", x.place].filter(Boolean).join(" · ");
                    const e = s === "taken" ? ctx.taken.get(x.id) : undefined;
                    return (
                      <li key={x.id} className={`sl-ev ${s}`}>
                        <span className="sl-time">{clock(wall(x.start, x.tz))}</span>
                        <a className="grow cu-plain" href={x.url} target="_blank" rel="noopener">
                          <b dir="auto">{x.title}</b>
                          {meta ? (
                            <span className="m" dir="auto">
                              {meta}
                            </span>
                          ) : null}
                          {rest.length ? <span className="m">{t("同系列之后另有 {n} 场", { n: rest.length })}</span> : null}
                        </a>
                        <span className="sl-do">
                          {s === "taken" && e ? (
                            <a className="cu-tag ok" href={`/curate/${c.id}/calendar/${e.id}`}>
                              {t("已收入", { $ctx: "小标记：这一场已收进城的日历" })}
                            </a>
                          ) : null}
                          {s === "ours" ? <i className="cu-tag on">{t("由本城发送")}</i> : null}
                          {s === "cancelled" ? (
                            <i className="cu-tag">{t("已取消", { $ctx: "小标记：Social Layer 上这一场已取消" })}</i>
                          ) : null}
                          {s === "skipped" ? <i className="cu-tag">{t("已跳过")}</i> : null}
                          {closed ? null : s === "open" || s === "skipped" ? (
                            <button type="button" className="cu-b sm" disabled={busy} onClick={run(takeIn([x]))}>
                              {t("收入", { $ctx: "按钮：把 Social Layer 上的这一场收进城的日历" })}
                            </button>
                          ) : null}
                          {rest.length && !closed ? (
                            <button type="button" className="cu-b sm" disabled={busy} onClick={run(takeIn([x, ...rest]))}>
                              {t("整个系列")}
                            </button>
                          ) : null}
                          {s === "open" && !started && !closed ? (
                            <button type="button" className="cu-b sm ghost" disabled={busy} onClick={run(() => skip(c, [x.id]))}>
                              {t("跳过")}
                            </button>
                          ) : null}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              )}
            </>
          )}
          {closed ? (
            <p className="cu-to sl-from">{t("这座城已关闭，不能再收入活动。")}</p>
          ) : (
            <p className="cu-to sl-from">{t("取自 Social Layer · 收入的活动进入 {city} 的日历，署名为你", { city: c.name, $key: true })}</p>
          )}
        </div>
      </div>
    </section>
  );
}
