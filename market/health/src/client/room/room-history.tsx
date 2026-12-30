import { domain, fmt } from "@pol/locale/words";
import { BedDouble, ChevronRight, Info } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { NightPart, RoomInvite } from "../board/sleep-hero.tsx";
import { Bar, BoneCard, BoneFolds, BoneRows, Placeholder } from "../bones.tsx";
import { roomNightData } from "../chat/chat-room.ts";
import type { Deps } from "../deps.ts";
import { Fold } from "../fold.tsx";
import type { RoomPastStay, RoomReading, RoomSeries } from "../lib/health/db/room.ts";
import type { RoomReport } from "../lib/health/db/room-report.ts";
import { clockNights, type RoomNight } from "../lib/health/score/room/report.ts";
import { BoneNight, Bones } from "../loading/dots.tsx";
import { metricName } from "../names.ts";
import { useOnce } from "../once.ts";
import { Dotted, Failed, RowButton, TopBar } from "../parts.tsx";
import { Duration } from "../value.tsx";
import { Farewell, takeLeft } from "./door.tsx";
import { Mattress } from "./mattress.tsx";
import { AskAssistant, StaySummary, useRoomReport } from "./night-report.tsx";
import { AIR_CODES, summaryOf, withUnit, zoneOf } from "./room-chart.tsx";
import { type RoomSpan, sizeFor } from "./room-data.ts";
import { Beds, Now, Trend } from "./room-parts.tsx";
import { AirValues, HeroFrame, HistoryButton } from "./room-scene.tsx";
import { dayText } from "./room-words.ts";
import { StayNights } from "./stay-flowers.tsx";

const t = domain("health");

const MINUTE = 60_000;
const CARD_NIGHTS = 3;
const ROW_NIGHTS = 14;

const endOf = (to: number): number => Math.floor((to + MINUTE) / MINUTE) * MINUTE;

function stayNights(s: RoomPastStay, report: RoomReport | null): string[] {
  const days = new Set(clockNights({ from: s.from, to: endOf(s.to), ended: true }, () => s.tz_min).map((n) => n.day));
  for (const n of report?.nights ?? []) if (n.kind === "night") days.add(n.day);
  return [...days].sort();
}

export const nightsOf = (s: RoomPastStay): number => stayNights(s, null).length;

const spanOf = (s: RoomPastStay): RoomSpan => ({ room: s.room, from: s.from, to: endOf(s.to), tz: zoneOf(s.tz_min) });

function datesOf(s: RoomPastStay): string {
  const zone = zoneOf(s.tz_min);
  const year = (ms: number) => fmt.dateTime(ms, { year: "numeric", timeZone: zone });
  const old = year(s.from) !== year(Date.now()) || year(s.to) !== year(Date.now());
  const day = (ms: number) => fmt.dateTime(ms, { ...(old ? { year: "numeric" } : {}), month: "short", day: "numeric", timeZone: zone });
  const a = day(s.from);
  const b = day(s.to);
  return a === b ? a : t("{from} – {to}", { from: a, to: b });
}

const shownDates = (nights: RoomNight[]): string => {
  const [a, b] = [nights[0], nights.at(-1)];
  return a && b ? (a.day === b.day ? dayText(a.day) : t("{from} – {to}", { from: dayText(a.day), to: dayText(b.day) })) : "";
};

const stayedFor = (ms: number): string => {
  const m = Math.max(1, Math.round(ms / MINUTE));
  return m < 60 ? t("{m, number} min", { m }) : t("{h, number} hr {m, number} min", { h: Math.floor(m / 60), m: m % 60 });
};

function stayLine(s: RoomPastStay, n = nightsOf(s)): string {
  return n
    ? t("{dates} · {n, plural, one {# night} other {# nights}}", { dates: datesOf(s), n })
    : `${datesOf(s)} · ${stayedFor(s.to - s.from)}`;
}

function useAverages(deps: Deps, s: RoomPastStay | null): { avg: Map<string, number> | null; failed: boolean } {
  const [got, setGot] = useState<{ stay: string; avg: Map<string, number> | null } | null>(null);
  const stay = s?.stay;
  const room = s?.room;
  const from = s?.from;
  const until = s?.to;
  const once = useOnce(deps.db);
  useEffect(() => {
    if (stay === undefined || room === undefined || from === undefined || until === undefined) return;
    const read = once(`${stay} ${room} ${from} ${until}`);
    if (!read) return;
    let live = true;
    const to = endOf(until);
    void deps.db.rpc
      .roomSeries({ room, from, to, size: sizeFor(to - from) })
      .then(
        (series: RoomSeries[]) => {
          const avg = new Map<string, number>();
          for (const x of series) {
            if (x.side !== null) continue;
            const sum = summaryOf(x.buckets);
            if (sum) avg.set(x.code, sum.avg);
          }
          return avg;
        },
        () => null,
      )
      .then((avg) => {
        if (!live) return;
        if (avg) read();
        setGot({ stay, avg });
      });
    return () => {
      live = false;
    };
  }, [deps, stay, room, from, until, once]);
  const here = got && got.stay === stay ? got : null;
  return { avg: here?.avg ?? null, failed: here?.avg === null };
}

function useNights(deps: Deps, s: RoomPastStay | null): { nights: RoomReading[]; failed: boolean } {
  const [got, setGot] = useState<{ nights: RoomReading[]; failed: boolean }>({ nights: [], failed: false });
  const room = s?.room;
  const to = s?.to;
  useEffect(() => {
    if (room === undefined || to === undefined) return;
    let live = true;
    void deps.db.rpc.roomLatest({ room, before: endOf(to) }).then(
      (r) => live && setGot({ nights: r, failed: false }),
      () => live && setGot({ nights: [], failed: true }),
    );
    return () => {
      live = false;
    };
  }, [deps, room, to]);
  return got;
}

function Averages({ avg, asleep, waiting }: { avg: Map<string, number>; asleep: number | null; waiting: boolean }) {
  const codes = AIR_CODES.filter((c) => avg.has(c)).slice(0, asleep === null && !waiting ? 3 : 2);
  if (!codes.length && asleep === null) return null;
  return (
    <span className="h-report-v">
      {asleep === null ? null : (
        <span>
          <small>{t("Average asleep")}</small>
          <b>
            <Duration ms={asleep} />
          </b>
        </span>
      )}
      {codes.map((code) => {
        const v = avg.get(code) ?? 0;
        return (
          <span key={code}>
            <small>{metricName(code, code)}</small>
            <b>{withUnit(code, v)}</b>
          </span>
        );
      })}
    </span>
  );
}

function StayRow({ deps, stay, go }: { deps: Deps; stay: RoomPastStay; go: (path: string) => void }) {
  const { avg, failed } = useAverages(deps, stay);
  const span = useMemo(() => (nightsOf(stay) ? spanOf(stay) : null), [stay]);
  const { report, failed: unread } = useRoomReport(deps, span, "", ROW_NIGHTS);
  const waiting = !!span && !report && !unread;
  const slept = (report && !report.more ? report.nights : []).flatMap((n) =>
    n.kind === "night" && n.sleep?.asleepMs != null ? [n.sleep.asleepMs] : [],
  );
  const asleep = slept.length ? slept.reduce((a, b) => a + b, 0) / slept.length : null;
  return (
    <button type="button" className="h-report" onClick={() => go(`health/sleep-room/history/${stay.stay}`)}>
      <span className="h-report-t">
        <b>{stay.name}</b>
        <small>
          <Dotted text={stayLine(stay)} />
        </small>
      </span>
      {avg ? (
        <Averages avg={avg} asleep={asleep} waiting={waiting} />
      ) : failed ? null : (
        <span className="h-report-v">
          <Bones inline>
            <Bar h={45} />
          </Bones>
        </span>
      )}
      <ChevronRight aria-hidden="true" className="h-report-go" />
    </button>
  );
}

export const RoomUnread = ({ go }: { go: (path: string) => void }) => (
  <HeroFrame name={t("Stay History")} open={() => go("health/sleep-room/history")}>
    <p className="h-hero-t">{t("Can’t read the data.")}</p>
  </HeroFrame>
);

export function RoomPastCard({ deps, stay, go }: { deps: Deps; stay: RoomPastStay; go: (path: string) => void }) {
  const { avg, failed } = useAverages(deps, stay);
  const span = useMemo(() => spanOf(stay), [stay]);
  const view = useRoomReport(deps, span, "", CARD_NIGHTS);
  const night = view.report?.nights.findLast((n) => n.kind === "night" && n.sleep);
  const values = AIR_CODES.flatMap((code) => {
    const value = avg?.get(code);
    return value === undefined ? [] : [{ code, value: code === "x:room_temperature" ? Math.round(value * 10) / 10 : Math.round(value) }];
  });
  const reading = !view.report && !view.failed;
  return (
    <HeroFrame name={stay.name} open={() => go(`health/sleep-room/history/${stay.stay}`)}>
      <p className="h-hero-k">
        <Dotted text={`${nightsOf(stay) ? t("Latest overnight stay") : t("Latest stay")} · ${stayLine(stay)}`} />
      </p>
      <div className="h-hero-b" data-lead={night || reading ? "night" : "air"}>
        {night ? (
          <div className="h-hero-n">
            <NightPart night={night} told={{ now: Date.now(), from: stay.from, past: true, morning: false }} trend={null} />
          </div>
        ) : reading ? (
          <div className="h-hero-n">
            <Bones>
              <Bar h={236} />
            </Bones>
          </div>
        ) : (
          <p className="h-hero-n h-hero-t">
            {view.failed
              ? t("Can’t read the data.")
              : nightsOf(stay)
                ? t("No sleep record")
                : t("Stay a full night to see your sleep report in the morning.")}
          </p>
        )}
        {values.length ? (
          <div className="h-hero-r">
            <p className="h-hero-k">{t("Averages for this stay")}</p>
            <AirValues values={values} />
          </div>
        ) : avg || failed ? null : (
          <div className="h-hero-r">
            <Bones>
              <Bar h={70} />
            </Bones>
          </div>
        )}
      </div>
    </HeroFrame>
  );
}

export function RoomHistory({
  deps,
  stays,
  current,
  back,
  go,
  retry,
}: {
  deps: Deps;
  stays: RoomPastStay[] | null;
  current: { room: string; name: string } | null;
  back: () => void;
  go: (path: string) => void;
  retry?: (() => void) | undefined;
}) {
  const bare = !!stays && !stays.length && !current;
  return (
    <div className="h-page h-room-hist">
      <TopBar
        title={t("Stay History")}
        sub={
          stays
            ? stays.length
              ? t("{n, plural, one {# stay} other {# stays}}", { n: stays.length })
              : undefined
            : retry
              ? undefined
              : null
        }
        back="page"
        onBack={back}
      />
      {current ? (
        <ul className="h-rows">
          <li>
            <RowButton icon={<BedDouble />} label={current.name} value={t("Checked in")} onClick={() => go("health/sleep-room/stay")} />
          </li>
        </ul>
      ) : null}
      {stays ? null : retry ? (
        <Failed title={t("Can’t read the data.")} retry={retry} />
      ) : (
        <Placeholder>
          <BoneCard h={120} />
          <BoneCard h={120} />
        </Placeholder>
      )}
      {stays && !stays.length ? (
        <div className="h-notice">
          <p className="h-notice-t">{t("No past stays on this device")}</p>
          <p className="h-note">{t("After you check out, the stay’s data stays in this browser.")}</p>
        </div>
      ) : null}
      {bare ? <RoomInvite go={go} /> : null}
      {stays?.length ? (
        <section className="h-hist-list" aria-label={t("Past stays")}>
          {stays.map((s) => (
            <StayRow key={s.stay} deps={deps} stay={s} go={go} />
          ))}
        </section>
      ) : null}
      {(stays && !bare) || retry ? (
        <ul className="h-rows">
          <li>
            <RowButton icon={<Info />} label={t("About the Sleep Room")} onClick={() => go("health/sleep-room")} />
          </li>
        </ul>
      ) : null}
    </div>
  );
}

const PastWait = ({ nights }: { nights: number }) => (
  <Placeholder>
    {nights > 1 ? (
      <BoneRows n={nights} h={55} />
    ) : (
      <BoneCard h={272}>
        <BoneNight h={82} />
        <Bar h={52} />
        <Bar h={48} />
      </BoneCard>
    )}
    <Bar w="66%" h={44} />
    <BoneFolds n={2} />
  </Placeholder>
);

export function PastStayPage({
  deps,
  stay,
  back,
  history,
  retry,
}: {
  deps: Deps;
  stay: RoomPastStay | null | undefined;
  back: () => void;
  history: () => void;
  retry?: (() => void) | undefined;
}) {
  const { avg, failed: noAverages } = useAverages(deps, stay ?? null);
  const [code, setCode] = useState("x:room_temperature");
  const end = stay?.to ?? 0;
  const { nights, failed: noNights } = useNights(deps, stay ?? null);
  const span = useMemo(() => (stay ? spanOf(stay) : null), [stay]);
  const view = useRoomReport(deps, span, "");
  const [justLeft, setJustLeft] = useState<string | null>(null);
  const id = stay?.stay;
  useEffect(() => {
    if (id !== undefined && takeLeft(id)) setJustLeft(id);
  }, [id]);
  const readings = useMemo<RoomReading[]>(
    () => (avg ? [...avg].filter(([c]) => AIR_CODES.includes(c)).map(([c, v]) => ({ side: null, code: c, value: v, at: end })) : []),
    [avg, end],
  );
  if (stay === undefined)
    return (
      <div className="h-page h-self h-room-page h-stay-page">
        <TopBar
          title={retry ? t("Sleep Room") : null}
          sub={retry ? undefined : null}
          back="page"
          onBack={back}
          right={<HistoryButton open={history} />}
        />
        {retry ? <Failed title={t("Can’t read the data.")} retry={retry} /> : <PastWait nights={3} />}
      </div>
    );
  if (stay === null || !span)
    return (
      <div className="h-page h-room-page">
        <TopBar title={t("Sleep Room")} back="page" onBack={back} right={<HistoryButton open={history} />} />
        <div className="h-notice">
          <p className="h-notice-t">{t("Can’t find this stay")}</p>
        </div>
      </div>
    );
  const days = stayNights(stay, view.report);
  if (!(view.report || view.failed) || !(avg || noAverages))
    return (
      <div className="h-page h-self h-room-page h-stay-page">
        <TopBar title={stay.name} sub={stayLine(stay, days.length)} back="page" onBack={back} right={<HistoryButton open={history} />} />
        <PastWait nights={days.length} />
      </div>
    );
  const shown = readings.some((r) => r.code === code) ? code : (readings[0]?.code ?? code);
  return (
    <div className="h-page h-self h-room-page h-stay-page">
      <TopBar title={stay.name} sub={stayLine(stay, days.length)} back="page" onBack={back} right={<HistoryButton open={history} />} />
      <div className="h-stay">
        {justLeft === stay.stay && (view.report || view.failed) ? (
          <Farewell name={stay.name} nights={days.length} report={view.report} time={stayedFor(stay.to - stay.from)} />
        ) : null}
        {view.failed || noAverages || noNights ? (
          <Failed title={t("Can’t read the data.")} {...(view.failed ? { retry: view.retry } : {})} />
        ) : null}
        <StayNights deps={deps} stay={span} view={view} now={Date.now()} />
        {view.report?.nights.length ? (
          <>
            <AskAssistant
              stay
              deps={deps}
              label={t("Sleep Room · {day}", { day: view.older ? shownDates(view.report.nights) : datesOf(stay) })}
              text={() => (view.report?.nights ?? []).map((n) => roomNightData(n, stay.name)).join("\n")}
            />
            <StaySummary report={view.report} nights={days.length} ms={stay.to - stay.from} />
          </>
        ) : null}
        {readings.length || stay.bed ? (
          <Fold title={t("Room data")} lazy>
            {readings.length ? (
              <section className="h-past-avg" aria-labelledby="h-past-avg-h">
                <h2 id="h-past-avg-h">{t("Averages for this stay")}</h2>
                <Now readings={readings} pick={setCode} picked={shown} />
              </section>
            ) : null}
            {readings.length ? <Trend key={stay.stay} deps={deps} stay={span} code={shown} readings={readings} past /> : null}
            {stay.bed ? <Beds deps={deps} stay={span} readings={readings} first={[]} setFirst={null} past /> : null}
            {stay.bed ? <Mattress deps={deps} stay={span} readings={nights} past /> : null}
          </Fold>
        ) : avg ? (
          <p className="h-help">{t("No data in this period yet.")}</p>
        ) : null}
      </div>
    </div>
  );
}
