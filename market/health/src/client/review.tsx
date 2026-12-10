import { domain, fmt } from "@pol/locale/words";
import { Button } from "@pol/ui-kit/button";
import { CircleCheck, LoaderCircle } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { MetricHit, ReviewItem } from "./db/handlers.ts";
import type { Deps } from "./deps.ts";
import { Notice } from "./home.tsx";
import type { ResultCandidates } from "./lib/health/db/ingest.ts";
import type { OcrCandidates } from "./lib/health/db/ocr.ts";
import { unitLabel } from "./model.ts";
import { lineCode, metricName } from "./names.ts";
import { OcrCard } from "./ocr/review-ocr.tsx";
import { Confirm, MetricPicker, TopBar, UnitChoice, useLive } from "./parts.tsx";
import { duplicateLines, initLines, type LineState, lineName, reviewReady, reviewRows, unitOf } from "./review-form.ts";

const t = domain("health");

const isResult = (c: ReviewItem["candidates"]): c is ResultCandidates => c?.kind === "result";
const isOcr = (c: ReviewItem["candidates"]): c is OcrCandidates => c?.kind === "ocr";

function Card({ deps, item, known, done }: { deps: Deps; item: ReviewItem; known: Map<string, MetricHit>; done: () => void }) {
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
      await deps.db.rpc.confirmReview({ importId: item.importId, rows: reviewRows(c, lines), strict: true });
      done();
    } catch {
      deps.shell.toast(t("Couldn’t save. Try again, and reload the page if it keeps failing."), true);
      setBusy(false);
    }
  };
  const discard = async () => {
    setBusy(true);
    try {
      await deps.db.rpc.discardReview({ importId: item.importId });
      done();
    } catch {
      deps.shell.toast(t("Couldn’t finish. Try again."), true);
      setBusy(false);
    }
  };

  return (
    <article className="h-card">
      <h2>
        {item.connector === "lab" ? t("Testing room") : item.connector === "staff" ? t("Manual entry") : t("Sleep Room")} {item.externalId}{" "}
        · {fmt.date(c.at)}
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
                  <div className="h-n">{s.metric ? metricName(s.metric.code, s.metric.name) : lineName(l.code) || t("Unmatched item")}</div>
                  <div className="h-m">
                    {l.v === null ? "–" : typeof l.v === "number" ? fmt.number(l.v, { maximumFractionDigits: 6 }) : l.v}
                    {l.u ? ` ${l.u}` : ""}
                    {lineCode(l.code) ? ` · ${lineCode(l.code)}` : ""}
                  </div>
                </div>
                <Button variant="ghost" aria-pressed={s.skip} onClick={() => set(i, { skip: !s.skip })}>
                  {s.skip ? t("Restore") : t("Skip")}
                </Button>
              </div>
              {!s.skip && s.metric && known.get(l.code) !== s.metric ? (
                <Button variant="ghost" onClick={() => set(i, { metric: null, unit: null })}>
                  {t("Change", { $ctx: "import review row" })}
                </Button>
              ) : null}
              {!s.skip && !s.metric ? (
                open === i ? (
                  <MetricPicker
                    db={deps.db}
                    label={t("Metric")}
                    onPick={(m) => {
                      set(i, { metric: m, unit: unitOf(m, l.u) });
                      setOpen(null);
                    }}
                  />
                ) : (
                  <Button onClick={() => setOpen(i)}>{t("Choose Metric")}</Button>
                )
              ) : null}
              {!s.skip &&
              s.metric &&
              s.metric.agg !== "none" &&
              s.metric.agg !== "interval" &&
              (unitsOf.length > 1 || (unitsOf.length === 1 && s.unit === null)) ? (
                <UnitChoice units={unitsOf} value={s.unit} onChange={(u) => set(i, { unit: u })} label={t("Unit (required)")} />
              ) : null}
              {!s.skip && s.metric && unitsOf.length === 1 && s.unit === null && l.u ? (
                <p className="h-warn">
                  {t("The report shows the unit {unit}, which differs from this metric’s unit. Check the report and choose a unit.", {
                    unit: l.u,
                  })}
                </p>
              ) : null}
              {!s.skip && s.metric && unitsOf.length === 1 && s.unit !== null && s.metric.unit ? (
                <p className="h-m">{unitLabel(s.metric.unit)}</p>
              ) : null}
            </li>
          );
        })}
      </ul>
      {dup.length ? (
        <p className="h-warn">
          {t("{names} match the same metric. Choose a different metric or skip one of them.", { names: [...new Set(dup)].join("、") })}
        </p>
      ) : null}
      {!ready && !dup.length ? <p className="h-warn">{t("Choose a metric and unit for each item, or skip it.")}</p> : null}
      <div className="h-actions">
        <Button variant="primary" disabled={!ready || busy} aria-busy={busy} onClick={() => void confirm()}>
          {busy ? <LoaderCircle className="h-turn" aria-hidden="true" /> : null}
          {busy ? t("Saving…") : t("Confirm")}
        </Button>
        <Confirm
          trigger={
            <Button variant="danger" disabled={busy}>
              {t("Discard")}
            </Button>
          }
          title={t("Discard this result?")}
          description={t("Discarded results can’t be restored.", { $key: true })}
          cancelLabel={t("Cancel")}
          actionLabel={t("Discard")}
          danger
          onAction={() => void discard()}
        />
      </div>
    </article>
  );
}

export function Review({ deps, back, changed }: { deps: Deps; back: () => void; changed: () => void }) {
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
  const ready = useLive().useDb((x) => x.state === "ready");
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
      <TopBar title={t("To Confirm")} back="page" onBack={back} />
      {failed ? (
        <Notice
          title={t("Can’t read the data.")}
          body={t("Try again. If it still doesn’t work, refresh the page.")}
          action={<Button onClick={reload}>{t("Try Again")}</Button>}
        />
      ) : items === null ? (
        <p className="h-note">{t("Opening…")}</p>
      ) : null}
      {items?.length ? <p className="h-help">{t("Data appears on the dashboard after you confirm it.")}</p> : null}
      {items && !items.length ? (
        <div className="h-hold">
          <span className="h-hold-ico" aria-hidden="true">
            <CircleCheck />
          </span>
          <p className="h-hold-t">{t("Nothing to confirm")}</p>
        </div>
      ) : null}
      {items?.map((it) =>
        isOcr(it.candidates) ? (
          <OcrCard
            key={it.importId}
            deps={deps}
            item={it}
            known={known}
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
