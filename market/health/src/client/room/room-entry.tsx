import { domain, fmt } from "@pol/locale/words";
import { Button } from "@pol/ui-kit/button";
import {
  BedDouble,
  CalendarClock,
  CircleAlert,
  CircleCheck,
  Clock,
  DoorOpen,
  History,
  LayoutDashboard,
  LockKeyhole,
  Moon,
  ScanLine,
  UserRound,
} from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { Bar } from "../bones.tsx";
import type { Deps } from "../deps.ts";
import { Need } from "../devices/visit/ticket.tsx";
import { Fold } from "../fold.tsx";
import { localDay } from "../lib/health/score/sleep/clock.ts";
import { offsetIn } from "../lib/health/withings/decode.ts";
import { Bones } from "../loading/dots.tsx";
import { metricName } from "../names.ts";
import { Banner, RowButton, TopBar } from "../parts.tsx";
import { markArrived } from "./bloom.tsx";
import { useRoomReport } from "./night-report.tsx";
import { AIR_CODES, RoomChart, summaryOf, withUnit } from "./room-chart.tsx";
import {
  bucketsOf,
  DAY_MS,
  HOUR_MS,
  open,
  quantize,
  type RoomView,
  sizeFor,
  usePastStays,
  useRoom,
  useSeries,
  zoneFor,
} from "./room-data.ts";
import type { RoomPlace, RoomStay } from "./room-flow.ts";
import { RoomCardFrame, RoomScene } from "./room-scene.tsx";
import { AirRows, failText, gapText, ICONS, QUIET_MS, RoomEmpty, STALE_MS, staleText } from "./room-self.tsx";
import { levelsOf, nowText, standing } from "./room-words.ts";
import { afterStay, LastNight, StayBody } from "./stay-page.tsx";

const t = domain("health");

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
