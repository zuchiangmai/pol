import { domain, fmt } from "@pol/locale/words";
import { Button } from "@pol/ui-kit/button";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { riderOf, useCvd } from "../../board/cvd-data.ts";
import type { Deps } from "../../deps.ts";
import type { FitRide, HrZone, RideFitness, Vo2Result, Vo2Why } from "../../lib/health/score/fitness/vo2max.ts";
import { TopBar } from "../../parts.tsx";
import { ageOf } from "../../profile.ts";
import { DEVICE_MODEL, deviceTitle } from "../device-names.ts";
import { DevicePhoto } from "../device-photo.tsx";
import { AboutYouForm, useAboutYou } from "./bike-about.tsx";
import { type BikeCheck, type BikeSample, type BikeSession, type BikeState, HR_WARN_MS, readinessOf } from "./bike-flow.ts";
import { bikePage, ENDED_SHOWN_MS } from "./bike-model.ts";
import { HeartNotes, type Rider, vo2Text, whyText } from "./bike-vo2.tsx";
import { type LiveVo2, liveVo2, record, STEADY_S, type Trace, traceFor, WARM_MS } from "./live-vo2.ts";
import { holdScreen, keepLive } from "./room-live.ts";
import { type SpeedUnit, speedIn, speedLabel, speedUnitOf } from "./speed.ts";

const t = domain("health");

const hintText = (h: string): string => {
  switch (h) {
    case "no_hr":
      return t("Put on the heart rate strap (wet the electrodes, the right way up).");
    case "no_bike":
      return t("Pedal a few times to wake the bike.");
    case "down":
      return t("The bike is offline for now. Please ask the staff.");
    case "not_ready":
      return t("The bike or the heart rate strap isn’t ready yet. Try again in a moment.");
    case "releasing":
      return t("The bike is resetting after the last ride. Try again in a few minutes.");
    case "in_use":
      return t("Someone is riding this bike. If it’s you on another phone, you can continue here.");
    default:
      return t("Connecting to the bike…");
  }
};

const reasonText = (r: string | null): string => {
  switch (r) {
    case "idle":
      return t("No pedalling for 60 seconds, so the test ended.");
    case "offline":
      return t("The bike lost its connection, so the test ended.");
    case "max":
      return t("The test reached 2 hours and ended.");
    case "no_hr":
      return t("No heart rate for 60 seconds, so the test ended.");
    case "desk":
      return t("The desk ended this ride.");
    default:
      return t("The test has ended.");
  }
};

const failText = (code: string): string => {
  switch (code) {
    case "network":
      return t("Can’t reach the server. Check your connection.");
    case "slow":
      return t("Too many requests. Try again later.");
    case "clock":
      return t("This device’s clock is off. Correct it and try again.");
    case "gone":
      return t("Can’t find this device.");
    case "denied":
      return t("Sign in first.");
    case "busy":
      return t("Someone else is using this bike. Try again when it’s free.");
    default:
      return t("Something went wrong. Try again.");
  }
};

export const clockOf = (ms: number): string => {
  const s = Math.floor(ms / 1000);
  const mm = String(Math.floor(s / 60) % 60).padStart(2, "0");
  const ss = String(s % 60).padStart(2, "0");
  return s >= 3600 ? `${Math.floor(s / 3600)}:${mm}:${ss}` : `${mm}:${ss}`;
};

const unit = (): SpeedUnit => speedUnitOf(typeof navigator === "undefined" ? [] : navigator.languages);

function LiveFigures({ sample }: { sample: BikeSample | null }) {
  const s = sample;
  const u = unit();
  const shown = (v: number | null | undefined, digits = 0): string =>
    v === null || v === undefined ? "–" : fmt.number(v, { maximumFractionDigits: digits });
  return (
    <dl className="h-bike-live">
      <div>
        <dt>{t("Power")}</dt>
        <dd>
          <b>{shown(s?.power)}</b> W
        </dd>
      </div>
      <div>
        <dt>{t("Cadence")}</dt>
        <dd>
          <b>{shown(s?.cadence)}</b> {t("rpm")}
        </dd>
      </div>
      <div>
        <dt>{t("Heart rate")}</dt>
        <dd>
          <b>{shown(s?.hr)}</b> {t("/min")}
        </dd>
      </div>
      <div>
        <dt>{t("Speed")}</dt>
        <dd>
          <b>{shown(s?.speed === null || s?.speed === undefined ? null : speedIn(s.speed, u), 1)}</b> {speedLabel(u)}
        </dd>
      </div>
    </dl>
  );
}

const BLOCKS: readonly Vo2Why[] = ["birth", "young", "weight"];

function NoRest() {
  return (
    <p className="h-notice-t">
      {t(
        "There’s no resting heart rate from the last 30 days, so the result will be less precise. The ride is still about 4 minutes. Syncing a watch or ring that measures resting heart rate makes it more accurate.",
      )}
    </p>
  );
}

function Goal({ children }: { children: string }) {
  return <p className="h-bike-goal">{children}</p>;
}

function ZoneLine({ zone }: { zone: HrZone }) {
  return <p className="h-bike-zone">{t("Target heart rate {lo}–{hi} /min", { lo: zone.lo, hi: zone.hi })}</p>;
}

function SteadyBar({ seconds, watts, room }: { seconds: number; watts: number | null; room: number | null }) {
  const text =
    seconds >= STEADY_S
      ? t("Almost there. Waiting for your heart rate to settle.")
      : t("Hold this pace for {time} more to get your result.", { time: clockOf((STEADY_S - seconds) * 1000) });
  return (
    <div className="h-bike-steady">
      <Goal>{text}</Goal>
      <progress max={STEADY_S} value={seconds} aria-label={t("Steady riding")} aria-valuetext={text} />
      {watts !== null && room !== null ? (
        <p className="h-bike-zone">{t("Keep power at {lo}–{hi} W", { lo: Math.max(0, watts - room), hi: watts + room })}</p>
      ) : null}
    </div>
  );
}

function liveNow(live: LiveVo2, r: Exclude<Vo2Result, { ok: true }>, careful: boolean) {
  const { steady, zone } = live;
  if (steady.hr === null || r.why === "hr")
    return <Goal>{t("No heart rate. Check the strap: wet the electrodes and wear it the right way up.")}</Goal>;
  if (steady.low)
    return (
      <Goal>
        {careful
          ? t("Keep riding at a comfortable pace. A result needs at least 50 W.")
          : t("Pedal a little harder. A result needs at least 50 W.")}
      </Goal>
    );
  if (zone && steady.hr < zone.lo)
    return (
      <>
        <Goal>
          {careful
            ? t("Heart rate {hr}. It needs to reach {lo} for a result. Only ride harder if you feel well.", {
                hr: steady.hr,
                lo: zone.lo,
              })
            : t("Heart rate {hr}. Add power until it reaches {lo}, then hold that pace.", { hr: steady.hr, lo: zone.lo })}
        </Goal>
        <ZoneLine zone={zone} />
      </>
    );
  if (zone && steady.hr > zone.hi)
    return (
      <>
        <Goal>{t("Heart rate {hr} is above {hi}. Ease off a little, then hold that pace.", { hr: steady.hr, hi: zone.hi })}</Goal>
        <ZoneLine zone={zone} />
      </>
    );
  return (
    <>
      <SteadyBar seconds={steady.seconds} watts={steady.watts} room={steady.room} />
      {zone ? <ZoneLine zone={zone} /> : null}
      <p className="h-note">{t("Outside the power range, the time moves back. Return to it and keep riding.")}</p>
    </>
  );
}

function LiveEstimate({ live, left, rider }: { live: LiveVo2 | null; left: number; rider: Rider }) {
  const r = live?.result ?? null;
  if (r && !r.ok && BLOCKS.includes(r.why))
    return (
      <section className="h-card h-vo2">
        <h2>{t("VO2 max")}</h2>
        <Goal>{whyText(r.why)}</Goal>
      </section>
    );
  if (left > 0 || !live || !r)
    return (
      <section className="h-card h-vo2">
        <h2>{t("VO2 max")}</h2>
        {left > 0 ? (
          <>
            <Goal>{t("Ride {time} more for your result.", { time: clockOf(left + STEADY_S * 1000) })}</Goal>
            <p>{t("Warm up at an easy pace for {time}, then hold one steady pace for 3 minutes.", { time: clockOf(left) })}</p>
            {live?.zone ? <ZoneLine zone={live.zone} /> : null}
            {live && !live.rest ? <NoRest /> : null}
          </>
        ) : (
          <p>{t("Getting your result ready…")}</p>
        )}
      </section>
    );
  return (
    <section className="h-card h-vo2">
      <h2>{t("VO2 max, this ride")}</h2>
      <span className="h-tag">{t("For reference only")}</span>
      {r.ok ? (
        <>
          <p className="h-vo2-v">
            <b>{vo2Text(r.value)}</b> mL/kg/min {r.rough ? <span className="h-tag">{t("Lower precision")}</span> : null}
          </p>
          <HeartNotes bpMed={rider.bpMed} pregnant={rider.pregnant} />
          <p className="h-note">{t("It updates as you ride. The ride report gives the final value.")}</p>
        </>
      ) : (
        liveNow(live, r, rider.careful)
      )}
      {live.partial ? (
        <p className="h-note">
          {t("This page opened after the ride started, so it counts from then. The ride report uses the whole ride.")}
        </p>
      ) : null}
    </section>
  );
}

export function BikeSelf({
  deps,
  device,
  name,
  back,
  changed,
}: {
  deps: Deps;
  device: string;
  name: string;
  back: () => void;
  changed: () => void;
}) {
  const [state, setState] = useState<BikeState | null>(null);
  const [sample, setSample] = useState<BikeSample | null>(null);
  const [connected, setConnected] = useState(false);
  const [mine, setMine] = useState<BikeSession | null>(null);
  const [lastHr, setLastHr] = useState<number | null>(null);
  const [refused, setRefused] = useState(false);
  const [unsaved, setUnsaved] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [watch, setWatch] = useState(0);
  const [now, setNow] = useState(() => deps.now());
  const [pending, setPending] = useState(false);
  const alive = useRef(true);
  const [need, recheck] = useAboutYou(deps);
  const [checked, setChecked] = useState(false);
  const start = useRef<HTMLDivElement>(null);

  const trace = useRef<Trace | null>(null);
  useEffect(
    () =>
      keepLive((on) => deps.bikeLive(device, on), {
        state: (s) => {
          setState(s);
          setConnected(true);
        },
        sample: (s) => {
          setSample(s);
          if (trace.current) record(trace.current, s);
          if (s.hr !== null) setLastHr(deps.now());
        },
        connected: setConnected,
      }),
    [deps, device],
  );

  const onResult = useCallback(
    (r: BikeCheck) => {
      if (!alive.current || !r.ok) return;
      setMine(r.session);
      setUnsaved(r.unsaved);
      if (r.taken > 0) changed();
    },
    [changed],
  );

  useEffect(() => {
    alive.current = true;
    void (async () => {
      if (!(await deps.bike.saved(device))) return void (alive.current && setChecked(true));
      const r = await deps.bike.check(device);
      onResult(r);
      if (alive.current) setChecked(true);
      if (r.ok && (r.unsaved || deps.bike.following(r.session))) setWatch((n) => n + 1);
    })();
    return () => {
      alive.current = false;
    };
  }, [deps, device, onResult]);

  useEffect(() => {
    if (watch === 0) return;
    return deps.bike.follow(device, { visible: deps.visible, onVisible: deps.onVisible, onResult });
  }, [watch, deps, device, onResult]);

  const own = mine?.moved ? null : mine;
  const riding = own?.state === "open";
  useEffect(() => {
    if (!riding) return;
    const id = setInterval(() => setNow(deps.now()), 1000);
    return () => clearInterval(id);
  }, [riding, deps]);
  useEffect(() => (riding ? holdScreen() : undefined), [riding]);
  const ride = riding && own ? own : null;
  const rideId = ride?.id;
  const rideFrom = ride?.from;
  useEffect(() => {
    trace.current = rideId !== undefined && rideFrom !== undefined ? traceFor(rideId, rideFrom) : null;
  }, [rideId, rideFrom]);
  const { view, failed, reload } = useCvd(deps, 0, riding, false);
  useEffect(() => {
    if (!riding || !failed) return;
    const id = setTimeout(reload, 10_000);
    return () => clearTimeout(id);
  }, [riding, failed, reload]);
  const rider = useMemo(() => (view ? riderOf(view) : null), [view]);
  const [fit, setFit] = useState<{ rides: FitRide[]; base: Pick<RideFitness, "kg" | "rest"> } | null>(null);
  const [fitTry, setFitTry] = useState(0);
  useEffect(() => {
    void fitTry;
    void riding;
    let on = true;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const at = deps.now();
    void Promise.all([deps.db.rpc.fitRides({ now: at }), deps.db.rpc.fitBase({ now: at })]).then(
      ([rides, base]) => on && setFit({ rides, base }),
      () => {
        if (on) retry = setTimeout(() => setFitTry((n) => n + 1), 10_000);
      },
    );
    return () => {
      on = false;
      clearTimeout(retry);
    };
  }, [riding, deps, fitTry]);
  const left = ride ? WARM_MS - (now - ride.from) : WARM_MS;
  const step = Math.floor(now / 5000);
  const live = useMemo(() => {
    void step;
    const tr = trace.current;
    if (!tr || !fit || !rider) return null;
    return liveVo2(tr, fit.base, fit.rides, rider.birth ? ageOf(rider.birth, tr.from) : null);
  }, [fit, rider, step]);
  const page = bikePage(
    {
      readiness: !connected || !checked ? "waiting" : state?.state === "in_use" && !own ? "in_use" : readinessOf(state, sample),
      mine: own,
      lastHr,
      refused,
      unsaved,
      now: riding ? now : deps.now(),
    },
    HR_WARN_MS,
  );
  const asks = !!need && (need.birth || need.weight);
  const testing = pending || page.phase === "riding" || page.phase === "sorting" || page.phase === "unsaved";
  useEffect(() => (testing ? deps.db.pin() : undefined), [testing, deps]);

  const act = async (f: () => Promise<void>) => {
    if (pending) return;
    setPending(true);
    setErr(null);
    try {
      await f();
    } finally {
      if (alive.current) setPending(false);
    }
  };
  const begin = () =>
    act(async () => {
      setRefused(false);
      const r = await deps.bike.start(device);
      if (!alive.current) return;
      if (!r.ok) {
        if (r.code === "not_ready") return setRefused(true);
        return setErr(r.code);
      }
      const at = deps.now();
      setNow(at);
      setLastHr(null);
      setMine({ id: r.session, state: "open", from: at, to: null, reason: null, result: null });
      setWatch((n) => n + 1);
    });
  const end = () =>
    act(async () => {
      const r = await deps.bike.stop(device);
      if (!alive.current) return;
      if (!r.ok) return setErr(r.code);
      setWatch((n) => n + 1);
    });

  return (
    <div className="h-page h-self h-bike">
      <TopBar title={deviceTitle("bike")} sub={DEVICE_MODEL.bike} back="page" onBack={back} />
      {name === DEVICE_MODEL.bike ? null : <p className="h-dev">{name}</p>}
      {page.phase === "riding" || page.phase === "sorting" || page.phase === "unsaved" ? null : <DevicePhoto kind="bike" />}
      <LiveFigures sample={connected ? sample : null} />
      {mine?.moved && (mine.state === "open" || deps.now() - (mine.to ?? mine.from) < ENDED_SHOWN_MS) ? (
        <div className="h-notice" role="status">
          <p className="h-notice-t">
            {mine.state === "open"
              ? t("This ride continued on your other phone. End it there, or continue here.")
              : t("This ride continued on your other phone, so its result is saved there.")}
          </p>
        </div>
      ) : null}
      {page.phase === "riding" && rider ? <LiveEstimate live={live} left={left} rider={rider} /> : null}
      {page.phase === "riding" ? (
        <section className="h-card h-bike-ride" aria-live="polite">
          <p className="h-bike-clock" role="timer">
            {clockOf(page.elapsed)}
          </p>
          {page.hrWarn ? (
            <p className="h-notice-t" role="alert">
              {t("No heart rate. Check the strap: wet the electrodes and wear it the right way up.")}
            </p>
          ) : (
            <p className="h-note">{t("Tap End test when you’re done.")}</p>
          )}
          <Button variant="primary" disabled={pending} onClick={() => void end()}>
            {pending ? t("Ending…") : t("End test")}
          </Button>
        </section>
      ) : null}
      {page.phase === "riding" ? null : (
        <>
          {page.phase === "sorting" ? (
            <div className="h-notice h-wait" role="status">
              <span className="h-spin" aria-hidden="true" />
              <p className="h-notice-t">{t("Putting your data together…")}</p>
              <p className="h-note">{reasonText(page.reason)}</p>
            </div>
          ) : null}
          {page.phase === "unsaved" ? (
            <div className="h-notice h-wait" role="status">
              <span className="h-spin" aria-hidden="true" />
              <p className="h-notice-t">{t("Results received, not saved on this device yet. Trying again…")}</p>
              <p className="h-note">{t("Keep this page open")}</p>
            </div>
          ) : null}
          {page.phase === "saved" ? (
            <div className="h-notice" role="status">
              <p className="h-notice-t">{t("This {time} ride is saved on this device.", { time: clockOf(page.elapsed) })}</p>
              {page.reason && page.reason !== "user" ? <p className="h-note">{reasonText(page.reason)}</p> : null}
              <Button variant="secondary" onClick={() => deps.shell.go("health/bike")}>
                {t("See your rides")}
              </Button>
            </div>
          ) : null}
          {page.phase === "empty" ? (
            <div className="h-notice" role="status">
              <p className="h-notice-t">{t("No ride data was recorded this time.")}</p>
              <p className="h-note">{reasonText(page.reason)}</p>
            </div>
          ) : null}
          {page.hint && !(page.hint === "in_use" && mine?.moved) ? <p className="h-notice-t">{hintText(page.hint)}</p> : null}
          {err ? <p className="h-notice-t">{failText(err)}</p> : null}
          {!page.hint && !err && page.phase === "idle" && need && !asks ? (
            <p className="h-note">{t("The bike and the strap are ready. You can start.")}</p>
          ) : null}
          {(page.phase === "idle" || page.phase === "saved" || page.phase === "empty") && fit && fit.base.rest === null ? <NoRest /> : null}
          {asks && checked && page.phase !== "sorting" && page.phase !== "unsaved" ? (
            <AboutYouForm
              deps={deps}
              need={need}
              saved={async () => {
                changed();
                await recheck();
                requestAnimationFrame(() => start.current?.focus());
              }}
            />
          ) : (
            <div ref={start} tabIndex={-1} className="h-bike-go">
              <Button
                variant="primary"
                disabled={pending || !need || asks || !page.canStart || page.phase === "sorting"}
                onClick={() => void begin()}
              >
                {pending ? t("Starting…") : need ? t("Start test") : t("Loading…")}
              </Button>
              {page.hint === "in_use" && page.phase === "idle" ? (
                <Button variant="secondary" disabled={pending || !need || asks} onClick={() => void begin()}>
                  {t("Continue my ride")}
                </Button>
              ) : null}
            </div>
          )}
        </>
      )}
    </div>
  );
}
