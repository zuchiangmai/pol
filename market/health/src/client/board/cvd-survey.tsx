import { domain, lang } from "@pol/locale/words";
import { Button } from "@pol/ui-kit/button";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { Deps } from "../deps.ts";
import type { CvdRecord, SurveyAnswers } from "../lib/health/db/cvd.ts";
import { modelFor, needs, type Question, WAIST_MAX_AGE } from "../lib/health/score/cvd/assess.ts";
import type { Answers } from "../lib/health/score/cvd/facts.ts";
import { COUNTRIES } from "../lib/health/score/cvd/regions.ts";
import { Failed, TopBar, Waiting } from "../parts.tsx";
import { ageOf, type Profile } from "../profile.ts";
import { countryName } from "./cvd-words.ts";
import { useToday } from "./sleep-today.ts";

const t = domain("health");

type Draft = Partial<Record<Question, string>> & { sex?: "Male" | "Female"; year?: string; month?: string; waist?: string };

const ORDER: readonly Question[] = [
  "chinese",
  "north",
  "urban",
  "known",
  "fh",
  "pregnant",
  "diabetes",
  "ckd",
  "bpMed",
  "lipidMed",
  "smoking",
  "family",
];

interface Item {
  q: Question | "sex";
  title: string;
  hint?: string;
  opts: [string, string][];
}

function yesNo(): [string, string][] {
  return [
    ["yes", t("Yes")],
    ["no", t("No")],
    ["unsure", t("Not sure")],
  ];
}

function itemOf(q: Question): Item {
  switch (q) {
    case "chinese":
      return {
        q,
        title: t("Are you of Chinese descent?"),
        hint: t("China-PAR was built from Chinese cohorts, so it is used only for people of Chinese descent."),
        opts: yesNo(),
      };
    case "north":
      return {
        q,
        title: t("Do you live north or south of the Yangtze River?"),
        opts: [
          ["north", t("North")],
          ["south", t("South")],
          ["unsure", t("Not sure")],
        ],
      };
    case "urban":
      return {
        q,
        title: t("Do you live in a city or in the countryside?"),
        opts: [
          ["urban", t("City")],
          ["rural", t("Countryside")],
          ["unsure", t("Not sure")],
        ],
      };
    case "known":
      return {
        q,
        title: t("Have you ever had heart or blood vessel disease?"),
        hint: t(
          "For example a heart attack, angina, a stroke or mini-stroke, a stent or bypass, narrowed leg arteries, an aortic aneurysm or heart failure.",
        ),
        opts: yesNo(),
      };
    case "fh":
      return {
        q,
        title: t("Has a doctor told you that you have inherited high cholesterol (familial hypercholesterolaemia)?"),
        opts: yesNo(),
      };
    case "pregnant":
      return { q, title: t("Are you pregnant now?"), opts: yesNo() };
    case "diabetes":
      return { q, title: t("Has a doctor told you that you have diabetes?"), opts: yesNo() };
    case "ckd":
      return {
        q,
        title: t("Has a doctor told you that you have chronic kidney disease?"),
        hint: t("Reduced kidney function lasting 3 months or more."),
        opts: yesNo(),
      };
    case "bpMed":
      return { q, title: t("Do you take medicine prescribed for high blood pressure?"), opts: yesNo() };
    case "lipidMed":
      return { q, title: t("Do you take medicine prescribed to lower cholesterol?"), opts: yesNo() };
    case "smoking":
      return {
        q,
        title: t("Do you smoke cigarettes?"),
        opts: [
          ["current", t("Yes, now")],
          ["former", t("I quit")],
          ["never", t("Never")],
          ["unsure", t("Not sure")],
        ],
      };
    case "family":
      return { q, title: t("Has a parent, brother or sister had a heart attack or stroke?"), opts: yesNo() };
    default:
      return { q, title: t("Where do you live now?"), opts: [] };
  }
}

function draftOf(r: CvdRecord): Draft {
  const d: Draft = {};
  if (r.region) d.region = r.region;
  if (r.chinese) d.chinese = r.chinese;
  if (r.north) d.north = r.north;
  if (r.urban) d.urban = r.urban;
  for (const [k, v] of Object.entries(r.answers) as [keyof Answers, string | null][]) if (v) d[k] = v;
  return d;
}

export function shownQuestions(d: Draft, sex: "male" | "female" | null, age: number | null): Question[] {
  if (!d.region || !sex) return [];
  const chinese = d.chinese === "yes" || d.chinese === "no" || d.chinese === "unsure" ? d.chinese : null;
  const model = modelFor({ region: d.region, chinese, age });
  const base: Question[] = d.region === "CN" ? ["chinese"] : [];
  const extra = model ? needs(model, sex) : needs("prevent", sex);
  const all = new Set<Question>([...base, ...extra]);
  return ORDER.filter((q) => all.has(q));
}

export interface SurveyResult {
  profile: Profile;
  answers: SurveyAnswers;
  settings: Record<string, string>;
  waistCm?: number;
}

export function SurveyView({
  record,
  profile,
  now,
  saving,
  failed,
  onSave,
}: {
  record: CvdRecord;
  profile: Profile;
  now: number;
  saving: boolean;
  failed: boolean;
  onSave: (r: SurveyResult) => void;
}) {
  const [d, setD] = useState<Draft>(() => draftOf(record));
  const [errs, setErrs] = useState<Set<string>>(new Set());
  const [tries, setTries] = useState(0);
  const form = useRef<HTMLFormElement>(null);
  const id = useId();
  const sexP = profile.gender ?? d.sex;
  const sex = sexP === "Male" ? "male" : sexP === "Female" ? "female" : null;
  const birth = profile.birth ?? (d.year && d.month ? `${d.year}-${d.month.padStart(2, "0")}` : undefined);
  const age = birth ? ageOf(birth, now) : null;
  const shown = shownQuestions(d, sex, age);
  const chinese = d.chinese === "yes" || d.chinese === "no" || d.chinese === "unsure" ? d.chinese : null;
  const askWaist =
    d.region === "CN" &&
    modelFor({ region: "CN", chinese, age }) === "chinaPar" &&
    !(record.waist && now - record.waist.at <= WAIST_MAX_AGE);
  const countries = useMemo(() => COUNTRIES.map((c) => [c, countryName(c)] as const).sort((a, b) => a[1].localeCompare(b[1], lang())), []);
  const thisYear = new Date(now).getFullYear();
  const set = (k: keyof Draft, v: string) => {
    setD((x) => ({ ...x, [k]: v }));
    setErrs((e) => {
      if (!e.has(k)) return e;
      const n = new Set(e);
      n.delete(k);
      return n;
    });
  };

  useEffect(() => {
    if (!tries) return;
    const first = form.current?.querySelector<HTMLElement>("[aria-invalid='true']");
    (first?.matches("fieldset") ? first.querySelector<HTMLElement>("input, select") : first)?.focus();
  }, [tries]);

  const submit = () => {
    const bad = new Set<string>();
    if (!profile.gender && !d.sex) bad.add("sex");
    if (!profile.birth && !(d.year && d.month)) bad.add("birth");
    if (!d.region) bad.add("region");
    for (const q of shown) if (!d[q]) bad.add(q);
    const w = askWaist && d.waist?.trim() ? Number(d.waist) : undefined;
    if (w !== undefined && !(w >= 50 && w <= 200)) bad.add("waist");
    setErrs(bad);
    if (bad.size) {
      setTries((n) => n + 1);
      return;
    }
    const answers: Record<string, string> = {};
    for (const q of shown) if (q !== "chinese" && q !== "north" && q !== "urban" && q !== "region") answers[q] = d[q] as string;
    const settings: Record<string, string> = { "board.panel.cvd": "on", "cvd.region": d.region as string };
    if (d.region === "CN")
      for (const q of ["chinese", "north", "urban"] as const) if (shown.includes(q)) settings[`cvd.cn.${q}`] = d[q] as string;
    onSave({
      profile: { ...(profile.gender || !d.sex ? {} : { gender: d.sex }), ...(profile.birth || !birth ? {} : { birth }) },
      answers: answers as SurveyAnswers,
      settings,
      ...(w === undefined ? {} : { waistCm: w }),
    });
  };

  const err = (k: string, text: string) =>
    errs.has(k) ? (
      <p className="h-warn" data-tone="bad" id={`${id}-${k}-e`}>
        {text}
      </p>
    ) : null;

  const radios = (it: Item) => (
    <fieldset
      key={it.q}
      className="h-cq"
      aria-invalid={errs.has(it.q) || undefined}
      aria-describedby={[it.hint ? `${id}-${it.q}-h` : "", errs.has(it.q) ? `${id}-${it.q}-e` : ""].filter(Boolean).join(" ") || undefined}
    >
      <legend>{it.title}</legend>
      {it.hint ? (
        <p className="h-help" id={`${id}-${it.q}-h`}>
          {it.hint}
        </p>
      ) : null}
      <div className="h-cq-opts">
        {it.opts.map(([v, label]) => (
          <label key={v} className="h-cq-opt">
            <input type="radio" name={`${id}-${it.q}`} value={v} checked={d[it.q] === v} onChange={() => set(it.q, v)} />
            <span>{label}</span>
          </label>
        ))}
      </div>
      {err(it.q, t("Choose an answer. “Not sure” is fine."))}
    </fieldset>
  );

  return (
    <form
      ref={form}
      className="h-cvq"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <p className="h-help">
        {t(
          "Guidelines differ by country. These answers choose the model that fits where you live and check whether a risk score applies to you. Answers are stored only on your devices.",
        )}
      </p>
      {!profile.gender || !profile.birth ? (
        <section className="h-sec" aria-labelledby={`${id}-you`}>
          <h2 id={`${id}-you`} className="h-cq-h">
            {t("About you")}
          </h2>
          {!profile.gender
            ? radios({
                q: "sex",
                title: t("Sex"),
                hint: t("The risk equations were built separately for men and women."),
                opts: [
                  ["Male", t("Male")],
                  ["Female", t("Female")],
                ],
              })
            : null}
          {!profile.birth ? (
            <fieldset
              className="h-cq"
              aria-invalid={errs.has("birth") || undefined}
              aria-describedby={errs.has("birth") ? `${id}-birth-e` : undefined}
            >
              <legend>{t("Birth month")}</legend>
              <div className="h-birth">
                <label className="h-field">
                  <span>{t("Year of birth")}</span>
                  <select value={d.year ?? ""} onChange={(e) => set("year", e.target.value)}>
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
                  <select value={d.month ?? ""} onChange={(e) => set("month", e.target.value)}>
                    <option value="">{t("Choose")}</option>
                    {Array.from({ length: 12 }, (_, k) => k + 1).map((m) => (
                      <option key={m} value={String(m)}>
                        {m}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              {err("birth", t("Choose your birth year and month."))}
            </fieldset>
          ) : null}
        </section>
      ) : null}

      <section className="h-sec" aria-labelledby={`${id}-where`}>
        <h2 id={`${id}-where`} className="h-cq-h">
          {t("Where you live")}
        </h2>
        <label className="h-field">
          <span>{t("Country or region where you live now")}</span>
          <select
            value={d.region ?? ""}
            aria-invalid={errs.has("region") || undefined}
            aria-describedby={errs.has("region") ? `${id}-region-e` : undefined}
            onChange={(e) => set("region", e.target.value)}
          >
            <option value="">{t("Choose")}</option>
            {countries.map(([c, name]) => (
              <option key={c} value={c}>
                {name}
              </option>
            ))}
            <option value="XX">{t("Not sure")}</option>
          </select>
        </label>
        {err("region", t("Choose where you live."))}
        {shown.filter((q) => q === "chinese" || q === "north" || q === "urban").map((q) => radios(itemOf(q)))}
      </section>

      {shown.some((q) => q !== "chinese" && q !== "north" && q !== "urban") ? (
        <section className="h-sec" aria-labelledby={`${id}-health`}>
          <h2 id={`${id}-health`} className="h-cq-h">
            {t("Your health")}
          </h2>
          {shown.filter((q) => q !== "chinese" && q !== "north" && q !== "urban").map((q) => radios(itemOf(q)))}
        </section>
      ) : null}

      {askWaist ? (
        <section className="h-sec" aria-labelledby={`${id}-waist`}>
          <h2 id={`${id}-waist`} className="h-cq-h">
            {t("Waist")}
          </h2>
          <label className="h-field">
            <span>{t("Waist in cm, measured 1 cm above the navel")}</span>
            <input
              type="number"
              inputMode="decimal"
              min={50}
              max={200}
              value={d.waist ?? ""}
              aria-invalid={errs.has("waist") || undefined}
              aria-describedby={errs.has("waist") ? `${id}-waist-e` : `${id}-waist-h`}
              onChange={(e) => set("waist", e.target.value)}
            />
          </label>
          <p className="h-help" id={`${id}-waist-h`}>
            {t("China-PAR needs it. You can leave it empty and add it later.")}
          </p>
          {err("waist", t("Enter a waist between 50 and 200 cm."))}
        </section>
      ) : null}

      {failed ? (
        <p className="h-warn" data-tone="bad" role="alert">
          {t("Couldn't save it on this device.")}
        </p>
      ) : null}
      <Button type="submit" variant="primary" disabled={saving}>
        {record.panel ? t("Save answers") : t("Save and add card")}
      </Button>
    </form>
  );
}

export function CvdSurvey({
  deps,
  back,
  done,
  on,
}: {
  deps: Pick<Deps, "db" | "profile">;
  back: () => void;
  done: () => void;
  on: boolean;
}) {
  const now = useToday();
  const [data, setData] = useState<{ record: CvdRecord; profile: Profile } | null>(null);
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!on) return;
    let live = true;
    void tick;
    void Promise.all([deps.db.rpc.cvdRecord({ now }), deps.profile.get().catch(() => ({}))]).then(
      ([record, profile]) => {
        if (!live) return;
        setData({ record, profile });
        setFailed(false);
      },
      () => live && setFailed(true),
    );
    return () => {
      live = false;
    };
  }, [deps, now, on, tick]);
  const save = async (r: SurveyResult) => {
    setSaving(true);
    setFailed(false);
    try {
      if (r.profile.gender || r.profile.birth) await deps.profile.set(r.profile);
      await deps.db.rpc.cvdSurvey({
        answers: r.answers,
        settings: r.settings,
        tz_min: -new Date().getTimezoneOffset(),
        ...(r.waistCm === undefined ? {} : { waistCm: r.waistCm }),
      });
      done();
    } catch {
      setFailed(true);
      setSaving(false);
    }
  };
  return (
    <div className="h-page h-cvd-page">
      <TopBar title={t("Cardiovascular risk questions")} back="page" onBack={back} />
      {data ? (
        <SurveyView record={data.record} profile={data.profile} now={now} saving={saving} failed={failed} onSave={(r) => void save(r)} />
      ) : failed ? (
        <Failed title={t("Can’t read the data.")} retry={() => setTick((n) => n + 1)} />
      ) : (
        <Waiting title={t("Loading…")} soon />
      )}
    </div>
  );
}
