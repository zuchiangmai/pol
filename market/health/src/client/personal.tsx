import { domain, fmt, lang as locale } from "@pol/locale/words";
import { Button } from "@pol/ui-kit/button";
import { Input } from "@pol/ui-kit/input";
import { Sheet } from "@pol/ui-kit/sheet";
import { ChevronRight, UserRound } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useState } from "react";
import { BoneRows, Placeholder, ValueWait } from "./bones.tsx";
import type { Deps } from "./deps.ts";
import type { Ethnicity } from "./devices/seca/seca-self-flow.ts";
import { parseNumber } from "./manual-form.ts";
import { useOnce } from "./once.ts";
import { Failed, RowButton, TopBar, useSheetHost } from "./parts.tsx";
import { ageOf, type Profile } from "./profile.ts";

const t = domain("health");
const HEIGHT = "loinc:8302-2";
const WEIGHT = "loinc:29463-7";

export const ethnicityLabel = (e: Ethnicity): string =>
  ({
    Asian: t("Asian"),
    Caucasian: t("Caucasian"),
    AfroAmerican: t("African American"),
    Hispanic: t("Hispanic"),
    Japanese: t("Japanese"),
    Other: t("Other"),
  })[e];

export const sexLabel = (g: Profile["gender"]) => (g === "Male" ? t("Male") : g === "Female" ? t("Female") : null);
export const birthLabel = (b: string) =>
  new Intl.DateTimeFormat(locale(), { year: "numeric", month: "long", timeZone: "UTC" }).format(
    Date.UTC(Number(b.slice(0, 4)), Number(b.slice(5, 7)) - 1, 1),
  );

interface Facts {
  p: Profile;
  height: number | null;
  weight: number | null;
  failed: boolean;
}

function useProfileFacts(deps: Deps, stamp = 0): [Facts | null, () => Promise<boolean>] {
  const [f, setF] = useState<Facts | null>(null);
  const once = useOnce(deps.db);
  const load = useCallback(async () => {
    let p: Profile = {};
    let height: number | null = null;
    let weight: number | null = null;
    let failed = false;
    try {
      p = await deps.profile.get();
      const st = await deps.db.open();
      failed = st.state !== "ready";
      if (!failed) {
        const rows = await deps.db.rpc.latest();
        const num = (code: string) => {
          const v = rows.find((r) => r.code === code)?.value;
          return typeof v === "number" ? v : null;
        };
        const h = num(HEIGHT);
        height = h === null ? null : Math.round(h * 1000) / 10;
        const w = num(WEIGHT);
        weight = w === null ? null : Math.round(w * 10) / 10;
      }
    } catch {
      failed = true;
    }
    setF({ p, height, weight, failed });
    return !failed;
  }, [deps]);
  useEffect(() => {
    const read = once(`${stamp}`);
    if (read) void load().then((ok) => ok && read());
  }, [load, stamp, once]);
  return [f, load];
}

const cm = (v: number) => `${fmt.number(v, { maximumFractionDigits: 1 })} cm`;

export function AboutRow({ deps, stamp }: { deps: Deps; stamp: number }) {
  const [f] = useProfileFacts(deps, stamp);
  const parts = f
    ? [
        f.p.birth ? t("{n, plural, one {# year} other {# years}} old", { n: ageOf(f.p.birth, deps.now()) }) : null,
        sexLabel(f.p.gender),
        f.height !== null ? cm(f.height) : null,
      ].filter((x): x is string => !!x)
    : [];
  return (
    <RowButton
      icon={<UserRound />}
      label={t("Personal Details")}
      value={f ? parts.length ? parts.join(" · ") : t("Not entered") : <ValueWait />}
      onClick={() => deps.shell.go("health/profile")}
    />
  );
}

type Field = "sex" | "birth" | "height" | "weight";

export function ProfilePage({ deps, back, changed }: { deps: Deps; back: () => void; changed: () => void }) {
  const [f, reload] = useProfileFacts(deps);
  const [open, setOpen] = useState<Field | null>(null);
  const [year, setYear] = useState("");
  const [month, setMonth] = useState("");
  const [num, setNum] = useState("");
  const [err, setErr] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const thisYear = new Date(deps.now()).getFullYear();
  const host = useSheetHost();

  const edit = (k: Field) => {
    setErr(undefined);
    setNum("");
    setYear(k === "birth" && f?.p.birth ? f.p.birth.slice(0, 4) : "");
    setMonth(k === "birth" && f?.p.birth ? String(Number(f.p.birth.slice(5, 7))) : "");
    setOpen(k);
  };
  const done = async () => {
    setOpen(null);
    await reload();
  };
  const saveProfile = async (patch: Profile) => {
    try {
      await deps.profile.set(patch);
      await done();
    } catch {
      setErr(t("Couldn’t save. Try again, and reload the page if it keeps failing."));
    }
  };
  const saveMeasure = async (metric: string, unit: string, min: number, max: number, range: string) => {
    const v = parseNumber(num);
    if (v === null || v < min || v > max) return setErr(range);
    const now = deps.now();
    try {
      const r = await deps.db.rpc.enterManual({
        entries: [{ metric, value: v, unit, at: { ms: now, tz_min: -new Date(now).getTimezoneOffset() } }],
      });
      if (Object.keys(r.rejected).length) return setErr(t("Couldn’t save. Check what you entered."));
      changed();
      await done();
    } catch {
      setErr(t("Couldn’t save. Try again, and reload the page if it keeps failing."));
    }
  };

  const unset = <span className="h-unset">{t("Not set")}</span>;
  const measured = f?.failed ? "–" : unset;
  const save = async () => {
    if (busy) return;
    setBusy(true);
    setErr(undefined);
    if (open === "birth") {
      if (future(year, month)) setErr(t("Choose a birth month no later than this month."));
      else await saveProfile({ birth: `${year}-${month.padStart(2, "0")}` });
    } else if (open === "height") await saveMeasure(HEIGHT, "cm", 50, 260, t("Enter a height from 50 to 260 cm."));
    else await saveMeasure(WEIGHT, "kg", 2, 400, t("Enter a weight from 2 to 400 kg."));
    setBusy(false);
  };
  const future = (y: string, m: string) => {
    const d = new Date(deps.now());
    return Number(y) > d.getFullYear() || (Number(y) === d.getFullYear() && Number(m) > d.getMonth() + 1);
  };
  const rows: { k: Field; label: string; value: ReactNode }[] = f
    ? [
        { k: "sex", label: t("Sex"), value: sexLabel(f.p.gender) ?? unset },
        {
          k: "birth",
          label: t("Birth month"),
          value: f.p.birth
            ? `${birthLabel(f.p.birth)} · ${t("{n, plural, one {# year} other {# years}} old", { n: ageOf(f.p.birth, deps.now()) })}`
            : unset,
        },
        { k: "height", label: t("Height"), value: f.height !== null ? cm(f.height) : measured },
        {
          k: "weight",
          label: t("Weight"),
          value: f.weight !== null ? `${fmt.number(f.weight, { maximumFractionDigits: 1 })} kg` : measured,
        },
      ]
    : [];
  const title = open === "sex" ? t("Sex") : open === "birth" ? t("Birth month") : open === "height" ? t("Height") : t("Weight");

  return (
    <div className="h-page">
      <TopBar title={t("Personal Details")} back="page" onBack={back} />

      <h2 className="h-group-t" id="h-profile-basic">
        {t("Basic Info")}
      </h2>
      {f ? null : (
        <Placeholder shape="body">
          <BoneRows n={4} />
        </Placeholder>
      )}
      <ul className="h-rows" aria-labelledby="h-profile-basic" hidden={!f}>
        {rows.map((r) => (
          <li key={r.k}>
            <button type="button" className="h-rowbtn" onClick={() => edit(r.k)}>
              <span className="h-rowbtn-l">{r.label}</span>
              <span className="h-rowbtn-v">{r.value}</span>
              <ChevronRight aria-hidden="true" />
            </button>
          </li>
        ))}
      </ul>
      {f?.failed ? <Failed title={t("Can’t read the data.")} retry={() => void reload()} /> : null}
      <p className="h-note">
        {t("Stored only on this device. Height and weight come from the latest measurement. Changing them here records a new measurement.")}
      </p>

      <Sheet
        open={open !== null}
        onOpenChange={(o) => !o && setOpen(null)}
        title={title}
        closeLabel={t("Close")}
        container={host}
        {...(err === undefined ? {} : { error: err })}
        actions={
          open === "sex" ? null : (
            <Button variant="primary" disabled={busy || (open === "birth" ? !(year && month) : !num.trim())} onClick={() => void save()}>
              {t("Save")}
            </Button>
          )
        }
      >
        {open === "sex" ? (
          <div className="h-sheet-opts">
            {(["Male", "Female"] as const).map((g) => (
              <Button
                key={g}
                variant={f?.p.gender === g ? "primary" : "secondary"}
                aria-pressed={f?.p.gender === g}
                onClick={() => void saveProfile({ gender: g })}
              >
                {sexLabel(g)}
              </Button>
            ))}
          </div>
        ) : null}
        {open === "birth" ? (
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
        {open === "height" ? (
          <Input label={t("Height (cm)")} inputMode="decimal" value={num} onChange={(e) => setNum(e.target.value)} />
        ) : null}
        {open === "weight" ? (
          <Input label={t("Weight (kg)")} inputMode="decimal" value={num} onChange={(e) => setNum(e.target.value)} />
        ) : null}
      </Sheet>
    </div>
  );
}
