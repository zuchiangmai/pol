import { domain } from "@pol/locale/words";
import type { Deps } from "../deps.ts";
import { Flower } from "../flower/flower.tsx";
import { Fold } from "../fold.tsx";
import type { RoomReport } from "../lib/health/db/room-report.ts";
import { isGood, type RoomNight } from "../lib/health/score/room/report.ts";
import { Duration } from "../value.tsx";
import { headingOf } from "./night-heading.ts";
import { NightView, type ReportView } from "./night-report.tsx";
import type { RoomSpan } from "./room-self.tsx";
import { dayText, findingText, zoneOfNight } from "./room-words.ts";

const t = domain("health");

const MOST = 7;

export function StayFlowers({ nights }: { nights: number }) {
  if (!nights) return null;
  const drawn = Math.min(nights, MOST);
  return (
    <div className="h-bouquet">
      <div aria-hidden="true">
        {Array.from({ length: drawn }, (_, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: the same flower for every night, never reordered
          <Flower key={i} size={drawn > 4 ? 60 : 84} />
        ))}
      </div>
      {nights > drawn ? <small>{t("{n, plural, one {and # more night} other {and # more nights}}", { n: nights - drawn })}</small> : null}
    </div>
  );
}

const noteOf = (n: RoomNight): string | null => {
  const f = n.findings.find((x) => !isGood(x));
  return f ? findingText(f, zoneOfNight(n.window)).title : null;
};

export function StayNights({ deps, stay, name, view, now }: { deps: Deps; stay: RoomSpan; name: string; view: ReportView; now: number }) {
  const report: RoomReport | null = view.report;
  if (!report?.nights.length) return null;
  const list = [...report.nights].reverse();
  const told = { now, from: stay.from, past: true, morning: false };
  return (
    <section className="h-folds" aria-label={t("Each night")}>
      {list.map((n) => {
        const head = headingOf(n, told);
        return (
          <Fold
            key={n.day}
            lazy
            open={list.length === 1}
            title={n.kind === "nap" ? `${head} · ${dayText(n.day)}` : head}
            sub={report.unsure ? null : noteOf(n)}
            note={
              n.sleep ? (
                <b>
                  <Duration ms={n.sleep.asleepMs ?? n.sleep.bedMs} />
                  {n.sleep.asleepMs === null ? <small> {t("in bed")}</small> : null}
                </b>
              ) : n.kind === "night" && !report.unsure ? (
                t("No sleep record")
              ) : null
            }
          >
            <NightView deps={deps} stay={stay} name={name} report={report} n={n} told={told} />
          </Fold>
        );
      })}
      {view.older ? (
        <button type="button" className="h-nt-all" onClick={view.older}>
          {t("Earlier days")}
        </button>
      ) : null}
    </section>
  );
}
