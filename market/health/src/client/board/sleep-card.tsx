import { domain, fmt } from "@pol/locale/words";
import { ChevronRight, Moon } from "lucide-react";
import { type RefObject, useEffect, useRef, useState } from "react";
import { Bar, Placeholder } from "../bones.tsx";
import { localToday, useToday } from "../day.ts";
import type { Deps } from "../deps.ts";
import type { SleepPage, SleepSource } from "../lib/health/db/sleep-night.ts";
import { addDays } from "../lib/health/score/sleep/clock.ts";
import type { Summary } from "../lib/health/score/sleep/summary.ts";
import { inTime, isLate } from "../lib/limits.ts";
import { useOnce } from "../once.ts";
import { RowButton } from "../parts.tsx";
import { ageOf } from "../profile.ts";
import { Duration } from "../value.tsx";
import { daysFrom, type Pointer, SleepSpark } from "./sleep-chart.tsx";
import { BedOnly, Deviation, LatestSleep, napText } from "./sleep-latest.tsx";
import { NIGHT_TRENDS } from "./sleep-page.tsx";
import { bandLabel, SleepSources } from "./sleep-words.tsx";

const t = domain("health");
const PROFILE_MS = 3_000;

export interface SleepBoard {
  summary: Summary;
  sources: SleepSource[];
  vitals?: SleepPage["daily"];
}

const hours = (min: number): string => fmt.number(Math.round((min / 60) * 10) / 10);

export function SleepCardView({ board, today, go }: { board: SleepBoard | null; today: string; go: (path: string) => void }) {
  const s = board?.summary ?? null;
  const used = [...new Set(s?.trend?.map((n) => n.sourceId) ?? [])]
    .map((id) => board?.sources.find((x) => x.id === id))
    .filter((x): x is SleepSource => !!x);
  const last = s?.trend?.at(-1)?.day ?? null;
  const days = Array.from({ length: 30 }, (_, i) => addDays(today, i - 29));
  const weekly = s?.duration ?? null;
  const [pointer, setPointer] = useState<Pointer | null>(null);
  const vitals = NIGHT_TRENDS.filter((m) => m.key !== "sdnn").flatMap((m) => {
    const hit = board?.vitals?.find((v) => m.codes.includes(v.code));
    return hit ? [{ key: m.key, label: m.label(), text: m.show(hit.value) }] : [];
  });
  return (
    <section className="h-cat h-sl h-sl-tap" data-cat="sleep" aria-label={t("Sleep")}>
      <header className="h-cat-h">
        <span className="h-ico" aria-hidden="true">
          <Moon />
        </span>
        <h2>
          <button
            type="button"
            className="h-sl-open"
            onClick={() => go("health/sleep")}
            onPointerMove={(e) => setPointer({ x: e.clientX, y: e.clientY })}
            onPointerLeave={() => setPointer(null)}
          >
            {t("Sleep")}
          </button>
        </h2>
        <span className="h-cat-d">{last ? fmt.date(new Date(`${last}T12:00:00`), "short") : ""}</span>
        <ChevronRight className="h-sl-go" aria-hidden="true" />
      </header>
      {board === null ? (
        <Placeholder>
          <Bar h={150} />
        </Placeholder>
      ) : null}
      {s ? <LatestSleep summary={s} /> : null}
      {vitals.length ? (
        <ul className="h-rest">
          {vitals.map((v) => (
            <li key={v.key} className="h-row">
              <span className="h-n">{v.label}</span>
              <span className="h-v">{v.text}</span>
            </li>
          ))}
        </ul>
      ) : null}
      <BedOnly duration={weekly} />
      {weekly && (s?.goal || weekly.nap) ? (
        <p className="h-sl-reg">
          {s?.goal ? (
            <span className="h-val-n">
              {s.goal.custom
                ? t("Goal {min}–{max} h", { min: hours(s.goal.min), max: hours(s.goal.max) })
                : t("Recommended {min}–{max} h", { min: hours(s.goal.min), max: hours(s.goal.max) })}
            </span>
          ) : null}
          {weekly.nap ? <span className="h-val-n">{napText(weekly)}</span> : null}
        </p>
      ) : null}
      <Deviation deviation={s?.deviation ?? null} />
      {s?.trend ? <SleepSpark nights={s.trend} days={daysFrom(s.trend, days)} goal={s.goal} pointer={pointer} /> : null}
      {s?.regularity ? (
        <p className="h-sl-reg">
          {s.regularity.kind === "sri"
            ? t("Sleep regularity index {n, number} ({d, number} days)", {
                n: Math.round(s.regularity.value),
                d: Math.round(s.regularity.days),
              })
            : t("Bedtime varies by ±{n, number} min · {band}", { n: Math.round(s.regularity.sd), band: bandLabel(s.regularity.band) })}
        </p>
      ) : null}
      <SleepSources sources={used} />
    </section>
  );
}

export function useSleepBoard(
  deps: Pick<Deps, "db" | "profile">,
  stamp: number,
  on: boolean,
  last?: RefObject<SleepBoard | null>,
): { board: SleepBoard | null | undefined; failed: boolean; now: number } {
  const [board, setBoard] = useState<SleepBoard | null | undefined>(last?.current ?? undefined);
  const [failed, setFailed] = useState(false);
  const now = useToday();
  const once = useOnce(deps.db);
  const [again, setAgain] = useState(0);
  const late = useRef<Promise<string | undefined> | null>(null);
  const today = localToday(now);
  useEffect(() => {
    if (!on) return;
    const read = once(`${stamp} ${today} ${again}`);
    if (!read) return;
    let live = true;
    const known = late.current;
    late.current = null;
    const birth = known ?? deps.profile.get().then((p) => p.birth);
    void inTime(birth, PROFILE_MS)
      .catch((e: unknown) => {
        if (!isLate(e)) throw e;
        void birth.then(
          () => {
            late.current = birth;
            setAgain((n) => n + 1);
          },
          () => {},
        );
        return undefined;
      })
      .then((birth) => deps.db.rpc.sleepSummary({ today, age: birth ? ageOf(birth, Date.now()) : null }))
      .then(
        (b) => {
          if (!live) return;
          read();
          if (last) last.current = b;
          setBoard(b);
          setFailed(false);
        },
        () => {
          if (!live) return;
          setBoard((b) => b ?? null);
          setFailed(true);
        },
      );
    return () => {
      live = false;
    };
  }, [deps, today, on, stamp, last, once, again]);
  return { board, failed, now };
}

export function SleepRow({ board, go }: { board: SleepBoard | null; go: (path: string) => void }) {
  const s = board?.summary;
  const avg = s?.duration ? (s.duration.asleep ?? s.duration.bed) : null;
  return (
    <RowButton
      icon={<Moon />}
      label={t("Sleep")}
      note={avg === null ? undefined : s?.duration?.bedOnly ? t("7-night average, in bed") : t("7-night average")}
      value={avg === null ? undefined : <Duration ms={avg * 60_000} />}
      onClick={() => go("health/sleep")}
    />
  );
}
