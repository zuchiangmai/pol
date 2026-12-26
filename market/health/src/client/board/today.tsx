import { domain, fmt } from "@pol/locale/words";
import { Activity, Footprints, HeartPulse } from "lucide-react";
import type { ReactNode } from "react";
import type { LatestRow } from "../db/handlers.ts";
import { localDay } from "../lib/health/score/sleep/clock.ts";
import { shownOf } from "../model.ts";
import { metricName } from "../names.ts";
import { Value } from "../value.tsx";
import { localToday } from "./sleep-today.ts";

const t = domain("health");

const TILES: { code: string; icon: ReactNode }[] = [
  { code: "loinc:40443-4", icon: <HeartPulse /> },
  { code: "loinc:55423-8", icon: <Footprints /> },
  { code: "x:recovery_score", icon: <Activity /> },
];

export const tilesOf = (rows: readonly LatestRow[]) =>
  TILES.flatMap(({ code, icon }) => {
    const row = rows.find((r) => r.code === code && r.value !== null);
    return row ? [{ code, icon, row }] : [];
  });

export function Today({ tiles, now }: { tiles: ReturnType<typeof tilesOf>; now: number }) {
  return (
    <ul className="h-today" aria-label={t("Latest readings")}>
      {tiles.map(({ code, icon, row }) => (
        <li key={code}>
          <span className="h-ico" aria-hidden="true">
            {icon}
          </span>
          <b>
            <Value s={shownOf(row)} />
          </b>
          <span>{metricName(code, row.name)}</span>
          <small>{localDay(row.start_ms, row.tz_min) === localToday(now) ? t("Today") : fmt.date(row.start_ms, "short")}</small>
        </li>
      ))}
    </ul>
  );
}
