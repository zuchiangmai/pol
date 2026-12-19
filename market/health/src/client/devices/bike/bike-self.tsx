import { domain, fmt } from "@pol/locale/words";
import { Button } from "@pol/ui-kit/button";
import { useCallback, useEffect, useRef, useState } from "react";
import type { Deps } from "../../deps.ts";
import { TopBar } from "../../parts.tsx";
import { DEVICE_MODEL, deviceTitle } from "../device-names.ts";
import { DevicePhoto } from "../device-photo.tsx";
import { AboutYouForm, useAboutYou } from "./bike-about.tsx";
import { type BikeCheck, type BikeSample, type BikeSession, type BikeState, HR_WARN_MS, readinessOf } from "./bike-flow.ts";
import { bikePage } from "./bike-model.ts";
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

  useEffect(
    () =>
      deps.bikeLive(device, {
        state: (s) => {
          setState(s);
          setConnected(true);
        },
        sample: (s) => {
          setSample(s);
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

  const riding = mine?.state === "open";
  useEffect(() => {
    if (!riding) return;
    const id = setInterval(() => setNow(deps.now()), 1000);
    return () => clearInterval(id);
  }, [riding, deps]);

  const page = bikePage(
    { readiness: connected ? readinessOf(state, sample) : "waiting", mine, lastHr, refused, unsaved, now: riding ? now : deps.now() },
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
      <DevicePhoto kind="bike" />
      <LiveFigures sample={connected ? sample : null} />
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
      ) : (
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
          {page.hint ? <p className="h-notice-t">{hintText(page.hint)}</p> : null}
          {err ? <p className="h-notice-t">{failText(err)}</p> : null}
          {!page.hint && !err && page.phase === "idle" && need && !asks ? (
            <p className="h-note">{t("The bike and the strap are ready. You can start.")}</p>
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
                {pending ? t("Starting…") : need ? t("Start test") : t("Loading…")}
              </Button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
