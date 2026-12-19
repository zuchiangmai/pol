import { domain, fmt } from "@pol/locale/words";
import { Button } from "@pol/ui-kit/button";
import { Sheet } from "@pol/ui-kit/sheet";
import { BedDouble, ChevronRight, Droplets, Haze, History, Lock, RefreshCw, ScanLine, Thermometer, Wind } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useId, useRef, useState } from "react";
import type { Deps } from "../deps.ts";
import type { RoomPastStay, RoomReading, RoomSeries } from "../lib/health/db/room.ts";
import { BED_CODES } from "../lib/health/metrics/bed.ts";
import { metricName } from "../names.ts";
import { Banner, Confirm, RowButton, TopBar, useLive, useSheetHost } from "../parts.tsx";
import { Mattress } from "./mattress.tsx";
import { AIR_CODES, comfortOf, gaugeOf, num, RoomChart, showsNights, summaryOf, unitOf, withUnit, zoneOf } from "./room-chart.tsx";
import type { RoomPlace, RoomStay } from "./room-flow.ts";

export type Side = "left" | "right";

const t = domain("health");

const ROOM_PULL_MS = 15 * 60_000;
const STALE_MS = 2 * 3_600_000;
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

const open = (s: RoomStay, now: number): boolean => s.to === null && s.until > now;
const lastStay = (all: readonly RoomStay[]): RoomStay | null =>
  all.find((s) => open(s, Date.now())) ?? [...all].sort((a, b) => b.from - a.from)[0] ?? null;

const failText = (code: string): string => {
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

interface RoomView {
  loaded: boolean;
  stays: RoomStay[];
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
  const [loaded, setLoaded] = useState(false);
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
  const reload = useCallback(async () => {
    const all = await deps.room.stays().catch((): RoomStay[] => []);
    const cur = lastStay(all);
    const got = cur && ready ? await deps.db.rpc.roomLatest({ room: cur.room }).catch((): RoomReading[] => []) : [];
    const rs = got.filter((r) => r.at >= (cur?.from ?? 0));
    const fs = cur && ready ? await deps.db.rpc.roomFirst({ room: cur.room }).catch((): Side[] => []) : [];
    if (!live.current) return;
    setStays(all);
    setLoaded(true);
    setReadings(rs);
    setFirstSides(fs);
  }, [deps, ready]);
  const sync = useCallback(async () => {
    if (!ready) return;
    setSyncing(true);
    try {
      const r = await deps.room.sync().catch(() => null);
      if (r?.ok && r.written) changed();
    } finally {
      if (live.current) setSyncing(false);
      await reload();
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
  return { loaded, stays, shown: lastStay(stays), readings, first, setFirst, syncing, sync, reload };
}

export function useSeries(deps: Deps, room: string | null, from: number, to: number, size: number, key: unknown): RoomSeries[] | null {
  const [got, setGot] = useState<{ room: string; from: number; size: number; series: RoomSeries[] } | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` changes when new readings arrive, to ask again
  useEffect(() => {
    if (!room || to <= from || deps.db.status().state !== "ready") {
      setGot(null);
      return;
    }
    let live = true;
    void deps.db.rpc.roomSeries({ room, from, to, size }).then(
      (r) => live && setGot({ room, from, size, series: r }),
      () => live && setGot({ room, from, size, series: [] }),
    );
    return () => {
      live = false;
    };
  }, [deps, room, from, to, size, key]);
  const same = got && got.room === room && got.size === size && Math.abs(got.from - from) <= size;
  return same ? got.series : null;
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

function Tag({ code, value }: { code: string; value: number }) {
  const c = comfortOf(code, value);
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

export type RoomSpan = Pick<RoomStay, "room" | "from" | "to" | "tz">;

export function Now({ readings, pick, picked }: { readings: RoomReading[]; pick?: (code: string) => void; picked?: string }) {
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
                <Tag code={r.code} value={r.value} />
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
  const series = useSeries(deps, stay.room, from, end, size, readings);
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
      ) : (
        <p className="h-help">{series === null ? t("Loading…") : t("No data in this period yet.")}</p>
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
  const series = useSeries(deps, stay.room, from, end, size, readings);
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
              <p className="h-bed-k">{past ? t("Stay average") : t("Last 24 hours")}</p>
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

const staleText = (s: RoomStay, now: number): string | null =>
  s.winTo !== null && now - s.winTo > STALE_MS ? t("Room sensors haven’t uploaded since {time}", { time: fmt.stamp(s.winTo) }) : null;

const emptyText = (s: RoomStay, syncing: boolean): string =>
  s.pulled !== null
    ? t("This room’s sensors aren’t sending data right now.")
    : syncing
      ? t("Loading…")
      : t("Couldn’t load this room’s data. Connect to the internet and try again.");

const gapText = (s: RoomStay): string | null =>
  s.gap
    ? t("Readings from {from} to {to} were past the 30-day limit and couldn’t be saved.", {
        from: fmt.stamp(s.gap[0]),
        to: fmt.stamp(s.gap[1]),
      })
    : null;

const spanText = (s: RoomStay): string => t("Since {from}", { from: fmt.stamp(s.from) });

function StayBody({ deps, room, stay, left }: { deps: Deps; room: RoomView; stay: RoomStay; left: () => void }) {
  const [msg, setMsg] = useState<{ bad: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [code, setCode] = useState("x:room_temperature");
  const [pulling, setPulling] = useState(false);
  const earlier = (usePastStays(deps, deps.db.status().state === "ready", stay.stay) ?? []).filter((s) => s.stay !== stay.stay);
  const now = Date.now();
  const active = open(stay, now);
  const stale = active ? staleText(stay, now) : null;
  const gap = gapText(stay);
  const shown = room.readings.some((r) => r.side === null && r.code === code)
    ? code
    : (AIR_CODES.find((c) => room.readings.some((r) => r.side === null && r.code === c)) ?? code);
  const update = async () => {
    if (pulling || room.syncing) return;
    setPulling(true);
    setMsg(null);
    let r: Awaited<ReturnType<Deps["room"]["pull"]>> | { ok: false; code: "server" };
    try {
      r = await deps.room.pull(stay.stay).catch(() => ({ ok: false as const, code: "server" as const }));
      await room.reload().catch(() => undefined);
    } finally {
      setPulling(false);
    }
    if (!r.ok) setMsg({ bad: true, text: r.code === "gone" ? t("Can’t find this stay") : failText(r.code) });
    else setMsg({ bad: false, text: t("Up to date") });
  };
  const leave = async () => {
    setBusy(true);
    setMsg(null);
    try {
      await deps.room.pull(stay.stay).catch(() => null);
      const r = await deps.room.leave(stay.stay);
      if (!r.ok) {
        setMsg({ bad: true, text: t("Couldn’t check out. Connect to the internet and try again.") });
        return;
      }
      await deps.room.pull(stay.stay).catch(() => null);
      deps.shell.toast(t("Left {room}", { room: stay.name }));
      await room.reload();
      left();
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="h-stay">
      <div className="h-stay-head">
        <span className="h-ico" aria-hidden="true">
          <BedDouble />
        </span>
        <div className="h-stay-head-t">
          <p className="h-stay-k">{active ? t("Checked in") : t("Stay ended")}</p>
          <p className="h-stay-s">
            {spanText(stay)}
            {stay.winTo !== null ? ` · ${t("Readings to {time}", { time: fmt.stamp(stay.winTo) })}` : ""}
          </p>
        </div>
        {active ? (
          <Button
            variant="ghost"
            className="h-stay-up"
            aria-label={t("Update Now")}
            aria-disabled={room.syncing || pulling ? true : undefined}
            data-busy={room.syncing || pulling ? "" : undefined}
            onClick={() => void update()}
          >
            <RefreshCw aria-hidden="true" />
          </Button>
        ) : null}
      </div>
      {stale ? <Banner tone="warn">{stale}</Banner> : null}
      {gap ? <Banner tone="warn">{gap}</Banner> : null}
      <div role="status" className="h-stay-msg">
        {msg && (msg.bad || !stale) ? <p className={msg.bad ? "h-warn" : "h-ok"}>{msg.text}</p> : null}
      </div>
      <Now readings={room.readings} pick={setCode} picked={shown} />
      {quantize(now) > stay.from && room.readings.some((r) => r.side === null && AIR_CODES.includes(r.code)) ? (
        <Trend deps={deps} stay={stay} code={shown} readings={room.readings} />
      ) : null}
      <Beds
        deps={deps}
        stay={stay}
        readings={room.readings}
        first={room.first}
        setFirst={
          stay.sides.length === 2
            ? (side, on) => void room.setFirst(stay.room, side, on).catch(() => setMsg({ bad: true, text: failText("server") }))
            : null
        }
      />
      <Mattress deps={deps} stay={stay} until={stay.winTo} readings={room.readings} first={room.first} />
      {active && room.readings.length && !room.readings.some((r) => BED_CODES.has(r.code) && r.at >= stay.from && r.value !== null) ? (
        <p className="h-help">{t("No Eight Sleep data yet. Turn on the Eight Sleep in your room, and its data will show up here.")}</p>
      ) : null}
      {room.readings.length ? null : <p className="h-help">{emptyText(stay, room.syncing || pulling)}</p>}
      {active ? <p className="h-note">{t("Your stay doesn’t end by itself. Tap “I’ve Left” when you leave.")}</p> : null}
      {active ? (
        <Confirm
          trigger={
            <Button variant="ghost" className="h-stay-out" disabled={busy}>
              {t("I’ve Left")}
            </Button>
          }
          title={t("Leave {room}?", { room: stay.name })}
          description={t("You’ll stop getting this room’s data, and the next guest can check in. Data already on this device stays.")}
          cancelLabel={t("Cancel")}
          actionLabel={t("Leave Room")}
          onAction={() => void leave()}
        />
      ) : null}
      {earlier.length ? (
        <ul className="h-rows">
          <li>
            <RowButton
              icon={<History />}
              label={t("Stay History")}
              value={t("{n, plural, one {# stay} other {# stays}}", { n: earlier.length })}
              onClick={() => deps.shell.go("health/sleep-room/history")}
            />
          </li>
        </ul>
      ) : null}
    </div>
  );
}

function CardValues({ rows }: { rows: { code: string; value: number }[] }) {
  return (
    <ul className="h-vals h-sroom-vals">
      {rows.map((r) => (
        <li key={r.code} className="h-val">
          <b>
            {num(r.value)}
            {unitOf(r.code) ? <small>{unitOf(r.code) === "%" ? "%" : ` ${unitOf(r.code)}`}</small> : null}
          </b>
          <span className="h-val-n">{metricName(r.code, r.code)}</span>
          <Gauge code={r.code} value={r.value} />
          <Tag code={r.code} value={r.value} />
        </li>
      ))}
    </ul>
  );
}

const TREND_MS = 2 * HOUR_MS;

const CARD_CODES = [...AIR_CODES, "x:bed_temperature"];

export function RoomCard({ deps, room }: { deps: Deps; room: RoomView }) {
  const [shown, setShown] = useState(false);
  const host = useSheetHost();
  const now = Date.now();
  const stay = room.shown && open(room.shown, now) ? room.shown : null;
  const end = quantize(stay?.to ?? now);
  const from = stay ? Math.max(stay.from, end - DAY_MS) : end;
  const size = sizeFor(end - from);
  const series = useSeries(deps, stay?.room ?? null, from, end, size, room.readings);
  const values = room.readings
    .filter((r) => r.side === null && r.value !== null)
    .map((r) => ({ code: r.code, value: Number(r.value) }))
    .filter((r) => CARD_CODES.includes(r.code))
    .sort((a, b) => CARD_CODES.indexOf(a.code) - CARD_CODES.indexOf(b.code));
  if (!stay) return null;
  const quiet = now - (stay.pulled ?? stay.from) > QUIET_MS;
  const stale = staleText(stay, now);
  const temp = bucketsOf(series, "x:room_temperature");
  const tempSum = summaryOf(temp);
  const first = temp[0];
  const last = temp.at(-1);
  const trendy = !!first && !!last && last.at + last.ms - first.at >= TREND_MS;
  const lo = tempSum ? withUnit("x:room_temperature", tempSum.min) : "";
  const hi = tempSum ? withUnit("x:room_temperature", tempSum.max) : "";
  const range = lo === hi ? lo : `${lo}–${hi}`;
  const sub = t("Checked in · {room}", { room: stay.name });
  return (
    <section className="h-cat h-sroom" data-cat="room" aria-label={t("Sleep Room")}>
      <header className="h-cat-h">
        <span className="h-ico" aria-hidden="true">
          <BedDouble />
        </span>
        <div className="h-sroom-t">
          <h2>{t("Sleep Room")}</h2>
          <p>{sub}</p>
        </div>
        {stay.winTo ? <span className="h-cat-d">{fmt.ago(stay.winTo)}</span> : null}
      </header>
      <div className="h-sroom-b">
        {values.length ? <CardValues rows={values} /> : <p className="h-cat-none">{emptyText(stay, room.syncing)}</p>}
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
        ) : null}
      </div>
      {quiet ? (
        <p className="h-warn">
          {t("Not updated for {n, number} days. Older readings will expire soon.", {
            n: Math.floor((now - (stay?.pulled ?? now)) / DAY_MS),
          })}
        </p>
      ) : stale ? (
        <p className="h-warn">{stale}</p>
      ) : null}
      <button type="button" className="h-sroom-go" onClick={() => setShown(true)}>
        <b>{t("View Details")}</b>
        <small>{stay.sides.length === 2 ? t("Data from all sensors, and each side of the bed") : t("Data from all sensors")}</small>
        <ChevronRight aria-hidden="true" />
      </button>
      <Sheet open={shown} onOpenChange={setShown} title={stay.name} closeLabel={t("Close")} container={host}>
        <StayBody deps={deps} room={room} stay={stay} left={() => setShown(false)} />
      </Sheet>
    </section>
  );
}

const endText = (s: RoomStay, here: boolean, next?: string): string => {
  if (s.reason === "expired") return t("Your stay in {room} has ended. Scan the room code again to continue.", { room: s.name });
  if (s.reason === "moved")
    return here || !next ? t("Ended your stay in {room}", { room: s.name }) : t("You moved to {room} on another device", { room: next });
  return t("You left {room} on another device", { room: s.name });
};

export function RoomNotices({ deps, room }: { deps: Deps; room: RoomView }) {
  const ended = room.stays.filter((s) => s.to !== null && !s.endShown);
  const next = room.stays.find((s) => open(s, Date.now()))?.name;
  const gaps = room.stays.filter((s) => s.gap && !s.gapShown && s.to !== null);
  const dismiss = (s: RoomStay, what: "gap" | "end") => void deps.room.ack(s.stay, what).then(room.reload);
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
      await deps.room.pull(r.stay.stay).catch(() => null);
      await room.reload();
      changed();
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="h-page h-self h-room-page">
      <TopBar title={place.name} back="page" onBack={back} />
      {here ? (
        <StayBody deps={deps} room={room} stay={here} left={back} />
      ) : (
        <div className="h-room-in">
          <section className="h-room-hero">
            <span className="h-room-mark" aria-hidden="true">
              <BedDouble />
            </span>
            <h2>{t("Sleep Room")}</h2>
            <p>{t("This room’s sensors record around the clock. While you’re checked in, PhysiMind shows the readings from your stay.")}</p>
          </section>
          <section className="h-room-what" aria-labelledby="h-room-what-h">
            <h3 id="h-room-what-h">{t("This room’s data")}</h3>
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
                  <small>
                    {place.sides.length === 2
                      ? t("Heart rate, HRV, breathing and sleep, for each side of the bed, once it’s turned on")
                      : t("Heart rate, HRV, breathing and sleep, once it’s turned on")}
                  </small>
                </span>
              </li>
            </ul>
          </section>
          <section className="h-room-what h-room-how" aria-labelledby="h-room-know-h">
            <h3 id="h-room-know-h">{t("Before you check in")}</h3>
            <ul className="h-room-know">
              <li>
                {t(
                  "One person at a time can be checked in to a room. Data from the room’s sensors goes only to the account that is checked in.",
                )}
              </li>
              <li>
                {t(
                  "Your stay doesn’t end by itself. Tap “I’ve Left” when you leave, or data from whoever sleeps here next is recorded as yours.",
                )}
              </li>
              <li>
                {t(
                  "While you’re checked in, your heart rate, HRV, breathing and sleep from the Eight Sleep are also added to your Dashboard and Sleep page.",
                )}
              </li>
              <li>{t("If you ask the Health Assistant about your stay, data from the room can be sent to the AI service.")}</li>
            </ul>
          </section>
          <div className="h-room-go">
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
        </div>
      )}
    </div>
  );
}

export function liveStayOf(stays: readonly RoomStay[], now: number): RoomStay | null {
  return stays.find((x) => open(x, now)) ?? null;
}

const MIN_STAY_MS = 5 * HOUR_MS;

export function usePastStays(deps: Deps, ready: boolean, key: string): RoomPastStay[] | null {
  const [all, setAll] = useState<RoomPastStay[] | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` changes when room data arrives, to ask again
  useEffect(() => {
    if (!ready) return;
    let live = true;
    void deps.db.rpc.roomStays().then(
      (r) => live && setAll(r.filter((s) => s.to - s.from >= MIN_STAY_MS)),
      () => live && setAll([]),
    );
    return () => {
      live = false;
    };
  }, [deps, ready, key]);
  return all;
}

export function RoomIntro({ back, scan }: { back: () => void; scan?: (() => void) | undefined }) {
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
        <p className="h-room-priv">
          <Lock aria-hidden="true" />
          <span>{t("Sensor data from rooms isn’t encrypted for now and is kept on PhysiMind’s servers for 30 days.")}</span>
        </p>
        {scan ? (
          <div className="h-room-go">
            <Button onClick={scan}>
              <ScanLine aria-hidden="true" />
              {t("Scan the room’s code")}
            </Button>
          </div>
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
        onClick={() => deps.shell.go(stay ? `health/s/${stay.room}` : "health/sleep-room/history")}
      />
    </li>
  );
}
