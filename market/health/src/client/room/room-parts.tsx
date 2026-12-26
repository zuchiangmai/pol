import { domain } from "@pol/locale/words";
import { Button } from "@pol/ui-kit/button";
import { BedDouble, Droplets, Haze, Thermometer, Wind } from "lucide-react";
import { type ReactNode, useId, useState } from "react";
import { Bar, BoneAir, Placeholder } from "../bones.tsx";
import type { Deps } from "../deps.ts";
import type { RoomReading } from "../lib/health/db/room.ts";
import type { AirLevel } from "../lib/health/score/room/bands.ts";
import { DAY_MS, HOUR_MS } from "../lib/health/time.ts";
import { metricName } from "../names.ts";
import { Failed } from "../parts.tsx";
import { AIR_CODES, comfortOf, gaugeOf, num, RoomChart, showsNights, stampIn, summaryOf, unitOf, withUnit } from "./room-chart.tsx";
import { bucketsOf, quantize, ROOM_PULL_MS, type RoomSpan, type RoomView, type Side, sizeFor, useSeries, zoneFor } from "./room-data.ts";
import type { RoomStay } from "./room-flow.ts";

const t = domain("health");
export const STALE_MS = 2 * 3_600_000;
const ARRIVING_MS = 2 * ROOM_PULL_MS;
export const QUIET_MS = 20 * 86_400_000;
export const ICONS: Record<string, ReactNode> = {
  "x:room_temperature": <Thermometer />,
  "x:room_humidity": <Droplets />,
  "x:room_co2": <Wind />,
  "x:room_pm25": <Haze />,
  "x:bed_temperature": <BedDouble />,
};

export const failText = (code: string): string => {
  switch (code) {
    case "network":
      return t("Can’t reach the server. Check your connection.");
    case "slow":
      return t("Too many requests. Try again later.");
    case "clock":
      return t("This device’s clock is off. Correct it and try again.");
    case "gone":
      return t("Can’t find this room.");
    case "denied":
      return t("Checking in needs a ZU account.");
    default:
      return t("Something went wrong. Try again.");
  }
};

function Tag({ code, value, level }: { code: string; value: number; level?: AirLevel | undefined }) {
  const c = comfortOf(code, value, level);
  return c ? (
    <span className="h-tag" data-tone={c.tone}>
      {c.text}
    </span>
  ) : null;
}

function Gauge({ code, value }: { code: string; value: number }) {
  const g = gaugeOf(code, value);
  const c = comfortOf(code, value);
  if (!g || !c) return null;
  return (
    <span className="h-gauge" data-tone={c.tone} aria-hidden="true">
      <span className="h-gauge-ok" style={{ insetInlineStart: `${g.ok[0]}%`, inlineSize: `${g.ok[1] - g.ok[0]}%` }} />
      <span className="h-gauge-v" style={{ insetInlineStart: `${g.at}%` }} />
    </span>
  );
}

export function Now({
  readings,
  pick,
  picked,
  levels,
}: {
  readings: RoomReading[];
  pick?: (code: string) => void;
  picked?: string;
  levels?: Readonly<Record<string, AirLevel>>;
}) {
  const rows = AIR_CODES.map((code) => readings.find((r) => r.side === null && r.code === code)).filter((r): r is RoomReading => !!r);
  if (!rows.length) return null;
  return (
    <ul className="h-air">
      {rows.map((r) => {
        const inner = (
          <>
            <span className="h-air-i" aria-hidden="true">
              {ICONS[r.code]}
            </span>
            <span className="h-air-n">{metricName(r.code, r.code)}</span>
            {r.value === null ? (
              <span className="h-air-none">{t("No reading from the sensor")}</span>
            ) : (
              <>
                <b className="h-air-v">
                  {num(r.value)}
                  {unitOf(r.code) ? <small>{unitOf(r.code) === "%" ? "%" : ` ${unitOf(r.code)}`}</small> : null}
                </b>
                <Tag code={r.code} value={r.value} level={levels?.[r.code]} />
              </>
            )}
          </>
        );
        return (
          <li key={r.code}>
            {pick ? (
              <button type="button" className="h-air-b" aria-pressed={picked === r.code} onClick={() => pick(r.code)}>
                {inner}
              </button>
            ) : (
              <div className="h-air-b">{inner}</div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

export function Trend({
  deps,
  stay,
  code,
  side = null,
  readings,
  past = false,
}: {
  deps: Deps;
  stay: RoomSpan;
  code: string;
  side?: Side | null;
  readings: RoomReading[];
  past?: boolean;
}) {
  const [whole, setWhole] = useState(past);
  const end = quantize(stay.to ?? Date.now());
  const long = end - stay.from > 26 * HOUR_MS && !past;
  const from = past || (whole && long) ? stay.from : Math.max(stay.from, end - DAY_MS);
  const size = sizeFor(end - from);
  const id = useId();
  const { series, failed } = useSeries(deps, stay.room, from, end, size, readings, stay.winTo);
  const buckets = bucketsOf(series, code, side);
  const s = summaryOf(buckets);
  return (
    <section className="h-trend" aria-labelledby={`${id}-h`}>
      <header className="h-trend-h">
        <h3 id={`${id}-h`}>{metricName(code, code)}</h3>
        {long ? (
          <div className="h-segctl">
            <button type="button" aria-pressed={!whole} onClick={() => setWhole(false)}>
              {t("Last 24 hours")}
            </button>
            <button type="button" aria-pressed={whole} onClick={() => setWhole(true)}>
              {t("This stay")}
            </button>
          </div>
        ) : null}
      </header>
      {s ? (
        <>
          <dl className="h-trend-s">
            <div>
              <dt>{t("Mean")}</dt>
              <dd>{withUnit(code, s.avg)}</dd>
            </div>
            <div>
              <dt>{t("Lowest")}</dt>
              <dd>{withUnit(code, s.min)}</dd>
            </div>
            <div>
              <dt>{t("Highest")}</dt>
              <dd>{withUnit(code, s.max)}</dd>
            </div>
          </dl>
          <RoomChart
            name={metricName(code, code)}
            code={code}
            buckets={buckets}
            from={from}
            to={end}
            size={size}
            zone={zoneFor(stay, series)}
          />
          <p className="h-trend-k">
            {showsNights(from, end) ? (
              <>
                <span className="h-trend-k-n" aria-hidden="true" />
                {t("Night, 22:00–07:00")}
              </>
            ) : null}
            {comfortOf(code, 0) ? (
              <>
                <span className="h-trend-k-b" aria-hidden="true" />
                {t("Comfortable range")}
              </>
            ) : null}
          </p>
        </>
      ) : series ? (
        <p className="h-help">{t("No data in this period yet.")}</p>
      ) : failed ? (
        <Failed title={t("Can’t read the data.")} />
      ) : (
        <Placeholder night>
          <Bar h={44} />
          <Bar h={200} />
        </Placeholder>
      )}
    </section>
  );
}

export function Beds({
  deps,
  stay,
  readings,
  first,
  setFirst,
  past = false,
}: {
  deps: Deps;
  stay: RoomSpan;
  readings: RoomReading[];
  first: Side[];
  setFirst: ((side: Side, on: boolean) => void) | null;
  past?: boolean;
}) {
  const end = quantize(stay.to ?? Date.now());
  const from = past ? stay.from : Math.max(stay.from, end - DAY_MS);
  const size = sizeFor(end - from);
  const { series } = useSeries(deps, stay.room, from, end, size, readings, stay.winTo);
  const sides = ([null, "left", "right"] as const).filter((side) =>
    past
      ? bucketsOf(series, "x:bed_temperature", side).length > 0
      : readings.some((r) => r.side === side && r.code === "x:bed_temperature"),
  );
  if (!sides.length) return null;
  const pair = sides.length > 1;
  const nameOf = (side: Side | null): string => (side === "left" ? t("Left side") : side === "right" ? t("Right side") : t("Bed"));
  return (
    <section className="h-beds" aria-label={metricName("x:bed_temperature", "")}>
      <h3>{metricName("x:bed_temperature", "")}</h3>
      <div className="h-beds-g">
        {sides.map((side) => {
          const avg = past ? summaryOf(bucketsOf(series, "x:bed_temperature", side))?.avg : undefined;
          const r = past
            ? avg === undefined
              ? undefined
              : { value: avg }
            : readings.find((x) => x.side === side && x.code === "x:bed_temperature");
          const on = side !== null && first.includes(side);
          return (
            <div key={side ?? "bed"} className="h-bed" data-first={on ? "" : undefined}>
              {pair ? <p className="h-bed-n">{nameOf(side)}</p> : null}
              <p className="h-bed-v">
                {r && r.value !== null ? (
                  <>
                    {num(r.value)}
                    <small> {unitOf("x:bed_temperature")}</small>
                  </>
                ) : (
                  <span className="h-air-none">{t("No reading from the sensor")}</span>
                )}
              </p>
              {past ? <p className="h-bed-k">{t("Stay average")}</p> : null}
              <RoomChart
                name={nameOf(side)}
                code="x:bed_temperature"
                buckets={bucketsOf(series, "x:bed_temperature", side)}
                from={from}
                to={end}
                size={size}
                zone={zoneFor(stay, series)}
                compact
              />
              {past ? null : <p className="h-bed-k">{t("Last 24 hours")}</p>}
              {setFirst && side !== null ? (
                <Button variant={on ? "ghost" : "secondary"} className="h-bed-b" onClick={() => setFirst(side, !on)}>
                  {on ? t("Priority · Undo") : t("Set as Priority")}
                </Button>
              ) : null}
              {on ? (
                <p className="h-note">
                  {t("This side’s data is used on your Dashboard and Sleep page. Nights from your own watch or ring still come first.")}
                </p>
              ) : null}
            </div>
          );
        })}
      </div>
    </section>
  );
}

export const staleText = (s: RoomStay, now: number): string | null =>
  s.winTo !== null && now - s.winTo > STALE_MS ? t("Room sensors haven’t uploaded since {time}", { time: stampIn(s.winTo, s.tz) }) : null;

export const firstPull = (s: RoomStay, room: Pick<RoomView, "missed" | "syncing">): boolean =>
  s.pulled === null && (room.syncing || !room.missed);

export function RoomEmpty({ stay, room, now, retry }: { stay: RoomStay; room: RoomView; now: number; retry: () => void }) {
  if (room.read === null || firstPull(stay, room))
    return (
      <Placeholder night title={t("Loading this room’s data…")}>
        <BoneAir />
      </Placeholder>
    );
  if (room.read === "failed") return <Failed title={t("Can’t read the data.")} retry={retry} />;
  if (stay.pulled === null)
    return <Failed title={t("Couldn’t load this room’s data. Check your connection and try again.")} retry={retry} />;
  return (
    <p className="h-help">
      {now - stay.from < ARRIVING_MS
        ? t("The first data since you checked in hasn’t arrived yet. It will show up here by itself.")
        : t("This room’s sensors aren’t sending data right now.")}
    </p>
  );
}

export const gapText = (s: RoomStay): string | null =>
  s.gap
    ? t("Readings from {from} to {to} were past the 30-day limit and couldn’t be saved.", {
        from: stampIn(s.gap[0], s.tz),
        to: stampIn(s.gap[1], s.tz),
      })
    : null;

export function AirRows({ rows }: { rows: readonly { code: string; value: number }[] }) {
  return (
    <ul className="h-arow">
      {rows.map((r) => (
        <li key={r.code}>
          <span className="h-air-i" aria-hidden="true">
            {ICONS[r.code]}
          </span>
          <span className="h-arow-n">{metricName(r.code, r.code)}</span>
          <span className="h-arow-v">
            <b>
              {num(r.value)}
              {unitOf(r.code) ? <small>{unitOf(r.code) === "%" ? "%" : ` ${unitOf(r.code)}`}</small> : null}
            </b>{" "}
            <Tag code={r.code} value={r.value} />
          </span>
          <Gauge code={r.code} value={r.value} />
        </li>
      ))}
    </ul>
  );
}
