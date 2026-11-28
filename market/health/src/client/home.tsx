/* 首页：只有最近值列表，按类别分组，每行标明来源（检测室、人工录入加录入人、手动）。不画曲线，不做仪表盘卡片。
   每张卡前 3 项大字，下面的列表先列 4 行，其余点「展开」原地列出（化验单一次几十项，不收起首页有好几屏长）。
   有 seca mBCA Pro 的身体成分测量时，身体组成卡里多一行「身体成分报告」，点进报告页（seca.tsx）；
   体重、身高、BMI 照常在卡上（取最新的一次），报告里其余的值不在卡上重复。
   顶上：身份码、记录；横幅：新结果、待确认、丢弃份数、第一次启用的提示。 */

import { domain, fmt, lang as locale } from "@pol/locale/words";
import { Button } from "@pol/ui-kit/button";
import {
  AppWindow,
  ArrowUpFromLine,
  ChevronDown,
  FlaskConical,
  Footprints,
  HeartPulse,
  LockKeyhole,
  Moon,
  PersonStanding,
  QrCode,
  ScanText,
  Shapes,
  SmartphoneNfc,
} from "lucide-react";
import { createContext, type ReactNode, useContext, useEffect, useState } from "react";
import type { BodyScan, Counts, LatestRow } from "./db/handlers.ts";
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
  lab: <FlaskConical />,
  other: <Shapes />,
};

const day = (ms: number) => fmt.date(ms, "short");
/** 一行算哪天：时段（在床时长）按结束（醒来）那天，和睡眠的其他各项同一天 */
const when = (r: Pick<LatestRow, "agg" | "start_ms" | "end_ms">): number =>
  r.agg === "interval" && r.end_ms !== null ? r.end_ms : r.start_ms;

/** 单位的写法：每分钟的（心率、呼吸）按界面语言写 */
const unitText = (u: string): string => (u === "/min" ? t("次/分") : u);

/** 几小时几分（7 小时 12 分；不满 1 小时只写分）：数字和单位分开，单位用小字，和别的数值一样 */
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

/** lab：化验的值照印的位数显示，不取舍 */
export function Value({ s, lab = false }: { s: Shown; lab?: boolean }) {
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

/** 一张卡里的来源：看起来一样的（同一种来源、同一台设备、同一个录入人）只列一次，日期取最新的那条 */
/* 设备名一样的（直连的 WHOOP 和经 Apple 健康导进来的 WHOOP）看起来就是同一个来源，合成一个 */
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
    /* 「已更正」：这个来源里任何一条更正过就标，不只看最新的那条 */
    const corrected = r.corrected || !!had?.corrected;
    newest.set(k, { ...(!had || when(r) > when(had) ? r : had), corrected });
  }
  return [...newest.values()];
};

export function Source({ r, nameOf }: { r: LatestRow; nameOf: (id: string) => string }) {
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

export interface HomeProps {
  view: DbView;
  rows: LatestRow[] | null;
  /** 身体成分测量（最新在前）；还没取到时是 null */
  scans?: BodyScan[] | null;
  /** pol: ForceDecks times on the plates, newest first */
  fd?: FdSession[] | null;
  counts: Counts | null;
  /** 这一次打开页面期间收到的新结果份数 */
  fresh: number;
  /** 这一次打开页面期间丢弃的份数 */
  dropped: number;
  /** 第一次启用，提示加到主屏幕 */
  first: boolean;
  onDismissFirst(): void;
  onDismissFresh(): void;
  onRetry(): void;
  /** 点了重试、这次打开还没结果 */
  trying?: boolean | undefined;
  /** 库开着，但读首页的数据失败了 */
  readFailed?: boolean;
  /** Why the database didn't open, as the worker said it (damaged, broken): shown small, for whoever looks into it */
  dbDetail?: string | undefined;
  onReload?(): void;
  go(path: string): void;
  nameOf(id: string): string;
  /** pol: opens a value the person entered by hand, to change or delete it (record.tsx); without it nothing opens */
  open?(r: LatestRow): void;
  /** pol: the Apple Health import's row (apple-import.tsx, it needs the deps), shown in the getting-started card */
  apple?: ReactNode;
  /** pol: keep the getting-started card although there is data now (the Apple import's sheet, opened from it, is open) */
  keepStart?: boolean;
}

/** pol: with nothing recorded yet, the home page is where to start (owner, 2026-11-26, the 晨光草地 design): the ways
    to add the first data, each going where it is done */
function Start({ go, apple }: { go(path: string): void; apple?: ReactNode }) {
  return (
    <>
      <section className="h-start" aria-labelledby="h-start-t">
        <div className="h-start-h">
          <h2 id="h-start-t">{t("开始记录你的健康")}</h2>
          <p>{t("选一种方式添加第一份数据")}</p>
        </div>
        <ul className="h-rows">
          <li>
            <RowButton icon={<ScanText />} label={t("化验单拍照")} value={t("拍照或选择文件")} onClick={() => go("health/add")} />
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
  const grouped = p.rows ? groupLatest(withBestJump(withoutScans(p.rows, scans), latestFd)) : [];
  /* 只有身体成分测量、没有别的身体数据时，也要有身体组成卡来放报告那一行 */
  const groups =
    view === "ready" && p.rows && scans[0] && !grouped.some((g) => g.category === "body")
      ? [{ category: "body" as Category, rows: [] as LatestRow[] }, ...grouped]
      : grouped;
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
          {t("{n, number} 项待确认", { n: p.counts.reviews })} ›
        </Banner>
      ) : null}

      {/* 库在开（解密）和开好了还在读数据，都是同一个等待页：中间不空白 */}
      {view === "opening" || (view === "ready" && !p.rows && !p.readFailed) ? <Wait /> : null}
      {/* 已经显示着数据，后来再读失败：卡片是上一次的，要说出来 */}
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

      {start ? <Start go={p.go} apple={p.apple} /> : null}

      {/* 只在库开着时画卡片：重开库（开着 → 坏了 → 重试）时不在等待页下面留着旧的 */}
      {view === "ready" && groups.length ? (
        <div className="h-cards">
          {groups.map((g) => (
            <CategoryCard
              key={g.category}
              category={g.category}
              rows={g.rows}
              report={g.category === "body" ? scans[0] : undefined}
              fd={g.category === "force" ? latestFd : undefined}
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

/** 大字下面的列表先列几行；多出来的收起。只多一行时不收（按钮和那一行一样高） */
const SHOWN = 4;

/** 一类一张卡：前 3 项大字，其余一行一项（多了先收起），最底下是来源 */
function CategoryCard({
  category,
  rows,
  report,
  fd,
  go,
  nameOf,
  open,
}: {
  category: Category;
  rows: LatestRow[];
  report: BodyScan | undefined;
  fd?: FdSession | undefined;
  go: (path: string) => void;
  nameOf: (id: string) => string;
  open?: ((r: LatestRow) => void) | undefined;
}) {
  const [all, setAll] = useState(false);
  /* 顺序由 groupLatest 定：关键的几项在前，其余新的在前 */
  const newest = rows.length ? day(Math.max(...rows.map(when))) : report ? day(report.start_ms) : "";
  const top = rows.slice(0, 3);
  const rest = rows.slice(3);
  const folds = rest.length > SHOWN + 1;
  const listed = folds && !all ? rest.slice(0, SHOWN) : rest;
  const lab = category === "lab";
  /* pol: only what the person entered by hand opens; a lab's, a staff member's or a device's value does not */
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

/** 打开时的等待页：数据加密存在本机，每次打开要先在本机解密再读，要等一会儿。下面几张骨架卡示意版面 */
export function Wait() {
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

/** 数据库被另一个标签页占着：整页说清楚为什么、怎么办；点「在这里使用」请它让出，它一关这里也会自动继续 */
export function Busy() {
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
      {/* no answer: said plainly and announced, not just a line that changes under the button */}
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

/** 这一页把库让给了另一个标签页 */
export function Away() {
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

/** 「重试」：点了以后到有结果之前写「正在打开…」、灰着，看得出在试。
    20 秒还没结果（比如网络慢、模块一直没下完）就说一声可以刷新：不设硬超时，第一次打开要下载，慢的时候硬判失败反而误报 */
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
  /** The error as the software said it, small: for whoever looks into it */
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
