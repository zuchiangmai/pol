import { domain, fmt } from "@pol/locale/words";
import { Button } from "@pol/ui-kit/button";
import { useId } from "react";
import { type Vo2Result, type Vo2Why, vo2Of } from "../../lib/health/score/fitness/vo2max.ts";
import { ageOf } from "../../profile.ts";
import type { BikeRide } from "./bike-model.ts";

const t = domain("health");

export interface Rider {
  birth: string | undefined;
  bpMed: boolean;
  pregnant: boolean;
  careful: boolean;
}

export const vo2Text = (v: number): string => fmt.number(v, { maximumFractionDigits: 0 });

export const rideVo2 = (ride: BikeRide, rides: readonly BikeRide[], rider: Rider): Vo2Result =>
  vo2Of(ride, rides, rider.birth ? ageOf(rider.birth, ride.start_ms) : null);

export const whyText = (why: Vo2Why): string => {
  switch (why) {
    case "birth":
      return t("Add your birth month to see an estimate.");
    case "weight":
      return t("There’s no weight from within 90 days of this ride, so there is no estimate.");
    case "young":
      return t("This estimate is only for people aged 18 and over.");
    case "hr":
      return t("This ride has no heart rate, so there is no estimate.");
    case "easy":
      return t("Your heart rate stayed too low on this ride for an estimate.");
    case "hard":
      return t("Your heart rate stayed too high on this ride for an estimate.");
    case "odd":
      return t("This ride’s power and heart rate don’t give a usable estimate.");
    case "vary":
      return t("Without a resting heart rate, an estimate needs two clearly different effort levels, and this ride didn’t have them.");
    default:
      return t("Power or heart rate didn’t stay steady long enough for an estimate.");
  }
};

const tipText = (why: Vo2Why): string | null => {
  switch (why) {
    case "steady":
    case "hard":
      return t("Next time, after a warm-up, hold a steady, comfortable pace for at least 5 minutes.");
    case "easy":
      return t("Next time, if you feel well, ride a little harder and hold it for at least 5 minutes.");
    case "vary":
      return t("Next time, if you feel well, hold an easy pace and then a moderate one for at least 5 minutes each.");
    default:
      return null;
  }
};

export function Vo2About({ bpMed }: { bpMed: boolean }) {
  return (
    <p className="h-note">
      {bpMed
        ? t("This is an estimate, not a diagnosis. It’s usually within 10–15% of a lab test, and sometimes more than 20% off.")
        : t(
            "This is an estimate, not a diagnosis. It’s usually within 10–15% of a lab test, and sometimes more than 20% off. Medicines that slow the heart, such as beta blockers, make it inaccurate.",
          )}
    </p>
  );
}

export function HeartNotes({ bpMed, pregnant }: { bpMed: boolean; pregnant: boolean }) {
  return (
    <>
      {bpMed ? (
        <p className="h-cvd-msg">
          {t("You take blood pressure medicine. Some of these medicines slow the heart, which makes this estimate inaccurate.")}
        </p>
      ) : null}
      {pregnant ? <p className="h-cvd-msg">{t("Pregnancy raises heart rate, which makes this estimate inaccurate.")}</p> : null}
    </>
  );
}

export function RideVo2({ result, rider, recent, go }: { result: Vo2Result; rider: Rider; recent: boolean; go: (path: string) => void }) {
  const id = useId();
  const r = result;
  const tip = r.ok || rider.careful ? null : tipText(r.why);
  const num = (v: number, d = 0) => fmt.number(v, { maximumFractionDigits: d });
  return (
    <section className="h-card h-vo2" aria-labelledby={`${id}-h`}>
      <h2 id={`${id}-h`}>{t("VO2 max estimate")}</h2>
      <span className="h-tag">{t("Estimate, for reference only")}</span>
      {r.ok ? (
        <>
          <p className="h-vo2-v">
            <b>{vo2Text(r.value)}</b> mL/kg/min {r.rough ? <span className="h-tag">{t("Rough estimate")}</span> : null}
          </p>
          <HeartNotes bpMed={rider.bpMed} pregnant={rider.pregnant} />
          <dl className="h-bike-figs">
            <div>
              <dt>{t("Weight used")}</dt>
              <dd>
                <b>{num(r.kg, 1)}</b> kg · {fmt.date(r.kgAt, "short")}
              </dd>
            </div>
            <div>
              <dt>{r.seen ? t("Max heart rate, from your rides") : t("Max heart rate, from your age")}</dt>
              <dd>
                <b>{num(r.hrMax)}</b> {t("/min")}
              </dd>
            </div>
            {r.rest !== null ? (
              <div>
                <dt>{t("Resting heart rate, 30-day average")}</dt>
                <dd>
                  <b>{num(r.rest)}</b> {t("/min")}
                </dd>
              </div>
            ) : null}
          </dl>
          {r.method === "levels" ? (
            <p className="h-note">{t("A resting heart rate from a watch or ring makes this estimate more reliable.")}</p>
          ) : null}
          <Vo2About bpMed={rider.bpMed} />
          <Button variant="ghost" onClick={() => go("health/references")}>
            {t("References")}
          </Button>
        </>
      ) : (
        <>
          <p>{whyText(r.why)}</p>
          {tip ? <p className="h-note">{tip}</p> : null}
          {r.why === "birth" || (r.why === "weight" && recent) ? (
            <Button variant="secondary" onClick={() => go("health/profile")}>
              {t("Open Personal Details")}
            </Button>
          ) : null}
        </>
      )}
    </section>
  );
}
