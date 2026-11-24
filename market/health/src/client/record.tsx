/* pol: a value the person entered by hand, opened from the board (home.tsx). Its value, unit and time can be changed,
   or the entry deleted; the database does either in one step (lib/health/db/manual.ts editManual, removeManual).
   Only the person's own entries open: a lab's, a staff member's or a device's value is not changed here. */

import { Button } from "@pol/ui-kit/button";
import { Input } from "@pol/ui-kit/input";
import { Sheet } from "@pol/ui-kit/sheet";
import { useEffect, useState } from "react";
import type { LatestRow, MetricHit } from "./db/handlers.ts";
import type { Deps } from "./deps.ts";
import type { T } from "./face.ts";
import { why } from "./manual.tsx";
import { checkManual, localInput, needsUnit, unitsOf } from "./manual-form.ts";
import { unitLabel } from "./model.ts";
import { metricName } from "./names.ts";
import { Confirm, UnitChoice, useSheetHost } from "./parts.tsx";

/**
 * What the form starts with: the value and unit as typed, when the form saves in that unit (one of the units it
 * offers, or its only one); else the value kept, in the measure's own unit (MetricHit.units puts it first).
 */
export function startOf(r: Pick<LatestRow, "value" | "raw">, m: MetricHit): { value: string; unit: string | null } {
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

export function EditRecord({
  deps,
  row,
  close,
  changed,
  t,
}: {
  deps: Deps;
  row: LatestRow | null;
  close: () => void;
  changed: () => void;
  t: T;
}) {
  const host = useSheetHost();
  const [metric, setMetric] = useState<MetricHit | null>(null);
  const [value, setValue] = useState("");
  const [unit, setUnit] = useState<string | null>(null);
  const [when, setWhen] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | undefined>(undefined);

  useEffect(() => {
    setMetric(null);
    setErr(undefined);
    if (!row) return;
    let live = true;
    deps.db.rpc.metricsByCode({ codes: [row.code] }).then(
      ([m]) => {
        if (!live || !m) return;
        const start = startOf(row, m);
        setMetric(m);
        setValue(start.value);
        setUnit(start.unit);
        setWhen(localInput(row.start_ms));
      },
      () => live && setErr(t("无法读取数据")),
    );
    return () => {
      live = false;
    };
  }, [deps, row, t]);

  const chk = checkManual({ metric, value, unit, when, now: deps.now() });
  const key = row ? { code: row.code, start_ms: row.start_ms } : null;
  const done = (text: string) => {
    deps.shell.toast(text);
    changed();
    close();
  };
  const save = async () => {
    if (!chk.ok || !key || busy) return;
    setBusy(true);
    setErr(undefined);
    try {
      await deps.db.rpc.editManual({ key, entry: chk.entry });
      done(t("已保存"));
    } catch (e) {
      /* the database refused the value (manual.ts editManual): nothing changed, and the person can correct it here */
      setErr(codeOf(e) === "rejected" ? t("这个数值无法保存，请检查后重填") : t("保存失败"));
    }
    setBusy(false);
  };
  const remove = async () => {
    if (!key || busy) return;
    setBusy(true);
    setErr(undefined);
    try {
      await deps.db.rpc.removeManual({ key });
      done(t("已删除"));
    } catch {
      setErr(t("删除失败"));
    }
    setBusy(false);
  };

  return (
    <Sheet
      open={row !== null}
      onOpenChange={(o) => !o && !busy && close()}
      dismissOutside={!busy}
      closable={!busy}
      title={row ? metricName(t, row.code, row.name) : ""}
      closeLabel={t("关闭")}
      {...(err === undefined ? {} : { error: err })}
      container={host}
      actions={
        metric ? (
          <>
            <Button variant="primary" disabled={!chk.ok || busy} onClick={() => void save()}>
              {t("保存")}
            </Button>
            <Confirm
              trigger={
                <Button variant="danger" disabled={busy}>
                  {t("删除")}
                </Button>
              }
              title={t("删除这条记录？")}
              description={t("删除后无法恢复")}
              cancelLabel={t("取消")}
              actionLabel={t("删除")}
              danger
              onAction={() => void remove()}
            />
          </>
        ) : null
      }
    >
      {metric ? (
        <div className="h-form-in">
          <Input label={t("数值")} value={value} onChange={(e) => setValue(e.target.value)} inputMode="decimal" autoComplete="off" />
          {needsUnit(metric) ? (
            <UnitChoice units={unitsOf(metric)} value={unit} onChange={setUnit} label={t("单位（必选）")} t={t} />
          ) : (
            <p className="h-m">
              {t("单位")} {unitLabel(metric.units[0] as string) || metric.units[0] || "–"}
            </p>
          )}
          <Input label={t("时间")} type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} />
          {!chk.ok && (chk.why !== "value" || value.trim()) ? (
            <p className="h-warn">{chk.why === "value" ? t("请填写数字") : why(t, chk.why)}</p>
          ) : null}
        </div>
      ) : null}
    </Sheet>
  );
}
