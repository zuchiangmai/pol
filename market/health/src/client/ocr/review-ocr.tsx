import { domain, fmt } from "@pol/locale/words";
import { Button } from "@pol/ui-kit/button";
import { Input } from "@pol/ui-kit/input";
import { Check, ChevronDown, ChevronRight, LoaderCircle } from "lucide-react";
import { useState } from "react";
import type { MetricHit, ReviewItem } from "../db/handlers.ts";
import type { Deps } from "../deps.ts";
import { newMetricOf, type OcrCandidates, type OcrItem } from "../lib/health/db/ocr.ts";
import { dimensionless } from "../lib/health/ocr/loinc.ts";
import { MetricPicker, UnitChoice } from "../metric-picker.tsx";
import { unitLabel } from "../model.ts";
import { metricName } from "../names.ts";
import { Confirm } from "../parts.tsx";
import { isNumeric } from "../review-form.ts";
import {
  dayToMs,
  duplicateTargets,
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

const t = domain("health");

function rejectedText(e: unknown): string | null {
  const code = (e as { code?: unknown } | null)?.code;
  if (code === "conflict") return t("This report already saved a result to one of these metrics; pick another or skip it");
  if (code !== "rejected") return null;
  const msg = e instanceof Error ? e.message : "";
  let by: Record<string, unknown> = {};
  try {
    const v: unknown = JSON.parse(msg.slice(msg.indexOf(":") + 1));
    if (v && typeof v === "object") by = { ...v };
  } catch {
    return t("Some results couldn't be saved; check their units and values");
  }
  const why: Record<string, string> = {
    metric: t("metric not found"),
    unit: t("unit can't be converted"),
    value: t("value out of range"),
    time: t("test date is invalid"),
  };
  const parts = Object.entries(by).flatMap(([k, n]) => (typeof n === "number" && why[k] ? [t("{why}: {n}", { why: why[k], n })] : []));
  return parts.length
    ? t("Couldn't save: {why}", { why: fmt.list(parts, "unit") })
    : t("Some results couldn't be saved; check their units and values");
}

export function OcrCard({ deps, item, known, done }: { deps: Deps; item: ReviewItem; known: Map<string, MetricHit>; done: () => void }) {
  const c = item.candidates as OcrCandidates;
  const [day, setDay] = useState(() => (c.dated === false ? "" : msToDay(c.at)));
  const [lines, setLines] = useState<OcrLineState[]>(() => initOcr(c, known));
  const [todo] = useState<number[]>(() =>
    c.items.flatMap((it, i) => (lineReady(it, lines[i] as OcrLineState) && !it.unverified && !it.guess ? [] : [i])),
  );
  const auto = c.items.map((_, i) => i).filter((i) => !todo.includes(i));
  const [open, setOpen] = useState<number | null>(null);
  const [showAuto, setShowAuto] = useState(false);
  const [busy, setBusy] = useState(false);
  const set = (i: number, patch: Partial<OcrLineState>) => setLines((ls) => ls.map((l, k) => (k === i ? { ...l, ...patch } : l)));
  const today = msToDay(deps.now());
  const at = day > today ? null : dayToMs(day);
  const save = ocrSave(c, lines);
  const dup = duplicateTargets(c, save.states);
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
      deps.shell.toast(rejectedText(e) ?? t("Couldn’t save. Try again, and reload the page if it keeps failing."), true);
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

  const row = (i: number) => (
    <OcrLine
      key={i}
      deps={deps}
      it={c.items[i] as OcrItem}
      s={lines[i] as OcrLineState}
      known={known}
      open={open === i}
      toggle={() => setOpen(open === i ? null : i)}
      set={(patch) => set(i, patch)}
      close={() => setOpen(null)}
    />
  );

  return (
    <article className="h-card h-ocr">
      <h2>{t("Lab Report")}</h2>
      <Input label={t("Test date")} type="date" max={today} value={day} onChange={(e) => setDay(e.target.value)} />
      <p className="h-help">
        {todo.length
          ? t("{n, plural, one {# item} other {# items}}, {k, number} matched automatically", { n: c.items.length, k: auto.length })
          : t("{n, plural, one {# item} other {# items}}, all matched automatically. Check them against the report before saving.", {
              n: c.items.length,
            })}
      </p>

      {todo.length ? (
        <section className="h-ocr-g" aria-label={t("Needs Your Attention")}>
          <h3>{t("Needs Your Attention ({n, number})", { n: todo.length })}</h3>
          <ul className="h-ocr-l">{todo.map(row)}</ul>
        </section>
      ) : null}

      {auto.length ? (
        <section className="h-ocr-g" aria-label={t("Matched")}>
          <Button variant="ghost" className="h-ocr-more" aria-expanded={showAuto} onClick={() => setShowAuto(!showAuto)}>
            <span>{t("Matched {n, plural, one {# item} other {# items}}", { n: auto.length })}</span>
            <ChevronDown aria-hidden="true" data-open={showAuto || undefined} />
          </Button>
          {showAuto ? <ul className="h-ocr-l">{auto.map(row)}</ul> : null}
        </section>
      ) : null}

      {at === null ? (
        <p className="h-warn">{day > today ? t("The test date can’t be after today.") : t("Enter the test date first.")}</p>
      ) : null}
      {dup.length ? (
        <p className="h-warn">
          {t("{names} match the same metric. Choose a different metric or skip one of them.", { names: fmt.list([...new Set(dup)]) })}
        </p>
      ) : null}

      <div className="h-ocr-go">
        <Button variant="primary" disabled={at === null || !save.ok || busy} aria-busy={busy} onClick={() => void confirm()}>
          {busy ? <LoaderCircle className="h-turn" aria-hidden="true" /> : null}
          {busy ? t("Saving…") : t("Save {n, plural, one {# Item} other {# Items}}", { n: save.count })}
        </Button>
        {save.left ? (
          <p className="h-m">{t("{n, plural, one {# item was} other {# items were}} not handled and won’t be saved.", { n: save.left })}</p>
        ) : null}
        <Confirm
          trigger={
            <Button variant="ghost" disabled={busy}>
              {t("Discard This Report")}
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

function printed(it: OcrItem): string {
  const v = typeof it.v === "number" ? fmt.number(it.v, { maximumFractionDigits: 6 }) : it.v;
  return `${it.cmp ? `${it.cmp === "<=" ? "≤" : it.cmp === ">=" ? "≥" : it.cmp} ` : ""}${v}${it.unit ? ` ${it.unit}` : ""}${it.flag ? ` ${it.flag === "H" ? "↑" : "↓"}` : ""}`;
}

function OcrLine(p: {
  deps: Deps;
  it: OcrItem;
  s: OcrLineState;
  known: Map<string, MetricHit>;
  open: boolean;
  toggle: () => void;
  set: (patch: Partial<OcrLineState>) => void;
  close: () => void;
}) {
  const { it, s } = p;
  const ready = lineReady(it, s);
  const target = s.fresh ? s.fresh.name : s.metric ? metricName(s.metric.code, s.metric.name) : null;
  const chosen = s.fresh ? s.fresh.unit : s.metric && isNumeric(s.metric) ? s.unit : null;
  const assumed = chosen && !it.unit.trim() && !dimensionless(chosen) ? unitLabel(chosen) : null;
  const status = s.skip ? t("Skipped") : ready && target ? (assumed ? `${target} · ${assumed}` : target) : t("To Do");
  const unitsOf = s.metric?.units ?? [];
  const needUnit = !s.skip && !!s.metric && isNumeric(s.metric) && (unitsOf.length > 1 || (unitsOf.length === 1 && s.unit === null));
  const pick = (m: MetricHit) => {
    const unit = unitFor(m, it);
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
          {it.unverified ? (
            <small className="h-warn">{t("This result wasn't found in the report's text. Check it against the original.")}</small>
          ) : null}
        </span>
        <span className="h-ocr-s">
          {ready && !s.skip ? <Check aria-hidden="true" /> : null}
          {status}
        </span>
        <ChevronRight aria-hidden="true" data-open={p.open || undefined} />
      </button>
      {p.open ? (
        <div className="h-ocr-ed">
          {it.ref ? <p className="h-m">{t("Reference {range}", { range: it.ref })}</p> : null}
          {!s.skip && (s.metric || s.fresh) ? (
            <div className="h-chosen">
              <span>{s.fresh ? t("New metric: {name}", { name: s.fresh.name }) : target}</span>
              <Button variant="ghost" onClick={() => p.set({ metric: null, unit: null, fresh: null })}>
                {t("Change")}
              </Button>
            </div>
          ) : null}
          {!s.skip && !s.metric && !s.fresh ? (
            <Choices
              deps={p.deps}
              it={it}
              known={p.known}
              pick={pick}
              fresh={() => (p.set({ fresh: newMetricOf(it), metric: null, unit: null }), p.close())}
            />
          ) : null}
          {needUnit && s.metric ? (
            <UnitChoice units={unitsOf} value={s.unit} onChange={(u) => (p.set({ unit: u }), p.close())} label={t("Unit (required)")} />
          ) : null}
          {needUnit && unitsOf.length === 1 && it.unit ? (
            <p className="h-warn">
              {t("The report shows the unit {unit}, which differs from this metric’s unit. Check the report and choose a unit.", {
                unit: it.unit,
              })}
            </p>
          ) : null}
          {!s.skip && s.metric && typeof it.v === "string" && s.metric.agg !== "none" ? (
            <p className="h-warn">{t("A text result can only match a text metric.")}</p>
          ) : null}
          <Button variant="ghost" className="h-ocr-skip" onClick={() => (p.set({ skip: !s.skip }), p.close())}>
            {s.skip ? t("Restore This Item") : t("Skip This Item")}
          </Button>
        </div>
      ) : null}
    </li>
  );
}

function Choices({
  deps,
  it,
  known,
  pick,
  fresh,
}: {
  deps: Deps;
  it: OcrItem;
  known: Map<string, MetricHit>;
  pick: (m: MetricHit) => void;
  fresh: () => void;
}) {
  const [search, setSearch] = useState(false);
  const sugg = (it.suggest ?? []).flatMap((g) => (known.get(g.code) ? [known.get(g.code) as MetricHit] : [])).slice(0, 3);
  return (
    <div className="h-sugg">
      {sugg.length ? <p className="h-m">{t("Suggestions")}</p> : null}
      {sugg.map((m) => (
        <Button key={m.code} variant="secondary" className="h-sugg-b" onClick={() => pick(m)}>
          <span>{metricName(m.code, m.name)}</span>
          <small>{m.units[0] ? unitLabel(m.units[0]) : ""}</small>
        </Button>
      ))}
      {search ? (
        <MetricPicker db={deps.db} label={t("Metric")} onPick={pick} />
      ) : (
        <div className="h-actions">
          <Button variant="ghost" onClick={() => setSearch(true)}>
            {t("Search Other Metrics")}
          </Button>
          <Button variant="ghost" onClick={fresh}>
            {t("New Metric")}
          </Button>
        </div>
      )}
    </div>
  );
}
