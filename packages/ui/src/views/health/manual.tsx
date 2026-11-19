/* 手动填写：搜指标、数值、单位、时间。多单位的指标不预选单位，没选不能保存（需求 5.1）；入库时换算成规范单位，原值和单位留在 detail。 */
import { useState } from "react";
import { domain } from "../../v02/lib/i18n.js";
import { Button } from "../../v02/ui/button";
import { Input } from "../../v02/ui/input";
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

export function Manual({ deps, saved, changed }: { deps: Deps; saved: () => void; changed: () => void }) {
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
  /* 选好指标是页里的一步：左上的返回、「更换」都退回到搜指标，不离开记录 */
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
      /* 库拒收了（例如超出安全范围的整数）：没存进去，不能说保存成功（数据流分析 2026-11-16） */
      if (Object.keys(r.rejected).length) {
        deps.os.toast(t("这个数值无法保存，请检查后重填"), true);
        setBusy(false);
        return;
      }
      deps.os.toast(t("已保存"));
      saved();
    } catch {
      deps.os.toast(t("保存失败"), true);
      setBusy(false);
    }
  };

  return (
    <div className="h-page h-form">
      {metric ? <TopBar title={t("记录")} back="page" onBack={unpick} /> : <TopBar title={t("记录")} />}
      {/* pol: the lab-report reader only when the host serves its model files (deps.offers) */}
      {metric || !deps.offers.models ? null : (
        <>
          <ReportImport deps={deps} changed={changed} onBusy={setReading} />
          {reading ? null : <p className="h-or">{t("或手动填写")}</p>}
        </>
      )}
      {/* pol: the measure by its name only; its code (loinc:…) is for the search, not for the person */}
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
              {t("单位")} {unitLabel(metric.units[0]) || metric.units[0] || "–"}
            </p>
          )}
          <Input label={t("时间")} type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} />
        </>
      ) : null}
      {/* 数值还空着不提示（保存本来就是灰的）；填了但不是数、单位没选、时间不对这些看不出来的才说 */}
      {!chk.ok && metric && (chk.why !== "value" || value.trim()) ? <p className="h-warn">{chk.why === "value" ? t("请填写数字") : why(chk.why)}</p> : null}
      {/* 还没选指标时不放「保存」：一个灰着的大按钮只会让人以为哪里没填 */}
      {metric ? (
        <Button variant="primary" className="h-block" disabled={!chk.ok || busy} onClick={() => void save()}>
          {t("保存")}
        </Button>
      ) : null}
    </div>
  );
}
