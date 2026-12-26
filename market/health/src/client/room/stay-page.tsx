import { domain, fmt } from "@pol/locale/words";
import { Button } from "@pol/ui-kit/button";
import { CircleAlert, CircleCheck, DoorOpen, RefreshCw } from "lucide-react";
import { Fragment, type ReactNode, useEffect, useId, useMemo, useRef, useState } from "react";
import { Bar, BoneAir, BoneCard, BoneFolds, BoneRows, Placeholder } from "../bones.tsx";
import type { Deps } from "../deps.ts";
import { Fold } from "../fold.tsx";
import type { RoomReading } from "../lib/health/db/room.ts";
import { BED_CODES } from "../lib/health/metrics/bed.ts";
import type { AirLevel } from "../lib/health/score/room/bands.ts";
import { localDay, localMinute } from "../lib/health/score/sleep/clock.ts";
import { offsetIn } from "../lib/health/time.ts";
import { BoneNight } from "../loading/dots.tsx";
import { metricName } from "../names.ts";
import { Banner, Confirm, Failed, TopBar } from "../parts.tsx";
import { Duration } from "../value.tsx";
import { wakeBells } from "./bells.ts";
import { markLeft } from "./door.tsx";
import { Arrive, Greeting } from "./greeting.tsx";
import { greetingOf, morningOf } from "./greeting-when.ts";
import { Mattress, stateText } from "./mattress.tsx";
import { headingOf, mainNight } from "./night-heading.ts";
import { NightReport, type ReportView, SideAsk, useOnline, useRoomReport } from "./night-report.tsx";
import { AIR_CODES, stampIn, withUnit, zoneOf } from "./room-chart.tsx";
import { open, quantize, type RoomView, type Side, usePastStays } from "./room-data.ts";
import type { RoomStay } from "./room-flow.ts";
import { RoomIntro } from "./room-intro.tsx";
import { Beds, failText, firstPull, gapText, Now, RoomEmpty, staleText, Trend } from "./room-parts.tsx";
import { HistoryButton } from "./room-scene.tsx";
import { dayText, levelsOf, nowText, standing, vitalValue } from "./room-words.ts";
import { SlowBreath } from "./slow-breath.tsx";
import { type Block, planOf } from "./stay-plan.ts";

const t = domain("health");

const MIN = 60_000;
const HOUR_MS = 60 * MIN;
const PULL_MS = [MIN, 2 * MIN, 5 * MIN];
const FRESH_MS = 10 * MIN;
const USABLE_MS = 2 * HOUR_MS;
const HEART_MS = 30 * MIN;

function useNow(every: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), every);
    return () => clearInterval(timer);
  }, [every]);
  return Math.max(now, Date.now());
}

function useLivePull(deps: Deps, stay: string | null, changed: () => void): void {
  const told = useRef(changed);
  told.current = changed;
  useEffect(() => {
    if (!stay) return;
    let live = true;
    let fails = 0;
    let wrote = false;
    let timer: ReturnType<typeof setTimeout>;
    const next = () => {
      const wait = PULL_MS[Math.min(fails, PULL_MS.length - 1)] ?? MIN;
      timer = setTimeout(() => void run(), wait + Math.random() * 5000);
    };
    const run = async () => {
      if (deps.visible() && deps.online()) {
        const r = await deps.room.pull(stay).catch(() => null);
        fails = r?.ok ? 0 : fails + 1;
        if (r?.ok && r.written) wrote = true;
      }
      if (live) next();
    };
    next();
    return () => {
      live = false;
      clearTimeout(timer);
      if (wrote) told.current();
    };
  }, [deps, stay]);
}

const readingsOn = (readings: readonly RoomReading[], side: Side | null) => (code: string) =>
  readings.find((r) => r.side === side && r.code === code && r.value !== null);

function BedNow({ readings, side, now }: { readings: RoomReading[]; side: Side | null; now: number }) {
  const of = readingsOn(readings, side);
  const heart = of("loinc:8867-4");
  const rows: { code: string; text: string }[] = [];
  for (const code of ["x:bed_occupied", "x:bed_sleep_stage"]) {
    const r = of(code);
    const text = r?.value == null ? null : stateText(code, r.value);
    if (text && !(code === "x:bed_sleep_stage" && of("x:bed_occupied")?.value === 0)) rows.push({ code, text });
  }
  if (heart?.value != null && now - heart.at <= HEART_MS) rows.push({ code: heart.code, text: vitalValue("hr", heart.value) });
  const bed = of("x:bed_temperature");
  if (bed?.value != null) rows.push({ code: bed.code, text: withUnit(bed.code, bed.value) });
  if (!rows.length) return null;
  return (
    <div className="h-live-bed">
      <h3>{side === "left" ? t("Eight Sleep, left side") : side === "right" ? t("Eight Sleep, right side") : "Eight Sleep"}</h3>
      <dl>
        {rows.map((r) => (
          <div key={r.code}>
            <dt>{metricName(r.code, r.code)}</dt>
            <dd>{r.text}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

function Live({
  stay,
  readings,
  levels,
  said,
  side,
  fold,
  now,
  zone,
  empty,
}: {
  stay: RoomStay;
  readings: RoomReading[];
  levels: Record<string, AirLevel>;
  said: ReturnType<typeof nowText>;
  side: Side | null | undefined;
  fold: boolean;
  now: number;
  zone: string;
  empty: ReactNode;
}) {
  const id = useId();
  const [shown, setShown] = useState(false);
  const fresh = now - (stay.winTo ?? stay.from) <= FRESH_MS;
  const air = readings.some((r) => r.side === null && AIR_CODES.includes(r.code));
  const folded = fold && !shown && air;
  return (
    <section className="h-sec h-live" aria-labelledby={id} data-tone={said?.tone} data-fold={folded ? "" : undefined}>
      <p className="h-live-k" id={id}>
        {fresh ? t("Right now") : t("As of {time}", { time: fmt.clock(stay.winTo ?? stay.from, zone) })}
      </p>
      <div className="h-live-h" role="status">
        {said ? (
          <>
            {said.tone === "ok" ? <CircleCheck aria-hidden="true" /> : <CircleAlert aria-hidden="true" />}
            <div>
              <h2>{said.title}</h2>
              <p>{said.body}</p>
            </div>
          </>
        ) : null}
      </div>
      {air ? (
        <div className="h-live-v">
          <Now readings={readings} levels={levels} />
        </div>
      ) : (
        empty
      )}
      {side !== undefined ? (
        <div className="h-live-v">
          <BedNow readings={readings} side={side} now={now} />
        </div>
      ) : null}
      {folded ? (
        <button type="button" className="h-nt-all h-live-more" aria-expanded={false} onClick={() => setShown(true)}>
          {t("Show the readings")}
        </button>
      ) : null}
    </section>
  );
}

function FirstNight() {
  return (
    <section className="h-sec h-nr-wait">
      <h2>{t("Your first night report comes in the morning")}</h2>
      <p>{t("It will show how the room was overnight. With the Eight Sleep turned on, it also covers:")}</p>
      <ul>
        <li>{t("How long you were in bed and asleep")}</li>
        <li>{t("Eight Sleep’s sleep scores")}</li>
        <li>{t("What in the room may have disturbed you, and what to change")}</li>
      </ul>
    </section>
  );
}

const stayFail = (code: string): string => (code === "gone" || code === "none" ? t("Can’t find this stay") : failText(code));

const lastNight = (view: ReportView) => view.report?.nights.findLast((n) => n.kind === "night");

function Sensors({ deps, stay, readings }: { deps: Deps; stay: RoomStay; readings: RoomReading[] }) {
  const codes = AIR_CODES.filter((c) => readings.some((r) => r.side === null && r.code === c));
  const [picked, setPicked] = useState<string | null>(null);
  const code = picked && codes.includes(picked) ? picked : codes[0];
  if (!code || quantize(Date.now()) <= stay.from) return null;
  return (
    <>
      {codes.length > 1 ? (
        // biome-ignore lint/a11y/useSemanticElements: a row of toggle buttons, not a form
        <div className="h-pick" role="group" aria-label={t("Choose a sensor")}>
          {codes.map((c) => (
            <button key={c} type="button" aria-pressed={c === code} onClick={() => setPicked(c)}>
              {metricName(c, c)}
            </button>
          ))}
        </div>
      ) : null}
      <Trend deps={deps} stay={stay} code={code} readings={readings} />
    </>
  );
}

export function StayBody({
  deps,
  room,
  stay,
  left,
  changed,
}: {
  deps: Deps;
  room: RoomView;
  stay: RoomStay;
  left: (kept: boolean) => void;
  changed: () => void;
}) {
  const [msg, setMsg] = useState<{ bad: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [pulling, setPulling] = useState(false);
  const now = useNow(30_000);
  const online = useOnline(deps);
  const current = useMemo(() => standing(room.readings, stay.winTo), [room.readings, stay.winTo]);
  const seen = useRef<Record<string, AirLevel>>({});
  const levels = useMemo(() => levelsOf(current, seen.current), [current]);
  seen.current = levels;
  const said = now - (stay.winTo ?? stay.from) <= USABLE_MS ? nowText(levels) : null;
  const [breathing, setBreathing] = useState(false);
  useLivePull(deps, stay.stay, changed);
  const view: ReportView = useRoomReport(deps, stay, room.first.join());
  const tz = offsetIn(stay.tz, now) ?? -new Date(now).getTimezoneOffset();
  const zone = stay.tz ?? zoneOf(tz);
  const stale = staleText(stay, now);
  const gap = gapText(stay);
  const working = room.syncing || pulling;
  const asked = { ...room, syncing: working };
  const pulls = firstPull(stay, asked);
  const minute = localMinute(now, tz);
  const night = lastNight(view);
  const asks = !!view.report?.unsure && stay.sides.length === 2 && !room.first.length;
  const greeting = greetingOf({ from: stay.from, now, minute });
  const state = morningOf(night, asks, now);
  const sides = ([null, "left", "right"] as const).filter((s) =>
    room.readings.some((r) => r.side === s && BED_CODES.has(r.code) && r.at >= stay.from && r.value !== null),
  );
  const side = room.first.length === 1 ? room.first[0] : sides.length === 1 ? sides[0] : (view.report?.side ?? undefined);
  const setFirst = (s: Side, on: boolean) =>
    void room.setFirst(stay.room, s, on).catch(() => setMsg({ bad: true, text: failText("server") }));
  const update = async () => {
    if (working) return;
    setPulling(true);
    setMsg(null);
    let r: Awaited<ReturnType<Deps["room"]["pull"]>> | { ok: false; code: "server" };
    try {
      r = await deps.room.pull(stay.stay).catch(() => ({ ok: false as const, code: "server" as const }));
      await room.reload().catch(() => undefined);
    } finally {
      setPulling(false);
    }
    if (!r.ok) setMsg({ bad: true, text: stayFail(r.code) });
    else if (!r.skipped) setMsg({ bad: false, text: t("Up to date") });
  };
  const leave = async () => {
    setBusy(true);
    setMsg(null);
    try {
      await deps.room.pull(stay.stay).catch(() => null);
      const r = await deps.room.leave(stay.stay);
      if (!r.ok) {
        setMsg({
          bad: true,
          text: r.code === "network" ? t("Couldn’t check out. Connect to the internet and try again.") : stayFail(r.code),
        });
        return;
      }
      await deps.room.pull(stay.stay).catch(() => null);
      changed();
      const stays = await deps.db.rpc.roomStays().catch(() => []);
      const kept = stays.some((s) => s.stay === stay.stay);
      if (!kept) deps.shell.toast(t("Left {room}", { room: stay.name }));
      await room.reload();
      if (kept) markLeft(stay.stay);
      left(kept);
    } catch {
      setMsg({ bad: true, text: failText("server") });
    } finally {
      setBusy(false);
    }
  };
  const since = t("Since {from}", { from: stampIn(stay.from, zone) });
  const upTo =
    stay.winTo === null
      ? null
      : online
        ? t("Updated {ago}", { ago: fmt.ago(stay.winTo) })
        : t("Offline, showing data up to {time}", { time: stampIn(stay.winTo, zone) });
  const attention = !!said && said.tone !== "ok";
  const [heard, setHeard] = useState(false);
  const checking = working || view.asking;
  useEffect(() => {
    if (view.report && !checking) setHeard(true);
  }, [view.report, checking]);
  const unsettled = !night && (pulls || (view.asking && view.unheard) || (greeting === "morning" && !heard && checking));
  const hadNight = localDay(stay.from, tz) !== localDay(now, tz);
  const plan = planOf({ attention, greeting, morning: state, slept: view.report && !unsettled ? !!night : null, asks });
  const arriving = pulls || room.read === null;
  const brief = !attention && greeting === "morning" && (plan.includes("night") || (plan.includes("loading") && hadNight));
  const breathe = () => {
    wakeBells();
    setBreathing(true);
  };
  const last = mainNight(view.report?.nights ?? []);
  const report = <NightReport deps={deps} stay={stay} name={stay.name} view={view} now={now} morning={greeting === "morning"} />;
  const block = (b: Block): ReactNode => {
    switch (b) {
      case "hello":
        return plan.includes("loading") && greeting === "morning" ? null : <Greeting kind={greeting} breathe={breathe} />;
      case "side":
        return <SideAsk setFirst={(s) => setFirst(s, true)} />;
      case "loading":
        return view.failed || !hadNight ? null : greeting === "morning" || greeting === null ? (
          <Placeholder night>
            <BoneNight h={410} />
            <BoneCard h={154} />
            <BoneRows n={3} h={57} />
            <BoneFolds n={1} />
            <Bar h={57} />
            <BoneFolds n={1} />
          </Placeholder>
        ) : (
          <Placeholder night>
            <BoneFolds n={1} />
          </Placeholder>
        );
      case "room":
        return (
          <Live
            stay={stay}
            readings={current}
            levels={levels}
            said={said}
            side={side}
            fold={brief}
            now={now}
            zone={zone}
            empty={
              brief && arriving ? (
                <Placeholder night title={t("Loading this room’s data…")}>
                  <Bar w="56%" h={37} />
                  <Bar w="78%" />
                  <Bar w="30%" />
                </Placeholder>
              ) : (
                <RoomEmpty stay={stay} room={asked} now={now} retry={() => void update()} />
              )
            }
          />
        );
      case "night":
        return report;
      case "folded":
        return last ? (
          <Fold
            title={last.kind === "night" ? t("Latest night’s report") : headingOf(last, { now, from: stay.from, past: false })}
            sub={dayText(last.day)}
            lazy
          >
            {report}
          </Fold>
        ) : null;
      case "first":
        return <FirstNight />;
      case "data":
        return room.readings.length ? (
          <Fold title={t("Room data")} lazy>
            <Sensors deps={deps} stay={stay} readings={room.readings} />
            <Beds
              deps={deps}
              stay={stay}
              readings={room.readings}
              first={room.first}
              setFirst={stay.sides.length === 2 ? (s, on) => setFirst(s, on) : null}
            />
            <Mattress deps={deps} stay={stay} until={stay.winTo} readings={room.readings} />
            {sides.length ? null : (
              <p className="h-help">
                {t("No Eight Sleep data yet. Turn on the Eight Sleep in your room, and its data will show up here.")}
              </p>
            )}
          </Fold>
        ) : arriving ? (
          <Placeholder night>
            <BoneFolds n={1} />
          </Placeholder>
        ) : null;
    }
  };
  return (
    <div className="h-stay">
      <div className="h-stay-head">
        <p className="h-stay-s">{[since, upTo].filter(Boolean).join(" · ")}</p>
        <Button
          variant="ghost"
          className="h-stay-up"
          aria-label={t("Update Now")}
          aria-disabled={working ? true : undefined}
          data-busy={working ? "" : undefined}
          onClick={() => void update()}
        >
          <RefreshCw aria-hidden="true" />
        </Button>
      </div>
      {stale ? <Banner tone="warn">{stale}</Banner> : null}
      {gap ? <Banner tone="warn">{gap}</Banner> : null}
      <div role="status" className="h-stay-msg">
        {msg && (msg.bad || !stale) ? <p className={msg.bad ? "h-warn" : "h-ok"}>{msg.text}</p> : null}
      </div>
      {view.failed ? <Failed title={t("Can’t read the data.")} /> : null}
      <Arrive stay={stay} />
      {breathing ? <SlowBreath close={() => setBreathing(false)} /> : null}
      {plan.map((b) => (
        <Fragment key={b}>{block(b)}</Fragment>
      ))}
      <section className="h-stay-end">
        <p>{t("Your stay doesn’t end by itself. Tap “Leave Room” when you leave.")}</p>
        <Confirm
          trigger={
            <Button variant="secondary" className="h-stay-out" disabled={busy}>
              <DoorOpen aria-hidden="true" />
              {busy ? t("Leaving…") : t("Leave Room")}
            </Button>
          }
          title={t("Leave {room}?", { room: stay.name })}
          description={t("You’ll stop getting this room’s data, and the next guest can check in. Data already on this device stays.")}
          cancelLabel={t("Cancel")}
          actionLabel={t("Leave Room")}
          danger
          onAction={() => void leave()}
        />
      </section>
    </div>
  );
}

export const afterStay = (stay: string, kept: boolean): string => (kept ? `health/sleep-room/history/${stay}` : "health");

const Page = ({ title, back, right, children }: { title: string | null; back: () => void; right?: ReactNode; children: ReactNode }) => (
  <div className="h-page h-self h-room-page h-stay-page">
    <TopBar title={title} back="page" onBack={back} right={right} />
    {children}
  </div>
);

export function StayPage({
  deps,
  room,
  past,
  back,
  scan,
  changed,
}: {
  deps: Deps;
  room: RoomView;
  past: boolean;
  back: () => void;
  scan: () => void;
  changed: () => void;
}) {
  const seen = useRef<RoomStay | null>(null);
  const stay = room.stays.find((s) => open(s, Date.now())) ?? null;
  if (stay) seen.current = stay;
  const kept = !!usePastStays(deps, deps.db.status().state === "ready", stay?.stay ?? "")?.some((s) => s.stay === seen.current?.stay);
  const history = () => deps.shell.go("health/sleep-room/history");
  const right = past ? <HistoryButton open={history} /> : undefined;
  if (stay)
    return (
      <Page title={stay.name} back={back} right={right}>
        <StayBody deps={deps} room={room} stay={stay} left={(kept) => deps.shell.go(afterStay(stay.stay, kept))} changed={changed} />
      </Page>
    );
  if (!room.loaded)
    return (
      <Page title={null} back={back}>
        <Placeholder night>
          <Bar w="54%" h={44} />
          <BoneCard h={330}>
            <BoneAir />
          </BoneCard>
          <BoneFolds n={2} />
        </Placeholder>
      </Page>
    );
  const last = seen.current;
  if (!last) return <RoomIntro back={back} scan={scan} history={past ? history : undefined} />;
  return (
    <Page title={last.name} back={back} right={right}>
      <div className="h-notice">
        <p className="h-notice-t">{t("Your stay in {room} has ended", { room: last.name })}</p>
        <p className="h-note">{t("The data from your stay is still on this device.")}</p>
        <Button onClick={() => deps.shell.go(afterStay(last.stay, kept))}>{kept ? t("See this stay") : t("Back to the Dashboard")}</Button>
      </div>
    </Page>
  );
}

export function LastNight({ view }: { view: ReportView }) {
  const n = lastNight(view);
  if (!n) return null;
  const noted = n.findings.filter((f) => f.id !== "calm" && f.id !== "steady").length;
  const note = noted
    ? t("{n, plural, one {# thing to note} other {# things to note}}", { n: noted })
    : n.sleep || n.air.some((a) => a.enough)
      ? t("Nothing to flag")
      : t("Not enough data to judge");
  return (
    <p className="h-sroom-last">
      <span>{t("Latest night")}</span>
      <b>
        {n.sleep ? (
          <>
            <Duration ms={n.sleep.asleepMs ?? n.sleep.bedMs} /> {n.sleep.asleepMs === null ? t("in bed") : t("asleep")}
            {" · "}
          </>
        ) : null}
        {note}
      </b>
    </p>
  );
}
