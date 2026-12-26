import { domain, fmt } from "@pol/locale/words";
import { Button } from "@pol/ui-kit/button";
import {
  BedDouble,
  CalendarClock,
  CircleAlert,
  CircleCheck,
  Clock,
  DoorOpen,
  Droplets,
  Haze,
  History,
  LayoutDashboard,
  LockKeyhole,
  Moon,
  ScanLine,
  Thermometer,
  UserRound,
  Wind,
} from "lucide-react";
import { type ReactNode, useCallback, useEffect, useId, useRef, useState } from "react";
import { Bar, BoneAir, Placeholder } from "../bones.tsx";
import type { Deps } from "../deps.ts";
import { Need } from "../devices/visit/ticket.tsx";
import { Fold } from "../fold.tsx";
import type { RoomPastStay, RoomReading, RoomSeries } from "../lib/health/db/room.ts";
import type { AirLevel } from "../lib/health/score/room/bands.ts";
import { localDay } from "../lib/health/score/sleep/clock.ts";
import { offsetIn } from "../lib/health/withings/decode.ts";
import { Bones } from "../loading/dots.tsx";
import { metricName } from "../names.ts";
import { Banner, Failed, RowButton, TopBar, useLive } from "../parts.tsx";
import { markArrived } from "./bloom.tsx";
import { useRoomReport } from "./night-report.tsx";
import { AIR_CODES, comfortOf, gaugeOf, num, RoomChart, showsNights, stampIn, summaryOf, unitOf, withUnit, zoneOf } from "./room-chart.tsx";
import type { RoomPlace, RoomStay } from "./room-flow.ts";
import { RoomCardFrame, RoomScene } from "./room-scene.tsx";
import { levelsOf, nowText, standing } from "./room-words.ts";
import { afterStay, LastNight, StayBody } from "./stay-page.tsx";

export type Side = "left" | "right";

const t = domain("health");

const ROOM_PULL_MS = 15 * 60_000;
const STALE_MS = 2 * 3_600_000;
const ARRIVING_MS = 2 * ROOM_PULL_MS;
const QUIET_MS = 20 * 86_400_000;
const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
const ICONS: Record<string, ReactNode> = {
  "x:room_temperature": <Thermometer />,
  "x:room_humidity": <Droplets />,
  "x:room_co2": <Wind />,
  "x:room_pm25": <Haze />,
  "x:bed_temperature": <BedDouble />,
};

export const open = (s: RoomStay, now: number): boolean => s.to === null && s.until > now;
const lastStay = (all: readonly RoomStay[]): RoomStay | null =>
  all.find((s) => open(s, Date.now())) ?? [...all].sort((a, b) => b.from - a.from)[0] ?? null;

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

export interface RoomView {
  loaded: boolean;
  read: "ok" | "failed" | null;
  missed: boolean;
  stays: RoomStay[];
  moves: RoomStay[];
  shown: RoomStay | null;
  readings: RoomReading[];
  first: Side[];
  setFirst(room: string, side: Side, first: boolean): Promise<void>;
  syncing: boolean;
  sync(): Promise<void>;
  reload(): Promise<void>;
}

export function useRoom(deps: Deps, ready: boolean, changed: () => void, auto = true): RoomView {
  const [stays, setStays] = useState<RoomStay[]>([]);
  const [moves, setMoves] = useState<RoomStay[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [read, setRead] = useState<RoomView["read"]>(null);
  const [missed, setMissed] = useState(false);
  const [readings, setReadings] = useState<RoomReading[]>([]);
  const [first, setFirstSides] = useState<Side[]>([]);
  const [syncing, setSyncing] = useState(false);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  const known = useRef<RoomStay[]>([]);
  const reload = useCallback(async () => {
    const all = await deps.room.stays().catch(() => known.current);
    const moved = await deps.room.moves().catch((): RoomStay[] => []);
    const cur = lastStay(all);
    const got = cur && ready ? await deps.db.rpc.roomLatest({ room: cur.room }).catch(() => null) : [];
    const fs = cur && ready ? await deps.db.rpc.roomFirst({ room: cur.room }).catch((): Side[] => []) : [];
    if (!live.current) return;
    known.current = all;
    setStays(all);
    setMoves(moved);
    setLoaded(true);
    setRead(ready ? (got ? "ok" : "failed") : null);
    setMissed(!!cur && deps.room.missed(cur.stay));
    setReadings((kept) => (got ?? kept).filter((r) => r.at >= (cur?.from ?? 0)));
    setFirstSides(fs);
  }, [deps, ready]);
  const sync = useCallback(async () => {
    if (!ready) return;
    setSyncing(true);
    try {
      const r = await deps.room.sync().catch(() => null);
      if (r?.ok && r.written) changed();
    } finally {
      await reload();
      if (live.current) setSyncing(false);
    }
  }, [deps, ready, changed, reload]);
  const tick = useLive().useRooms((n) => n);
  const seen = useRef(tick);
  const latest = useRef(reload);
  latest.current = reload;
  useEffect(() => {
    void reload();
  }, [reload]);
  useEffect(() => {
    if (tick === seen.current) return;
    seen.current = tick;
    const timer = setTimeout(() => void latest.current(), 300);
    return () => clearTimeout(timer);
  }, [tick]);
  useEffect(() => {
    if (!ready || !auto) return;
    void sync();
    const timer = setInterval(() => {
      if (deps.visible()) void sync();
    }, ROOM_PULL_MS);
    const off = deps.onVisible(() => void sync());
    return () => {
      clearInterval(timer);
      off();
    };
  }, [ready, auto, deps, sync]);
  const setFirst = useCallback(
    async (room: string, side: Side, on: boolean) => {
      const stamp = await deps.sync.stamp();
      await deps.db.rpc.setRoomFirst({ room, side, first: on, ...stamp });
      changed();
      await reload();
    },
    [deps, changed, reload],
  );
  return { loaded, read, missed, stays, moves, shown: lastStay(stays), readings, first, setFirst, syncing, sync, reload };
}

export function useSeries(
  deps: Deps,
  room: string | null,
  from: number,
  to: number,
  size: number,
  key: unknown,
  heard?: number | null,
): { series: RoomSeries[] | null; failed: boolean } {
  const [failed, setFailed] = useState(false);
  const [got, setGot] = useState<{ room: string; from: number; size: number; series: RoomSeries[] } | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` changes when new readings arrive, to ask again
  useEffect(() => {
    setFailed(false);
    if (!room || to <= from || deps.db.status().state !== "ready") {
      setGot(null);
      return;
    }
    let live = true;
    void deps.db.rpc.roomSeries({ room, from, to, size, ...(heard == null ? {} : { heard: { [room]: heard } }) }).then(
      (r) => {
        if (!live) return;
        setGot({ room, from, size, series: r });
        setFailed(false);
      },
      () => live && setFailed(true),
    );
    return () => {
      live = false;
    };
  }, [deps, room, from, to, size, key, heard]);
  const same = got && got.room === room && got.size === size && Math.abs(got.from - from) <= size;
  return { series: same ? got.series : null, failed };
}

export const sizeFor = (span: number): number =>
  span <= 30 * HOUR_MS
    ? 10 * 60_000
    : span <= 3 * DAY_MS
      ? 30 * 60_000
      : span <= 8 * DAY_MS
        ? HOUR_MS
        : span <= 16 * DAY_MS
          ? 3 * HOUR_MS
          : 6 * HOUR_MS;

export const quantize = (ms: number): number => Math.floor(ms / 60_000) * 60_000;

const zoneFor = (stay: Pick<RoomStay, "tz"> | null | undefined, series: RoomSeries[] | null): string | undefined => {
  const tz = series?.[0]?.tz_min;
  return stay?.tz ?? (tz === undefined ? undefined : zoneOf(tz));
};

export const bucketsOf = (series: RoomSeries[] | null, code: string, side: "left" | "right" | null = null) =>
  series?.find((s) => s.code === code && s.side === side)?.buckets ?? [];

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

export type RoomSpan = Pick<RoomStay, "room" | "from" | "to"> & { tz: string | null; winTo?: number | null };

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

const TREND_MS = 2 * HOUR_MS;

const CARD_CODES = [...AIR_CODES, "x:bed_temperature"];

const CARD_NIGHTS = 3;

export function RoomCard({ deps, room }: { deps: Deps; room: RoomView }) {
  const now = Date.now();
  const stay = room.shown && open(room.shown, now) ? room.shown : null;
  const end = quantize(stay?.to ?? now);
  const from = stay ? Math.max(stay.from, end - DAY_MS) : end;
  const size = sizeFor(end - from);
  const { series, failed: seriesLost } = useSeries(deps, stay?.room ?? null, from, end, size, room.readings, stay?.winTo);
  const current = standing(room.readings, stay?.winTo ?? null);
  const values = current
    .filter((r) => r.side === null && r.value !== null)
    .map((r) => ({ code: r.code, value: Number(r.value) }))
    .filter((r) => CARD_CODES.includes(r.code))
    .sort((a, b) => CARD_CODES.indexOf(a.code) - CARD_CODES.indexOf(b.code));
  const view = useRoomReport(deps, stay, room.first.join(), CARD_NIGHTS);
  if (!stay) return null;
  const said = now - (stay.winTo ?? stay.from) <= STALE_MS ? nowText(levelsOf(current, {})) : null;
  const idle = now - (stay.pulled ?? stay.from);
  const zoneMin = offsetIn(stay.tz, now) ?? -new Date(now).getTimezoneOffset();
  const stale = staleText(stay, now);
  const temp = bucketsOf(series, "x:room_temperature");
  const tempSum = summaryOf(temp);
  const first = temp[0];
  const last = temp.at(-1);
  const trendy = !!first && !!last && last.at + last.ms - first.at >= TREND_MS;
  const lo = tempSum ? withUnit("x:room_temperature", tempSum.min) : "";
  const hi = tempSum ? withUnit("x:room_temperature", tempSum.max) : "";
  const range = lo === hi ? lo : `${lo}–${hi}`;
  return (
    <RoomCardFrame date={stay.winTo ? fmt.ago(stay.winTo) : undefined} open={() => deps.shell.go("health/sleep-room/stay")}>
      <RoomScene label={t("Checked in")} name={stay.name} />
      {said ? (
        <p className="h-sroom-now" data-tone={said.tone}>
          {said.tone === "ok" ? <CircleCheck aria-hidden="true" /> : <CircleAlert aria-hidden="true" />}
          <span>
            <b>{said.title}</b> {said.tone === "ok" ? null : said.body}
          </span>
        </p>
      ) : null}
      {view.report || view.failed || localDay(stay.from, zoneMin) === localDay(now, zoneMin) ? (
        <LastNight view={view} />
      ) : (
        <Bones night>
          <Bar h={41} />
        </Bones>
      )}
      <div className="h-sroom-b">
        {values.length ? <AirRows rows={values} /> : <RoomEmpty stay={stay} room={room} now={now} retry={() => void room.sync()} />}
        {tempSum && trendy ? (
          <div className="h-sroom-trend">
            <p>
              <span>
                {from === stay.from
                  ? t("{name}, since check-in", { name: metricName("x:room_temperature", "") })
                  : t("{name}, last 24 hours", { name: metricName("x:room_temperature", "") })}
              </span>
              <span>{range}</span>
            </p>
            <RoomChart
              name={metricName("x:room_temperature", "")}
              code="x:room_temperature"
              buckets={temp}
              from={from}
              to={end}
              size={size}
              zone={zoneFor(stay, series)}
              compact
            />
          </div>
        ) : series || seriesLost || !values.length || end - from < TREND_MS ? null : (
          <Bones night>
            <Bar h={94} />
          </Bones>
        )}
      </div>
      {idle > QUIET_MS ? (
        <p className="h-warn">
          {t("Not updated for {n, number} days. Older readings will expire soon.", {
            n: Math.floor(idle / DAY_MS),
          })}
        </p>
      ) : stale ? (
        <p className="h-warn">{stale}</p>
      ) : null}
    </RoomCardFrame>
  );
}

const endText = (s: RoomStay, here: boolean, next?: string): string => {
  if (s.voided)
    return s.movedTo
      ? t("Staff moved your stay from {room} to {next}. The readings from {room} were removed from this app.", {
          room: s.name,
          next: s.movedTo,
        })
      : t("Staff moved your stay out of {room}. The readings from {room} were removed from this app.", { room: s.name });
  if (s.movedTo) return t("Staff moved your stay to {next}.", { next: s.movedTo });
  if (s.reason === "expired") return t("Your stay in {room} has ended. Scan the room code again to continue.", { room: s.name });
  if (s.reason === "moved")
    return here || !next ? t("Ended your stay in {room}", { room: s.name }) : t("You moved to {room} on another device", { room: next });
  return t("You left {room} on another device", { room: s.name });
};

export function RoomNotices({ deps, room }: { deps: Deps; room: RoomView }) {
  const ended = [...room.moves, ...room.stays.filter((s) => s.to !== null && !s.endShown)];
  const next = room.stays.find((s) => open(s, Date.now()))?.name;
  const gaps = room.stays.filter((s) => s.gap && !s.gapShown && s.to !== null);
  const dismiss = (s: RoomStay, what: "gap" | "end") => void deps.room.ack(s.stay, what).then(room.reload, () => {});
  return (
    <>
      {ended.map((s) => (
        <Banner
          key={`end ${s.stay}`}
          tone="info"
          action={
            <Button variant="ghost" onClick={() => dismiss(s, "end")}>
              {t("Close")}
            </Button>
          }
        >
          {endText(s, false, next)}
        </Banner>
      ))}
      {gaps.map((s) => (
        <Banner
          key={`gap ${s.stay}`}
          tone="warn"
          action={
            <Button variant="ghost" onClick={() => dismiss(s, "gap")}>
              {t("Close")}
            </Button>
          }
        >
          {gapText(s)}
        </Banner>
      ))}
    </>
  );
}

const senses = (): [ReactNode, string][] => [
  [ICONS["x:room_temperature"], t("Temperature")],
  [ICONS["x:room_humidity"], t("Humidity")],
  [ICONS["x:room_co2"], "CO₂"],
  [ICONS["x:room_pm25"], "PM2.5"],
  [<BedDouble key="bed" />, t("Sleep")],
];

export function RoomSelf({
  deps,
  device,
  place,
  back,
  changed,
}: {
  deps: Deps;
  device: string;
  place: RoomPlace;
  back: () => void;
  changed: () => void;
}) {
  const ready = deps.db.status().state === "ready";
  const room = useRoom(deps, ready, changed, false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const now = Date.now();
  const cur = room.stays.find((s) => open(s, now));
  const here = cur && cur.room === device ? cur : null;
  const checkIn = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const before = cur;
      const r = await deps.room.checkIn(device, place);
      if (!r.ok) {
        setMsg(
          r.code === "busy"
            ? t("Someone is already checked in to {room}. If this is your room, ask the staff to free it.", { room: place.name })
            : failText(r.code),
        );
        return;
      }
      if (before && before.room !== device) deps.shell.toast(endText({ ...before, reason: "moved" }, true));
      if (!r.again) markArrived(r.stay.stay);
      await deps.room.pull(r.stay.stay).catch(() => null);
      await room.reload();
      changed();
    } catch {
      setMsg(failText("server"));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="h-page h-self h-room-page h-stay-page">
      <TopBar title={place.name} back="page" onBack={back} />
      {here ? (
        <StayBody deps={deps} room={room} stay={here} left={(kept) => deps.shell.go(afterStay(here.stay, kept))} changed={changed} />
      ) : (
        <>
          <RoomNotices deps={deps} room={room} />
          <div className="h-room-join">
            <RoomScene label={t("Sleep Room")} name={place.name} />
            <section className="h-card">
              <ul className="h-senses">
                {senses().map(([icon, name]) => (
                  <li key={name}>
                    <span className="h-air-i" aria-hidden="true">
                      {icon}
                    </span>
                    {name}
                  </li>
                ))}
              </ul>
              <p className="h-note">{t("Recorded all night. Your report is ready in the morning.")}</p>
            </section>
            <section className="h-card">
              <ul className="h-needs">
                <Need
                  icon={<LockKeyhole />}
                  title={t("The room’s data goes only to you while you’re checked in")}
                  note={t("If you ask the Health Assistant about your stay, it can be sent to the AI service.")}
                />
                <Need
                  icon={<Moon />}
                  title={t("It joins your sleep record")}
                  note={t("Heart rate, HRV, breathing and sleep from the Eight Sleep.")}
                />
                <Need
                  icon={<DoorOpen />}
                  title={t("Tap “Leave Room” when you go")}
                  note={t("Otherwise the next guest’s data is recorded as yours.")}
                />
              </ul>
            </section>
            <Fold title={t("Learn more")}>
              <ul className="h-needs">
                <Need
                  icon={<Clock />}
                  title={t("The sensors record around the clock")}
                  note={t("PhysiMind shows the data from the time you’re checked in.")}
                />
                <Need
                  icon={<BedDouble />}
                  title="Eight Sleep"
                  note={
                    place.sides.length === 2
                      ? t("Heart rate, HRV, breathing and sleep for each side of the bed, once it’s turned on.")
                      : t("Heart rate, HRV, breathing and sleep, once it’s turned on.")
                  }
                />
                <Need
                  icon={<UserRound />}
                  title={t("One person at a time")}
                  note={t("The room’s sensor data goes only to the account that is checked in.")}
                />
                <Need
                  icon={<LayoutDashboard />}
                  title={t("Also on your Dashboard and Sleep page")}
                  note={t("Data from the Eight Sleep is added there while you’re checked in.")}
                />
                <Need
                  icon={<CalendarClock />}
                  title={t("Your stay doesn’t end by itself")}
                  note={t("It goes on until you tap “Leave Room”.")}
                />
              </ul>
            </Fold>
          </div>
          <div className="h-room-go h-room-dock">
            {cur ? (
              <Banner tone="warn">
                {t("You’re checked in to {old}. Checking in to {room} ends that stay.", { old: cur.name, room: place.name })}
              </Banner>
            ) : null}
            {ready ? null : <p className="h-help">{t("Available once the database on this device is open.")}</p>}
            <div role="status">{msg ? <p className="h-warn">{msg}</p> : null}</div>
            <Button variant="primary" disabled={busy || !ready} onClick={() => void checkIn()}>
              {cur ? t("Move to {room}", { room: place.name }) : t("Check In")}
            </Button>
          </div>
        </>
      )}
    </div>
  );
}

export function liveStayOf(stays: readonly RoomStay[], now: number): RoomStay | null {
  return stays.find((x) => open(x, now)) ?? null;
}

export function useStayList(deps: Deps, ready: boolean, key: string): { stays: RoomPastStay[] | null; failed: boolean; retry: () => void } {
  const [stays, setStays] = useState<RoomPastStay[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [tick, setTick] = useState(0);
  const retry = useCallback(() => setTick((n) => n + 1), []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` changes when room data arrives, to ask again
  useEffect(() => {
    if (!ready) return;
    let live = true;
    void deps.db.rpc.roomStays().then(
      (r) => {
        if (!live) return;
        setStays(r);
        setFailed(false);
      },
      () => live && setFailed(true),
    );
    return () => {
      live = false;
    };
  }, [deps, ready, key, tick]);
  return { stays, failed, retry };
}

export const usePastStays = (deps: Deps, ready: boolean, key: string): RoomPastStay[] | null => useStayList(deps, ready, key).stays;

export function RoomIntro({
  back,
  scan,
  history,
}: {
  back: () => void;
  scan?: (() => void) | undefined;
  history?: (() => void) | undefined;
}) {
  return (
    <div className="h-page h-self h-room-page">
      <TopBar title={t("Sleep Room")} back="page" onBack={back} />
      <div className="h-room-in">
        <section className="h-room-hero">
          <span className="h-room-mark" aria-hidden="true">
            <BedDouble />
          </span>
          <h2>{t("Sleep Room")}</h2>
          <p>
            {t(
              "A Sleep Room records data such as air temperature and humidity all night. Check in and PhysiMind keeps that data, so you can see how the room shapes your sleep.",
            )}
          </p>
        </section>
        <section className="h-room-what" aria-labelledby="h-room-what-h">
          <h3 id="h-room-what-h">{t("Data a Sleep Room records")}</h3>
          <ul>
            {AIR_CODES.map((code) => (
              <li key={code}>
                <span className="h-air-i" aria-hidden="true">
                  {ICONS[code]}
                </span>
                <span>{metricName(code, code)}</span>
              </li>
            ))}
            <li>
              <span className="h-air-i" aria-hidden="true">
                <BedDouble />
              </span>
              <span>
                Eight Sleep
                <small>{t("Heart rate, HRV, breathing and sleep, once it’s turned on")}</small>
              </span>
            </li>
          </ul>
        </section>
        <section className="h-room-what h-room-how" aria-labelledby="h-room-how-h">
          <h3 id="h-room-how-h">{t("How to check in")}</h3>
          <ol className="h-steps">
            <li>{t("In the Sleep Room, scan the QR code in the room with PhysiMind.")}</li>
            <li>{t("Tap Check In.")}</li>
            <li>{t("Data from your stay shows up on the Dashboard, and the Health Assistant can analyse it.")}</li>
          </ol>
        </section>
        {scan ? (
          <div className="h-room-go">
            <Button onClick={scan}>
              <ScanLine aria-hidden="true" />
              {t("Scan the room’s code")}
            </Button>
          </div>
        ) : null}
        {history ? (
          <ul className="h-rows">
            <li>
              <RowButton icon={<History />} label={t("Stay History")} onClick={history} />
            </li>
          </ul>
        ) : null}
      </div>
    </div>
  );
}

export function RoomRow({ deps, ready }: { deps: Deps; ready: boolean }) {
  const [stay, setStay] = useState<RoomStay | null>(null);
  useEffect(() => {
    let live = true;
    void deps.room.stays().then(
      (all) => live && setStay(all.find((s) => open(s, Date.now())) ?? null),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [deps]);
  const past = usePastStays(deps, ready, stay?.stay ?? "");
  const earlier = (past ?? []).filter((s) => s.stay !== stay?.stay);
  if (!stay && !earlier.length) return null;
  return (
    <li>
      <RowButton
        icon={<BedDouble />}
        label={t("Sleep Room")}
        value={stay ? t("Checked in · {room}", { room: stay.name }) : t("Stay History")}
        onClick={() => deps.shell.go(stay ? "health/sleep-room/stay" : "health/sleep-room/history")}
      />
    </li>
  );
}
