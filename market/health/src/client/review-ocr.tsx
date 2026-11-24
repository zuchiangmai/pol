/* 化验单拍照的待确认卡（2026-11-18 用户嫌原来的太复杂，改成「只露出要处理的」）：
     顶上是检验日期和一句摘要；
     「需要你处理」只列打开时没对上的几项，每项一行，点开才出选择（候选、新建、搜索、略过），一次只开一项；
     自动对上的收成一行「已对上 N 项」，点开可查看、更改；
     底下一个大按钮「保存 N 项」：没处理的自动略过、不保存（错配比漏配严重，略过不会配错）。 */

import { fmt } from "@pol/locale/words";
import { Button } from "@pol/ui-kit/button";
import { Input } from "@pol/ui-kit/input";
import { Check, ChevronDown, ChevronRight } from "lucide-react";
import { useState } from "react";
import type { MetricHit, ReviewItem } from "./db/handlers.ts";
import type { Deps } from "./deps.ts";
import type { T } from "./face.ts";
import type { OcrCandidates, OcrItem } from "./lib/health/db/ocr.ts";
import { unitLabel } from "./model.ts";
import { metricName } from "./names.ts";
import {
  dayToMs,
  duplicateTargets,
  freshFor,
  initOcr,
  lineReady,
  msToDay,
  type OcrLineState,
  ocrAliases,
  ocrNewMetrics,
  ocrRows,
  ocrSave,
  unitFor,
} from "./ocr-review-form.ts";
import { Confirm, MetricPicker, UnitChoice } from "./parts.tsx";

/** confirmReview 抛的 conflict：取出撞上的指标代码；别的错误返回 null */
export function conflictCodes(e: unknown): string[] | null {
  if ((e as { code?: unknown } | null)?.code !== "conflict") return null;
  const msg = e instanceof Error ? e.message : "";
  try {
    const v = JSON.parse(msg.slice(msg.indexOf(":") + 1));
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

export function OcrCard({
  deps,
  item,
  known,
  done,
  t,
}: {
  deps: Deps;
  item: ReviewItem;
  known: Map<string, MetricHit>;
  done: () => void;
  t: T;
}) {
  const c = item.candidates as OcrCandidates;
  const [day, setDay] = useState(() => (c.dated === false ? "" : msToDay(c.at)));
  const [lines, setLines] = useState<OcrLineState[]>(() => initOcr(c, known));
  /* 哪几项要用户处理：按打开时定下，处理完也留在原处（打勾），不跳来跳去 */
  const [todo] = useState<number[]>(() => c.items.flatMap((it, i) => (lineReady(it, lines[i] as OcrLineState) ? [] : [i])));
  const auto = c.items.map((_, i) => i).filter((i) => !todo.includes(i));
  const [open, setOpen] = useState<number | null>(null);
  const [showAuto, setShowAuto] = useState(false);
  const [busy, setBusy] = useState(false);
  const set = (i: number, patch: Partial<OcrLineState>) => setLines((ls) => ls.map((l, k) => (k === i ? { ...l, ...patch } : l)));
  const at = dayToMs(day);
  const save = ocrSave(c, lines);
  const dup = duplicateTargets(c, save.states);
  const [clash, setClash] = useState<string[]>([]);
  /* 撞上的行：会保存、仍对着那些指标的 */
  const clashNames = c.items.filter((_, i) => {
    const s = save.states[i];
    const code = s && !s.skip ? (s.fresh?.code ?? s.metric?.code) : undefined;
    return !!code && clash.includes(code);
  });

  const confirm = async () => {
    if (at === null) return;
    setBusy(true);
    try {
      await deps.db.rpc.confirmReview({
        importId: item.importId,
        rows: ocrRows(c, save.states, at),
        text: c.text,
        aliases: ocrAliases(c, save.states),
        newMetrics: ocrNewMetrics(save.states),
        strict: true,
        noOverwrite: true,
      });
      done();
    } catch (e) {
      /* 同一天的另一张化验单已经有这几个指标的值：不覆盖，请用户略过（数据流分析 2026-11-16，用户选 A） */
      const codes = conflictCodes(e);
      if (codes) {
        setClash(codes);
        deps.shell.toast(t("这一天已有其中几项的值"), true);
      } else deps.shell.toast(t("保存失败"), true);
      setBusy(false);
    }
  };
  const discard = async () => {
    try {
      await deps.db.rpc.discardReview({ importId: item.importId });
      done();
    } catch {
      deps.shell.toast(t("操作失败"), true);
    }
  };

  const row = (i: number) => (
    <OcrLine
      key={i}
      deps={deps}
      it={c.items[i] as OcrItem}
      s={lines[i] as OcrLineState}
      known={known}
      open={open === i}
      toggle={() => setOpen(open === i ? null : i)}
      set={(patch) => {
        set(i, patch);
        setClash([]);
      }}
      close={() => setOpen(null)}
      t={t}
    />
  );

  return (
    <article className="h-card h-ocr">
      <h2>{t("化验单")}</h2>
      <Input
        label={t("检验日期")}
        type="date"
        value={day}
        onChange={(e) => {
          setDay(e.target.value);
          setClash([]);
        }}
      />
      <p className="h-help">
        {todo.length
          ? t("共 {n, number} 项，已自动匹配 {k, number} 项", { n: c.items.length, k: auto.length })
          : t("共 {n, number} 项，已全部自动匹配，保存前请对照原件核对", { n: c.items.length })}
      </p>

      {todo.length ? (
        <section className="h-ocr-g" aria-label={t("需要你处理")}>
          <h3>{t("需要你处理（{n, number}）", { n: todo.length })}</h3>
          <ul className="h-ocr-l">{todo.map(row)}</ul>
        </section>
      ) : null}

      {auto.length ? (
        <section className="h-ocr-g" aria-label={t("已匹配")}>
          <Button variant="ghost" className="h-ocr-more" aria-expanded={showAuto} onClick={() => setShowAuto(!showAuto)}>
            <span>{t("已匹配 {n, number} 项", { n: auto.length })}</span>
            <ChevronDown aria-hidden="true" data-open={showAuto || undefined} />
          </Button>
          {showAuto ? <ul className="h-ocr-l">{auto.map(row)}</ul> : null}
        </section>
      ) : null}

      {at === null ? <p className="h-warn">{t("请先填写检验日期")}</p> : null}
      {clashNames.length ? (
        <p className="h-warn">
          {t("{names}在这一天已有记录，请略过或修改日期", {
            names: clashNames.map((x) => (x.panel ? `${x.panel}/${x.name}` : x.name)).join("、"),
          })}
        </p>
      ) : null}
      {dup.length ? (
        <p className="h-warn">{t("{names}对应了同一个指标，请改选或略过其中一项", { names: [...new Set(dup)].join("、") })}</p>
      ) : null}

      <div className="h-ocr-go">
        <Button variant="primary" disabled={at === null || !save.ok || busy || clashNames.length > 0} onClick={() => void confirm()}>
          {t("保存 {n, number} 项", { n: save.count })}
        </Button>
        {save.left ? <p className="h-m">{t("{n, number} 项未处理，不会保存", { n: save.left })}</p> : null}
        <Confirm
          trigger={<Button variant="ghost">{t("丢弃此化验单")}</Button>}
          title={t("丢弃此结果？")}
          description={t("丢弃后无法恢复", { $key: true })}
          cancelLabel={t("取消")}
          actionLabel={t("丢弃")}
          danger
          onAction={() => void discard()}
        />
      </div>
    </article>
  );
}

/** 印的数值：比较符、数值、单位；高低箭头 */
function printed(it: OcrItem): string {
  const v = typeof it.v === "number" ? fmt.number(it.v, { maximumFractionDigits: 6 }) : it.v;
  return `${it.cmp ? `${it.cmp === "<=" ? "≤" : it.cmp === ">=" ? "≥" : it.cmp} ` : ""}${v}${it.unit ? ` ${it.unit}` : ""}${it.flag ? ` ${it.flag === "H" ? "↑" : "↓"}` : ""}`;
}

/** 一项：一行（印的名称、数值；右边是对上了什么或「待处理」），点开才出选择 */
function OcrLine(p: {
  deps: Deps;
  it: OcrItem;
  s: OcrLineState;
  known: Map<string, MetricHit>;
  open: boolean;
  toggle: () => void;
  set: (patch: Partial<OcrLineState>) => void;
  close: () => void;
  t: T;
}) {
  const { it, s, t } = p;
  const ready = lineReady(it, s);
  const target = s.fresh ? s.fresh.name : s.metric ? metricName(t, s.metric.code, s.metric.name) : null;
  const status = s.skip ? t("已略过") : ready && target ? target : t("待处理");
  const unitsOf = s.metric?.units ?? [];
  const needUnit =
    !s.skip &&
    !!s.metric &&
    s.metric.agg !== "none" &&
    s.metric.agg !== "interval" &&
    (unitsOf.length > 1 || (unitsOf.length === 1 && s.unit === null));
  /* 选了指标：不用再选单位就收起 */
  const pick = (m: MetricHit) => {
    const unit = unitFor(m, it.unit);
    p.set({ metric: m, unit, fresh: null, skip: false });
    if (unit !== null || m.units.length === 0 || m.agg === "none") p.close();
  };
  return (
    <li className="h-ocr-i" data-state={s.skip ? "skip" : ready ? "ok" : "todo"}>
      <button type="button" className="h-ocr-row" aria-expanded={p.open} onClick={p.toggle}>
        <span className="h-ocr-n">
          <b>{it.name}</b>
          <small>
            {printed(it)}
            {it.panel ? ` · ${it.panel}` : ""}
          </small>
        </span>
        <span className="h-ocr-s">
          {ready && !s.skip ? <Check aria-hidden="true" /> : null}
          {status}
        </span>
        <ChevronRight aria-hidden="true" data-open={p.open || undefined} />
      </button>
      {p.open ? (
        <div className="h-ocr-ed">
          {it.ref ? <p className="h-m">{t("参考 {range}", { range: it.ref })}</p> : null}
          {!s.skip && (s.metric || s.fresh) ? (
            <div className="h-chosen">
              <span>{s.fresh ? t("新建指标：{name}", { name: s.fresh.name }) : target}</span>
              <Button variant="ghost" onClick={() => p.set({ metric: null, unit: null, fresh: null })}>
                {t("更改")}
              </Button>
            </div>
          ) : null}
          {!s.skip && !s.metric && !s.fresh ? (
            <Choices
              deps={p.deps}
              it={it}
              known={p.known}
              pick={pick}
              fresh={() => {
                p.set({ fresh: freshFor(it), metric: null, unit: null });
                p.close();
              }}
              t={t}
            />
          ) : null}
          {needUnit && s.metric ? (
            <UnitChoice
              units={unitsOf}
              value={s.unit}
              onChange={(u) => {
                p.set({ unit: u });
                p.close();
              }}
              label={t("单位（必选）")}
              t={t}
            />
          ) : null}
          {needUnit && unitsOf.length === 1 && it.unit ? (
            <p className="h-warn">{t("印的单位是 {unit}，与该指标不同，请对照原件选择", { unit: it.unit })}</p>
          ) : null}
          {!s.skip && s.metric && typeof it.v === "string" && s.metric.agg !== "none" ? (
            <p className="h-warn">{t("文字结果只能对应文本型指标")}</p>
          ) : null}
          <Button
            variant="ghost"
            className="h-ocr-skip"
            onClick={() => {
              p.set({ skip: !s.skip });
              p.close();
            }}
          >
            {s.skip ? t("恢复这一项") : t("略过这一项")}
          </Button>
        </div>
      ) : null}
    </li>
  );
}

/** 没对上时的选择：最多三个候选，新建，搜索其他 */
function Choices({
  deps,
  it,
  known,
  pick,
  fresh,
  t,
}: {
  deps: Deps;
  it: OcrItem;
  known: Map<string, MetricHit>;
  pick: (m: MetricHit) => void;
  fresh: () => void;
  t: T;
}) {
  const [search, setSearch] = useState(false);
  const sugg = (it.suggest ?? []).flatMap((g) => (known.get(g.code) ? [known.get(g.code) as MetricHit] : [])).slice(0, 3);
  return (
    <div className="h-sugg">
      {sugg.length ? <p className="h-m">{t("候选")}</p> : null}
      {sugg.map((m) => (
        <Button key={m.code} variant="secondary" className="h-sugg-b" onClick={() => pick(m)}>
          <span>{metricName(t, m.code, m.name)}</span>
          <small>{m.units[0] ? unitLabel(m.units[0]) : ""}</small>
        </Button>
      ))}
      {search ? (
        <MetricPicker db={deps.db} label={t("指标")} onPick={pick} t={t} />
      ) : (
        <div className="h-actions">
          <Button variant="ghost" onClick={() => setSearch(true)}>
            {t("搜索其他指标")}
          </Button>
          <Button variant="ghost" onClick={fresh}>
            {t("新建指标")}
          </Button>
        </div>
      )}
    </div>
  );
}
