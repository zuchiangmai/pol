import { domain } from "@pol/locale/words";
import { Button } from "@pol/ui-kit/button";
import { Input } from "@pol/ui-kit/input";
import { useCallback, useEffect, useId, useState } from "react";
import type { Deps } from "../../deps.ts";

const t = domain("health");

const WEIGHT = "loinc:29463-7";
const FRESH_MS = 90 * 86_400_000;
const WAIT_MS = 8_000;

interface AboutYou {
  birth: boolean;
  weight: boolean;
  last: number | null;
}

async function missingFrom(deps: Deps): Promise<AboutYou> {
  const birth = !(await deps.profile.get().catch(() => ({ birth: undefined }))).birth;
  const late = new Promise<AboutYou>((done) => setTimeout(() => done({ birth, weight: false, last: null }), WAIT_MS));
  return Promise.race([weightOf(deps, birth), late]);
}

async function weightOf(deps: Deps, birth: boolean): Promise<AboutYou> {
  try {
    if ((await deps.db.open()).state !== "ready") return { birth, weight: false, last: null };
    const row = (await deps.db.rpc.latest()).find((r) => r.code === WEIGHT);
    const last = typeof row?.value === "number" ? row.value : null;
    return { birth, weight: last === null || !row || deps.now() - row.start_ms > FRESH_MS, last };
  } catch {
    return { birth, weight: false, last: null };
  }
}

export function useAboutYou(deps: Deps): [AboutYou | null, () => Promise<void>] {
  const [need, setNeed] = useState<AboutYou | null>(null);
  const load = useCallback(async () => setNeed(await missingFrom(deps)), [deps]);
  useEffect(() => {
    let live = true;
    void missingFrom(deps).then((n) => live && setNeed(n));
    return () => {
      live = false;
    };
  }, [deps]);
  return [need, load];
}

export function AboutYouForm({ deps, need, saved }: { deps: Deps; need: AboutYou; saved: () => Promise<void> }) {
  const id = useId();
  const [year, setYear] = useState("");
  const [month, setMonth] = useState("");
  const [kg, setKg] = useState(need.last === null ? "" : String(Math.round(need.last * 10) / 10));
  const [err, setErr] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const today = new Date(deps.now());
  const thisYear = today.getFullYear();

  const save = async (): Promise<string | null> => {
    const weight = Number(kg.trim().replace(",", "."));
    if (need.birth) {
      if (!year || !month) return t("Choose your birth year and month.");
      if (Number(year) === thisYear && Number(month) > today.getMonth() + 1) return t("Choose a birth month no later than this month.");
    }
    if (need.weight && !(kg.trim() && weight >= 20 && weight <= 300)) return t("Enter a weight from 20 to 300 kg.");
    try {
      if (need.birth) await deps.profile.set({ birth: `${year}-${month.padStart(2, "0")}` });
      if (need.weight) {
        const r = await deps.db.rpc.enterManual({
          entries: [{ metric: WEIGHT, value: weight, unit: "kg", at: { ms: deps.now(), tz_min: -today.getTimezoneOffset() } }],
        });
        if (Object.keys(r.rejected).length) return t("Couldn’t save. Check what you entered.");
      }
    } catch {
      return t("Couldn’t save. Try again, and reload the page if it keeps failing.");
    }
    await saved();
    return null;
  };
  const submit = async () => {
    if (pending) return;
    setPending(true);
    setErr(null);
    setErr(await save());
    setPending(false);
  };

  return (
    <form
      className="h-card h-seca-form"
      aria-labelledby={`${id}-h`}
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <h2 id={`${id}-h`}>
        {need.birth && need.weight
          ? t("Enter your birth month and weight before you start")
          : need.birth
            ? t("Enter your birth month before you start")
            : need.last === null
              ? t("Enter your weight before you start")
              : t("Check your weight before you start")}
      </h2>
      <p className="h-note">{t("Used to work out your VO2 max from the ride.")}</p>
      {need.birth ? (
        <div className="h-birth">
          <label className="h-field">
            <span>{t("Year of birth")}</span>
            <select value={year} onChange={(e) => setYear(e.target.value)}>
              <option value="">{t("Choose")}</option>
              {Array.from({ length: thisYear - 1900 + 1 }, (_, k) => thisYear - k).map((y) => (
                <option key={y} value={String(y)}>
                  {y}
                </option>
              ))}
            </select>
          </label>
          <label className="h-field">
            <span>{t("Month of birth")}</span>
            <select value={month} onChange={(e) => setMonth(e.target.value)}>
              <option value="">{t("Choose")}</option>
              {Array.from({ length: 12 }, (_, k) => k + 1).map((m) => (
                <option key={m} value={String(m)}>
                  {m}
                </option>
              ))}
            </select>
          </label>
        </div>
      ) : null}
      {need.weight ? <Input label={t("Weight (kg)")} inputMode="decimal" value={kg} onChange={(e) => setKg(e.target.value)} /> : null}
      {err ? (
        <p className="h-notice-t" role="alert">
          {err}
        </p>
      ) : null}
      <p className="h-note">{t("Saved to your Personal Details, where you can change them.")}</p>
      <Button variant="primary" type="submit" disabled={pending}>
        {pending ? t("Saving…") : t("Save and Continue")}
      </Button>
    </form>
  );
}
