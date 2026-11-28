/* 各页共用的小零件：顶栏、横幅、底部标签、指标搜索。界面文字用 t()，原文是简体，不拼接。 */

import { domain } from "@pol/locale/words";
import { AlertDialog, type AlertDialogProps } from "@pol/ui-kit/alert-dialog";
import { Button } from "@pol/ui-kit/button";
import { Chevron } from "@pol/ui-kit/chevron";
import { Input } from "@pol/ui-kit/input";
import {
  ArrowUpFromLine,
  ChevronLeft,
  ChevronRight,
  CirclePlus,
  Ellipsis,
  LayoutDashboard,
  PersonStanding,
  QrCode,
  SmartphoneNfc,
  Wifi,
} from "lucide-react";
import { createContext, type ReactNode, useContext, useEffect, useState } from "react";
import type { MetricHit } from "./db/handlers.ts";
import type { Deps } from "./deps.ts";
import type { Live } from "./face.ts";
import { unitLabel } from "./model.ts";
import { codesNamed, metricName } from "./names.ts";

const t = domain("health");

/* 弹出的纸挂在哪：应用根（.frame.health，app.tsx 给）。不挂进会滚动的内容区（.h-shell）——iOS Safari 把滚动区单独成层，
   挂在里面的纸连同遮罩会被底部导航压住；挂在根上和导航同一层，按 z-index 盖过它，也还在 .health 里、沿用健康的配色 */
export const SheetHost = createContext<HTMLElement | null>(null);
/** The hooks the page was given (face.ts Live), for the parts below it: page.tsx provides them */
export const LiveCtx = createContext<Live | null>(null);
export function useLive(): Live {
  const live = useContext(LiveCtx);
  if (!live) throw new Error("health's parts are drawn inside its page");
  return live;
}
export const useSheetHost = () => useContext(SheetHost);

/** 健康里的确认框：和纸一样挂在应用根上，沿用健康的配色 */
export function Confirm(props: Omit<AlertDialogProps, "container">) {
  return <AlertDialog {...props} container={useSheetHost()} />;
}

/** 顶栏。back：desk 回桌面（看板），page 返回上一层（onBack）；不给就不放（记录、更多是底部导航的一页，用导航走） */
export function TopBar({
  title,
  sub,
  back,
  right,
  onBack,
  wide,
}: {
  title: string;
  /** pol: the heading shown instead of the title on a wide screen, where the side column names the app (the 看板) */
  wide?: string | undefined;
  sub?: string | undefined;
  back?: "desk" | "page";
  right?: ReactNode;
  onBack?: () => void;
}) {
  const live = useContext(LiveCtx);
  /* the city's app switcher already names the app: the title is only for screen readers, the line under it moves down */
  const switched = back === "desk" && !!live?.switcher;
  return (
    <header className="h-top" data-switch={switched ? "" : undefined}>
      {back === "desk" ? (
        /* on a wide screen the side column holds the switcher (or the way back to the desk) instead */
        <span className="h-top-sw">
          {live?.switcher ?? (
            <button type="button" className="home" data-home aria-label={t("返回桌面")}>
              <Chevron />
            </button>
          )}
        </span>
      ) : back === "page" ? (
        <Button variant="ghost" className="h-back" aria-label={t("返回")} onClick={onBack}>
          <ChevronLeft />
        </Button>
      ) : null}
      <div className="h-top-t">
        {wide ? (
          /* pol: one heading, two wordings: the app's name on a phone, the page's on a wide screen (CSS picks) */
          <h1 className={switched ? "visually-hidden" : undefined} data-wide="">
            <span className="h-top-n">{title}</span>
            <span className="h-top-w">{wide}</span>
          </h1>
        ) : (
          <h1 className={switched ? "visually-hidden" : undefined}>{title}</h1>
        )}
        {sub ? <p>{sub}</p> : null}
      </div>
      <div className="h-top-r">{right}</div>
    </header>
  );
}

/** 分组列表里的一行（放在 <ul className="h-rows"> 的 <li> 里）：左边图标和名字，右边当前状态，点了进下一层。
    tone 给状态上色：ok 强调色、warn 提醒色 */
export function RowButton({
  icon,
  label,
  value,
  tone,
  onClick,
}: {
  icon?: ReactNode;
  label: string;
  value?: ReactNode;
  tone?: "ok" | "warn" | undefined;
  onClick: () => void;
}) {
  return (
    <button type="button" className="h-rowbtn" onClick={onClick}>
      {icon ? (
        <span className="h-rowbtn-i" aria-hidden="true">
          {icon}
        </span>
      ) : null}
      <span className="h-rowbtn-l">{label}</span>
      {value ? (
        <span className="h-rowbtn-v" data-tone={tone}>
          {value}
        </span>
      ) : null}
      <ChevronRight aria-hidden="true" />
    </button>
  );
}

export type Tone = "ok" | "warn" | "info";
export function Banner({
  tone = "info",
  children,
  onClick,
  action,
}: {
  tone?: Tone;
  children: ReactNode;
  onClick?: () => void;
  action?: ReactNode;
}) {
  const body = (
    <>
      <span className="h-dot" aria-hidden="true" />
      <span className="h-banner-t">{children}</span>
    </>
  );
  return (
    <div className="h-banner" data-tone={tone} role="status">
      {onClick ? (
        <Button variant="ghost" className="h-banner-b" onClick={onClick}>
          {body}
        </Button>
      ) : (
        body
      )}
      {action}
    </div>
  );
}

type At = "home" | "add" | "more";
const NAV: { id: At; path: string; icon: ReactNode }[] = [
  { id: "home", path: "health", icon: <LayoutDashboard /> },
  { id: "add", path: "health/add", icon: <CirclePlus /> },
  { id: "more", path: "health/more", icon: <Ellipsis /> },
];
const navLabel = (id: At) => (id === "home" ? t("看板") : id === "add" ? t("记录") : t("更多"));

/** 手机：浮在内容下方的圆角胶囊（宽屏由 CSS 隐藏，改用侧栏） */
export function Tabs({ at, go }: { at: At | null; go: (path: string) => void }) {
  return (
    <div className="h-tabs">
      <nav aria-label={t("导航")}>
        {NAV.map((n) => (
          <Button key={n.id} variant="ghost" className="h-tab" aria-current={at === n.id ? "page" : undefined} onClick={() => go(n.path)}>
            {n.icon}
            <span>{navLabel(n.id)}</span>
          </Button>
        ))}
      </nav>
    </div>
  );
}

/** pol: where the side column is: the tab, or one of the pages it links to beside the tabs */
export type Here = At | "seca" | "fd" | "sync" | "link" | "id" | null;

/** 宽屏（≥720px）：浮动的左侧栏（负责人 2026-11-26 选的桌面方案 1），手机由 CSS 隐藏。顶上是城的应用切换（没有时是回桌面键和
    「健康」），然后三个页、「报告」（有了才列）、「其他设备」，最下面身份码 */
export function SideNav({
  here,
  go,
  reports = { seca: false, fd: false },
}: {
  here: Here;
  go: (path: string) => void;
  /** which reports there are now: their rows show only then */
  reports?: { seca: boolean; fd: boolean };
}) {
  const live = useContext(LiveCtx);
  const item = (id: Here, path: string, icon: ReactNode, label: string) => (
    <Button key={path} variant="ghost" className="h-side-i" aria-current={here === id ? "page" : undefined} onClick={() => go(path)}>
      {icon}
      <span>{label}</span>
    </Button>
  );
  return (
    <nav className="h-side" aria-label={t("导航")}>
      <div className="h-side-top">
        {live?.switcher ?? (
          <>
            <button type="button" className="home" data-home aria-label={t("返回桌面")}>
              <Chevron />
            </button>
            <p className="h-side-t">{t("PhysiMind")}</p>
          </>
        )}
      </div>
      {NAV.map((n) => item(n.id, n.path, n.icon, navLabel(n.id)))}
      {reports.seca || reports.fd ? (
        <>
          <p className="h-side-g">{t("报告")}</p>
          {reports.seca ? item("seca", "health/seca", <PersonStanding />, t("身体成分报告")) : null}
          {reports.fd ? item("fd", "health/fd", <ArrowUpFromLine />, t("VALD ForceDecks 测试记录")) : null}
        </>
      ) : null}
      <p className="h-side-g">{t("其他设备")}</p>
      {item("sync", "health/sync", <Wifi />, t("局域网同步"))}
      {item("link", "health/link", <SmartphoneNfc />, t("连接其他设备"))}
      <span className="h-side-sp" />
      {item("id", "health/id", <QrCode />, t("身份码"))}
    </nav>
  );
}

/** 搜指标：打字就搜（代码或名称），点一项交出。manual 为真时只列能手填的 */
/** 手动填写时还没搜，先列出这几个常用的，点一下就选上：体重、收缩压、舒张压、心率、血糖、体温 */
const COMMON = ["loinc:29463-7", "loinc:8480-6", "loinc:8462-4", "loinc:8867-4", "loinc:2339-0", "loinc:8310-5"];

export function MetricPicker({
  db,
  manual,
  onPick,
  label,
}: {
  db: Deps["db"];
  manual?: boolean | undefined;
  onPick: (m: MetricHit) => void;
  label: string;
}) {
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<MetricHit[] | null>(null);
  const [common, setCommon] = useState<MetricHit[]>([]);
  /* 库还没开好就搜，请求会被拒（worker 还没有），结果悄悄丢掉；所以等库就绪再搜，就绪了自动重搜 */
  const ready = useLive().useDb((x) => x.state === "ready");
  useEffect(() => {
    if (!manual || !ready) return;
    let live = true;
    db.rpc
      .metricsByCode({ codes: COMMON })
      .then((found) => {
        if (live) setCommon(COMMON.flatMap((c) => found.filter((m) => m.code === c)));
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [manual, db, ready]);
  useEffect(() => {
    if (!q.trim() || !ready) return setHits(null);
    let live = true;
    /* 目录按英文名搜；界面语言的名字（names.ts）另外按代码取，排在前面 */
    const named = codesNamed(q);
    Promise.all([db.rpc.searchMetrics({ q, manual }), named.length ? db.rpc.metricsByCode({ codes: named }) : Promise.resolve([])])
      .then(([found, local]) => {
        if (!live) return;
        const fit = local.filter((m) => !manual || m.agg === "instant" || m.agg === "cumulative");
        const seen = new Set(fit.map((m) => m.code));
        setHits([...fit, ...found.filter((m) => !seen.has(m.code))]);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [q, manual, db, ready]);
  return (
    <div className="h-pick">
      <div className="h-find">
        {/* pol: 编号, a measure's number (loinc:…): 代码 reads as program code in Traditional Chinese */}
        <Input label={label} placeholder={t("搜索指标名称或编号")} value={q} onChange={(e) => setQ(e.target.value)} autoComplete="off" />
      </div>
      {!q.trim() && common.length ? (
        <ul className="h-common" aria-label={t("常用")}>
          {common.map((m) => (
            <li key={m.code}>
              <Button onClick={() => onPick(m)}>{metricName(m.code, m.name)}</Button>
            </li>
          ))}
        </ul>
      ) : null}
      {hits && !hits.length ? <p className="h-note">{t("未找到指标")}</p> : null}
      {hits?.length ? (
        <ul className="h-hits">
          {hits.map((m) => (
            <li key={m.code}>
              <Button variant="ghost" className="h-hit" onClick={() => onPick(m)}>
                <span className="h-hit-n">{metricName(m.code, m.name)}</span>
                <span className="h-hit-c">
                  {m.code}
                  {m.unit ? ` · ${unitLabel(m.unit)}` : ""}
                </span>
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

/** 单位的几个选项：多单位的指标不预选，没选不能保存 */
export function UnitChoice({
  units,
  value,
  onChange,
  label,
}: {
  units: string[];
  value: string | null;
  onChange: (u: string) => void;
  label: string;
}) {
  return (
    <fieldset className="h-seg">
      <legend>{label}</legend>
      {units.map((u) => (
        <Button key={u} variant={value === u ? "primary" : "secondary"} aria-pressed={value === u} onClick={() => onChange(u)}>
          {unitLabel(u) || u || t("无单位")}
        </Button>
      ))}
    </fieldset>
  );
}

/* V0.2's QR (lib/ui.js qr) is SVG text of a fixed form: its size, its ground and its modules are read out of it and
   drawn as React elements, so no HTML string reaches the page. Anything else draws nothing. */
const QR_SVG =
  /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 (\d+) \1" shape-rendering="crispEdges"><path fill="(#[0-9A-Fa-f]{6})" d="([MmHhVvZz0-9. ]+)"\/><path stroke="(#[0-9A-Fa-f]{6})" d="([MmHhVvZz0-9. ]*)"\/><\/svg>\s*$/;

/** A QR code from V0.2's SVG text (deps.qr), drawn as React elements in a box of `className`. */
export function QrBox({ svg, label, className = "h-qr" }: { svg: string; label: string; className?: string }) {
  const m = QR_SVG.exec(svg);
  return (
    <div className={className} role="img" aria-label={label}>
      {m ? (
        <svg xmlns="http://www.w3.org/2000/svg" viewBox={`0 0 ${m[1]} ${m[1]}`} shapeRendering="crispEdges" aria-hidden="true">
          <path fill={m[2]} d={m[3]} />
          <path stroke={m[4]} d={m[5]} />
        </svg>
      ) : null}
    </div>
  );
}
