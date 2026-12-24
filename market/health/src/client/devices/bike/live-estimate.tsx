import { domain } from "@pol/locale/words";
import { type ReactNode, useMemo, useState } from "react";
import { InkCircle } from "../../ink/ink-circle.tsx";
import { rideMark } from "../../ink/ride.ts";
import { useCalm } from "../../ink/still.ts";
import { HeartNotes, type Rider, vo2Text, whyText } from "./bike-vo2.tsx";
import { clockOf } from "./clock.ts";
import { callOf, drawnSpan, pulsing, type Scene, washed } from "./live-scene.ts";
import { type LiveVo2, STEADY_S, WARM_MS } from "./live-vo2.ts";

const t = domain("health");

const SIZE = 280;

function sayOf(scene: Scene, live: LiveVo2 | null, left: number, careful: boolean): string {
  const hr = live?.steady.hr ?? 0;
  const lo = live?.zone?.lo ?? 0;
  const hi = live?.zone?.hi ?? 0;
  switch (scene) {
    case "done":
      return t("You held three steady minutes.");
    case "nohr":
      return t("No heart rate. Check the strap: wet the electrodes and wear it the right way up.");
    case "warm":
      return t("Ride easy first. {time} of warm-up left.", { time: clockOf(left) });
    case "low":
      return careful
        ? t("Keep riding at a comfortable pace. A result needs at least 50 W.")
        : t("Pedal a little harder. A result needs at least 50 W.");
    case "rise":
      return careful
        ? t("Heart rate {hr}. It needs to reach {lo} for a result. Only ride harder if you feel well.", { hr, lo })
        : t("Heart rate {hr}. Add power until it reaches {lo}, then hold that pace.", { hr, lo });
    case "ease":
      return t("Heart rate {hr} is above {hi}. Ease off a little, then hold that pace.", { hr, hi });
    case "settle":
      return t("Almost there. Keep this pace while your heart rate settles.");
    case "back":
      return t("The time moved back a little. That’s fine.");
    case "hold":
      return t("Just like this. Hold it for {time} more.", { time: remainingText(live) });
    default:
      return t("Getting your result ready…");
  }
}

const remainingOf = (live: LiveVo2 | null): number => STEADY_S - (live?.steady.seconds ?? 0);
const remainingText = (live: LiveVo2 | null): string => clockOf(remainingOf(live) * 1000);

function moreOf(scene: Scene, live: LiveVo2 | null): string | null {
  if (scene === "done") return t("Slow down gently, then end the test.");
  if (scene === "back") return t("Return to a comfortable pace and keep riding.");
  const watts = live?.steady.watts ?? null;
  const room = live?.steady.room ?? null;
  if (scene !== "hold" || watts === null || room === null) return null;
  return t("Keep power at {lo}–{hi} W", { lo: Math.max(0, watts - room), hi: watts + room });
}

function Middle({ scene, live }: { scene: Scene; live: LiveVo2 | null }) {
  const r = live?.result;
  const [big, unit] =
    scene === "done" && r?.ok
      ? [vo2Text(r.value), "mL/kg/min"]
      : scene === "hold" || scene === "back"
        ? [remainingText(live), t("left", { $ctx: "time remaining" })]
        : [scene === "nohr" || !live?.steady.hr ? "–" : String(live.steady.hr), t("/min")];
  return (
    <p className="h-ride-n">
      <b>{big}</b>
      <span>{unit}</span>
    </p>
  );
}

function Spoken({ call, text }: { call: string; text: string }) {
  const [said, setSaid] = useState({ call, text });
  if (said.call !== call) setSaid({ call, text });
  return (
    <p className="visually-hidden" role="status">
      {said.text}
    </p>
  );
}

const ZONED: readonly Scene[] = ["warm", "rise", "ease", "settle", "back", "hold"];

export function LiveEstimate({
  live,
  left,
  scene,
  hrWarn,
  rider,
  noRest,
}: {
  live: LiveVo2 | null;
  left: number;
  scene: Scene;
  hrWarn: boolean;
  rider: Rider;
  noRest: ReactNode;
}) {
  const [still, setStill] = useState(false);
  const calm = useCalm();
  const span = drawnSpan(live, scene);
  const from = span?.from ?? null;
  const to = span?.to ?? null;
  const mark = useMemo(
    () => (live && from !== null && to !== null ? rideMark(live.power, live.hr, live.start, { from, to }, String(from)) : null),
    [live, from, to],
  );
  const r = live?.result;
  if (scene === "blocked" && r && !r.ok)
    return (
      <section className="h-card h-vo2">
        <h2>{t("VO2 max")}</h2>
        <p className="h-bike-goal">{whyText(r.why)}</p>
      </section>
    );
  const said = sayOf(scene, live, left, rider.careful);
  const more = moreOf(scene, live);
  const hr = live?.steady.hr ?? null;
  const beats = !calm && hr !== null && pulsing(scene, hrWarn);
  const warm = scene === "warm";
  return (
    <section className="h-card h-vo2 h-ride" data-scene={scene}>
      <h2>{warm ? t("VO2 max") : t("VO2 max, this ride")}</h2>
      <InkCircle
        id={String(live?.start ?? 0)}
        size={SIZE}
        mark={mark}
        wash={washed(scene)}
        line={warm ? Math.min(1, 1 - left / WARM_MS) : 1}
        beat={beats && !still ? hr : null}
      >
        <Middle scene={scene} live={live} />
      </InkCircle>
      {scene === "done" && r?.ok ? (
        <>
          <p className="h-ride-tags">
            <span className="h-tag">{t("For reference only")}</span>
            {r.rough ? <span className="h-tag">{t("Lower precision")}</span> : null}
          </p>
          <HeartNotes bpMed={rider.bpMed} pregnant={rider.pregnant} />
        </>
      ) : null}
      <p className="h-bike-goal" role={scene === "nohr" ? "alert" : undefined}>
        {said}
      </p>
      {more ? <p className="h-ride-more">{more}</p> : null}
      <Spoken call={callOf(scene, remainingOf(live))} text={scene === "nohr" ? "" : said} />
      {scene === "done" ? <p className="h-note">{t("It updates as you ride. The ride report gives the final value.")}</p> : null}
      {live?.zone && ZONED.includes(scene) ? (
        <p className="h-bike-zone">{t("Target heart rate {lo}–{hi} /min", { lo: live.zone.lo, hi: live.zone.hi })}</p>
      ) : null}
      {scene === "hold" || scene === "back" ? (
        <p className="h-note">{t("Outside the power range, the time moves back. Return to it and keep riding.")}</p>
      ) : null}
      {warm && live && !live.rest ? noRest : null}
      {!warm && live?.partial ? (
        <p className="h-note">
          {t("This page opened after the ride started, so it counts from then. The ride report uses the whole ride.")}
        </p>
      ) : null}
      {beats ? (
        <button type="button" className="h-ink-b" onClick={() => setStill((s) => !s)}>
          {still ? t("Show the pulse") : t("Stop the pulse")}
        </button>
      ) : null}
    </section>
  );
}
