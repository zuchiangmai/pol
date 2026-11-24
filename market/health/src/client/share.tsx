/* 给外部分析（health/share）：把数据导出成一个 CSV，交给别人或 AI 分析（用户 2026-11-18 定的方案）。
   普通组默认勾选、可取消；敏感组默认不勾，用户主动勾才导出；勾选只在这一次有效，不存。
   文件是明文：导出前确认框照实说。手机上能分享文件就直接弹分享面板（iPhone 只在点击的当下允许，所以数据进页面时就取好，
   点「导出」时同步生成文件、马上分享），不能就下载。 */

import { Button } from "@pol/ui-kit/button";
import { Input } from "@pol/ui-kit/input";
import { useEffect, useMemo, useState } from "react";
import type { Deps } from "./deps.ts";
import { buildCsv, type CsvLabels, type ExportRow } from "./export-csv.ts";
import { GROUPS, type GroupKey, groupOf, isSensitive } from "./export-groups.ts";
import type { T } from "./face.ts";
import { metricName, resultText } from "./names.ts";
import { Confirm, TopBar } from "./parts.tsx";

const DAY = 86_400_000;

export const groupLabel = (t: T, g: GroupKey): string => {
  switch (g) {
    case "body":
      return t("身体成分与体征");
    case "sleep":
      return t("睡眠");
    case "cardio":
      return t("心肺与恢复");
    case "activity":
      return t("活动与运动");
    case "lab":
      return t("常规化验");
    case "infectious":
      return t("传染病检测");
    case "tumor":
      return t("肿瘤标志物");
    case "repro":
      return t("生殖与性健康");
    case "custom":
      return t("自建指标");
    case "lab_other":
      return t("其他化验");
    default:
      return t("其他数据");
  }
};

const sourceLabel = (t: T, s: string): string => {
  switch (s) {
    case "lab":
      return t("检测室");
    case "staff":
      return t("人工录入");
    case "manual":
      return t("手动");
    case "ocr":
      return t("化验单拍照");
    case "whoop":
      return "WHOOP";
    case "apple_health":
      return t("Apple 健康");
    case "room":
      return t("睡眠屋");
    default:
      return t("其他来源");
  }
};

const labels = (t: T): CsvLabels => ({
  head: [
    t("日期"),
    t("时间"),
    t("时区"),
    t("结束时间"),
    t("类别"),
    t("指标"),
    t("数值"),
    t("单位"),
    t("参考范围"),
    t("高低"),
    t("来源"),
    t("指标编号"),
  ],
  group: (g) => groupLabel(t, g),
  name: (code, name) => metricName(t, code, name),
  unit: (u) => (u === "/min" ? t("次/分") : u),
  text: (text) => resultText(t, text),
  source: (s) => sourceLabel(t, s),
  sex: t("性别"),
  birth: t("出生年月"),
});

type Range = 30 | 90 | 365 | 0;
const RANGES: readonly Range[] = [30, 90, 365, 0];
const rangeLabel = (t: T, r: Range) => (r === 0 ? t("全部") : r === 365 ? t("1 年") : t("{n, number} 天", { n: r }));

const pad = (n: number) => String(n).padStart(2, "0");
export const csvName = (now: number): string => {
  const d = new Date(now);
  return `zu-health-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}.csv`;
};

export function Share({ deps, ready: dbReady, back, t }: { deps: Deps; ready: boolean; back: () => void; t: T }) {
  const [all, setAll] = useState<ExportRow[] | null>(null);
  const [range, setRange] = useState<Range>(90);
  const [picked, setPicked] = useState<Set<GroupKey>>(() => new Set(GROUPS.filter((g) => !g.sensitive).map((g) => g.key)));
  const [basic, setBasic] = useState(false);
  const [sex, setSex] = useState("");
  const [birth, setBirth] = useState("");
  const [dateOnly, setDateOnly] = useState(false);

  /* 基本信息先用个人设置里的（用户还是要自己勾「基本信息」才导出） */
  useEffect(() => {
    let live = true;
    void deps.profile.get().then((p) => {
      if (!live) return;
      if (p.gender) setSex(p.gender === "Male" ? t("男") : t("女"));
      if (p.birth) setBirth(p.birth);
    });
    return () => {
      live = false;
    };
  }, [deps, t]);

  /* 库开好才取（还在开的时候请求会被拒）；只取选中的时间范围（导过几年的 Apple 健康，全部历史有几十万行） */
  useEffect(() => {
    if (!dbReady) return;
    let live = true;
    setAll(null);
    deps.db.rpc
      .exportRows({ from: range === 0 ? 0 : deps.now() - range * DAY })
      .then((r) => live && setAll(r))
      .catch(() => live && setAll([]));
    return () => {
      live = false;
    };
  }, [deps, dbReady, range]);

  const inRange = useMemo(() => {
    const from = range === 0 ? 0 : deps.now() - range * DAY;
    return (all ?? []).filter((r) => r.start_ms >= from).map((r) => ({ r, g: groupOf(r) }));
  }, [all, range, deps]);
  const counts = useMemo(() => {
    const c = new Map<GroupKey, number>();
    for (const x of inRange) c.set(x.g, (c.get(x.g) ?? 0) + 1);
    return c;
  }, [inRange]);
  const rows = inRange.filter((x) => picked.has(x.g)).map((x) => x.r);
  const sensitiveOn = [...picked].filter((g) => isSensitive(g) && (counts.get(g) ?? 0) > 0);
  const basicReady = !basic || (sex !== "" && /^\d{4}-\d{2}$/.test(birth));
  const ready = rows.length > 0 && basicReady;

  const toggle = (g: GroupKey) =>
    setPicked((p) => {
      const n = new Set(p);
      n.has(g) ? n.delete(g) : n.add(g);
      return n;
    });

  /* 点「导出」的当下同步生成、马上分享：iPhone 过了这一下就不让分享了 */
  const doExport = () => {
    const csv = buildCsv(rows, { dateOnly, labels: labels(t), ...(basic ? { basic: { sex, birth } } : {}) });
    const name = csvName(deps.now());
    void deps.shareFile(new File([csv], name, { type: "text/csv" })).then((r) => {
      if (r === "unsupported" || r === "failed") {
        deps.save(name, new Blob([csv], { type: "text/csv;charset=utf-8" }));
        deps.shell.toast(t("已下载"));
      }
    });
  };

  const group = (g: GroupKey) => {
    const n = counts.get(g) ?? 0;
    if (!n) return null;
    return (
      <label key={g} className="h-share-g">
        <input type="checkbox" checked={picked.has(g)} onChange={() => toggle(g)} />
        <span>{groupLabel(t, g)}</span>
        <small>{t("{n, number} 条", { n })}</small>
      </label>
    );
  };

  const warn = [t("文件不加密，拿到文件的人都能看到里面的数据")];
  if (sensitiveOn.length || basic)
    warn.push(
      t("包含敏感数据：{names}", { names: [...sensitiveOn.map((g) => groupLabel(t, g)), ...(basic ? [t("基本信息")] : [])].join("、") }),
    );

  return (
    <div className="h-page h-share">
      <TopBar title={t("导出表格")} back="page" onBack={back} t={t} />
      <p className="h-help">{t("导出为表格（CSV），可以给其他人或 AI 分析")}</p>

      <fieldset className="h-share-range">
        <legend>{t("时间范围")}</legend>
        {/* 分段控件：四格等宽一排，选中的一格浮起来 */}
        <div className="h-segctl">
          {RANGES.map((r) => (
            <button key={r} type="button" aria-pressed={range === r} onClick={() => setRange(r)}>
              {rangeLabel(t, r)}
            </button>
          ))}
        </div>
      </fieldset>

      {all === null ? <p className="h-note">{t("正在打开…")}</p> : null}
      {all !== null && !inRange.length ? <p className="h-note">{t("这段时间内暂无数据")}</p> : null}

      {inRange.length ? (
        <>
          <section className="h-card" aria-label={t("常规数据")}>
            <h2>{t("常规数据")}</h2>
            {GROUPS.filter((g) => !g.sensitive).map((g) => group(g.key))}
          </section>
          <section className="h-card" aria-label={t("敏感数据")}>
            <h2>{t("敏感数据")}</h2>
            <p className="h-help">{t("默认不导出，需要时再勾选")}</p>
            {GROUPS.filter((g) => g.sensitive).map((g) => group(g.key))}
            <label className="h-share-g">
              <input type="checkbox" checked={basic} onChange={() => setBasic(!basic)} />
              <span>{t("基本信息（性别、出生年月）")}</span>
            </label>
            {basic ? (
              <div className="h-form-in">
                <fieldset className="h-seg">
                  <legend>{t("性别")}</legend>
                  {[t("男"), t("女")].map((s) => (
                    <Button key={s} variant={sex === s ? "primary" : "secondary"} aria-pressed={sex === s} onClick={() => setSex(s)}>
                      {s}
                    </Button>
                  ))}
                </fieldset>
                <Input label={t("出生年月")} type="month" value={birth} onChange={(e) => setBirth(e.target.value)} />
                <p className="h-m">{t("只用于这一次导出，不保存")}</p>
              </div>
            ) : null}
          </section>
          <label className="h-share-g">
            <input type="checkbox" checked={dateOnly} onChange={() => setDateOnly(!dateOnly)} />
            <span>{t("只保留日期，不带具体时刻")}</span>
          </label>
          {/* 导出键灰着要说为什么 */}
          {rows.length > 0 && !basicReady ? <p className="h-m">{t("选好性别和出生年月才能导出")}</p> : null}
          <Confirm
            trigger={
              <Button variant="primary" disabled={!ready}>
                {t("导出 {n, number} 条", { n: rows.length })}
              </Button>
            }
            title={t("导出明文文件？")}
            description={warn.join("；")}
            cancelLabel={t("取消")}
            actionLabel={t("导出")}
            onAction={doExport}
          />
        </>
      ) : null}
    </div>
  );
}
