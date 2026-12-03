import { domain } from "@pol/locale/words";
import { Button } from "@pol/ui-kit/button";
import { Input } from "@pol/ui-kit/input";
import { useState } from "react";
import type { MetricHit } from "./db/handlers.ts";
import type { Deps } from "./deps.ts";
import { checkManual, localInput, needsUnit, unitsOf } from "./manual-form.ts";
import { unitLabel } from "./model.ts";
import { metricName } from "./names.ts";
import { ReportImport } from "./ocr-import.tsx";
import { MetricPicker, TopBar, UnitChoice } from "./parts.tsx";

const t = domain("health");

export const why = (w: string): string => {
  switch (w) {
    case "metric":
      return t("请先选择指标");
    case "value":
      return t("请先填写数值");
    case "unit":
      return t("此指标有多种单位，请先选择单位");
    case "future":
      return t("时间不能晚于现在");
    default:
      return t("请先填写时间");
  }
};

export function Manual({ deps, saved, changed, back }: { deps: Deps; saved: () => void; changed: () => void; back: () => void }) {
  const [metric, setMetric] = useState<MetricHit | null>(null);
  const [value, setValue] = useState("");
  const [unit, setUnit] = useState<string | null>(null);
  const [when, setWhen] = useState(() => localInput(deps.now()));
  const [busy, setBusy] = useState(false);
  const [reading, setReading] = useState(false);
  const chk = checkManual({ metric, value, unit, when, now: deps.now() });

  const pick = (m: MetricHit) => {
    setMetric(m);
    setValue("");
    setUnit(null);
  };
  const unpick = () => {
    setMetric(null);
    setValue("");
    setUnit(null);
  };
  const save = async () => {
    if (!chk.ok || busy) return;
    setBusy(true);
    try {
      const r = await deps.db.rpc.enterManual({ entries: [chk.entry] });
      if (Object.keys(r.rejected).length) {
        deps.shell.toast(t("这个数值无法保存，请检查后重填"), true);
        setBusy(false);
        return;
      }
      deps.shell.toast(t("已保存"));
      saved();
    } catch {
      deps.shell.toast(t("保存失败"), true);
      setBusy(false);
    }
  };

  return (
    <div className="h-page h-form">
      <TopBar title={t("手动记录")} back="page" onBack={metric ? unpick : back} />
      {metric ? null : (
        <>
          <ReportImport deps={deps} changed={changed} onBusy={setReading} />
          {reading ? null : <p className="h-or">{t("或手动填写")}</p>}
        </>
      )}
      {metric ? (
        <div className="h-chosen">
          <div>
            <div className="h-n">{metricName(metric.code, metric.name)}</div>
          </div>
          <Button variant="ghost" onClick={unpick}>
            {t("更换")}
          </Button>
        </div>
      ) : reading ? null : (
        <MetricPicker db={deps.db} manual onPick={pick} label={t("指标")} />
      )}
      {metric ? (
        <>
          <Input label={t("数值")} value={value} onChange={(e) => setValue(e.target.value)} inputMode="decimal" autoComplete="off" />
          {needsUnit(metric) ? (
            <UnitChoice units={unitsOf(metric)} value={unit} onChange={setUnit} label={t("单位（必选）")} />
          ) : (
            <p className="h-m">
              {t("单位")} {unitLabel(metric.units[0] as string) || metric.units[0] || "–"}
            </p>
          )}
          <Input label={t("时间")} type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} />
        </>
      ) : null}
      {!chk.ok && metric && (chk.why !== "value" || value.trim()) ? (
        <p className="h-warn">{chk.why === "value" ? t("请填写数字") : why(chk.why)}</p>
      ) : null}
      {metric ? (
        <Button variant="primary" className="h-block" disabled={!chk.ok || busy} onClick={() => void save()}>
          {t("保存")}
        </Button>
      ) : null}
    </div>
  );
}
