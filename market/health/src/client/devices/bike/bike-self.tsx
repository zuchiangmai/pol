import { domain, fmt } from "@pol/locale/words";
import { Button } from "@pol/ui-kit/button";
import { Bike, Clock, HeartPulse } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { riderOf, useCvd } from "../../board/cvd-data.ts";
import type { Deps } from "../../deps.ts";
import type { FitRide, RideFitness } from "../../lib/health/score/fitness/vo2max.ts";
import { TopBar, Waiting } from "../../parts.tsx";
import { ageOf } from "../../profile.ts";
import { DEVICE_MODEL, deviceTitle } from "../device-names.ts";
import { failText, NotSaved, Unreadable, useOnce } from "../station-parts.tsx";
import { useChime } from "../visit/chime.ts";
import { Finish } from "../visit/finish.tsx";
import { useLeave } from "../visit/leave.tsx";
import { Need, Prepare } from "../visit/ticket.tsx";
import { AboutYouForm, useAboutYou } from "./bike-about.tsx";
import { type BikeCheck, type BikeSample, type BikeSession, type BikeState, HR_WARN_MS, readinessOf } from "./bike-flow.ts";
import { bikePage, recentRide } from "./bike-model.ts";
import { clockOf } from "./clock.ts";
import { LiveEstimate } from "./live-estimate.tsx";
import { sceneOf } from "./live-scene.ts";
import { liveVo2, record, type Trace, traceFor, WARM_MS } from "./live-vo2.ts";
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

function NoRest() {
  return (
    <p className="h-help">
      {t(
        "There’s no resting heart rate from the last 30 days, so the result will be less precise. The ride is still about 4 minutes. Syncing a watch or ring that measures resting heart rate makes it more accurate.",
      )}
    </p>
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
  const [bad, setBad] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [watch, setWatch] = useState(0);
  const [now, setNow] = useState(() => deps.now());
  const [pending, once] = useOnce();
  const [stale, setStale] = useState<string | null>(null);
  const alive = useRef(true);
  const [need, recheck] = useAboutYou(deps);
  const [checked, setChecked] = useState(false);
  const start = useRef<HTMLDivElement>(null);

  const trace = useRef<Trace | null>(null);
  useEffect(
    () =>
      keepLive<BikeState, BikeSample>((on) => deps.bikeLive(device, on), {
        state: (s) => {
          setState(s);
          setConnected(true);
        },
        sample: (s) => {
          setSample(s);
          if (trace.current) record(trace.current, s);
          if (s.hr !== null) setLastHr(deps.now());
        },
        connected: (on) => {
          setConnected(on);
          if (on) setLastHr(deps.now());
        },
      }),
    [deps, device],
  );

  const onResult = useCallback(
    (r: BikeCheck) => {
      if (!alive.current) return;
      setChecked(true);
      if (!r.ok) {
        if (r.code === "none") setMine(null);
        return setStale(r.code === "none" ? null : r.code);
      }
      setStale(null);
      setMine(r.session);
      setBad(r.bad > 0);
      setUnsaved(r.unsaved);
      if (r.taken > 0) changed();
    },
    [changed],
  );

  useEffect(() => {
    alive.current = true;
    void deps.bike.saved(device).then(
      (kept) => {
        if (!alive.current) return;
        if (kept) setWatch((n) => n + 1);
        else setChecked(true);
      },
      () => alive.current && setChecked(true),
    );
    return () => {
      alive.current = false;
    };
  }, [deps, device]);

  useEffect(() => {
    if (watch === 0) return;
    return deps.bike.follow(device, { visible: deps.visible, onVisible: deps.onVisible, onResult });
  }, [watch, deps, device, onResult]);

  const [aside, setAside] = useState<string | null>(null);
  const chime = useChime();
  const own = mine?.moved || mine?.id === aside ? null : mine;
  const riding = own?.state === "open";
  useEffect(() => {
    if (!riding) return;
    const id = setInterval(() => setNow(deps.now()), 1000);
    return () => clearInterval(id);
  }, [riding, deps]);
  useEffect(() => (riding ? holdScreen() : undefined), [riding]);
  const leave = useLeave(riding, back);
  const ride = riding && own ? own : null;
  const rideId = ride?.id;
  const rideFrom = ride?.from;
  useEffect(() => {
    trace.current = rideId !== undefined && rideFrom !== undefined ? traceFor(rideId, rideFrom) : null;
  }, [rideId, rideFrom]);
  const { view, failed, reload } = useCvd(deps, 0, own !== null, false);
  useEffect(() => {
    if (!own || !failed) return;
    const id = setTimeout(reload, 10_000);
    return () => clearTimeout(id);
  }, [own, failed, reload]);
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
      readiness:
        !connected || !checked
          ? "waiting"
          : state?.state === "in_use" && !(own && recentRide(own, deps.now()))
            ? "in_use"
            : readinessOf(state, sample),
      mine: own,
      lastHr,
      refused,
      unsaved,
      bad,
      connected,
      now: riding ? now : deps.now(),
    },
    HR_WARN_MS,
  );
  const scene = page.phase === "riding" && rider ? sceneOf(live, left, page.hrWarn) : null;
  const saved = page.phase === "saved" && own !== null;
  const done = scene === "done" || scene === "blocked";
  const asks = !!need && (need.birth || need.weight);
  const testing = pending || page.phase === "riding" || page.phase === "sorting" || page.phase === "unsaved";
  useEffect(() => (testing ? deps.db.pin() : undefined), [testing, deps]);

  const act = (f: () => Promise<void>) =>
    once(async () => {
      setErr(null);
      await f();
    });
  const begin = () => {
    chime();
    return act(async () => {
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
      setBad(false);
      setMine({ id: r.session, state: "open", from: at, to: null, reason: null, result: null });
      setWatch((n) => n + 1);
    });
  };
  const end = () =>
    act(async () => {
      const r = await deps.bike.stop(device);
      if (!alive.current) return;
      if (!r.ok) return setErr(r.code);
      setWatch((n) => n + 1);
    });

  return (
    <div className="h-page h-self h-bike">
      <TopBar title={deviceTitle("bike")} sub={DEVICE_MODEL.bike} back="page" onBack={leave.back} />
      {name === DEVICE_MODEL.bike ? null : <p className="h-dev">{name}</p>}
      {saved ? (
        <>
          {page.reason && page.reason !== "user" ? <p className="h-note">{reasonText(page.reason)}</p> : null}
          <Finish
            key={own.id}
            deps={deps}
            test={{ kind: "bike", uid: own.id, rider: rider ?? (failed ? null : undefined) }}
            again={
              <Button variant="secondary" onClick={() => setAside(own.id)}>
                {t("Ride again")}
              </Button>
            }
          />
        </>
      ) : null}
      {page.phase === "idle" || page.phase === "unread" || page.phase === "empty" ? (
        <Prepare
          kind="bike"
          now={deps.now()}
          needs={
            <>
              <Need
                icon={<Clock />}
                title={t("About 4 minutes")}
                note={t("1 minute of easy riding, then 3 steady minutes. It ends by itself after 60 seconds without pedalling.")}
              />
              <Need
                icon={<HeartPulse />}
                title={connected && sample?.hr ? t("The heart rate strap is connected") : t("Wear the heart rate strap")}
                note={
                  connected && sample?.hr ? `${fmt.number(sample.hr)} ${t("/min")}` : t("Wet the electrodes and wear it the right way up.")
                }
              />
              <Need icon={<Bike />} title={t("Set the saddle so your knee bends slightly at the lowest point")} />
            </>
          }
        />
      ) : null}
      {mine?.moved && recentRide(mine, deps.now()) ? (
        <div className="h-notice" role="status">
          <p className="h-notice-t">
            {mine.state === "open"
              ? t("This ride continued on your other phone. End it there, or continue here.")
              : t("This ride continued on your other phone, so its result is saved there.")}
          </p>
        </div>
      ) : null}
      {scene && rider ? <LiveEstimate key={rideId} live={live} left={left} scene={scene} hrWarn={page.hrWarn} rider={rider} /> : null}
      {page.phase === "riding" ? <LiveFigures sample={connected ? sample : null} /> : null}
      {page.phase === "riding" ? (
        <section className="h-card h-bike-ride">
          {!connected ? (
            <p className="h-notice-t" role="alert">
              {t("This phone lost its connection. The bike keeps recording your ride.")}
            </p>
          ) : page.hrWarn && scene !== "nohr" ? (
            <p className="h-notice-t" role="alert">
              {t("No heart rate. Check the strap: wet the electrodes and wear it the right way up.")}
            </p>
          ) : null}
          {err ? (
            <p className="h-notice-t" role="alert">
              {failText(err)}
            </p>
          ) : null}
          <div className="h-bike-bar">
            <div>
              <p className="h-bike-clock" role="timer">
                {clockOf(page.elapsed)}
              </p>
              {done || !scene || live?.partial ? null : <p className="h-note">{t("If you end now, this ride won’t have a VO2 max.")}</p>}
            </div>
            <Button variant={done ? "primary" : "secondary"} className="h-bike-end" disabled={pending} onClick={() => void end()}>
              {pending ? t("Ending…") : done ? t("End Test") : t("End early")}
            </Button>
          </div>
        </section>
      ) : null}
      {page.phase === "riding" || saved ? null : (
        <>
          {page.phase === "sorting" ? (
            <Waiting title={t("Putting your data together…")} note={stale ? failText(stale) : reasonText(page.reason)} />
          ) : null}
          {page.phase === "unsaved" ? <NotSaved /> : null}
          {page.phase === "unread" ? <Unreadable /> : null}
          {page.phase === "empty" ? (
            <div className="h-notice" role="status">
              <p className="h-notice-t">{t("No ride data was recorded this time.")}</p>
              <p className="h-note">{reasonText(page.reason)}</p>
            </div>
          ) : null}
          {page.hint && !(page.hint === "in_use" && mine?.moved) ? <p className="h-notice-t">{hintText(page.hint)}</p> : null}
          {err ? <p className="h-notice-t">{failText(err)}</p> : null}
          {!page.hint && !err && page.phase === "idle" && !asks ? (
            <p className="h-note">{need && page.canStart ? t("The bike and the strap are ready. You can start.") : t("Loading…")}</p>
          ) : null}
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
                {pending ? t("Starting…") : need ? t("Start Test") : t("Loading…")}
              </Button>
              {page.hint === "in_use" && page.phase === "idle" ? (
                <Button variant="secondary" disabled={pending || !need || asks} onClick={() => void begin()}>
                  {t("Continue my ride")}
                </Button>
              ) : null}
            </div>
          )}
          <LiveFigures sample={connected ? sample : null} />
          {page.phase !== "sorting" && page.phase !== "unsaved" && fit && fit.base.rest === null ? <NoRest /> : null}
        </>
      )}
      {leave.dialog}
    </div>
  );
}
