import { domain, fmt } from "@pol/locale/words";
import { Button } from "@pol/ui-kit/button";
import { Input } from "@pol/ui-kit/input";
import { Sheet } from "@pol/ui-kit/sheet";
import { useId, useState } from "react";
import { srcName } from "../home.tsx";
import type { ManualEntry } from "../lib/health/db/manual.ts";
import { MG_PER_MMOL, type ModelId } from "../lib/health/score/cvd/assess.ts";
import type { Measure } from "../lib/health/score/cvd/facts.ts";
import { guideOf } from "../lib/health/score/cvd/labs.ts";
import { localInput, parseLocal, parseNumber } from "../manual-form.ts";
import { unitLabel } from "../model.ts";
import { UnitChoice, useSheetHost } from "../parts.tsx";
import type { CvdView } from "./cvd-data.ts";
import { inputLabel } from "./cvd-words.ts";

const t = domain("health");

type Group = "bp" | "lipids" | "waist" | "egfr";
export type Enter = (entries: ManualEntry[]) => Promise<"ok" | "rejected" | "failed">;
type Guide = ReturnType<typeof guideOf>;
type Sex = "male" | "female" | null;

const MMOL = "mmol/L";
const MGDL = "mg/dL";
const EGFR_UNIT = "mL/min/{1.73_m2}";
const DAY_MS = 86_400_000;

const num = (v: number, d = 1) => fmt.number(v, { maximumFractionDigits: d });
const day = (ms: number) => fmt.date(ms, "medium");

const groupsOf = (model: ModelId): Group[] => [
  "bp",
  "lipids",
  ...(model === "chinaPar" ? (["waist"] as const) : []),
  ...(model === "prevent" ? (["egfr"] as const) : []),
];

type Key = "sbp" | "dbp" | "tc" | "hdl" | "waist" | "egfr";

function bySex(sex: Sex, men: string, women: string): string {
  if (sex === "male") return men;
  if (sex === "female") return women;
  return t("{men} for men, {women} for women", { men, women });
}

const fixed = (v: number, d: number) => fmt.number(v, { minimumFractionDigits: d, maximumFractionDigits: d });
const withUnit = (v: string, u: string) => `${v} ${unitLabel(u)}`;
const lipid = (mmol: number, mg: number, unit: string) => withUnit(unit === MMOL ? fixed(mmol, 1) : fixed(mg, 0), unit);

const BP_LINES: Record<Guide, { sbp: [number, number]; dbp: [number, number] }> = {
  cn: { sbp: [120, 140], dbp: [80, 90] },
  esc: { sbp: [120, 140], dbp: [70, 90] },
  other: { sbp: [120, 130], dbp: [80, 80] },
};

function rangeOf(k: Key, g: Guide, sex: Sex, unit: string): string {
  switch (k) {
    case "sbp":
    case "dbp": {
      const [a, b] = BP_LINES[g][k];
      return t("Normal below {a}; high from {b}", { a: withUnit(String(a), "mm[Hg]"), b: withUnit(String(b), "mm[Hg]") });
    }
    case "tc":
      return g === "esc"
        ? t("Desirable below {a}", { a: lipid(5, 190, unit) })
        : t("Desirable below {a}; high from {b}", { a: lipid(5.2, 200, unit), b: lipid(6.2, 240, unit) });
    case "hdl":
      return t("Low below {a}", {
        a: g === "cn" ? lipid(1, 40, unit) : bySex(sex, lipid(1, 40, unit), g === "esc" ? lipid(1.2, 46, unit) : lipid(1.3, 50, unit)),
      });
    case "waist":
      return t("Healthy below {a}", { a: g === "cn" ? bySex(sex, "90 cm", "85 cm") : bySex(sex, "94 cm", "80 cm") });
    default:
      return t("Normal from {a}; reduced kidney function below {b}", { a: withUnit("90", EGFR_UNIT), b: withUnit("60", EGFR_UNIT) });
  }
}

function sourceOf(k: Key, g: Guide): string {
  if (k === "egfr") return "KDIGO";
  if (k === "sbp" || k === "dbp") return g === "cn" ? t("Chinese hypertension guideline 2024") : g === "esc" ? "ESC 2024" : "ACC/AHA 2017";
  if (k === "waist") return g === "cn" ? t("Chinese standard WS/T 428") : "IDF";
  return g === "cn" ? t("Chinese lipid guideline 2023") : g === "esc" ? "ESC 2016" : "NCEP ATP III";
}

function rowRange(k: Key, g: Guide, sex: Sex): string {
  const unit = g === "other" ? MGDL : MMOL;
  const range =
    k === "sbp"
      ? t("Normal below {a}; high from {b}", {
          a: withUnit(`${BP_LINES[g].sbp[0]}/${BP_LINES[g].dbp[0]}`, "mm[Hg]"),
          b: withUnit(`${BP_LINES[g].sbp[1]}/${BP_LINES[g].dbp[1]}`, "mm[Hg]"),
        })
      : rangeOf(k, g, sex, unit);
  return t("{range} ({source})", { range, source: sourceOf(k, g) });
}

const LIMITS: Record<Key, { mmol?: [number, number]; mg?: [number, number]; any?: [number, number] }> = {
  sbp: { any: [60, 260] },
  dbp: { any: [30, 160] },
  tc: { mmol: [1, 20], mg: [40, 770] },
  hdl: { mmol: [0.1, 5], mg: [4, 190] },
  waist: { any: [40, 200] },
  egfr: { any: [1, 200] },
};

const limitOf = (k: Key, unit: string): [number, number] =>
  (LIMITS[k].any ?? (unit === MMOL ? LIMITS[k].mmol : LIMITS[k].mg)) as [number, number];

const unitOf = (k: Key, lipidUnit: string): string =>
  k === "sbp" || k === "dbp" ? "mm[Hg]" : k === "waist" ? "cm" : k === "egfr" ? EGFR_UNIT : lipidUnit;

const shown = (m: Measure, g: Guide): string =>
  g === "other" ? `${num(m.value, 0)} ${unitLabel(MGDL)}` : `${num(m.value / MG_PER_MMOL, 2)} ${unitLabel(MMOL)}`;

function meta(m: Measure): string {
  return [day(m.at), m.connector ? srcName({ connector: m.connector, sourceName: m.source }) : m.source].join(" · ");
}

interface Row {
  key: Exclude<Key, "dbp">;
  value: string | null;
  meta: string | null;
}

function rowsOf(view: CvdView, group: Group): Row[] {
  const { facts } = view;
  const g = guideOf(facts.region);
  switch (group) {
    case "bp": {
      const bp = facts.bp;
      return [
        {
          key: "sbp",
          value: bp ? `${num(bp.value, 0)}/${bp.dbp === null ? "–" : num(bp.dbp, 0)} mmHg` : null,
          meta: bp
            ? [
                t("{n, plural, one {# reading} other {average of # readings}} over {d, plural, one {# day} other {# days}}", {
                  n: bp.n,
                  d: bp.days,
                }),
                day(bp.at),
              ].join(" · ")
            : null,
        },
      ];
    }
    case "lipids": {
      const tc = facts.lipids?.tc ?? facts.labs.tc ?? null;
      const hdl = facts.lipids?.hdl ?? facts.labs.hdl ?? null;
      return [
        { key: "tc", value: tc ? shown(tc, g) : null, meta: tc ? meta(tc) : null },
        { key: "hdl", value: hdl ? shown(hdl, g) : null, meta: hdl ? meta(hdl) : null },
      ];
    }
    case "waist": {
      const w = facts.waist;
      return [{ key: "waist", value: w ? `${num(w.value * (w.unit === "m" ? 100 : 1))} cm` : null, meta: w ? meta(w) : null }];
    }
    default: {
      const e = facts.labs.egfr ?? null;
      return [{ key: "egfr", value: e ? `${num(e.value, 0)} ${unitLabel(EGFR_UNIT)}` : null, meta: e ? meta(e) : null }];
    }
  }
}

function groupTitle(g: Group): string {
  switch (g) {
    case "bp":
      return t("Blood pressure");
    case "lipids":
      return t("Blood lipids");
    case "waist":
      return inputLabel("waist");
    default:
      return inputLabel("egfr");
  }
}

export function CvdInputs({ view, model, enter }: { view: CvdView; model: ModelId; enter: Enter }) {
  const [open, setOpen] = useState<Group | null>(null);
  const g = guideOf(view.facts.region);
  const sex = view.facts.sex;
  return (
    <section className="h-sec h-cvd-sec" aria-label={t("Numbers for the estimate")}>
      <header className="h-sec-h">
        <h2>{t("Numbers for the estimate")}</h2>
      </header>
      <p className="h-help">
        {t("Add a result from a check-up, a lab report or a home monitor. Ranges follow the guideline for where you live.")}
      </p>
      {groupsOf(model).map((group) => {
        const rows = rowsOf(view, group);
        const have = rows.every((r) => r.value !== null);
        return (
          <div key={group} className="h-cvd-in">
            <ul className="h-cvd-list" aria-label={groupTitle(group)}>
              {rows.map((r) => (
                <li key={r.key} className="h-cvd-row" data-missing={r.value === null || undefined}>
                  <span className="h-cvd-l">{inputLabel(r.key)}</span>
                  <span className="h-cvd-v">{r.value ?? t("Not on file")}</span>
                  {r.meta ? <span className="h-cvd-m">{r.meta}</span> : null}
                  <span className="h-cvd-g">{rowRange(r.key, g, sex)}</span>
                </li>
              ))}
            </ul>
            <Button
              variant={have ? "ghost" : "secondary"}
              aria-label={t("Add data: {name}", { name: groupTitle(group) })}
              onClick={() => setOpen(group)}
            >
              {t("Add data")}
            </Button>
          </div>
        );
      })}
      <p className="h-note">{t("Blood pressure is more accurate as an average: measure at home morning and evening for 3 to 7 days.")}</p>
      <InputSheet group={open} guide={g} sex={sex} enter={enter} now={Date.now()} close={() => setOpen(null)} />
    </section>
  );
}

const todayInput = (ms: number) => localInput(ms).slice(0, 10);

function dateOf(s: string): { date: string; tz_min: number } | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const ms = new Date(`${s}T12:00`).getTime();
  if (!Number.isFinite(ms)) return null;
  return { date: s, tz_min: -new Date(ms).getTimezoneOffset() };
}

type Field = "a" | "b" | "when";

const keysOf = (g: Group): [Key, Key | null] =>
  g === "bp" ? ["sbp", "dbp"] : g === "lipids" ? ["tc", "hdl"] : g === "waist" ? ["waist", null] : ["egfr", null];

function fieldLabel(k: Key): string {
  if (k === "sbp") return t("Systolic (upper number)");
  if (k === "dbp") return t("Diastolic (lower number)");
  return inputLabel(k);
}

function InputSheet({
  group,
  guide,
  sex,
  enter,
  now,
  close,
}: {
  group: Group | null;
  guide: Guide;
  sex: Sex;
  enter: Enter;
  now: number;
  close: () => void;
}) {
  const host = useSheetHost();
  const id = useId();
  const [a, setA] = useState("");
  const [b, setB] = useState("");
  const [unit, setUnit] = useState(guide === "other" ? MGDL : MMOL);
  const [when, setWhen] = useState("");
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | undefined>(undefined);
  const [was, setWas] = useState<Group | null>(null);
  if (group !== was) {
    setWas(group);
    setA("");
    setB("");
    setUnit(guide === "other" ? MGDL : MMOL);
    setWhen(group === "bp" ? localInput(now) : todayInput(now));
    setTried(false);
    setErr(undefined);
  }
  const [ka, kb] = group ? keysOf(group) : (["sbp", null] as const);
  const bad = new Map<Field, string>();
  const read = (f: Field, k: Key | null, s: string): number | null => {
    if (!k) return 0;
    const n = parseNumber(s);
    const [lo, hi] = limitOf(k, unit);
    if (n !== null && n >= lo && n <= hi) return n;
    bad.set(
      f,
      s.trim()
        ? t("Enter a number from {lo} to {hi} {unit}.", { lo: fmt.number(lo), hi: fmt.number(hi), unit: unitLabel(unitOf(k, unit)) })
        : t("Enter a value first."),
    );
    return null;
  };
  const va = read("a", ka, a);
  const vb = read("b", kb, b);
  if (group === "bp" && va !== null && vb !== null && vb >= va) bad.set("b", t("The lower number must be smaller than the upper number."));
  const live = (f: Field, s: string) => (tried || (s.trim() && parseNumber(s) !== null) ? bad.get(f) : undefined);
  const at = group === "bp" ? parseLocal(when) : null;
  const on = group === "bp" ? null : dateOf(when);
  const whenMs = at?.ms ?? (on ? new Date(`${on.date}T00:00`).getTime() : null);
  if (whenMs === null) bad.set("when", t("Enter a time first."));
  else if (whenMs > now + (group === "bp" ? 60_000 : DAY_MS)) bad.set("when", t("Enter a time that isn’t in the future."));

  const save = async () => {
    setTried(true);
    if (!group || bad.size || busy || va === null || vb === null) return;
    const stamp = at ?? (on as { date: string; tz_min: number });
    const entries: ManualEntry[] =
      group === "bp"
        ? [
            { metric: "loinc:8480-6", value: va, unit: "mm[Hg]", at: stamp },
            { metric: "loinc:8462-4", value: vb, unit: "mm[Hg]", at: stamp },
          ]
        : group === "lipids"
          ? [
              { metric: "loinc:2093-3", value: va, unit, at: stamp },
              { metric: "loinc:2085-9", value: vb, unit, at: stamp },
            ]
          : group === "waist"
            ? [{ metric: "x:waist_circumference", value: va, unit: "cm", at: stamp }]
            : [{ metric: "loinc:98979-8", value: va, unit: EGFR_UNIT, at: stamp }];
    setBusy(true);
    setErr(undefined);
    const r = await enter(entries);
    setBusy(false);
    if (r === "ok") close();
    else
      setErr(
        r === "rejected"
          ? t("Couldn’t save this value. Check it and enter it again.")
          : t("Couldn’t save. Try again, and reload the page if it keeps failing."),
      );
  };

  const field = (f: "a" | "b", k: Key, v: string, set: (s: string) => void) => (
    <div className="h-cvd-field">
      <Input
        label={t("{name} ({unit})", { name: fieldLabel(k), unit: unitLabel(unitOf(k, unit)) })}
        value={v}
        onChange={(e) => set(e.target.value)}
        inputMode="decimal"
        autoComplete="off"
        aria-describedby={`${id}-${f}-ref`}
        error={live(f, v)}
      />
      <p id={`${id}-${f}-ref`} className="h-cvd-ref">
        {t("Reference: {range}", { range: rangeOf(k, guide, sex, unit) })}
      </p>
    </div>
  );
  return (
    <Sheet
      open={group !== null}
      onOpenChange={(o) => !o && !busy && close()}
      dismissOutside={!busy}
      closable={!busy}
      title={group ? groupTitle(group) : ""}
      closeLabel={t("Close")}
      {...(err === undefined ? {} : { error: err })}
      container={host}
      actions={
        <Button variant="primary" disabled={busy} onClick={() => void save()}>
          {t("Save")}
        </Button>
      }
    >
      {group ? (
        <div className="h-form-in">
          {group === "lipids" ? <UnitChoice units={[MMOL, MGDL]} value={unit} onChange={setUnit} label={t("Unit (required)")} /> : null}
          {field("a", ka, a, setA)}
          {kb ? field("b", kb, b, setB) : null}
          <Input
            label={group === "bp" ? t("Time") : t("Date of the test")}
            type={group === "bp" ? "datetime-local" : "date"}
            value={when}
            onChange={(e) => setWhen(e.target.value)}
            error={tried ? bad.get("when") : undefined}
          />
          {group === "lipids" ? <p className="h-note">{t("Enter both from the same blood test.")}</p> : null}
          <p className="h-note">{t("Ranges follow {source}.", { source: sourceOf(ka, guide) })}</p>
        </div>
      ) : null}
    </Sheet>
  );
}
