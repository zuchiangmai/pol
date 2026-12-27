import { domain, fmt } from "@pol/locale/words";
import { AirVent, ChevronRight, CircleAlert, MoonStar, Sunrise } from "lucide-react";
import type { ReactNode } from "react";
import { Bar } from "../bones.tsx";
import type { Deps } from "../deps.ts";
import { isGood, type RoomNight } from "../lib/health/score/room/report.ts";
import { localMinute } from "../lib/health/score/sleep/clock.ts";
import type { Summary } from "../lib/health/score/sleep/summary.ts";
import { DAY_MS, offsetIn } from "../lib/health/time.ts";
import { Bones } from "../loading/dots.tsx";
import { greetingOf } from "../room/greeting-when.ts";
import { leadOf, type Told } from "../room/night-heading.ts";
import { useRoomReport } from "../room/night-report.tsx";
import { StageBars, StageTotals } from "../room/night-sky.tsx";
import { AIR_CODES } from "../room/room-chart.tsx";
import { open, type RoomView } from "../room/room-data.ts";
import { QUIET_MS, RoomEmpty, STALE_MS, staleText } from "../room/room-parts.tsx";
import { AirValues, HeroFrame, RoomArt } from "../room/room-scene.tsx";
import { findingText, levelsOf, nowText, spanClock, standing, zoneOfNight } from "../room/room-words.ts";
import { Duration } from "../value.tsx";
import { againstUsual, heroOf } from "./sleep-hero-when.ts";

const t = domain("health");

const CARD_NIGHTS = 3;

const Note = ({ children }: { children: ReactNode }) => (
  <p className="h-hero-w">
    <CircleAlert aria-hidden="true" />
    {children}
  </p>
);

function Compared({ night, trend }: { night: RoomNight; trend: Summary["trend"] }) {
  const a = againstUsual(night, trend);
  if (night.early) return <p className="h-hero-k">{t("Early result")}</p>;
  if (!a) return null;
  const n = a.min;
  return (
    <p className="h-hero-s">
      {a.way === "same"
        ? t("About your usual")
        : a.way === "more"
          ? t("{n, number} min more than usual", { n })
          : t("{n, number} min less than usual", { n })}
    </p>
  );
}

export function NightPart({ night, told, trend }: { night: RoomNight; told: Told & { morning: boolean }; trend: Summary["trend"] }) {
  const zone = zoneOfNight(night.window);
  const lead = leadOf(night, told);
  const flags = night.findings.filter((f) => !isGood(f));
  const flag = flags[0];
  const calm = night.findings.find((f) => f.id === "calm");
  return (
    <>
      <p className="h-hero-k">{lead.text}</p>
      {night.sleep ? (
        <p className="h-hero-v">
          <Duration ms={night.sleep.asleepMs ?? night.sleep.bedMs} />
        </p>
      ) : null}
      <Compared night={night} trend={trend} />
      {night.sleep ? (
        <>
          <StageBars n={night} />
          <p className="h-hero-x">
            <span className="visually-hidden">{spanClock(night.window.start, night.window.end, zone)}</span>
            <span aria-hidden="true">{fmt.clock(night.window.start, zone)}</span>
            <span aria-hidden="true">{fmt.clock(night.window.end, zone)}</span>
          </p>
          <StageTotals n={night} />
        </>
      ) : null}
      {flag ? (
        <Note>
          {flags.length > 1
            ? t("{n, plural, one {# thing to note} other {# things to note}}", { n: flags.length })
            : findingText(flag, zone).title}
        </Note>
      ) : calm ? (
        <p className="h-hero-t">{findingText(calm, zone).title}</p>
      ) : null}
    </>
  );
}

export function SleepHero({ deps, room, trend }: { deps: Deps; room: RoomView; trend: Summary["trend"] }) {
  const now = Date.now();
  const stay = room.shown && open(room.shown, now) ? room.shown : null;
  const view = useRoomReport(deps, stay, room.first.join(), CARD_NIGHTS);
  if (!stay) return null;
  const readings = standing(room.readings, stay.winTo);
  const values = AIR_CODES.flatMap((code) => {
    const r = readings.find((x) => x.side === null && x.code === code);
    return r && r.value !== null ? [{ code, value: Number(r.value) }] : [];
  });
  const levels = levelsOf(readings, {});
  const old = now - (stay.winTo ?? stay.from) > STALE_MS;
  const said = old ? null : nowText(levels);
  const idle = now - (stay.pulled ?? stay.from);
  const minute = localMinute(now, offsetIn(stay.tz, now) ?? -new Date(now).getTimezoneOffset());
  const greeting = greetingOf({ from: stay.from, now, minute });
  const night = view.report ? view.report.nights.findLast((n) => n.kind === "night") : view.failed ? undefined : null;
  const uneasy = !!said && said.tone !== "ok";
  const lead = heroOf({ uneasy, night, greeting, now });
  const stale = staleText(stay, now);
  const lastNight = (
    <div key="night" className="h-hero-n">
      {night ? (
        <NightPart night={night} told={{ now, from: stay.from, past: false, morning: greeting === "morning" }} trend={trend} />
      ) : night === null ? (
        <Bones>
          <Bar h={lead === "night" ? 236 : 190} />
        </Bones>
      ) : view.failed ? (
        <p className="h-hero-k">{t("Can’t read last night’s report.")}</p>
      ) : (
        <p className="h-hero-k">{t("Your first sleep report comes in the morning")}</p>
      )}
    </div>
  );
  const roomNow = (
    <div key="room" className="h-hero-r" data-old={old ? "" : undefined}>
      {values.length ? (
        <>
          <p className="h-hero-k">{old && stay.winTo ? t("Room, {ago}", { ago: fmt.ago(stay.winTo) }) : t("Room now")}</p>
          {said ? <p className="h-hero-v">{uneasy ? said.title : t("Comfortable")}</p> : null}
          {uneasy ? <p className="h-hero-t">{said?.body}</p> : null}
          <AirValues values={values} levels={old ? {} : levels} />
        </>
      ) : (
        <RoomEmpty stay={stay} room={room} now={now} retry={() => void room.sync()} />
      )}
    </div>
  );
  return (
    <HeroFrame name={stay.name} open={() => deps.shell.go("health/sleep-room/stay")}>
      <div className="h-hero-b" data-lead={lead}>
        {lead === "night" ? [lastNight, roomNow] : [roomNow, lastNight]}
      </div>
      {idle > QUIET_MS ? (
        <Note>{t("Not updated for {n, number} days. Older readings will expire soon.", { n: Math.floor(idle / DAY_MS) })}</Note>
      ) : stale ? (
        <Note>{stale}</Note>
      ) : null}
    </HeroFrame>
  );
}

export function RoomInvite({ go }: { go: (path: string) => void }) {
  return (
    <section className="h-sky h-hero h-invite h-sl-tap">
      <div>
        <h2>
          <button type="button" className="h-sl-open" onClick={() => go("health/sleep-room")}>
            {t("Spend a night in a Sleep Room")}
            <ChevronRight aria-hidden="true" />
          </button>
        </h2>
        <p>{t("The air and your sleep are recorded all night. Your report is ready in the morning.")}</p>
      </div>
      <RoomArt />
      <ul>
        <li>
          <MoonStar aria-hidden="true" />
          {t("Time in each sleep stage")}
        </li>
        <li>
          <AirVent aria-hidden="true" />
          {t("CO₂, temperature, humidity and PM2.5")}
        </li>
        <li>
          <Sunrise aria-hidden="true" />
          {t("What the air did to your sleep")}
        </li>
      </ul>
    </section>
  );
}
