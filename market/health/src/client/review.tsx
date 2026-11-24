/* 待确认：检测结果里不认得的指标或单位整份先到这里（协议 2.3 第 4 步），用户逐行对上指标、选单位或略过，确认后才写入、才可见。
   丢弃是擦除，同一份以后不再收（id 留墓碑），要先弹确认。 */

import { fmt } from "@pol/locale/words";
import { Button } from "@pol/ui-kit/button";
import { CircleCheck } from "lucide-react";
import { useState } from "react";
import type { MetricHit, ReviewItem } from "./db/handlers.ts";
import type { HealthKit, T } from "./face.ts";
import { Notice } from "./home.tsx";
import type { ResultCandidates } from "./lib/health/db/ingest.ts";
import type { OcrCandidates } from "./lib/health/db/ocr.ts";
import { unitLabel } from "./model.ts";
import { metricName } from "./names.ts";
import { Confirm, MetricPicker, TopBar, UnitChoice } from "./parts.tsx";
import { duplicateLines, initLines, type LineState, reviewReady, reviewRows, unitOf } from "./review-form.ts";
import { OcrCard } from "./review-ocr.tsx";

const isOcr = (c: ReviewItem["candidates"]): c is OcrCandidates => c?.kind === "ocr";

function Card({ k, item, known, t }: { k: HealthKit; item: ReviewItem; known: ReadonlyMap<string, MetricHit>; t: T }) {
  const c = item.candidates as ResultCandidates;
  const [lines, setLines] = useState<LineState[]>(() => initLines(c, known));
  const [open, setOpen] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (i: number, patch: Partial<LineState>) => setLines((ls) => ls.map((l, idx) => (idx === i ? { ...l, ...patch } : l)));
  const ready = reviewReady(c, lines);
  const dup = duplicateLines(c, lines);

  const confirm = async () => {
    setBusy(true);
    try {
      /* strict：有一行被拒收就整个回滚、留在待确认，不能一边显示保存成功一边丢行 */
      await k.a.confirmReview({ importId: item.importId, rows: reviewRows(c, lines), strict: true });
    } catch {
      k.a.toast(t("保存失败"), true);
      setBusy(false);
    }
  };
  const discard = async () => {
    try {
      await k.a.discardReview(item.importId);
    } catch {
      k.a.toast(t("操作失败"), true);
    }
  };

  return (
    <article className="h-card">
      <h2>
        {item.connector === "lab" ? t("检测室") : item.connector === "staff" ? t("人工录入") : t("睡眠屋")} {item.externalId} ·{" "}
        {fmt.date(c.at)}
      </h2>
      <ul className="h-lines">
        {c.lines.map((l, i) => {
          const s = lines[i] as LineState;
          const unitsOf = s.metric?.units ?? [];
          return (
            // biome-ignore lint/suspicious/noArrayIndexKey: 行没有别的身份，顺序固定
            <li key={i} className="h-line" data-skip={s.skip || undefined}>
              <div className="h-line-h">
                <div>
                  <div className="h-n">{s.metric ? metricName(t, s.metric.code, s.metric.name) : l.code}</div>
                  <div className="h-m">
                    {l.v === null ? "–" : typeof l.v === "number" ? fmt.number(l.v, { maximumFractionDigits: 6 }) : l.v}
                    {l.u ? ` ${l.u}` : ""} · {l.code}
                  </div>
                </div>
                <Button variant="ghost" aria-pressed={s.skip} onClick={() => set(i, { skip: !s.skip })}>
                  {s.skip ? t("恢复") : t("略过")}
                </Button>
              </div>
              {!s.skip && s.metric && known.get(l.code)?.code !== s.metric.code ? (
                <Button variant="ghost" onClick={() => set(i, { metric: null, unit: null })}>
                  {t("更换")}
                </Button>
              ) : null}
              {!s.skip && !s.metric ? (
                open === i ? (
                  <MetricPicker
                    k={k}
                    label={t("指标")}
                    t={t}
                    onPick={(m) => {
                      set(i, { metric: m, unit: unitOf(m, l.u) });
                      setOpen(null);
                    }}
                  />
                ) : (
                  <Button onClick={() => setOpen(i)}>{t("选择指标")}</Button>
                )
              ) : null}
              {!s.skip &&
              s.metric &&
              s.metric.agg !== "none" &&
              s.metric.agg !== "interval" &&
              (unitsOf.length > 1 || (unitsOf.length === 1 && s.unit === null)) ? (
                <UnitChoice units={unitsOf} value={s.unit} onChange={(u) => set(i, { unit: u })} label={t("单位（必选）")} t={t} />
              ) : null}
              {!s.skip && s.metric && unitsOf.length === 1 && s.unit === null && l.u ? (
                <p className="h-warn">{t("印的单位是 {unit}，与该指标不同，请对照原件选择", { unit: l.u })}</p>
              ) : null}
              {!s.skip && s.metric && unitsOf.length === 1 && s.unit !== null && s.metric.unit ? (
                <p className="h-m">{unitLabel(s.metric.unit)}</p>
              ) : null}
            </li>
          );
        })}
      </ul>
      {dup.length ? (
        <p className="h-warn">{t("{names}对应了同一个指标，请改选或略过其中一项", { names: [...new Set(dup)].join("、") })}</p>
      ) : null}
      {!ready && !dup.length ? <p className="h-warn">{t("请先为每一项选择指标和单位，或略过")}</p> : null}
      <div className="h-actions">
        <Button variant="primary" disabled={!ready || busy} onClick={() => void confirm()}>
          {t("确认")}
        </Button>
        <Confirm
          trigger={<Button variant="danger">{t("丢弃")}</Button>}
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

export function Review({ k, back, t }: { k: HealthKit; back: () => void; t: T }) {
  const { items, known, failed } = k.useReview((x) => x);

  return (
    <div className="h-page h-review">
      <TopBar title={t("待确认")} back="page" onBack={back} t={t} />
      {failed ? (
        <Notice
          title={t("无法读取数据")}
          body={t("请重试，仍失败时请刷新页面")}
          action={<Button onClick={() => void k.a.reloadReview()}>{t("重试")}</Button>}
        />
      ) : items === null ? (
        <p className="h-note">{t("正在打开…")}</p>
      ) : null}
      {items?.length ? <p className="h-help">{t("确认后才会显示在看板上")}</p> : null}
      {items && !items.length ? (
        <div className="h-hold">
          <span className="h-hold-ico" aria-hidden="true">
            <CircleCheck />
          </span>
          <p className="h-hold-t">{t("没有待确认的数据")}</p>
        </div>
      ) : null}
      {items?.map((it) =>
        isOcr(it.candidates) ? (
          <OcrCard key={it.importId} k={k} item={it} known={known} t={t} />
        ) : (
          <Card key={it.importId} k={k} item={it} known={known} t={t} />
        ),
      )}
    </div>
  );
}
