import { domain, fmt } from "@pol/locale/words";
import { Button } from "@pol/ui-kit/button";
import { Input } from "@pol/ui-kit/input";
import { Sheet } from "@pol/ui-kit/sheet";
import { useState } from "react";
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

function bySex(sex: Sex, men: string, women: string): string {
  if (sex === "male") return men;
  if (sex === "female") return women;
  return t("{men} for men, {women} for women", { men, women });
}

const mmolText = (v: number) => `${fmt.number(v, { minimumFractionDigits: 1, maximumFractionDigits: 1 })} ${unitLabel(MMOL)}`;
const mgText = (v: number) => `${num(v, 0)} ${unitLabel(MGDL)}`;

function rangeText(k: "sbp" | "tc" | "hdl" | "waist" | "egfr", g: Guide, sex: Sex): string {
  switch (k) {
    case "sbp":
      return g === "other"
        ? t("Normal below {a} mmHg; high from {b} mmHg (ACC/AHA 2017)", { a: "120/80", b: "130/80" })
        : g === "cn"
          ? t("Normal below {a} mmHg; high from {b} mmHg (Chinese guideline 2024)", { a: "120/80", b: "140/90" })
          : t("Normal below {a} mmHg; high from {b} mmHg (ESC 2024)", { a: "120/70", b: "140/90" });
    case "tc":
      return g === "other"
        ? t("Desirable below {a}; high from {b} (NCEP ATP III)", { a: mgText(200), b: mgText(240) })
        : g === "cn"
          ? t("Desirable below {a}; high from {b} (Chinese lipid guideline 2023)", { a: mmolText(5.2), b: mmolText(6.2) })
          : t("Desirable below {a} (ESC 2016)", { a: mmolText(5) });
    case "hdl":
      return g === "other"
        ? t("Low below {v} (NCEP ATP III)", { v: bySex(sex, mgText(40), mgText(50)) })
        : g === "cn"
          ? t("Low below {v} (Chinese lipid guideline 2023)", { v: mmolText(1) })
          : t("Low below {v} (ESC 2016)", { v: bySex(sex, mmolText(1), mmolText(1.2)) });
    case "waist":
      return g === "cn"
        ? t("Healthy below {v} (Chinese standard WS/T 428)", { v: bySex(sex, "90 cm", "85 cm") })
        : t("Healthy below {v} (IDF)", { v: bySex(sex, "94 cm", "80 cm") });
    default:
      return t("Normal from {a}; reduced kidney function below {b} (KDIGO)", {
        a: `90 ${unitLabel(EGFR_UNIT)}`,
        b: `60 ${unitLabel(EGFR_UNIT)}`,
      });
  }
}

const shown = (m: Measure, g: Guide): string => (g === "other" ? mgText(m.value) : `${num(m.value / MG_PER_MMOL, 2)} ${unitLabel(MMOL)}`);

function meta(m: Measure): string {
  return [day(m.at), m.connector ? srcName({ connector: m.connector, sourceName: m.source }) : m.source].join(" · ");
}

interface Row {
  key: "sbp" | "tc" | "hdl" | "waist" | "egfr";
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
                  <span className="h-cvd-g">{rangeText(r.key, g, sex)}</span>
                </li>
              ))}
            </ul>
            <Button variant={have ? "ghost" : "secondary"} onClick={() => setOpen(group)}>
              {group === "bp"
                ? t("Add a blood pressure reading")
                : group === "lipids"
                  ? t("Add blood lipid results")
                  : group === "waist"
                    ? t("Add waist size")
                    : t("Add eGFR result")}
            </Button>
          </div>
        );
      })}
      <p className="h-note">{t("Blood pressure is more accurate as an average: measure at home morning and evening for 3 to 7 days.")}</p>
      <InputSheet group={open} guide={g} enter={enter} now={Date.now()} close={() => setOpen(null)} />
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

function InputSheet({
  group,
  guide,
  enter,
  now,
  close,
}: {
  group: Group | null;
  guide: Guide;
  enter: Enter;
  now: number;
  close: () => void;
}) {
  const host = useSheetHost();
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
  const mmol = unit === MMOL;
  const check = (s: string, lo: number, hi: number): number | null => {
    const n = parseNumber(s);
    return n !== null && n >= lo && n <= hi ? n : null;
  };
  const bad = new Map<Field, string>();
  const va =
    group === "bp"
      ? check(a, 60, 260)
      : group === "lipids"
        ? check(a, mmol ? 1 : 40, mmol ? 20 : 770)
        : group === "waist"
          ? check(a, 40, 200)
          : check(a, 1, 200);
  const vb = group === "bp" ? check(b, 30, 160) : group === "lipids" ? check(b, mmol ? 0.1 : 4, mmol ? 5 : 190) : 0;
  if (va === null) bad.set("a", a.trim() ? t("Check this number.") : t("Enter a value first."));
  if (vb === null) bad.set("b", b.trim() ? t("Check this number.") : t("Enter a value first."));
  if (group === "bp" && va !== null && vb !== null && vb >= va) bad.set("b", t("The lower number must be smaller than the upper number."));
  const at = group === "bp" ? parseLocal(when) : null;
  const on = group === "bp" ? null : dateOf(when);
  const whenMs = at?.ms ?? (on ? new Date(`${on.date}T00:00`).getTime() : null);
  if (whenMs === null) bad.set("when", t("Enter a time first."));
  else if (whenMs > now + (group === "bp" ? 60_000 : DAY_MS)) bad.set("when", t("Enter a time that isn’t in the future."));
  const show = (f: Field) => (tried ? bad.get(f) : undefined);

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

  const unitNote = (u: string) => `${t("Unit")} ${unitLabel(u)}`;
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
          <Input
            label={group === "bp" ? t("Systolic (upper number)") : inputLabel(group === "lipids" ? "tc" : group)}
            value={a}
            onChange={(e) => setA(e.target.value)}
            inputMode="decimal"
            autoComplete="off"
            error={show("a")}
          />
          {group === "bp" || group === "lipids" ? (
            <Input
              label={group === "bp" ? t("Diastolic (lower number)") : inputLabel("hdl")}
              value={b}
              onChange={(e) => setB(e.target.value)}
              inputMode="decimal"
              autoComplete="off"
              error={show("b")}
            />
          ) : null}
          {group === "lipids" ? null : <p className="h-m">{unitNote(group === "bp" ? "mm[Hg]" : group === "waist" ? "cm" : EGFR_UNIT)}</p>}
          <Input
            label={group === "bp" ? t("Time") : t("Date of the test")}
            type={group === "bp" ? "datetime-local" : "date"}
            value={when}
            onChange={(e) => setWhen(e.target.value)}
            error={show("when")}
          />
          {group === "lipids" ? <p className="h-note">{t("Enter both from the same blood test.")}</p> : null}
        </div>
      ) : null}
    </Sheet>
  );
}
