import { domain } from "@pol/locale/words";
import { AlertDialog, type AlertDialogProps } from "@pol/ui-kit/alert-dialog";
import { Button } from "@pol/ui-kit/button";
import { Chevron } from "@pol/ui-kit/chevron";
import { Input } from "@pol/ui-kit/input";
import {
  ArrowUpFromLine,
  Bike,
  ChevronLeft,
  ChevronRight,
  Ellipsis,
  LayoutDashboard,
  MessageCircle,
  PersonStanding,
  QrCode,
  ScanLine,
  SmartphoneNfc,
  Wifi,
} from "lucide-react";
import { createContext, type ReactNode, useContext, useEffect, useRef, useState } from "react";
import type { MetricHit } from "./db/handlers.ts";
import type { Deps } from "./deps.ts";
import type { Live } from "./face.ts";
import { unitLabel } from "./model.ts";
import { codesNamed, type MetricTerm, metricName, termLine, termTag } from "./names.ts";

const t = domain("health");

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
  wide?: string | undefined;
  sub?: string | undefined;
  back?: "desk" | "page";
  right?: ReactNode;
  onBack?: () => void;
}) {
  const live = useContext(LiveCtx);
  const switched = back === "desk" && !!live?.switcher;
  const head = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    const at = head.current;
    if (at && (!at.ownerDocument.activeElement || at.ownerDocument.activeElement === at.ownerDocument.body))
      at.focus({ preventScroll: true });
  }, []);
  return (
    <header className="h-top" data-switch={switched ? "" : undefined}>
      {back === "desk" ? (
        <span className="h-top-sw">
          {live?.switcher ?? (
            <button type="button" className="home" data-home aria-label={t("Home")}>
              <Chevron />
            </button>
          )}
        </span>
      ) : back === "page" ? (
        <Button variant="ghost" className="h-back" aria-label={t("Back")} onClick={onBack}>
          <ChevronLeft />
        </Button>
      ) : null}
      <div className="h-top-t">
        {wide ? (
          <h1 ref={head} tabIndex={-1} className={switched ? "visually-hidden" : undefined} data-wide="">
            <span className="h-top-n">{title}</span>
            <span className="h-top-w">{wide}</span>
          </h1>
        ) : (
          <h1 ref={head} tabIndex={-1} className={switched ? "visually-hidden" : undefined}>
            {title}
          </h1>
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

type Tone = "ok" | "warn" | "info";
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

type At = "home" | "chat" | "more";
const NAV: { id: At; path: string; icon: ReactNode }[] = [
  { id: "home", path: "health", icon: <LayoutDashboard /> },
  { id: "chat", path: "health/chat", icon: <MessageCircle /> },
  { id: "more", path: "health/more", icon: <Ellipsis /> },
];
const navLabel = (id: At) => (id === "home" ? t("Dashboard") : id === "chat" ? t("Assistant") : t("More"));

/** 手机：浮在内容下方的圆角胶囊（宽屏由 CSS 隐藏，改用侧栏） */
export function Tabs({ at, go }: { at: At | null; go: (path: string) => void }) {
  return (
    <div className="h-tabs">
      <nav aria-label={t("Navigation")}>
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

type Here = At | "seca" | "fd" | "bike" | "sync" | "link" | "id" | null;

/** 宽屏（≥720px）：浮动的左侧栏（负责人 2026-11-26 选的桌面方案 1），手机由 CSS 隐藏。顶上是城的应用切换（没有时是回桌面键和
    「健康」），然后三个页、「报告」（有了才列）、「其他设备」，最下面扫码检测和身份码 */
export function SideNav({
  here,
  go,
  scan,
  reports = { seca: false, fd: false, bike: false },
}: {
  here: Here;
  go: (path: string) => void;
  scan?: (() => void) | undefined;
  reports?: { seca: boolean; fd: boolean; bike: boolean };
}) {
  const live = useContext(LiveCtx);
  const item = (id: Here, path: string, icon: ReactNode, label: string) => (
    <Button key={path} variant="ghost" className="h-side-i" aria-current={here === id ? "page" : undefined} onClick={() => go(path)}>
      {icon}
      <span>{label}</span>
    </Button>
  );
  return (
    <nav className="h-side" aria-label={t("Navigation")}>
      <div className="h-side-top">
        {live?.switcher ?? (
          <>
            <button type="button" className="home" data-home aria-label={t("Home")}>
              <Chevron />
            </button>
            <p className="h-side-t">{t("PhysiMind")}</p>
          </>
        )}
      </div>
      {NAV.map((n) => item(n.id, n.path, n.icon, navLabel(n.id)))}
      {reports.seca || reports.fd || reports.bike ? (
        <>
          <p className="h-side-g">{t("Reports")}</p>
          {reports.seca ? item("seca", "health/seca", <PersonStanding />, t("Body Composition Report")) : null}
          {reports.fd ? item("fd", "health/fd", <ArrowUpFromLine />, t("VALD ForceDecks Test Records")) : null}
          {reports.bike ? item("bike", "health/bike", <Bike />, t("Rides")) : null}
        </>
      ) : null}
      <p className="h-side-g">{t("Other Devices")}</p>
      {item("sync", "health/sync", <Wifi />, t("Local Network Sync"))}
      {item("link", "health/link", <SmartphoneNfc />, t("Connect Another Device"))}
      <span className="h-side-sp" />
      {scan ? (
        <Button variant="ghost" className="h-side-i" onClick={scan}>
          <ScanLine />
          <span>{t("Scan to test")}</span>
        </Button>
      ) : null}
      {item("id", "health/id", <QrCode />, t("Identity code"))}
    </nav>
  );
}

export function MetricPicker({ db, onPick, label }: { db: Deps["db"]; onPick: (m: MetricHit) => void; label: string }) {
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<MetricHit[] | null>(null);
  const ready = useLive().useDb((x) => x.state === "ready");
  useEffect(() => {
    if (!q.trim() || !ready) return setHits(null);
    let live = true;
    const named = codesNamed(q);
    Promise.all([db.rpc.searchMetrics({ q }), named.length ? db.rpc.metricsByCode({ codes: named }) : Promise.resolve([])])
      .then(([found, local]) => {
        if (!live) return;
        const seen = new Set(local.map((m) => m.code));
        setHits([...local, ...found.filter((m) => !seen.has(m.code))]);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [q, db, ready]);
  return (
    <div className="h-pick">
      <div className="h-find">
        <Input
          label={label}
          placeholder={t("Search by metric name or code")}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          autoComplete="off"
        />
      </div>
      {hits && !hits.length ? <p className="h-note">{t("No metrics found")}</p> : null}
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
          {unitLabel(u) || u || t("No unit")}
        </Button>
      ))}
    </fieldset>
  );
}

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

/** A metric's local name followed by its international name; the tag copies every name on one line */
export function MetricName({ term, copy }: { term: MetricTerm; copy?: ((line: string) => void) | undefined }) {
  const tag = termTag(term);
  const full = [term.en && term.en !== tag ? term.en : null, term.loinc ? `LOINC ${term.loinc}` : null].filter(Boolean).join(" · ") || tag;
  return (
    <span className="h-mn">
      {term.local}
      {tag && copy ? (
        <button
          type="button"
          className="h-mn-x"
          data-tip={`${full}\n${t("Click to copy all its names")}`}
          aria-label={t("{tag}: {full}. Copy all its names", { tag, full })}
          onClick={(e) => {
            e.stopPropagation();
            copy(termLine(term));
          }}
        >
          {tag}
        </button>
      ) : tag ? (
        <span className="h-mn-x" title={full ?? undefined}>
          {tag}
        </span>
      ) : null}
    </span>
  );
}

/** Copies a line of names and says what was copied */
export const copier =
  (deps: Pick<Deps, "copy" | "shell">) =>
  (line: string): void =>
    void deps.copy(line).then((ok) => deps.shell.toast(ok ? t("Copied: {line}", { line }) : t("Couldn’t copy"), !ok));
