import { domain, fmt } from "@pol/locale/words";
import { Button } from "@pol/ui-kit/button";
import { AppWindow, FlaskConical, Layers, PencilLine, QrCode, ScanLine, ScanText, SmartphoneNfc } from "lucide-react";
import { createContext, type ReactNode, useContext, useEffect, useMemo, useState } from "react";
import { type Award, CheckIns } from "./board/check-ins.tsx";
import { RoomInvite } from "./board/sleep-hero.tsx";
import { Today, tilesOf } from "./board/today.tsx";
import { tracksOf } from "./board/tracks.ts";
import { BoneCard, BoneRows } from "./bones.tsx";
import { localToday, useToday } from "./day.ts";
import type { Counts } from "./db/handlers.ts";
import type { TakeState } from "./db/handoff.ts";
import type { Rider } from "./devices/bike/bike-vo2.tsx";
import type { FdSession } from "./devices/forcedecks/fd-model.ts";
import { visitsOf } from "./devices/visit/book.ts";
import { latestGroups } from "./latest-groups.ts";
import type { BodyScan } from "./lib/health/db/lab-results.ts";
import type { LatestRow } from "./lib/health/db/latest.ts";
import type { DayValue } from "./lib/health/db/recent-days.ts";
import type { BikeRide } from "./lib/health/lab/bike.ts";
import type { DynamoTest } from "./lib/health/lab/dynamo.ts";
import { Bones } from "./loading/dots.tsx";
import { type DbShut, type DbView, newestDay, when } from "./model.ts";
import { Banner, Failed, RowButton, TopBar } from "./parts.tsx";
import { useUpload } from "./upload.tsx";

const t = domain("health");

const day = (ms: number) => fmt.date(ms, "short");

interface HomeProps {
  view: DbView;
  rows: LatestRow[] | null;
  days?: readonly DayValue[] | undefined;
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
  apple?: ReactNode;
  keepStart?: boolean;
  room?: ReactNode;
  pastKnown?: boolean;
  roomPast?: ReactNode;
  board?: { key: string; node: ReactNode; row?: ReactNode; full?: boolean }[] | undefined;
  risk?: ReactNode;
  rider?: Rider | null | undefined;
  roomLive?: ReactNode;
  settled?: boolean;
  award?: Award | undefined;
}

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

function LabRow({ rows, upload, go }: { rows: readonly LatestRow[]; upload: ((file: File) => void) | undefined; go(path: string): void }) {
  const { input, pick } = useUpload(upload);
  if (rows.length)
    return (
      <RowButton
        icon={<FlaskConical />}
        label={t("Lab Tests")}
        value={t("{n, plural, one {# item} other {# items}} · newest {date}", {
          n: rows.length,
          date: newestDay(rows),
        })}
        onClick={() => go("health/lab")}
      />
    );
  return (
    <>
      {input}
      <RowButton icon={<FlaskConical />} label={t("Upload a lab report")} onClick={pick} />
    </>
  );
}

export function Home(p: HomeProps) {
  const { view } = p;
  const now = useToday();
  const { scans = null, fd = null, rides = null, dynamo = null } = p;
  const results = { scans, fd, rides, dynamo };
  const { rider } = p;
  const tracks = useMemo(() => tracksOf({ scans, fd, rides, dynamo }, rider), [scans, fd, rides, dynamo, rider]);
  const groups = latestGroups(p);
  const labRows = groups.find((g) => g.category === "lab")?.rows ?? [];
  const latest = p.rows?.length ? Math.max(...p.rows.map(when)) : 0;
  const meals = p.board?.find((c) => c.key === "meals");
  const empty = view === "ready" && p.pastKnown !== false && !!p.rows && !groups.length && !p.scans?.length && !p.roomPast && !meals?.row;
  const waiting = view === "opening" || (view === "ready" && !p.readFailed && (!p.rows || p.settled === false));
  const shown = view === "ready" && !!p.rows && !waiting;
  const sleep = p.board?.find((c) => c.key === "sleep");
  const unread = p.board?.find((c) => c.key === "unread")?.node;
  const slept = !!sleep?.node && (!!sleep.full || groups.some((g) => g.category === "sleep"));
  const start = empty || (view === "ready" && !!p.rows && !!p.keepStart);
  const tiles = p.rows ? tilesOf(p.rows, p.days ?? [], localToday(now)) : [];
  const mealRow = meals?.node ? null : meals?.row;
  const listed = groups.length > 0 || !!p.risk || !!mealRow;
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
              : waiting
                ? null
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
          {t("The browser may clear data on this device. Back up regularly.")}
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

      {waiting ? <Wait /> : null}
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
      {view === "ready" && !p.rows && p.readFailed ? (
        <Failed title={t("Can’t read the data.")} {...(p.onReload ? { retry: p.onReload } : {})} />
      ) : null}
      {view !== "ready" && view !== "opening" ? (
        <DbNotice view={view} onRetry={p.onRetry} trying={p.trying} detail={p.dbDetail} onClear={p.onClear} />
      ) : null}

      {shown ? <CheckIns go={p.go} visits={visitsOf(results)} heads={tracks} award={p.award} /> : null}
      {shown ? <div className="h-board-top">{p.roomLive ?? p.roomPast ?? <RoomInvite go={p.go} />}</div> : null}
      {shown && start && meals?.node ? <div className="h-board-top">{meals.node}</div> : null}
      {shown && start ? <Start go={p.go} apple={p.apple} {...(p.upload ? { upload: p.upload } : {})} /> : null}
      {shown && (listed || tiles.length || unread || slept || (meals?.node && !start)) ? (
        <div className="h-board-two">
          {unread}
          {start ? null : meals?.node}
          {slept && !p.roomLive ? sleep?.node : null}
          {tiles.length ? <Today tiles={tiles} now={now} go={p.go} /> : null}
          {listed || (slept && p.roomLive) ? (
            <ul className="h-rows">
              {p.roomLive && slept ? <li>{sleep?.row}</li> : null}
              {mealRow ? <li>{mealRow}</li> : null}
              {p.risk ? <li>{p.risk}</li> : null}
              {listed ? (
                <>
                  <li>
                    <LabRow rows={labRows} upload={p.upload} go={p.go} />
                  </li>
                  <li>
                    <RowButton icon={<Layers />} label={t("All Data")} onClick={() => p.go("health/all")} />
                  </li>
                </>
              ) : null}
            </ul>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

const OPENING = ["lock", "heart", "moon", "drop", "flask"] as const;

function Wait() {
  return (
    <>
      <Bones shape={OPENING} spoken>
        <div className="h-hold h-hold-wait" role="status" aria-label={t("Decrypting your data…")}>
          <i data-spot="" aria-hidden="true" />
          <p className="h-hold-t">{t("Decrypting your data…")}</p>
          <p className="h-hold-b">
            {t("Your health data is encrypted on this device and decrypted each time PhysiMind opens. This takes a moment.")}
          </p>
        </div>
      </Bones>
      <div className="h-bones-b" aria-hidden="true">
        <BoneCard h={141} />
        <BoneRows n={3} />
      </div>
    </>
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
      ? t("Another tab is working on your data. When it finishes, it releases PhysiMind, and this tab continues automatically.")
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

function Notice({ title, body, detail, action }: { title: string; body?: string; detail?: string | undefined; action?: React.ReactNode }) {
  return (
    <div className="h-notice">
      <p className="h-notice-t">{title}</p>
      {body ? <p className="h-note">{body}</p> : null}
      {detail ? <p className="h-note h-notice-detail">{t("Details: {detail}", { detail })}</p> : null}
      {action}
    </div>
  );
}
