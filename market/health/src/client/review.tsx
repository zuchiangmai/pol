/* 待确认：检测结果里不认得的指标或单位整份先到这里（协议 2.3 第 4 步），用户逐行对上指标、选单位或略过，确认后才写入、才可见。
   丢弃是擦除，同一份以后不再收（id 留墓碑），要先弹确认。 */

import { fmt } from "@pol/locale/words";
import { Button } from "@pol/ui-kit/button";
import { CircleCheck } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { MetricHit, ReviewItem } from "./db/handlers.ts";
import type { Deps } from "./deps.ts";
import type { T } from "./face.ts";
import { Notice } from "./home.tsx";
import type { ResultCandidates } from "./lib/health/db/ingest.ts";
import type { OcrCandidates } from "./lib/health/db/ocr.ts";
import { unitLabel } from "./model.ts";
import { metricName } from "./names.ts";
import { Confirm, MetricPicker, TopBar, UnitChoice, useLive } from "./parts.tsx";
import { duplicateLines, initLines, type LineState, reviewReady, reviewRows, unitOf } from "./review-form.ts";
import { OcrCard } from "./review-ocr.tsx";

const isResult = (c: ReviewItem["candidates"]): c is ResultCandidates => c?.kind === "result";
const isOcr = (c: ReviewItem["candidates"]): c is OcrCandidates => c?.kind === "ocr";

function Card({ deps, item, known, done, t }: { deps: Deps; item: ReviewItem; known: Map<string, MetricHit>; done: () => void; t: T }) {
  const c = item.candidates as ResultCandidates;
  const [lines, setLines] = useState<LineState[]>(() => initLines(c, known));
  const [open, setOpen] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (i: number, patch: Partial<LineState>) => setLines((ls) => ls.map((l, k) => (k === i ? { ...l, ...patch } : l)));
  const ready = reviewReady(c, lines);
  const dup = duplicateLines(c, lines);

  const confirm = async () => {
    setBusy(true);
    try {
      /* strict：有一行被拒收就整个回滚、留在待确认，不能一边显示保存成功一边丢行 */
      await deps.db.rpc.confirmReview({ importId: item.importId, rows: reviewRows(c, lines), strict: true });
      done();
    } catch {
      deps.shell.toast(t("保存失败"), true);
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
              {!s.skip && s.metric && known.get(l.code) !== s.metric ? (
                <Button variant="ghost" onClick={() => set(i, { metric: null, unit: null })}>
                  {t("更换")}
                </Button>
              ) : null}
              {!s.skip && !s.metric ? (
                open === i ? (
                  <MetricPicker
                    db={deps.db}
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

export function Review({ deps, back, changed, t }: { deps: Deps; back: () => void; changed: () => void; t: T }) {
  const [items, setItems] = useState<ReviewItem[] | null>(null);
  const [known, setKnown] = useState<Map<string, MetricHit>>(new Map());
  const [failed, setFailed] = useState(false);
  const load = useCallback(async () => {
    const list = (await deps.db.rpc.reviews()).filter((i) => isResult(i.candidates) || isOcr(i.candidates));
    const codes = list.flatMap((i) =>
      isOcr(i.candidates)
        ? i.candidates.items.flatMap((x) => [...(x.code ? [x.code] : []), ...(x.suggest ?? []).map((g) => g.code)])
        : (i.candidates as ResultCandidates).lines.map((l) => l.code),
    );
    const hits = codes.length ? await deps.db.rpc.metricsByCode({ codes }) : [];
    return { list, hits };
  }, [deps]);
  /* 库还没开好就 rpc 会被拒、结果悄悄丢掉（直接打开 /health/review 时会这样）：等就绪再取 */
  const ready = useLive().useDb((x) => x.state === "ready");
  /* 读不出来要说，不能空白一片 */
  /* 只认最后一次读的结果（连按重试时早发的晚回来不算），离开页面后也不再动 */
  const seq = useRef(0);
  useEffect(
    () => () => {
      seq.current = -1;
    },
    [],
  );
  const reload = useCallback(() => {
    const n = ++seq.current;
    setFailed(false);
    load().then(
      ({ list, hits }) => {
        if (n !== seq.current) return;
        setKnown(new Map(hits.map((m) => [m.code, m])));
        setItems(list);
      },
      () => {
        /* 读不出来：旧的列表不再摆着（刚处理的那张还在上面，再点只会出错） */
        if (n !== seq.current) return;
        setFailed(true);
        setItems(null);
      },
    );
  }, [load]);
  useEffect(() => {
    if (ready) reload();
  }, [reload, ready]);

  return (
    <div className="h-page h-review">
      <TopBar title={t("待确认")} back="page" onBack={back} t={t} />
      {failed ? (
        <Notice title={t("无法读取数据")} body={t("请重试，仍失败时请刷新页面")} action={<Button onClick={reload}>{t("重试")}</Button>} />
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
          <OcrCard
            key={it.importId}
            deps={deps}
            item={it}
            known={known}
            t={t}
            done={() => {
              changed();
              reload();
            }}
          />
        ) : (
          <Card
            key={it.importId}
            deps={deps}
            item={it}
            known={known}
            t={t}
            done={() => {
              changed();
              reload();
            }}
          />
        ),
      )}
    </div>
  );
}
