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
import { createContext, type ReactNode, useContext, useEffect, useRef, useState } from "react";
import { type BikeRide, cardRow } from "./bike-model.ts";
import { BikeReportRow } from "./bike-report.tsx";
import type { BodyScan, Counts, LastLab, LatestRow } from "./db/handlers.ts";
import type { TakeState } from "./db/handoff.ts";
import { type FdSession, withBestJump } from "./fd-model.ts";
import { FdReportRow } from "./fd-report.tsx";
import { type Category, type DbShut, type DbView, digits, groupLatest, type Shown, shownOf, sourceKind } from "./model.ts";
import { metricName, resultText } from "./names.ts";
import { Banner, RowButton, TopBar } from "./parts.tsx";
import { SecaReportRow } from "./seca.tsx";
import { withoutScans } from "./seca-model.ts";

const t = domain("health");

const label = (c: Category): string => {
  switch (c) {
    case "body":
      return t("身体组成");
    case "cardio":
      return t("心血管");
    case "sleep":
      return t("睡眠");
    case "activity":
      return t("活动");
    case "force":
      return t("力量与跳跃");
    case "bike":
      return t("功率自行车");
    case "lab":
      return t("化验");
    default:
      return t("其他");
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

const unitText = (u: string): string => (u === "/min" ? t("次/分") : u);

function Duration({ ms }: { ms: number }) {
  const total = Math.round(ms / 60_000);
  const h = Math.floor(total / 60);
  const parts = (n: number, unit: "hour" | "minute") =>
    new Intl.NumberFormat(locale(), { style: "unit", unit, unitDisplay: "short" }).formatToParts(n).map((p, i) =>
      p.type === "unit" ? (
        // biome-ignore lint/suspicious/noArrayIndexKey: 同一个数的各段，顺序固定
        <small key={i}>{p.value}</small>
      ) : p.type === "literal" ? null : (
        // biome-ignore lint/suspicious/noArrayIndexKey: 同上
        <span key={i}>{p.value}</span>
      ),
    );
  return (
    <>
      {h ? <>{parts(h, "hour")} </> : null}
      {parts(total % 60, "minute")}
    </>
  );
}

function Value({ s, lab = false }: { s: Shown; lab?: boolean }) {
  switch (s.kind) {
    case "num":
      return (
        <>
          {s.cmp ? `${s.cmp === "<=" ? "≤" : s.cmp === ">=" ? "≥" : s.cmp} ` : ""}
          {fmt.number(s.value, digits(s.value, lab))}
          {s.unit ? <small> {unitText(s.unit)}</small> : null}
        </>
      );
    case "duration":
      return <Duration ms={s.ms} />;
    case "text":
      return <>{resultText(s.text)}</>;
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

function Source({ r, nameOf }: { r: LatestRow; nameOf: (id: string) => string }) {
  const kind = sourceKind(r);
  return (
    <div className="h-m">
      {kind === "lab" ? (
        <>
          <span className="h-tag" data-kind="lab">
            {t("检测室")}
          </span>
          {r.externalId} · {day(when(r))}
        </>
      ) : kind === "staff" ? (
        <>
          <span className="h-tag" data-kind="staff">
            {t("人工录入")}
          </span>
          {r.by ? `${t("录入人 {name}", { name: nameOf(r.by) })} · ` : ""}
          {day(when(r))}
        </>
      ) : kind === "manual" ? (
        <>
          <span className="h-tag">{t("手动")}</span>
          {day(when(r))}
        </>
      ) : kind === "room" ? (
        <>
          <span className="h-tag">{t("睡眠屋")}</span>
          {r.externalId} · {day(when(r))}
        </>
      ) : r.connector === "ocr" ? (
        <>
          <span className="h-tag">{t("化验单拍照")}</span>
          {day(when(r))}
        </>
      ) : (
        <>
          <span className="h-tag">{r.sourceName}</span>
          {day(when(r))}
        </>
      )}
      {r.corrected ? <span className="h-tag">{t("已更正")}</span> : null}
    </div>
  );
}

interface HomeProps {
  view: DbView;
  rows: LatestRow[] | null;
  scans?: BodyScan[] | null;
  fd?: FdSession[] | null;
  rides?: BikeRide[] | null;
  counts: Counts | null;
  fresh: number;
  dropped: number;
  first: boolean;
  onDismissFirst(): void;
  onDismissFresh(): void;
  onRetry(): void;
  trying?: boolean | undefined;
  readFailed?: boolean;
  dbDetail?: string | undefined;
  onReload?(): void;
  go(path: string): void;
  scan?(): void;
  upload?(file: File): void;
  nameOf(id: string): string;
  open?(r: LatestRow): void;
  apple?: ReactNode;
  keepStart?: boolean;
}

function Start({ go, apple, upload }: { go(path: string): void; apple?: ReactNode; upload?(file: File): void }) {
  const fileIn = useRef<HTMLInputElement>(null);
  return (
    <>
      <section className="h-start" aria-labelledby="h-start-t">
        <div className="h-start-h">
          <h2 id="h-start-t">{t("开始记录你的健康")}</h2>
          <p>{t("选一种方式添加第一份数据")}</p>
        </div>
        <ul className="h-rows">
          <li>
            <input
              ref={fileIn}
              type="file"
              accept="image/*,application/pdf"
              hidden
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (file) upload?.(file);
              }}
            />
            <RowButton
              icon={<ScanText />}
              label={t("上传化验单")}
              value={t("自动识别每一项内容")}
              onClick={() => fileIn.current?.click()}
            />
          </li>
          <li>
            <RowButton icon={<PencilLine />} label={t("记一项数据")} value={t("手动记录您的数据")} onClick={() => go("health/chat/new")} />
          </li>
          <li>
            <RowButton icon={<QrCode />} label={t("出示身份码")} value={t("领取检测结果")} onClick={() => go("health/id")} />
          </li>
          {apple ? <li>{apple}</li> : null}
        </ul>
      </section>
      <Button className="h-start-link" onClick={() => go("health/link")}>
        <SmartphoneNfc aria-hidden="true" /> {t("连接其他设备")}
      </Button>
    </>
  );
}

export function Home(p: HomeProps) {
  const { view } = p;
  const scans = p.scans ?? [];
  const latestFd = p.fd?.[0];
  const latestRide = p.rides?.[0];
  const grouped = p.rows ? groupLatest(withBestJump(withoutScans(p.rows, scans), latestFd).filter((r) => cardRow(r.code))) : [];
  const lab = view === "ready" && p.rows ? (p.counts?.lab ?? null) : null;
  const withBody =
    view === "ready" && p.rows && scans[0] && !grouped.some((g) => g.category === "body")
      ? [{ category: "body" as Category, rows: [] as LatestRow[] }, ...grouped]
      : grouped;
  const groups =
    lab && !withBody.some((g) => g.category === "lab")
      ? [
          ...withBody.filter((g) => g.category !== "other"),
          { category: "lab" as Category, rows: [] as LatestRow[] },
          ...withBody.filter((g) => g.category === "other"),
        ]
      : withBody;
  const latest = p.rows?.length ? Math.max(...p.rows.map(when)) : 0;
  const empty = view === "ready" && !!p.rows && !groups.length && !scans.length;
  const start = empty || (view === "ready" && !!p.rows && !!p.keepStart);
  return (
    <div className="h-page h-dash">
      <TopBar
        title={t("PhysiMind")}
        wide={t("看板")}
        sub={latest ? t("上次更新 {date}", { date: day(latest) }) : empty ? t("数据加密保存在这台设备上") : undefined}
        back="desk"
        right={
          <>
            {p.scan ? (
              <Button aria-label={t("扫码检测")} onClick={p.scan}>
                <ScanLine /> <span className="h-top-lbl">{t("扫码检测")}</span>
              </Button>
            ) : null}
            <Button aria-label={t("身份码")} onClick={() => p.go("health/id")}>
              <QrCode /> <span className="h-top-lbl">{t("身份码")}</span>
            </Button>
          </>
        }
      />
      {view === "ready" && p.rows && p.first ? (
        <Banner
          tone="info"
          action={
            <Button variant="ghost" onClick={p.onDismissFirst}>
              {t("确定")}
            </Button>
          }
        >
          {t("请添加至主屏幕并定期备份")}
        </Banner>
      ) : null}
      {view === "ready" && p.rows && p.fresh > 0 ? (
        <Banner
          tone="ok"
          action={
            <Button variant="ghost" onClick={p.onDismissFresh}>
              {t("关闭")}
            </Button>
          }
        >
          {t("收到 {n, number} 份新结果，已存入本机", { n: p.fresh })}
        </Banner>
      ) : null}
      {view === "ready" && p.rows && p.dropped > 0 ? (
        <Banner tone="warn">{t("验证失败，已丢弃 {n, number} 份", { n: p.dropped })}</Banner>
      ) : null}
      {view === "ready" && p.rows && p.counts && p.counts.reviews > 0 ? (
        <Banner tone="warn" onClick={() => p.go("health/review")}>
          {t("{n, number} 份待确认", { n: p.counts.reviews })} ›
        </Banner>
      ) : null}

      {view === "opening" || (view === "ready" && !p.rows && !p.readFailed) ? <Wait /> : null}
      {view === "ready" && p.rows && p.readFailed ? (
        <Banner
          tone="warn"
          action={
            <Button variant="ghost" onClick={p.onReload}>
              {t("重试")}
            </Button>
          }
        >
          {t("数据未能刷新，显示的是上一次读取的结果")}
        </Banner>
      ) : null}
      {view === "ready" && !p.rows && p.readFailed ? (
        <Notice
          title={t("无法读取数据")}
          body={t("请重试，仍失败时请刷新页面")}
          action={<Button onClick={p.onReload}>{t("重试")}</Button>}
        />
      ) : null}
      {view !== "ready" && view !== "opening" ? <DbNotice view={view} onRetry={p.onRetry} trying={p.trying} detail={p.dbDetail} /> : null}

      {start ? <Start go={p.go} apple={p.apple} {...(p.upload ? { upload: p.upload } : {})} /> : null}

      {view === "ready" && groups.length ? (
        <div className="h-cards">
          {groups.map((g) => (
            <CategoryCard
              key={g.category}
              category={g.category}
              rows={g.rows}
              report={g.category === "body" ? scans[0] : undefined}
              fd={g.category === "force" ? latestFd : undefined}
              ride={g.category === "bike" ? latestRide : undefined}
              lab={g.category === "lab" ? (lab ?? undefined) : undefined}
              go={p.go}
              nameOf={p.nameOf}
              open={p.open}
            />
          ))}
        </div>
      ) : null}
    </div>
  );
}

const SHOWN = 4;

function CategoryCard({
  category,
  rows,
  report,
  fd,
  ride,
  lab: upload,
  go,
  nameOf,
  open,
}: {
  category: Category;
  rows: LatestRow[];
  report: BodyScan | undefined;
  fd?: FdSession | undefined;
  ride?: BikeRide | undefined;
  lab?: LastLab | undefined;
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
      </header>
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
                  <span className="h-val-n">{metricName(r.code, r.name)}</span>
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
      {upload ? (
        <button type="button" className="h-report" onClick={() => go(`health/sources/ocr/${upload.importId}`)}>
          <span className="h-report-t">
            <b>{t("最近上传的化验单")}</b>
            <small>{t("检验 {date} · {n, number} 项", { date: day(upload.day), n: upload.metrics })}</small>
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
                    {metricName(r.code, r.name)}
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
          {all ? t("收起") : t("展开其余 {n, number} 项", { n: rest.length - SHOWN })}
          <ChevronDown aria-hidden="true" />
        </button>
      ) : null}
      {rows.length ? (
        <div className="h-srcs">
          {sources(rows).map((r) => (
            <Source key={srcKey(r)} r={r} nameOf={nameOf} />
          ))}
        </div>
      ) : null}
    </section>
  );
}

function Wait() {
  return (
    <div className="h-hold" role="status" aria-label={t("正在解密数据")}>
      <span className="h-hold-ico" data-pulse="" aria-hidden="true">
        <LockKeyhole />
      </span>
      <p className="h-hold-t">{t("正在解密数据")}</p>
      <p className="h-hold-b">{t("健康数据加密保存在这台设备上，每次打开都要先在本机解密才能显示，请稍候")}</p>
      <div className="h-skel" aria-hidden="true">
        <span />
        <span />
        <span />
      </div>
    </div>
  );
}

/** 「在这里使用」（db/handoff.ts）：app.tsx 给，被占着、让出了的两页用 */
export const TakeCtx = createContext<{ state: TakeState; take: () => void }>({ state: "idle", take: () => {} });

function TakeButton() {
  const { state, take } = useContext(TakeCtx);
  return (
    <Button disabled={state === "asking"} onClick={take}>
      {state === "asking" ? t("正在请求…") : t("在这里使用")}
    </Button>
  );
}

function Busy() {
  const { state } = useContext(TakeCtx);
  const body =
    state === "waiting"
      ? t("另一个标签页正在处理数据，处理完会让出，这里随后自动继续")
      : state === "silent"
        ? t("请找到并关掉它（关掉后等几秒）。这里每隔几秒会自动再试，不用一直点")
        : t("同一时间只能在一个标签页中使用 PhysiMind。点「在这里使用」，另一个标签页会让出");
  return (
    <div className="h-hold" data-tone="warn">
      <span className="h-hold-ico" aria-hidden="true">
        <AppWindow />
      </span>
      <p className="h-hold-t">{t("已在另一个标签页打开")}</p>
      {state === "silent" ? (
        <p className="h-hold-alert" role="alert">
          {t("另一个标签页没有回应")}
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
      <p className="h-hold-t">{t("已在另一个标签页继续使用")}</p>
      <p className="h-hold-b">{t("要在这里继续，点「在这里使用」")}</p>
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
        {trying ? t("正在打开…") : t("重试")}
      </Button>
      {trying && slow ? <p className="h-m">{t("比平时慢，可以刷新页面再试")}</p> : null}
    </>
  );
}

/** 要用数据库的页面（记录、待确认、更多……）库开不了时整页的样子，和看板上说的一样：被别的标签页占着、浏览器不让存、打不开。
    back 不给就不放返回（记录、更多：底部导航在） */
export function DbPage({
  view,
  onRetry,
  trying,
  detail,
  back,
  title,
}: {
  view: DbShut;
  onRetry: () => void;
  trying?: boolean | undefined;
  detail?: string | undefined;
  back?: () => void;
  title?: string;
}) {
  return (
    <div className="h-page">
      {back ? <TopBar title={title ?? t("PhysiMind")} back="page" onBack={back} /> : <TopBar title={title ?? t("PhysiMind")} />}
      <DbNotice view={view} onRetry={onRetry} trying={trying} detail={detail} />
    </div>
  );
}

/** 库开不了时说的话（DbPage 和「更多」顶上共用） */
export function DbNotice({
  view,
  onRetry,
  trying,
  detail,
}: {
  view: DbShut;
  onRetry: () => void;
  trying?: boolean | undefined;
  detail?: string | undefined;
}) {
  return (
    <>
      {view === "busy" ? <Busy /> : null}
      {view === "away" ? <Away /> : null}
      {view === "nostore" ? <Notice title={t("此浏览器无法使用本机存储")} body={t("无痕模式或部分浏览器不支持，应用未启用")} /> : null}
      {view === "broken" ? (
        <Notice
          title={t("无法打开本机数据库")}
          body={t("请重试，仍失败时请刷新页面")}
          detail={detail}
          action={<RetryButton onRetry={onRetry} trying={trying} />}
        />
      ) : null}
      {view === "damaged" ? (
        <Notice
          title={t("本机数据库可能已损坏")}
          body={t("为免继续写坏，没有打开它，数据也没有改动。可以在别的浏览器或设备上导入最近的备份")}
          detail={detail}
        />
      ) : null}
    </>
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
      {detail ? <p className="h-note h-notice-detail">{t("错误信息：{detail}", { detail })}</p> : null}
      {action}
    </div>
  );
}
