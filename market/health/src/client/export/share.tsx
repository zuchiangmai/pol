import { domain, fmt } from "@pol/locale/words";
import { Button } from "@pol/ui-kit/button";
import { Input } from "@pol/ui-kit/input";
import { useEffect, useMemo, useState } from "react";
import type { Deps } from "../deps.ts";
import { GROUPS, type GroupKey, groupOf, isSensitive } from "../export-groups.ts";
import { metricName, resultText } from "../names.ts";
import { Confirm, Failed, TopBar, Waiting } from "../parts.tsx";
import { type CsvLabels, csvHead, csvRows, type ExportCount } from "./export-csv.ts";

const t = domain("health");
const DAY = 86_400_000;
const PART_MS = 30 * DAY;

const groupLabel = (g: GroupKey): string => {
  switch (g) {
    case "body":
      return t("Body Composition and Vitals");
    case "sleep":
      return t("Sleep");
    case "cardio":
      return t("Heart, Lungs and Recovery");
    case "activity":
      return t("Activity and Exercise");
    case "lab":
      return t("Routine Lab Tests");
    case "infectious":
      return t("Infectious Disease Tests");
    case "tumor":
      return t("Tumor Markers");
    case "repro":
      return t("Reproductive and Sexual Health");
    case "custom":
      return t("Custom Metrics");
    case "lab_other":
      return t("Other Lab Tests");
    default:
      return t("Other Data");
  }
};

const sourceLabel = (s: string): string => {
  switch (s) {
    case "lab":
      return t("Testing room");
    case "staff":
      return t("Manual entry");
    case "manual":
      return t("Manual");
    case "ocr":
      return t("Lab report photo");
    case "whoop":
      return "WHOOP";
    case "oura":
      return "Oura";
    case "withings":
      return "Withings";
    case "polar":
      return "Polar";
    case "wahoo":
      return "Wahoo";
    case "apple_health":
      return t("Apple Health");
    case "room":
      return t("Sleep Room");
    default:
      return t("Other source");
  }
};

const labels = (): CsvLabels => ({
  head: [
    t("Date"),
    t("Time"),
    t("Time zone"),
    t("End time"),
    t("Category"),
    t("Metric"),
    t("Value"),
    t("Unit"),
    t("Reference range"),
    t("High and low"),
    t("Source"),
    t("Metric code"),
  ],
  group: groupLabel,
  name: metricName,
  unit: (u) => (u === "/min" ? t("/min") : u),
  text: resultText,
  source: sourceLabel,
  sex: t("Sex"),
  birth: t("Birth month"),
});

type Range = 30 | 90 | 365 | 0;
const RANGES: readonly Range[] = [30, 90, 365, 0];
const rangeLabel = (r: Range) => (r === 0 ? t("All") : r === 365 ? t("1 year") : t("{n, plural, one {# day} other {# days}}", { n: r }));

const pad = (n: number) => String(n).padStart(2, "0");
const csvName = (now: number): string => {
  const d = new Date(now);
  return `zu-health-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}.csv`;
};

export function Share({ deps, ready: dbReady, back }: { deps: Deps; ready: boolean; back: () => void }) {
  const [all, setAll] = useState<ExportCount[] | null>(null);
  const [writing, setWriting] = useState(false);
  const [failed, setFailed] = useState(false);
  const [tries, setTries] = useState(0);
  const [range, setRange] = useState<Range>(90);
  const [picked, setPicked] = useState<Set<GroupKey>>(() => new Set(GROUPS.filter((g) => !g.sensitive).map((g) => g.key)));
  const [basic, setBasic] = useState(false);
  const [sex, setSex] = useState("");
  const [birth, setBirth] = useState("");
  const [dateOnly, setDateOnly] = useState(false);

  useEffect(() => {
    let live = true;
    void deps.profile.get().then((p) => {
      if (!live) return;
      if (p.gender) setSex(p.gender === "Male" ? t("Male") : t("Female"));
      if (p.birth) setBirth(p.birth);
    });
    return () => {
      live = false;
    };
  }, [deps]);

  useEffect(() => {
    if (!dbReady) return;
    let live = true;
    setAll(null);
    setFailed(false);
    void tries;
    deps.db.rpc
      .exportCounts({ from: range === 0 ? 0 : deps.now() - range * DAY })
      .then((r) => live && setAll(r))
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [deps, dbReady, range, tries]);

  const inRange = useMemo(() => (all ?? []).map((r) => ({ r, g: groupOf(r) })), [all]);
  const counts = useMemo(() => {
    const c = new Map<GroupKey, number>();
    for (const x of inRange) c.set(x.g, (c.get(x.g) ?? 0) + x.r.n);
    return c;
  }, [inRange]);
  const chosen = inRange.filter((x) => picked.has(x.g)).map((x) => x.r);
  const total = chosen.reduce((n, r) => n + r.n, 0);
  const sensitiveOn = [...picked].filter((g) => isSensitive(g) && (counts.get(g) ?? 0) > 0);
  const basicReady = !basic || (sex !== "" && /^\d{4}-\d{2}$/.test(birth));
  const ready = total > 0 && basicReady && !writing;

  const toggle = (g: GroupKey) =>
    setPicked((p) => {
      const n = new Set(p);
      n.has(g) ? n.delete(g) : n.add(g);
      return n;
    });

  const doExport = async () => {
    setWriting(true);
    try {
      const o = { dateOnly, labels: labels(), ...(basic ? { basic: { sex, birth } } : {}) };
      const codes = new Set(chosen.map((r) => r.code));
      const parts = [csvHead(o)];
      const last = Math.max(...chosen.map((r) => r.last));
      for (let at = Math.min(...chosen.map((r) => r.first)); at <= last; at += PART_MS)
        parts.push(
          csvRows(
            (await deps.db.rpc.exportRows({ from: at, to: Math.min(at + PART_MS, last + 1) })).filter((r) => codes.has(r.code)),
            o,
          ),
        );
      const name = csvName(deps.now());
      const r = await deps.shareFile(new File(parts, name, { type: "text/csv" }));
      if (r === "unsupported" || r === "failed") {
        deps.save(name, new Blob(parts, { type: "text/csv;charset=utf-8" }));
        deps.shell.toast(t("Downloaded"));
      }
    } catch {
      deps.shell.toast(t("Couldn’t export. Try again."), true);
    } finally {
      setWriting(false);
    }
  };

  const group = (g: GroupKey) => {
    const n = counts.get(g) ?? 0;
    if (!n) return null;
    return (
      <label key={g} className="h-share-g">
        <input type="checkbox" checked={picked.has(g)} onChange={() => toggle(g)} />
        <span>{groupLabel(g)}</span>
        <small>{t("{n, plural, one {# record} other {# records}}", { n })}</small>
      </label>
    );
  };

  const names = [...sensitiveOn.map(groupLabel), ...(basic ? [t("Basic Info")] : [])];
  const warn = names.length
    ? t("The file isn’t encrypted. Anyone who gets it can read the data. It includes sensitive data: {names}.", { names: fmt.list(names) })
    : t("The file isn’t encrypted. Anyone who gets it can read the data.");

  return (
    <div className="h-page h-share">
      <TopBar title={t("Export Spreadsheet")} back="page" onBack={back} />
      <p className="h-help">{t("Export as a spreadsheet (CSV) for other people or AI to analyze.")}</p>

      <fieldset className="h-share-range">
        <legend>{t("Time range")}</legend>
        <div className="h-segctl">
          {RANGES.map((r) => (
            <button key={r} type="button" aria-pressed={range === r} onClick={() => setRange(r)}>
              {rangeLabel(r)}
            </button>
          ))}
        </div>
      </fieldset>

      {failed ? (
        <Failed title={t("Can’t read the data.")} retry={() => setTries((n) => n + 1)} />
      ) : all === null ? (
        <Waiting title={t("Opening…")} soon />
      ) : null}
      {all !== null && !inRange.length ? <p className="h-note">{t("No data in this period")}</p> : null}

      {inRange.length ? (
        <>
          <section className="h-card" aria-label={t("Routine Data")}>
            <h2>{t("Routine Data")}</h2>
            {GROUPS.filter((g) => !g.sensitive).map((g) => group(g.key))}
          </section>
          <section className="h-card" aria-label={t("Sensitive Data")}>
            <h2>{t("Sensitive Data")}</h2>
            <p className="h-help">{t("Not exported unless you select them.")}</p>
            {GROUPS.filter((g) => g.sensitive).map((g) => group(g.key))}
            <label className="h-share-g">
              <input type="checkbox" checked={basic} onChange={() => setBasic(!basic)} />
              <span>{t("Basic info (sex and birth month)")}</span>
            </label>
            {basic ? (
              <div className="h-form-in">
                <fieldset className="h-seg">
                  <legend>{t("Sex")}</legend>
                  {[t("Male"), t("Female")].map((s) => (
                    <Button key={s} variant={sex === s ? "primary" : "secondary"} aria-pressed={sex === s} onClick={() => setSex(s)}>
                      {s}
                    </Button>
                  ))}
                </fieldset>
                <Input label={t("Birth month")} type="month" value={birth} onChange={(e) => setBirth(e.target.value)} />
                <p className="h-m">{t("Used only for this export and not saved.")}</p>
              </div>
            ) : null}
          </section>
          <label className="h-share-g">
            <input type="checkbox" checked={dateOnly} onChange={() => setDateOnly(!dateOnly)} />
            <span>{t("Keep dates only, without times")}</span>
          </label>
          {!total ? <p className="h-m">{t("Choose at least one category that has records.")}</p> : null}
          {total > 0 && !basicReady ? <p className="h-m">{t("Choose sex and birth month to export.")}</p> : null}
          <Confirm
            trigger={
              <Button variant="primary" disabled={!ready}>
                {t("Export {n, plural, one {# Record} other {# Records}}", { n: total })}
              </Button>
            }
            title={t("Export an unencrypted file?")}
            description={warn}
            cancelLabel={t("Cancel")}
            actionLabel={t("Export")}
            onAction={() => void doExport()}
          />
        </>
      ) : null}
    </div>
  );
}
