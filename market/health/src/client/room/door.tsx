import { domain } from "@pol/locale/words";
import { useMemo } from "react";
import { InkCircle } from "../ink/ink-circle.tsx";
import { nightMark } from "../ink/night.ts";
import type { RoomReport } from "../lib/health/db/room-report.ts";
import type { RoomNight } from "../lib/health/score/room/report.ts";
import { notedOf } from "./night-report.tsx";
import { dayText, shortDay, together } from "./room-words.ts";

const t = domain("health");

const MOST = 12;

let left: string | null = null;

export function markLeft(stay: string): void {
  left = stay;
}

export function takeLeft(stay: string): boolean {
  const here = left === stay;
  left = null;
  return here;
}

function NightCircle({ day, night, at }: { day: string; at: number; night: RoomNight | undefined }) {
  const slept = night?.sleep ? night : undefined;
  const mark = useMemo(() => (slept ? nightMark(slept.stages, slept.window, day) : null), [slept, day]);
  return (
    <li style={{ animationDelay: `${at * 0.25}s` }}>
      <InkCircle id={day} size={72} mark={mark} line={slept ? 0 : 1} />
      <small aria-hidden="true">{shortDay(day)}</small>
      <span className="visually-hidden">
        {slept ? t("{date}, sleep recorded", { date: dayText(day) }) : t("{date}, no sleep record", { date: dayText(day) })}
      </span>
    </li>
  );
}

export function Farewell({ name, days, report, time }: { name: string; days: string[]; report: RoomReport | null; time: string }) {
  const nights = new Map(report?.nights.flatMap((n) => (n.kind === "night" ? [[n.day, n] as const] : [])));
  const shown = report ? days.slice(-MOST) : [];
  const slept = shown.filter((d) => nights.get(d)?.sleep).length;
  const noted = report ? notedOf(report) : 0;
  const legend = [
    shown.length < days.length && shown.length ? t("These are the last 12 nights.") : null,
    slept ? t("Each circle is one night.") : null,
    slept < shown.length ? t("A thin line is a night with no sleep record.") : null,
  ].filter((x) => x !== null);
  return (
    <section className="h-sec h-greet" aria-labelledby="h-bye">
      {shown.length ? (
        <ul className="h-bye-l">
          {shown.map((day, i) => (
            <NightCircle key={day} day={day} at={i} night={nights.get(day)} />
          ))}
        </ul>
      ) : null}
      <h2 id="h-bye">
        {days.length
          ? t("{n, plural, one {You stayed # night in {room}.} other {You stayed # nights in {room}.}}", { n: days.length, room: name })
          : t("You spent {time} in {room}.", { time, room: name })}
      </h2>
      {noted ? (
        <p>
          {t(
            "{n, plural, one {# night has something to note. It’s written below.} other {# nights have something to note. They’re written below.}}",
            { n: noted },
          )}
        </p>
      ) : null}
      {legend.length ? <p className="h-greet-m">{legend.reduce(together)}</p> : null}
      <p>{t("Take your time on the way.")}</p>
    </section>
  );
}
