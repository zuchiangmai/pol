import { domain } from "@pol/locale/words";
import type { RoomReport } from "../lib/health/db/room-report.ts";
import { notedOf } from "./night-report.tsx";
import { StayFlowers } from "./stay-flowers.tsx";

const t = domain("health");

let left: string | null = null;

export function markLeft(stay: string): void {
  left = stay;
}

export const isLeaving = (stay: string): boolean => left === stay;

export function takeLeft(stay: string): boolean {
  const here = left === stay;
  left = null;
  return here;
}

export function Farewell({ name, nights, report, time }: { name: string; nights: number; report: RoomReport | null; time: string }) {
  const noted = report ? notedOf(report) : 0;
  return (
    <section className="h-sec h-greet" aria-labelledby="h-bye">
      <StayFlowers nights={nights} />
      <h2 id="h-bye">
        {nights
          ? t("{n, plural, one {We spent # night together.} other {We spent # nights together.}}", { n: nights })
          : t("You spent {time} in {room}.", { time, room: name })}
      </h2>
      <p>{t("I’ll be here, looking forward to seeing you again.")}</p>
      {noted ? (
        <p className="h-greet-m">
          {t(
            "{n, plural, one {# night has something to note. It’s written below.} other {# nights have something to note. They’re written below.}}",
            { n: noted },
          )}
        </p>
      ) : null}
    </section>
  );
}
