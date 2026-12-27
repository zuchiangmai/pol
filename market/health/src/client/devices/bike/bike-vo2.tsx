import { domain, fmt } from "@pol/locale/words";
import { Button } from "@pol/ui-kit/button";
import { useId } from "react";
import type { BikeRide } from "../../lib/health/lab/bike.ts";
import type { Reading } from "../../lib/health/score/change.ts";
import { type Vo2Result, type Vo2Why, vo2Of, vo2Upto } from "../../lib/health/score/fitness/vo2max.ts";
import { ageOf } from "../../profile.ts";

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

export const vo2Readings = (ride: BikeRide, rides: readonly BikeRide[], rider: Rider): Reading[] => {
  const { birth } = rider;
  if (!birth) return [];
  return vo2Upto(ride, rides, (ms) => ageOf(birth, ms)).map(({ ride: r, value }) => ({ v: value, at: r.start_ms, tz: r.tz_min }));
};

export const whyText = (why: Vo2Why): string => {
  switch (why) {
    case "birth":
      return t("Add your birth month to see your result.");
    case "weight":
      return t("There’s no weight from within 90 days of this ride, so there is no result.");
    case "young":
      return t("This test is only for people aged 18 and over.");
    case "hr":
      return t("This ride has no heart rate, so there is no result.");
    case "easy":
      return t("Your heart rate stayed too low on this ride for a result.");
    case "hard":
      return t("Your heart rate stayed too high on this ride for a result.");
    case "odd":
      return t("This ride’s power and heart rate don’t give a usable result.");
    default:
      return t("This ride needed more steady time for a result. The ride is saved.");
  }
};

const tipText = (why: Vo2Why): string | null => {
  switch (why) {
    case "steady":
    case "hard":
      return t("Next time, after a warm-up, hold a steady, comfortable pace for at least 5 minutes.");
    case "easy":
      return t("Next time, if you feel well, ride a little harder and hold it for at least 5 minutes.");
    default:
      return null;
  }
};

export function Vo2About({ bpMed }: { bpMed: boolean }) {
  return (
    <p className="h-note">
      {bpMed
        ? t("Compared with a lab test, this result is usually within 10–15%, and sometimes more than 20% off.")
        : t(
            "Compared with a lab test, this result is usually within 10–15%, and sometimes more than 20% off. Medicines that slow the heart, such as beta blockers, make it inaccurate.",
          )}
    </p>
  );
}

export function HeartNotes({ bpMed, pregnant }: { bpMed: boolean; pregnant: boolean }) {
  return (
    <>
      {bpMed ? (
        <p className="h-cvd-msg">
          {t("You take blood pressure medicine. Some of these medicines slow the heart, which makes this result inaccurate.")}
        </p>
      ) : null}
      {pregnant ? <p className="h-cvd-msg">{t("Pregnancy raises heart rate, which makes this result inaccurate.")}</p> : null}
    </>
  );
}

export function RideVo2({ result, rider, recent, go }: { result: Vo2Result; rider: Rider; recent: boolean; go: (path: string) => void }) {
  const id = useId();
  const r = result;
  const tip = r.ok || rider.careful ? null : tipText(r.why);
  const num = (v: number, d = 0) => fmt.number(v, { maximumFractionDigits: d });
  return (
    <section className="h-sec h-vo2" aria-labelledby={`${id}-h`}>
      <header className="h-sec-h">
        <h2 id={`${id}-h`}>{t("This ride’s result")}</h2>
      </header>
      {r.ok ? (
        <>
          <div className="h-vo2-top">
            <p className="h-vo2-l">{t("VO2 max", { $ctx: "result name" })}</p>
            <p className="h-vo2-v">
              <b>{vo2Text(r.value)}</b> mL/kg/min {r.rough ? <span className="h-tag">{t("Lower precision")}</span> : null}
            </p>
            <p className="h-note">{t("The most oxygen your body can use: milliliters per minute for each kilogram of body weight.")}</p>
          </div>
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
          {r.method === "max" ? (
            <p className="h-note">{t("A resting heart rate from a watch or ring makes this result more reliable.")}</p>
          ) : null}
          <Vo2About bpMed={rider.bpMed} />
          <Button variant="secondary" className="h-vo2-ref" onClick={() => go("health/references")}>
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
