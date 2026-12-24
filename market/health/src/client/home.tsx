import { domain, fmt, lang as locale } from "@pol/locale/words";
import { Button } from "@pol/ui-kit/button";
import {
  AppWindow,
  ArrowUpFromLine,
  Bike,
  ChevronDown,
  ChevronRight,
  FlaskConical,
  Footprints,
  HeartPulse,
  LockKeyhole,
  Moon,
  PencilLine,
  PersonStanding,
  QrCode,
  ScanLine,
  ScanText,
  Shapes,
  SmartphoneNfc,
} from "lucide-react";
import { createContext, Fragment, type ReactNode, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { type Award, CheckIns, type Visits } from "./board/check-ins.tsx";
import type { BodyScan, Counts, LastLab, LatestRow } from "./db/handlers.ts";
import type { TakeState } from "./db/handoff.ts";
import { type BikeRide, cardRow } from "./devices/bike/bike-model.ts";
import { BikeReportRow } from "./devices/bike/bike-report.tsx";
import type { DynamoTest } from "./devices/dynamo/dynamo-model.ts";
import { DynamoHomeRow } from "./devices/dynamo/dynamo-report.tsx";
import { type FdSession, startOf, withBestJump } from "./devices/forcedecks/fd-model.ts";
import { FdReportRow } from "./devices/forcedecks/fd-report.tsx";
import { SecaReportRow } from "./devices/seca/seca.tsx";
import { withoutScans } from "./devices/seca/seca-model.ts";
import { placeCards } from "./masonry.ts";
import { type Category, type DbShut, type DbView, digits, groupLatest, type Shown, shownOf, sourceKind } from "./model.ts";
import { metricName, metricTerm, resultText } from "./names.ts";
import { Banner, MetricName, RowButton, TopBar } from "./parts.tsx";
import { ROOM_CODES } from "./room/room-chart.tsx";
import { SourceFold } from "./source-fold.tsx";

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

const day = (ms: number) => fmt.date(ms, "short");
const when = (r: Pick<LatestRow, "agg" | "start_ms" | "end_ms">): number =>
  r.agg === "interval" && r.end_ms !== null ? r.end_ms : r.start_ms;

const unitText = (u: string): string => (u === "/min" ? t("/min") : u);

export function Duration({ ms }: { ms: number }) {
  const total = Math.round(ms / 60_000);
  const h = Math.floor(total / 60);
  const parts = (n: number, unit: "hour" | "minute") =>
    new Intl.NumberFormat(locale(), { style: "unit", unit, unitDisplay: "short" }).formatToParts(n).map((p, i) =>
      p.type === "unit" || p.type === "literal" ? (
        // biome-ignore lint/suspicious/noArrayIndexKey: the parts of one number, always in the same order
        <small key={i}>{p.value}</small>
      ) : (
        // biome-ignore lint/suspicious/noArrayIndexKey: the parts of one number, always in the same order
        <span key={i}>{p.value}</span>
      ),
    );
  return (
    <>
      {h ? (
        <>
          <span className="h-dur">{parts(h, "hour")}</span>{" "}
        </>
      ) : null}
      <span className="h-dur">{parts(total % 60, "minute")}</span>
    </>
  );
}

function Value({ s, lab = false }: { s: Shown; lab?: boolean }) {
  switch (s.kind) {
    case "num":
      return (
        <>
          {s.cmp ? `${s.cmp === "<=" ? "≤" : s.cmp === ">=" ? "≥" : s.cmp} ` : ""}
          {fmt.number(s.value, digits(s.value, lab || s.unit === "cm"))}
          {s.unit ? <small> {unitText(s.unit)}</small> : null}
        </>
      );
    case "duration":
      return <Duration ms={s.ms} />;
    case "text":
      return <span className="h-val-tx">{resultText(s.text)}</span>;
    default:
      return <>–</>;
  }
}

const srcKey = (r: LatestRow) => {
  const kind = sourceKind(r);
  return kind === "lab" || kind === "room"
    ? `${kind}|${r.externalId}`
    : kind === "staff"
      ? `staff|${r.by ?? ""}`
      : kind === "manual" || r.connector === "ocr"
        ? r.connector
        : `dev|${r.sourceName}`;
};
const sources = (rows: LatestRow[]): LatestRow[] => {
  const newest = new Map<string, LatestRow>();
  for (const r of rows) {
    const k = srcKey(r);
    const had = newest.get(k);
    const corrected = r.corrected || !!had?.corrected;
    newest.set(k, { ...(!had || when(r) > when(had) ? r : had), corrected });
  }
  return [...newest.values()];
};

const isBed = (r: { externalId?: string }): boolean => !!r.externalId?.includes("/bed");

export function srcName(r: Pick<LatestRow, "connector" | "sourceName"> & { externalId?: string }): string {
  const kind = sourceKind(r);
  if (kind === "room" && isBed(r)) return "Eight Sleep";
  if (r.connector === "survey") return t("Self-reported");
  if (kind === "lab") return t("Testing room");
  if (kind === "staff") return t("Manual entry");
  if (kind === "manual") return t("Manual");
  if (kind === "room") return t("Sleep Room");
  return r.connector === "ocr" ? t("Lab report photo") : r.sourceName;
}

function Source({ r, nameOf }: { r: LatestRow; nameOf: (id: string) => string }) {
  const kind = sourceKind(r);
  return (
    <div className="h-m">
      {kind === "lab" ? (
        <>
          <span className="h-tag" data-kind="lab">
            {t("Testing room")}
          </span>
          {r.externalId} · {day(when(r))}
        </>
      ) : kind === "staff" ? (
        <>
          <span className="h-tag" data-kind="staff">
            {t("Manual entry")}
          </span>
          {r.by ? `${t("Entered by {name}", { name: nameOf(r.by) })} · ` : ""}
          {day(when(r))}
        </>
      ) : kind === "manual" ? (
        <>
          <span className="h-tag">{t("Manual")}</span>
          {day(when(r))}
        </>
      ) : kind === "room" ? (
        <>
          <span className="h-tag">{isBed(r) ? "Eight Sleep" : t("Sleep Room")}</span>
          {r.sourceName || r.externalId} · {day(when(r))}
        </>
      ) : r.connector === "ocr" ? (
        <>
          <span className="h-tag">{t("Lab report photo")}</span>
          {day(when(r))}
        </>
      ) : (
        <>
          <span className="h-tag">{r.sourceName}</span>
          {day(when(r))}
        </>
      )}
      {r.corrected ? <span className="h-tag">{t("Corrected")}</span> : null}
    </div>
  );
}

interface HomeProps {
  view: DbView;
  rows: LatestRow[] | null;
  scans?: BodyScan[] | null;
  fd?: FdSession[] | null;
  rides?: BikeRide[] | null;
  dynamo?: DynamoTest[] | null;
  counts: Counts | null;
  fresh: number;
  dropped: number;
  first: boolean;
  onDismissFirst(): void;
  onDismissFresh(): void;
  onDismissDropped(): void;
  onRetry(): void;
  onClear?: (() => void) | undefined;
  trying?: boolean | undefined;
  readFailed?: boolean;
  dbDetail?: string | undefined;
  onReload?(): void;
  go(path: string): void;
  scan?(): void;
  upload?(file: File): void;
  copy?(line: string): void;
  nameOf(id: string): string;
  open?(r: LatestRow): void;
  apple?: ReactNode;
  keepStart?: boolean;
  room?: ReactNode;
  roomPast?: ReactNode;
  board?: { key: string; node: ReactNode; full?: boolean }[] | undefined;
  roomLive?: ReactNode;
  award?: Award | undefined;
}

export const visitsOf = (p: Pick<HomeProps, "scans" | "dynamo" | "fd" | "rides">): Visits => ({
  seca: (p.scans ?? []).map((s) => s.start_ms),
  dynamo: (p.dynamo ?? []).filter((x) => x.mode !== null).map((x) => x.start_ms),
  fd: (p.fd ?? []).map(startOf),
  bike: (p.rides ?? []).map((r) => r.start_ms),
});

function Start({ go, apple, upload }: { go(path: string): void; apple?: ReactNode; upload?(file: File): void }) {
  const { input, pick } = useUpload(upload);
  return (
    <>
      <section className="h-start" aria-labelledby="h-start-t">
        <div className="h-start-h">
          <h2 id="h-start-t">{t("Start Recording Your Health")}</h2>
          <p>{t("Choose a way to add your first data.")}</p>
        </div>
        <ul className="h-rows">
          <li>
            {input}
            <RowButton
              icon={<ScanText />}
              label={t("Upload a lab report")}
              value={t("Recognizes every item automatically")}
              onClick={pick}
            />
          </li>
          <li>
            <RowButton
              icon={<PencilLine />}
              label={t("Record a reading")}
              value={t("Record your data by hand")}
              onClick={() => go("health/chat/new")}
            />
          </li>
          <li>
            <RowButton
              icon={<QrCode />}
              label={t("Show identity code")}
              value={t("Collect test results")}
              onClick={() => go("health/id")}
            />
          </li>
          {apple ? <li>{apple}</li> : null}
        </ul>
      </section>
      <Button className="h-start-link" onClick={() => go("health/link")}>
        <SmartphoneNfc aria-hidden="true" /> {t("Connect Another Device")}
      </Button>
    </>
  );
}

export function Home(p: HomeProps) {
  const { view } = p;
  const scans = p.scans ?? [];
  const latestFd = p.fd?.[0];
  const latestRide = p.rides?.[0];
  const latestDyn = p.dynamo?.find((x) => x.mode !== null);
  const grouped = p.rows
    ? groupLatest(
        withBestJump(withoutScans(p.rows, scans), latestFd).filter(
          (r) => cardRow(r.code) && !ROOM_CODES.has(r.code) && !r.code.startsWith("x:dynamo/") && !r.code.startsWith("x:cvd_"),
        ),
        latestDyn ? ["force"] : [],
      )
    : [];
  const lab = view === "ready" && p.rows ? (p.counts?.lab ?? null) : null;
  const withBody =
    view === "ready" && p.rows && scans[0] && !grouped.some((g) => g.category === "body")
      ? [{ category: "body" as Category, rows: [] as LatestRow[] }, ...grouped]
      : grouped;
  const labCard = !!lab || (view === "ready" && !!p.rows && !!p.upload && withBody.length > 0);
  const groups =
    labCard && !withBody.some((g) => g.category === "lab")
      ? [
          ...withBody.filter((g) => g.category !== "other"),
          { category: "lab" as Category, rows: [] as LatestRow[] },
          ...withBody.filter((g) => g.category === "other"),
        ]
      : withBody;
  const latest = p.rows?.length ? Math.max(...p.rows.map(when)) : 0;
  const empty = view === "ready" && !!p.rows && !groups.length && !scans.length && !p.roomPast;
  const cards = useMasonry();
  const sleepFirst = !!p.board?.some((c) => c.key === "sleep" && c.node && (c.full || groups.some((g) => g.category === "sleep")));
  const start = empty || (view === "ready" && !!p.rows && !!p.keepStart);
  return (
    <div className="h-page h-dash">
      <TopBar
        title={t("PhysiMind")}
        wide={t("Dashboard")}
        sub={
          latest
            ? t("Last updated {date}", { date: day(latest) })
            : empty
              ? t("Your data is encrypted and stored in this browser.")
              : undefined
        }
        back="desk"
        right={
          <>
            {p.scan ? (
              <Button aria-label={t("Scan to test")} onClick={p.scan}>
                <ScanLine /> <span className="h-top-lbl">{t("Scan to test")}</span>
              </Button>
            ) : null}
            <Button aria-label={t("Identity code")} onClick={() => p.go("health/id")}>
              <QrCode /> <span className="h-top-lbl">{t("Identity code")}</span>
            </Button>
          </>
        }
      />
      {view === "ready" ? p.room : null}
      {view === "ready" && p.rows && p.first ? (
        <Banner
          tone="info"
          action={
            <Button variant="ghost" onClick={p.onDismissFirst}>
              {t("Got it")}
            </Button>
          }
        >
          {t("Add Health to your Home Screen and back up regularly.")}
        </Banner>
      ) : null}
      {view === "ready" && p.rows && p.fresh > 0 ? (
        <Banner
          tone="ok"
          action={
            <Button variant="ghost" onClick={p.onDismissFresh}>
              {t("Close")}
            </Button>
          }
        >
          {t("Received {n, number} new results and saved them on this device.", { n: p.fresh })}
        </Banner>
      ) : null}
      {view === "ready" && p.rows && p.dropped > 0 ? (
        <Banner
          tone="warn"
          action={
            <Button variant="ghost" onClick={p.onDismissDropped}>
              {t("Close")}
            </Button>
          }
        >
          {t("Couldn’t verify {n, number} results, so they were discarded.", { n: p.dropped })}
        </Banner>
      ) : null}
      {view === "ready" && p.rows && p.counts && p.counts.reviews > 0 ? (
        <Banner tone="warn" onClick={() => p.go("health/review")}>
          {t("{n, number} to review", { n: p.counts.reviews })} ›
        </Banner>
      ) : null}

      {view === "opening" || (view === "ready" && !p.rows && !p.readFailed) ? <Wait /> : null}
      {view === "ready" && p.rows && p.readFailed ? (
        <Banner
          tone="warn"
          action={
            <Button variant="ghost" onClick={p.onReload}>
              {t("Try Again")}
            </Button>
          }
        >
          {t("Couldn’t refresh. Showing the data from the last update.")}
        </Banner>
      ) : null}
      {view === "ready" && !p.rows && p.readFailed ? <ReadFailed onReload={p.onReload} /> : null}
      {view !== "ready" && view !== "opening" ? (
        <DbNotice view={view} onRetry={p.onRetry} trying={p.trying} detail={p.dbDetail} onClear={p.onClear} />
      ) : null}

      {view === "ready" && p.rows ? <CheckIns go={p.go} visits={visitsOf(p)} award={p.award} /> : null}
      {start ? <Start go={p.go} apple={p.apple} {...(p.upload ? { upload: p.upload } : {})} /> : null}

      {view === "ready" &&
      p.rows &&
      (groups.length || p.roomPast || p.roomLive || sleepFirst || p.board?.some((c) => c.key !== "sleep" && c.node)) ? (
        <div className="h-cards" ref={cards}>
          {p.roomLive}
          {p.roomPast}
          {p.board?.map((c) => (c.key === "sleep" && !sleepFirst ? null : <Fragment key={c.key}>{c.node}</Fragment>))}
          {groups.map((g) =>
            g.category === "sleep" && sleepFirst ? null : (
              <CategoryCard
                key={g.category}
                category={g.category}
                rows={g.rows}
                report={g.category === "body" ? scans[0] : undefined}
                fd={g.category === "force" ? latestFd : undefined}
                ride={g.category === "bike" ? latestRide : undefined}
                dynamo={g.category === "force" ? latestDyn : undefined}
                lab={g.category === "lab" ? (lab ?? undefined) : undefined}
                upload={g.category === "lab" ? p.upload : undefined}
                copy={p.copy}
                go={p.go}
                nameOf={p.nameOf}
                open={p.open}
              />
            ),
          )}
        </div>
      ) : null}
    </div>
  );
}

const SHOWN = 4;

const SNAP = 48;

function useMasonry() {
  const [box, setBox] = useState<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    if (!box || typeof ResizeObserver === "undefined") return;
    const lay = () => {
      const items = [...box.children].filter((c): c is HTMLElement => c instanceof HTMLElement);
      const style = getComputedStyle(box);
      const cols = Number.parseInt(style.getPropertyValue("--h-cols"), 10) || 1;
      for (const el of items) {
        el.style.gridColumn = "";
        el.style.gridRow = "";
      }
      if (cols < 2) {
        delete box.dataset.masonry;
        return;
      }
      box.dataset.masonry = "";
      const gap = Number.parseFloat(style.columnGap) || 0;
      const heights = items.map((el) => Math.max(1, el.offsetHeight));
      const slots = placeCards(heights, cols, gap, SNAP);
      items.forEach((el, i) => {
        const slot = slots[i];
        if (!slot) return;
        el.style.gridColumn = String(slot.col + 1);
        el.style.gridRow = `${slot.top + 1} / span ${heights[i]}`;
      });
    };
    const sizes = new ResizeObserver(lay);
    const watch = () => {
      sizes.disconnect();
      for (const el of box.children) sizes.observe(el);
      lay();
    };
    const kids = new MutationObserver(watch);
    kids.observe(box, { childList: true });
    watch();
    return () => {
      kids.disconnect();
      sizes.disconnect();
    };
  }, [box]);
  return setBox;
}

function useUpload(upload: ((file: File) => void) | undefined): { input: ReactNode; pick(): void } {
  const box = useRef<HTMLInputElement>(null);
  return {
    pick: () => box.current?.click(),
    input: (
      <input
        ref={box}
        type="file"
        accept="image/*,application/pdf"
        hidden
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) upload?.(file);
        }}
      />
    ),
  };
}

function UploadLab({ upload }: { upload: (file: File) => void }) {
  const { input, pick } = useUpload(upload);
  return (
    <>
      {input}
      <button type="button" className="h-up" onClick={pick}>
        <ArrowUpFromLine aria-hidden="true" />
        <span className="h-up-w">{t("Upload a lab report")}</span>
        <span className="h-up-n">{t("Take a photo or upload a lab report")}</span>
      </button>
    </>
  );
}

export function CategoryCard({
  category,
  rows,
  report,
  fd,
  ride,
  dynamo,
  lab: upload,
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
  lab?: LastLab | undefined;
  upload?: ((file: File) => void) | undefined;
  copy?: ((line: string) => void) | undefined;
  go: (path: string) => void;
  nameOf: (id: string) => string;
  open?: ((r: LatestRow) => void) | undefined;
}) {
  const [all, setAll] = useState(false);
  const newest = rows.length ? day(Math.max(...rows.map(when))) : report ? day(report.start_ms) : upload ? day(upload.day) : "";
  const top = rows.slice(0, 3);
  const rest = rows.slice(3);
  const folds = rest.length > SHOWN + 1;
  const listed = folds && !all ? rest.slice(0, SHOWN) : rest;
  const srcs = sources(rows);
  const lab = category === "lab";
  const opens = (r: LatestRow): (() => void) | undefined => (open && sourceKind(r) === "manual" ? () => open(r) : undefined);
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
      {pick && !top.length && !upload ? (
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
                    {category === "lab" ? (
                      <MetricName term={metricTerm(r.code, r.name)} copy={opens(r) ? undefined : copy} />
                    ) : (
                      metricName(r.code, r.name)
                    )}
                  </span>
                  {day(when(r)) !== newest ? <small className="h-val-d">{day(when(r))}</small> : null}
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
      {upload ? (
        <button type="button" className="h-report" onClick={() => go(`health/sources/ocr/${upload.importId}`)}>
          <span className="h-report-t">
            <b>{t("Latest lab report uploaded")}</b>
            <small>{t("Tested {date} · {n, number} results", { date: day(upload.day), n: upload.metrics })}</small>
          </span>
          <ChevronRight aria-hidden="true" className="h-report-go" />
        </button>
      ) : null}
      {listed.length ? (
        <ul className="h-rest">
          {listed.map((r) => (
            <li key={r.code} className={opens(r) ? "h-row h-row-open" : "h-row"}>
              {tap(
                r,
                <>
                  <span className="h-n">
                    {category === "lab" ? (
                      <MetricName term={metricTerm(r.code, r.name)} copy={opens(r) ? undefined : copy} />
                    ) : (
                      metricName(r.code, r.name)
                    )}
                    {day(when(r)) !== newest ? <small className="h-val-d">{day(when(r))}</small> : null}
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

function Wait() {
  return (
    <div className="h-hold" role="status" aria-label={t("Decrypting your data…")}>
      <span className="h-hold-ico" data-pulse="" aria-hidden="true">
        <LockKeyhole />
      </span>
      <p className="h-hold-t">{t("Decrypting your data…")}</p>
      <p className="h-hold-b">
        {t(
          "Your health data is stored encrypted on this device. Each time Health opens, the data is decrypted on this device before it appears. This takes a moment.",
        )}
      </p>
      <div className="h-skel" aria-hidden="true">
        <span />
        <span />
        <span />
      </div>
    </div>
  );
}

export const TakeCtx = createContext<{ state: TakeState; take: () => void }>({ state: "idle", take: () => {} });

function TakeButton() {
  const { state, take } = useContext(TakeCtx);
  return (
    <Button disabled={state === "asking"} onClick={take}>
      {state === "asking" ? t("Requesting…") : t("Use Here")}
    </Button>
  );
}

function Busy() {
  const { state } = useContext(TakeCtx);
  const body =
    state === "waiting"
      ? t("Another tab is working on your data. When it finishes, it releases Health, and this tab continues automatically.")
      : state === "silent"
        ? t("Find it and close it, then wait a few seconds. This page tries again every few seconds, so there’s no need to keep trying.")
        : t("PhysiMind can be used in only one tab at a time. Choose Use Here, and the other tab will release it.");
  return (
    <div className="h-hold" data-tone="warn">
      <span className="h-hold-ico" aria-hidden="true">
        <AppWindow />
      </span>
      <p className="h-hold-t">{t("Already open in another tab")}</p>
      {state === "silent" ? (
        <p className="h-hold-alert" role="alert">
          {t("Another tab isn’t responding")}
        </p>
      ) : null}
      <p className="h-hold-b">{body}</p>
      {state === "waiting" ? null : <TakeButton />}
    </div>
  );
}

function Away() {
  return (
    <div className="h-hold">
      <span className="h-hold-ico" aria-hidden="true">
        <AppWindow />
      </span>
      <p className="h-hold-t">{t("Now in use in another tab")}</p>
      <p className="h-hold-b">{t("To continue here, choose Use Here.")}</p>
      <TakeButton />
    </div>
  );
}

function RetryButton({ onRetry, trying }: { onRetry: () => void; trying?: boolean | undefined }) {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    setSlow(false);
    if (!trying) return;
    const id = setTimeout(() => setSlow(true), 20_000);
    return () => clearTimeout(id);
  }, [trying]);
  return (
    <>
      <Button disabled={trying} onClick={onRetry}>
        {trying ? t("Opening…") : t("Try Again")}
      </Button>
      {trying && slow ? <p className="h-m">{t("This is taking longer than usual. Try refreshing the page.")}</p> : null}
    </>
  );
}

export function DbPage({
  view,
  onRetry,
  trying,
  detail,
  back,
  title,
  onClear,
}: {
  view: DbShut;
  onRetry: () => void;
  trying?: boolean | undefined;
  detail?: string | undefined;
  back?: () => void;
  title?: string;
  onClear?: (() => void) | undefined;
}) {
  return (
    <div className="h-page">
      {back ? <TopBar title={title ?? t("PhysiMind")} back="page" onBack={back} /> : <TopBar title={title ?? t("PhysiMind")} />}
      <DbNotice view={view} onRetry={onRetry} trying={trying} detail={detail} onClear={onClear} />
    </div>
  );
}

export function DbNotice({
  view,
  onRetry,
  trying,
  detail,
  onClear,
}: {
  view: DbShut;
  onRetry: () => void;
  trying?: boolean | undefined;
  detail?: string | undefined;
  onClear?: (() => void) | undefined;
}) {
  return (
    <>
      {view === "busy" ? <Busy /> : null}
      {view === "away" ? <Away /> : null}
      {view === "nostore" ? (
        <Notice
          title={t("This window can’t keep health data.")}
          body={t(
            "Private windows and some browsers can’t keep data on this device. Open PhysiMind in a regular window of a current browser.",
          )}
        />
      ) : null}
      {view === "broken" ? (
        <Notice
          title={t("Can’t open the database on this device.")}
          body={t("Try again. If it still doesn’t work, refresh the page.")}
          detail={detail}
          action={<RetryButton onRetry={onRetry} trying={trying} />}
        />
      ) : null}
      {view === "damaged" ? (
        <Notice
          title={t("The database on this device may be damaged")}
          body={t(
            "It was not opened, so that it is not written to further, and nothing in it has been changed. Import your latest backup in another browser or on another device, or clear the data here and then import a backup.",
          )}
          detail={detail}
          action={onClear ? <Button onClick={onClear}>{t("Clear Data and Import a Backup")}</Button> : undefined}
        />
      ) : null}
    </>
  );
}

export function ReadFailed({ onReload }: { readonly onReload: (() => void) | undefined }) {
  return (
    <Notice
      title={t("Can’t read the data.")}
      body={t("Try again. If it still doesn’t work, refresh the page.")}
      action={<Button onClick={onReload}>{t("Try Again")}</Button>}
    />
  );
}

export function Notice({
  title,
  body,
  detail,
  action,
}: {
  title: string;
  body?: string;
  detail?: string | undefined;
  action?: React.ReactNode;
}) {
  return (
    <div className="h-notice">
      <p className="h-notice-t">{title}</p>
      {body ? <p className="h-note">{body}</p> : null}
      {detail ? <p className="h-note h-notice-detail">{t("Details: {detail}", { detail })}</p> : null}
      {action}
    </div>
  );
}
