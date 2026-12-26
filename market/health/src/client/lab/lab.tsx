import { domain } from "@pol/locale/words";
import { Copy, FileImage, History } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { Bar, BoneCard, BoneRows, Placeholder } from "../bones.tsx";
import type { Deps } from "../deps.ts";
import { tested } from "../devices/station-time.ts";
import { HISTORY_MAX, type LatestRow } from "../lib/health/db/latest.ts";
import { type Shown, shownOf, sourceKind } from "../model.ts";
import { metricTerm, standardName, termLine } from "../names.ts";
import { copier, Failed, RowButton, TopBar } from "../parts.tsx";
import { sources, srcName } from "../source-name.ts";
import { UploadLab } from "../upload.tsx";
import { Value } from "../value.tsx";
import { daysOf, earlierOf, type LabTest, type Panel, panelsOf, pointsOf, testsOf } from "./lab-model.ts";

const t = domain("health");

const EDGE = 3;

const panelName = (p: Panel): string => {
  switch (p) {
    case "blood":
      return t("Blood count");
    case "sugar":
      return t("Blood sugar");
    case "lipid":
      return t("Cholesterol and fats");
    case "liver":
      return t("Liver and proteins");
    case "kidney":
      return t("Kidneys");
    case "thyroid":
      return t("Thyroid");
    case "heart":
      return t("Heart and inflammation");
    case "mineral":
      return t("Vitamins and minerals");
    case "clot":
      return t("Blood clotting");
    case "urine":
      return t("Urine");
    default:
      return t("Other");
  }
};

const dateOf = (r: LatestRow): string => tested(r.start_ms, r.tz_min);
const shown = (r: LatestRow): Shown => shownOf(r);
const nameOf = (r: Pick<LatestRow, "code" | "name">): string => metricTerm(r.code, r.name).local;

function StandardName({ code, name, copy }: { code: string; name: string; copy: (line: string) => void }) {
  const term = metricTerm(code, name);
  const text = standardName(term);
  return (
    <button
      type="button"
      className="h-std"
      aria-label={t("{name}. Copy all its names", { name: text ?? term.local })}
      onClick={() => copy(termLine(term))}
    >
      <span>{text ?? t("Copy name")}</span>
      <Copy aria-hidden="true" />
    </button>
  );
}

function Row({ r, copy, open, children }: { r: LatestRow; copy: (line: string) => void; open: () => void; children?: ReactNode }) {
  return (
    <li className="h-lab-r">
      <button type="button" className="h-open" onClick={open}>
        <span className="h-n">{nameOf(r)}</span>
        <span className="h-v">
          <Value s={shown(r)} lab />
        </span>
      </button>
      <StandardName code={r.code} name={r.name} copy={copy} />
      {children}
    </li>
  );
}

function Panels({ rows, row }: { rows: readonly LatestRow[]; row: (r: LatestRow) => ReactNode }) {
  return (
    <>
      {panelsOf(rows).map(({ panel, tests }) => (
        <section key={panel} className="h-sec h-lab-p" aria-label={panelName(panel)}>
          <header className="h-sec-h">
            <h2>{panelName(panel)}</h2>
          </header>
          <ul>{tests.map(row)}</ul>
        </section>
      ))}
    </>
  );
}

function Summary({
  tests,
  rows,
  copy,
  go,
}: {
  tests: LabTest[];
  rows: readonly LatestRow[];
  copy: (line: string) => void;
  go: (path: string) => void;
}) {
  const before = new Map(tests.map((x) => [x.code, earlierOf(x)]));
  const days = daysOf(rows);
  return (
    <>
      <p className="h-help">{t("Tap an item to see its past results. Tap its standard name to copy it.")}</p>
      <ul className="h-rows">
        <li>
          <RowButton
            icon={<History />}
            label={t("Lab history")}
            value={t("{n, plural, one {# test day} other {# test days}}", { n: days.length })}
            onClick={() => go("health/lab/history")}
          />
        </li>
      </ul>
      <Panels
        rows={tests.map((x) => x.results[0])}
        row={(r) => {
          const last = before.get(r.code);
          return (
            <Row key={r.code} r={r} copy={copy} open={() => go(`health/lab/item/${encodeURIComponent(r.code)}`)}>
              <p className="h-lab-was">
                <span>{dateOf(r)}</span>
                {last ? (
                  <span>
                    {t("Last time")} <Value s={shown(last)} lab />
                  </span>
                ) : null}
              </p>
            </Row>
          );
        }}
      />
    </>
  );
}

function Trend({ results }: { results: readonly LatestRow[] }) {
  const points = pointsOf(results);
  const first = points[0];
  const last = points.at(-1);
  if (!first || !last || first === last) return null;
  const vals = points.map((p) => p.v);
  const low = Math.min(...vals);
  const high = Math.max(...vals);
  const span = (high - low) * 1.3 || 1;
  const floor = (low + high) / 2 - span / 2;
  const x = (at: number): number => EDGE + ((at - first.at) / (last.at - first.at || 1)) * (100 - 2 * EDGE);
  const y = (v: number): number => 100 - ((v - floor) / span) * 100;
  const tz = results[0]?.tz_min ?? 0;
  return (
    <div className="h-chg" aria-hidden="true">
      <div className="h-chg-plot">
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          <g data-side="one">
            <polyline points={points.map((p) => `${x(p.at).toFixed(2)},${y(p.v).toFixed(2)}`).join(" ")} />
          </g>
        </svg>
        {points.map((p) => (
          <i key={p.at} data-side="one" data-now={p === last ? "" : undefined} style={{ left: `${x(p.at)}%`, top: `${y(p.v)}%` }} />
        ))}
      </div>
      <p className="h-chg-d">
        <span>{tested(first.at, tz)}</span>
        <span>{tested(last.at, tz)}</span>
      </p>
    </div>
  );
}

function Item({ test, copy, edit }: { test: LabTest; copy: (line: string) => void; edit: (r: LatestRow) => void }) {
  const [newest] = test.results;
  return (
    <>
      <section className="h-sec h-lab-now">
        <p className="h-lab-big">
          <b>
            <Value s={shown(newest)} lab />
          </b>
          <span>{dateOf(newest)}</span>
        </p>
        <StandardName code={test.code} name={test.name} copy={copy} />
        <Trend results={test.results} />
      </section>
      <section className="h-sec h-lab-p" aria-label={t("Past results")}>
        <header className="h-sec-h">
          <h2>{t("Past results")}</h2>
        </header>
        <ul>
          {test.results.map((r) => {
            const body = (
              <>
                <span className="h-n">
                  {dateOf(r)}
                  <small>{srcName(r)}</small>
                </span>
                <span className="h-v">
                  <Value s={shown(r)} lab />
                </span>
              </>
            );
            return (
              <li key={r.start_ms} className="h-lab-r">
                {sourceKind(r) === "manual" ? (
                  <button type="button" className="h-open" aria-haspopup="dialog" onClick={() => edit(r)}>
                    {body}
                  </button>
                ) : (
                  <div className="h-lab-o">{body}</div>
                )}
              </li>
            );
          })}
        </ul>
        {test.results.length >= HISTORY_MAX ? <p className="h-note">{t("Showing the newest {n, number}", { n: HISTORY_MAX })}</p> : null}
      </section>
    </>
  );
}

function Days({ rows, go }: { rows: readonly LatestRow[]; go: (path: string) => void }) {
  return (
    <>
      <ul className="h-rows" aria-label={t("Lab history")}>
        {daysOf(rows).map((d) => (
          <li key={d.day}>
            <RowButton
              label={dateOf(d.rows[0])}
              note={sources(d.rows)
                .map(srcName)
                .join(t(", ", { $ctx: "list separator" }))}
              value={t("{n, plural, one {# result} other {# results}}", { n: d.rows.length })}
              onClick={() => go(`health/lab/day/${d.day}`)}
            />
          </li>
        ))}
      </ul>
      {rows.some((r) => r.connector === "ocr") ? (
        <ul className="h-rows">
          <li>
            <RowButton icon={<FileImage />} label={t("Manage uploaded lab reports")} onClick={() => go("health/sources/ocr")} />
          </li>
        </ul>
      ) : null}
    </>
  );
}

export function LabPages({
  deps,
  sub,
  codes,
  stamp,
  failed,
  retry,
  upload,
  edit,
  back,
  go,
}: {
  deps: Deps;
  sub: string;
  codes: readonly string[] | null;
  stamp: number;
  failed: boolean;
  retry: () => void;
  upload: (file: File) => void;
  edit: (r: LatestRow) => void;
  back: () => void;
  go: (path: string) => void;
}) {
  const [rows, setRows] = useState<LatestRow[] | null>(null);
  const [missed, setMissed] = useState(false);
  const from = useRef("health/lab");
  const key = codes?.join("|") ?? null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: stamp is how a refresh asks for a new reading
  useEffect(() => {
    if (key === null) return;
    let live = true;
    setMissed(false);
    deps.db.rpc.history({ codes: key ? key.split("|") : [] }).then(
      (r) => live && setRows(r),
      () => live && setMissed(true),
    );
    return () => {
      live = false;
    };
  }, [deps, key, stamp]);

  const copy = copier(deps);
  const [, view = "", id = ""] = sub.split("/");
  if (view !== "item") from.current = view === "day" ? `health/${sub}` : "health/lab";
  const code = view === "item" ? decodeURIComponent(id) : "";
  const tests = rows ? testsOf(rows) : [];
  const test = tests.find((x) => x.code === code);
  const day = rows && view === "day" ? daysOf(rows).find((d) => d.day === id) : undefined;
  const title =
    view === "item"
      ? test
        ? nameOf(test)
        : null
      : view === "day"
        ? day
          ? dateOf(day.rows[0])
          : null
        : view
          ? t("Lab history")
          : t("Lab Tests");
  const leave =
    view === "item" ? () => go(from.current) : view === "day" ? () => go("health/lab/history") : view ? () => go("health/lab") : back;
  const stuck = !rows && (failed || missed);

  return (
    <div className="h-page h-lab">
      <TopBar
        title={rows || stuck ? (title ?? t("Lab Tests")) : title}
        back="page"
        onBack={leave}
        right={!view && rows?.length ? <UploadLab upload={upload} /> : undefined}
      />
      {stuck ? <Failed title={t("Can’t read the data.")} retry={retry} /> : null}
      {!rows && !stuck ? (
        <Placeholder shape="flask">
          {view === "" ? (
            <>
              <Bar w="80%" h={22} />
              <BoneRows n={1} />
            </>
          ) : null}
          {view === "history" ? (
            <BoneRows n={4} h={63} />
          ) : (
            <>
              <BoneCard h={280} />
              <BoneCard h={280} />
            </>
          )}
        </Placeholder>
      ) : null}
      {rows && !rows.length ? (
        <div className="h-notice">
          <p className="h-notice-t">{t("No lab results yet. Upload a lab report and every result is read for you.")}</p>
          <UploadLab upload={upload} />
        </div>
      ) : null}
      {rows?.length ? (
        view === "item" ? (
          test ? (
            <Item test={test} copy={copy} edit={edit} />
          ) : (
            <p className="h-note">{t("No data yet")}</p>
          )
        ) : view === "day" ? (
          day ? (
            <Panels
              rows={day.rows}
              row={(r) => (
                <Row key={`${r.code}|${r.start_ms}`} r={r} copy={copy} open={() => go(`health/lab/item/${encodeURIComponent(r.code)}`)} />
              )}
            />
          ) : (
            <p className="h-note">{t("No data yet")}</p>
          )
        ) : view ? (
          <Days rows={rows} go={go} />
        ) : (
          <Summary tests={tests} rows={rows} copy={copy} go={go} />
        )
      ) : null}
    </div>
  );
}
