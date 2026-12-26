import { domain, fmt } from "@pol/locale/words";
import {
  ArrowUpFromLine,
  Bike,
  ChevronDown,
  Database,
  FlaskConical,
  Footprints,
  HeartPulse,
  History,
  Moon,
  PersonStanding,
  Shapes,
} from "lucide-react";
import { type ReactNode, useState } from "react";
import { BoneCard, Placeholder } from "./bones.tsx";
import { BikeReportRow } from "./devices/bike/bike-report.tsx";
import { DynamoHomeRow } from "./devices/dynamo/dynamo-report.tsx";
import type { FdSession } from "./devices/forcedecks/fd-model.ts";
import { FdReportRow } from "./devices/forcedecks/fd-report.tsx";
import { SecaReportRow } from "./devices/seca/seca.tsx";
import { type Kept, latestGroups } from "./latest-groups.ts";
import type { BodyScan } from "./lib/health/db/lab-results.ts";
import type { LatestRow } from "./lib/health/db/latest.ts";
import type { BikeRide } from "./lib/health/lab/bike.ts";
import type { DynamoTest } from "./lib/health/lab/dynamo.ts";
import { useMasonry } from "./masonry.ts";
import { type Category, type Group, newestDay, recordedOn, rowDay, shownOf, sourceKind } from "./model.ts";
import { metricName, metricTerm } from "./names.ts";
import { Failed, MetricName, RowButton, TopBar } from "./parts.tsx";
import { SourceFold } from "./source-fold.tsx";
import { isBed, sources, srcKey, srcName } from "./source-name.ts";
import { UploadLab } from "./upload.tsx";
import { Value } from "./value.tsx";

const t = domain("health");

const label = (c: Category): string => {
  switch (c) {
    case "body":
      return t("Body Composition", { $ctx: "health category" });
    case "cardio":
      return t("Heart and Circulation");
    case "sleep":
      return t("Sleep");
    case "activity":
      return t("Activity");
    case "force":
      return t("Strength and Jumps");
    case "bike":
      return t("Power Bike");
    case "lab":
      return t("Lab Tests");
    default:
      return t("Other");
  }
};

const ICON: Record<Category, ReactNode> = {
  body: <PersonStanding />,
  cardio: <HeartPulse />,
  sleep: <Moon />,
  activity: <Footprints />,
  force: <ArrowUpFromLine />,
  bike: <Bike />,
  lab: <FlaskConical />,
  other: <Shapes />,
};

function Source({ r, nameOf }: { r: LatestRow; nameOf: (id: string) => string }) {
  const kind = sourceKind(r);
  return (
    <div className="h-m">
      {kind === "lab" ? (
        <>
          <span className="h-tag" data-kind="lab">
            {t("Testing room")}
          </span>
          {r.externalId} · {rowDay(r)}
        </>
      ) : kind === "staff" ? (
        <>
          <span className="h-tag" data-kind="staff">
            {t("Manual entry")}
          </span>
          {r.by ? `${t("Entered by {name}", { name: nameOf(r.by) })} · ` : ""}
          {rowDay(r)}
        </>
      ) : kind === "manual" ? (
        <>
          <span className="h-tag">{t("Manual")}</span>
          {rowDay(r)}
        </>
      ) : kind === "room" ? (
        <>
          <span className="h-tag">{isBed(r) ? "Eight Sleep" : t("Sleep Room")}</span>
          {r.sourceName || r.externalId} · {rowDay(r)}
        </>
      ) : r.connector === "ocr" ? (
        <>
          <span className="h-tag">{t("Lab report photo")}</span>
          {rowDay(r)}
        </>
      ) : (
        <>
          <span className="h-tag">{r.sourceName}</span>
          {rowDay(r)}
        </>
      )}
      {r.corrected ? <span className="h-tag">{t("Corrected")}</span> : null}
    </div>
  );
}

const SHOWN = 4;

export function CategoryCard({
  category,
  rows,
  report,
  fd,
  ride,
  dynamo,
  upload: pick,
  copy,
  go,
  nameOf,
  open,
}: {
  category: Category;
  rows: LatestRow[];
  report: BodyScan | undefined;
  fd?: FdSession | undefined;
  ride?: BikeRide | undefined;
  dynamo?: DynamoTest | undefined;
  upload?: ((file: File) => void) | undefined;
  copy?: ((line: string) => void) | undefined;
  go: (path: string) => void;
  nameOf: (id: string) => string;
  open?: ((r: LatestRow) => void) | undefined;
}) {
  const [all, setAll] = useState(false);
  const newest = rows.length ? newestDay(rows) : report ? recordedOn(report.start_ms, report.tz_min) : "";
  const top = rows.slice(0, 3);
  const rest = rows.slice(3);
  const folds = rest.length > SHOWN + 1;
  const listed = folds && !all ? rest.slice(0, SHOWN) : rest;
  const srcs = sources(rows);
  const lab = category === "lab";
  const opens = (r: LatestRow): (() => void) | undefined =>
    open && !lab && !r.summed && sourceKind(r) === "manual" ? () => open(r) : undefined;
  const tap = (r: LatestRow, body: ReactNode): ReactNode => {
    const act = opens(r);
    return act ? (
      <button type="button" className="h-open" onClick={act}>
        {body}
      </button>
    ) : (
      body
    );
  };
  return (
    <section className="h-cat" data-cat={category} aria-label={label(category)}>
      <header className="h-cat-h">
        <span className="h-ico" aria-hidden="true">
          {ICON[category]}
        </span>
        <h2>{label(category)}</h2>
        <span className="h-cat-d">{newest}</span>
        {pick ? <UploadLab upload={pick} /> : null}
      </header>
      {pick && !top.length ? (
        <p className="h-cat-none">{t("No lab results yet. Upload a lab report and every result is read for you.")}</p>
      ) : null}
      {top.length ? (
        <ul className="h-vals">
          {top.map((r) => (
            <li key={r.code} className="h-val">
              {tap(
                r,
                <>
                  <b>
                    <Value s={shownOf(r)} lab={lab} />
                  </b>
                  <span className="h-val-n">
                    {category === "lab" ? <MetricName term={metricTerm(r.code, r.name)} copy={copy} /> : metricName(r.code, r.name)}
                  </span>
                  {rowDay(r) !== newest ? <small className="h-val-d">{rowDay(r)}</small> : null}
                </>,
              )}
            </li>
          ))}
        </ul>
      ) : null}
      {report ? <SecaReportRow scan={report} go={go} /> : null}
      {fd ? <FdReportRow session={fd} go={go} /> : null}
      {ride ? <BikeReportRow ride={ride} go={go} /> : null}
      {dynamo ? <DynamoHomeRow test={dynamo} go={go} /> : null}
      {listed.length ? (
        <ul className="h-rest">
          {listed.map((r) => (
            <li key={r.code} className={opens(r) ? "h-row h-row-open" : "h-row"}>
              {tap(
                r,
                <>
                  <span className="h-n">
                    {category === "lab" ? <MetricName term={metricTerm(r.code, r.name)} copy={copy} /> : metricName(r.code, r.name)}
                    {rowDay(r) !== newest ? <small className="h-val-d">{rowDay(r)}</small> : null}
                  </span>
                  <span className="h-v">
                    <Value s={shownOf(r)} lab={lab} />
                  </span>
                </>,
              )}
            </li>
          ))}
        </ul>
      ) : null}
      {folds ? (
        <button type="button" className="h-fold" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? t("Show Less") : t("Show {n, number} More", { n: rest.length - SHOWN })}
          <ChevronDown aria-hidden="true" />
        </button>
      ) : null}
      {lab && rows.length ? (
        <ul className="h-rows h-cat-more">
          <li>
            <RowButton icon={<History />} label={t("See past lab results")} onClick={() => go("health/lab")} />
          </li>
        </ul>
      ) : null}
      {rows.length ? (
        <SourceFold names={srcs.map(srcName)}>
          {srcs.map((r) => (
            <Source key={srcKey(r)} r={r} nameOf={nameOf} />
          ))}
        </SourceFold>
      ) : null}
    </section>
  );
}

const withLab = (groups: Group[]): Group[] =>
  groups.some((g) => g.category === "lab")
    ? groups
    : [...groups.filter((g) => g.category !== "other"), { category: "lab", rows: [] }, ...groups.filter((g) => g.category === "other")];

export function AllData({
  ready,
  failed,
  retry,
  heart,
  upload,
  back,
  go,
  ...p
}: Kept & {
  rides?: BikeRide[] | null;
  ready: boolean;
  failed: boolean;
  retry(): void;
  heart: ReactNode | undefined;
  upload(file: File): void;
  copy(line: string): void;
  nameOf(id: string): string;
  open(r: LatestRow): void;
  back(): void;
  go(path: string): void;
}) {
  const cards = useMasonry();
  const { scans, fd, rides, dynamo } = p;
  return (
    <div className="h-page h-all">
      <TopBar title={t("All Data")} back="page" onBack={back} />
      {failed ? <Failed title={t("Can’t read the data.")} retry={retry} /> : null}
      {!ready || !p.rows || heart === undefined ? (
        failed ? null : (
          <Placeholder shape="book">
            <BoneCard h={260} />
            <BoneCard h={300} />
            <BoneCard h={220} />
          </Placeholder>
        )
      ) : (
        <>
          <div className="h-cards" ref={cards}>
            {heart}
            {withLab(latestGroups(p)).map((g) => (
              <CategoryCard
                key={g.category}
                category={g.category}
                rows={g.rows}
                report={g.category === "body" ? scans?.[0] : undefined}
                fd={g.category === "force" ? fd?.[0] : undefined}
                ride={g.category === "bike" ? rides?.[0] : undefined}
                dynamo={g.category === "force" ? dynamo?.find((x) => x.mode !== null) : undefined}
                upload={g.category === "lab" ? upload : undefined}
                copy={p.copy}
                go={go}
                nameOf={p.nameOf}
                open={p.open}
              />
            ))}
          </div>
          <div className="h-rows">
            <RowButton icon={<Database />} label={t("Data Sources")} onClick={() => go("health/sources")} />
          </div>
        </>
      )}
    </div>
  );
}
