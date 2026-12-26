import { domain } from "@pol/locale/words";
import { Button } from "@pol/ui-kit/button";
import { Input } from "@pol/ui-kit/input";
import { Sheet } from "@pol/ui-kit/sheet";
import { useEffect, useState } from "react";
import type { MetricHit } from "./db/handlers.ts";
import type { Deps } from "./deps.ts";
import type { LatestRow } from "./lib/health/db/latest.ts";
import { checkManual, localInput, needsUnit, unitsOf } from "./manual-form.ts";
import { UnitChoice } from "./metric-picker.tsx";
import { unitLabel } from "./model.ts";
import { metricName } from "./names.ts";
import { Confirm, useSheetHost } from "./parts.tsx";

const t = domain("health");

function startOf(r: Pick<LatestRow, "value" | "raw">, m: MetricHit): { value: string; unit: string | null } {
  const choose = needsUnit(m);
  const typed = r.raw?.unit;
  if (r.raw && (choose ? typed !== undefined && unitsOf(m).includes(typed) : typed === undefined || typed === m.units[0]))
    return { value: String(r.raw.value), unit: choose ? (typed ?? null) : null };
  return {
    value: r.value === null ? "" : String(r.value),
    unit: choose && unitsOf(m).includes(m.units[0] ?? "") ? (m.units[0] ?? null) : null,
  };
}

const codeOf = (e: unknown): string => String((e as { code?: unknown } | null)?.code ?? "");

export function EditRecord({ deps, row, close, changed }: { deps: Deps; row: LatestRow | null; close: () => void; changed: () => void }) {
  const host = useSheetHost();
  const [metric, setMetric] = useState<MetricHit | null>(null);
  const [value, setValue] = useState("");
  const [unit, setUnit] = useState<string | null>(null);
  const [when, setWhen] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | undefined>(undefined);
  const [tried, setTried] = useState(false);

  useEffect(() => {
    setMetric(null);
    setErr(undefined);
    setTried(false);
    if (!row) return;
    let live = true;
    deps.db.rpc.metricsByCode({ codes: [row.code] }).then(
      ([m]) => {
        if (!live) return;
        if (!m) return setErr(t("Can’t read the data."));
        const start = startOf(row, m);
        setMetric(m);
        setValue(start.value);
        setUnit(start.unit);
        setWhen(localInput(row.start_ms));
      },
      () => live && setErr(t("Can’t read the data.")),
    );
    return () => {
      live = false;
    };
  }, [deps, row]);

  const chk = checkManual({ metric, value, unit, when, now: deps.now() });
  const key = row ? { code: row.code, start_ms: row.start_ms } : null;
  const sameTime = row !== null && when === localInput(row.start_ms);
  const wrong = !chk.ok && (tried || chk.why !== "value" || value.trim()) ? chk.why : null;
  const done = (text: string) => {
    deps.shell.toast(text);
    changed();
    close();
  };
  const save = async () => {
    setTried(true);
    if (!chk.ok || !key || busy) return;
    setBusy(true);
    setErr(undefined);
    try {
      await deps.db.rpc.editManual({
        key,
        entry: sameTime ? { ...chk.entry, at: { ms: row.start_ms, tz_min: row.tz_min } } : chk.entry,
      });
      done(t("Saved"));
    } catch (e) {
      setErr(
        codeOf(e) === "rejected"
          ? t("Couldn’t save this value. Check it and enter it again.")
          : t("Couldn’t save. Try again, and reload the page if it keeps failing."),
      );
    }
    setBusy(false);
  };
  const remove = async () => {
    if (!key || busy) return;
    setBusy(true);
    setErr(undefined);
    try {
      await deps.db.rpc.removeManual({ key });
      done(t("Deleted"));
    } catch {
      setErr(t("Couldn’t delete. Try again, and reload the page if it keeps failing."));
    }
    setBusy(false);
  };

  return (
    <Sheet
      open={row !== null}
      onOpenChange={(o) => !o && !busy && close()}
      dismissOutside={!busy}
      closable={!busy}
      title={row ? metricName(row.code, row.name) : ""}
      closeLabel={t("Close")}
      {...(err === undefined ? {} : { error: err })}
      container={host}
      actions={
        metric ? (
          <>
            <Button variant="primary" disabled={busy} onClick={() => void save()}>
              {t("Save")}
            </Button>
            <Confirm
              trigger={
                <Button variant="danger" disabled={busy}>
                  {t("Delete")}
                </Button>
              }
              title={t("Delete this record?")}
              description={t("Deleted records can’t be restored.")}
              cancelLabel={t("Cancel")}
              actionLabel={t("Delete")}
              danger
              onAction={() => void remove()}
            />
          </>
        ) : null
      }
    >
      {metric ? (
        <div className="h-form-in">
          <Input
            label={t("Value")}
            value={value}
            onChange={(e) => setValue(e.target.value)}
            inputMode="decimal"
            autoComplete="off"
            error={wrong === "value" ? (value.trim() ? t("Enter a number.") : why("value")) : undefined}
          />
          {needsUnit(metric) ? (
            <UnitChoice units={unitsOf(metric)} value={unit} onChange={setUnit} label={t("Unit (required)")} />
          ) : (
            <p className="h-m">
              {t("Unit")} {unitLabel(metric.units[0] as string) || metric.units[0] || "–"}
            </p>
          )}
          <Input label={t("Time")} type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} />
          {wrong && wrong !== "value" ? (
            <p className="h-warn" role="alert">
              {why(wrong)}
            </p>
          ) : null}
        </div>
      ) : null}
    </Sheet>
  );
}

const why = (w: string): string => {
  switch (w) {
    case "metric":
      return t("Choose a metric first.");
    case "value":
      return t("Enter a value first.");
    case "unit":
      return t("This metric has more than one unit. Choose a unit first.");
    case "future":
      return t("Enter a time that isn’t in the future.");
    default:
      return t("Enter a time first.");
  }
};
