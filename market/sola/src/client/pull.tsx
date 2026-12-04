import { recordSlug } from "@pol/app-kit";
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

interface Here {
  readonly c: { readonly id: string; readonly name: string };
}

type Got = Readonly<Record<string, readonly SolaRemote[] | null | undefined>>;

interface AutoState {
  readonly key: "off" | "stopped" | "away" | "bad" | "ok" | "wait";
  readonly by?: string;
  readonly since?: string;
  readonly host?: string;
  readonly next?: number;
  readonly at?: number;
}

function autoState(l: SolaLayer, cid: string, f: SolaFollow): AutoState {
  const g = here(l, cid) ? l.autos.get(f.group.id) : undefined;
  if (!g?.auto) return { key: "off" };
  const who = { by: g.by, since: g.auto.since };
  if (!(here(l, cid) && l.reviewers.has(g.by))) return { key: "stopped", ...who };
  const st = statusAt(l, cid)?.auto;
  if (!st || st.key !== g.auto.key) return { key: "away", host: g.host, ...who };
  if (st.ok === false) return { key: "bad", next: st.next || 0, ...who };
  return st.at ? { key: "ok", at: st.at, ...who } : { key: "wait", ...who };
}

const sinceLabel = (k: string): string => mdLabel(wallOf(k));
const todayKey = (now: number): string => wall(now, localTz()).key;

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
  useEffect(() => {
    void now;
    let live = true;
    const all = [...taken.values()].sort((a, b) => b.start - a.start);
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
    toast(t("Updated {n, plural, one {# event} other {# events}}", { n: fixes.length }));
    setFixes([]);
  };
  return (
    <>
      {fixes.length && !closed ? (
        <div className="cu-note warn sl-fix">
          <span className="grow">
            {t("{n, plural, one {# imported event changed} other {# imported events changed}} on Social Layer", { n: fixes.length })}
          </span>
          <button type="button" className="cu-b sm" disabled={busy} onClick={run(sync)}>
            {t("Sync Changes")}
          </button>
        </div>
      ) : null}
      <div className="sl-pull">
        <section className="cu-card">
          <h3>
            {t("Followed Groups")}
            <span className="grow" />
            {closed ? null : (
              <button type="button" className="cu-b sm" onClick={() => setFollowing(true)}>
                {t("Follow")}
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
            <p className="cu-quiet">{t("No groups followed yet", { $ctx: "group list summary" })}</p>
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
  const ours = f.group.id === bound ? ` · ${t("This city’s group")}` : "";
  const line =
    s.key === "off"
      ? (got === null ? t("Couldn’t connect.") : t("{n, plural, one {# upcoming} other {# upcoming}}", { n: got?.length || 0 })) + ours
      : s.key === "stopped"
        ? `${t("{name} stepped down", { name: names.of(s.by ?? "") })} · ${t("{n} imported", { $ctx: "event count in status", n })}`
        : `${t("From {date}", { date: sinceLabel(s.since ?? "") })} · ${t("{n} imported", { $ctx: "event count in status", n })}`;
  const tag =
    s.key === "ok" ? (
      <i className="cu-tag ok">{t("Synced {time}", { time: at(s.at ?? 0) })}</i>
    ) : s.key === "bad" ? (
      <>
        <i className="cu-tag warn">{t("Can’t connect to Social Layer")}</i>
        {s.next ? <span className="cu-quiet sl-small">{t("Retrying {time}", { time: at(s.next) })}</span> : null}
      </>
    ) : s.key === "wait" ? (
      <i className="cu-tag soft">{t("Queued")}</i>
    ) : s.key === "away" ? (
      <i className="cu-tag">{s.host ? t("Running on {host}", { host: s.host }) : t("Running on another server")}</i>
    ) : s.key === "stopped" ? (
      <i className="cu-tag bad">
        {t("Stopped", { $ctx: "Tag: the person who turned on auto-import stepped down, so auto-import stopped" })}
      </i>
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
            aria-label={t("Auto-Import")}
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
            {t("Turn On Again")}
          </button>
        ) : null}
        {on && can ? (
          <button type="button" className="cu-b sm ghost" disabled={busy} onClick={() => setSheet("auto")}>
            {t("Settings", { $ctx: "Button: change the start date and scope of auto-import" })}
          </button>
        ) : null}
        {!on && can ? (
          <button type="button" className="cu-b sm ghost" disabled={busy} onClick={run(() => unfollow(c, f))}>
            {t("Unfollow")}
          </button>
        ) : null}
      </div>
      {sheet === "auto" ? <AutoSheet {...props} onClose={() => setSheet(null)} /> : null}
      {sheet === "stop" ? <StopSheet c={c} f={f} n={n} autoOff={props.autoOff} onClose={() => setSheet(null)} t={t} /> : null}
    </li>
  );
}

const DOT: Readonly<Record<PullState, number>> = { taken: 0, open: 1, skipped: 2, ours: 3, cancelled: 4 };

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
  const rows = xs.map((x) => ({ x, s: pullState(x, ctx), started: now >= x.start }));
  const open = rows.filter((r) => r.s === "open").map((r) => r.x);
  const have = rows.filter((r) => r.s === "taken").length;
  const all = [...Object.values(got).flatMap((g) => g || []), ...lists.flatMap((l) => l || [])];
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
      list.length > 1
        ? t("{n, plural, one {# event} other {# events}} imported to {city}’s calendar", { n: list.length, city: c.name })
        : t("Imported to {city}’s calendar", { city: c.name }),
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
                {t("Today")}
              </button>
            ) : null}
            <button type="button" className="sl-nav" aria-label={t("Previous Month")} onClick={() => toMonth(-1)}>
              ‹
            </button>
            <button type="button" className="sl-nav" aria-label={t("Next Month")} onClick={() => toMonth(1)}>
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
                  aria-label={
                    ys.length ? t("{date}, {n, plural, one {# event} other {# events}}, {k} imported", { date, n: ys.length, k }) : date
                  }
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
            {t("Imported", { $ctx: "Tag: this event has been imported into the city calendar" })}
            <u className="open" />
            {t("Not imported")}
            {autoFrom ? (
              <>
                <u className="auto" />
                {t("Auto-Import")}
              </>
            ) : null}
          </p>
        </div>
        <div className="sl-day">
          <div className="sl-day-h">
            <h3>{dayLabel(wallOf(day))}</h3>
            {xs.length ? (
              <span className="cu-quiet">
                {t("{n, plural, one {# event} other {# events}}", { n: xs.length })}
                {have ? ` · ${t("{n} imported", { n: have })}` : ""}
              </span>
            ) : null}
            <span className="grow" />
            {open.length > 1 && !closed ? (
              <button type="button" className="cu-b sm primary" disabled={busy} onClick={run(takeIn(open))}>
                {t("Import All {n} on This Day", { n: open.length })}
              </button>
            ) : null}
          </div>
          {!follows.length ? (
            <p className="cu-empty">{t("No groups followed yet")}</p>
          ) : failed ? (
            <p className="cu-empty sl-retry">
              {t("Can’t connect to Social Layer")}
              <button type="button" className="cu-b sm ghost" onClick={() => setAgain((n) => n + 1)}>
                {t("Try Again")}
              </button>
            </p>
          ) : (
            <>
              {missing.length ? (
                <p className="cu-quiet sl-retry">
                  {`${fmt.list(missing)} · ${t("Couldn’t connect.")}`}
                  <button type="button" className="cu-b sm ghost" onClick={() => setAgain((n) => n + 1)}>
                    {t("Try Again")}
                  </button>
                </p>
              ) : null}
              {!xs.length ? (
                <p className="cu-empty">{loading ? t("Loading…") : t("No events on this day")}</p>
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
                          {rest.length ? (
                            <span className="m">
                              {t("{n, plural, one {# more later in this series} other {# more later in this series}}", { n: rest.length })}
                            </span>
                          ) : null}
                        </a>
                        <span className="sl-do">
                          {s === "taken" && e ? (
                            <a className="cu-tag ok" href={`/curate/calendar/${recordSlug(e.id, e.title)}`}>
                              {t("Imported", { $ctx: "Tag: this event has been imported into the city calendar" })}
                            </a>
                          ) : null}
                          {s === "ours" ? <i className="cu-tag on">{t("Posted by this city")}</i> : null}
                          {s === "cancelled" ? (
                            <i className="cu-tag">{t("Canceled", { $ctx: "Tag: this event was canceled on Social Layer" })}</i>
                          ) : null}
                          {s === "skipped" ? <i className="cu-tag">{t("Skipped")}</i> : null}
                          {closed ? null : s === "open" || s === "skipped" ? (
                            <button type="button" className="cu-b sm" disabled={busy} onClick={run(takeIn([x]))}>
                              {t("Import", { $ctx: "Button: import this event from Social Layer into the city calendar" })}
                            </button>
                          ) : null}
                          {rest.length && !closed ? (
                            <button type="button" className="cu-b sm" disabled={busy} onClick={run(takeIn([x, ...rest]))}>
                              {t("Whole Series")}
                            </button>
                          ) : null}
                          {s === "open" && !started && !closed ? (
                            <button type="button" className="cu-b sm ghost" disabled={busy} onClick={run(() => skip(c, [x.id]))}>
                              {t("Skip")}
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
            <p className="cu-to sl-from">{t("This city has closed. You can no longer import events.")}</p>
          ) : (
            <p className="cu-to sl-from">
              {t("From Social Layer · imported events go on {city}’s calendar, signed by you", { city: c.name, $key: true })}
            </p>
          )}
        </div>
      </div>
    </section>
  );
}
