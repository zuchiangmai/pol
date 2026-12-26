import { domain } from "@pol/locale/words";
import { AlertDialog, type AlertDialogProps } from "@pol/ui-kit/alert-dialog";
import { Button } from "@pol/ui-kit/button";
import { Chevron } from "@pol/ui-kit/chevron";
import { Input } from "@pol/ui-kit/input";
import {
  ArrowUpFromLine,
  BedDouble,
  Bike,
  ChevronLeft,
  ChevronRight,
  Copy,
  Ellipsis,
  Gauge,
  History,
  Layers,
  LayoutDashboard,
  MessageCircle,
  PersonStanding,
} from "lucide-react";
import { createContext, type ReactNode, useContext, useEffect, useState } from "react";
import { BoneTicket, Placeholder } from "./bones.tsx";
import type { MetricHit } from "./db/handlers.ts";
import type { Deps } from "./deps.ts";
import { deviceTitle } from "./devices/device-names.ts";
import type { Live } from "./face.ts";
import { DotMark } from "./loading/dots.tsx";
import { unitLabel } from "./model.ts";
import { codesNamed, lineCode, type MetricTerm, metricName, termLine, termTag } from "./names.ts";

const t = domain("health");

export const SheetHost = createContext<HTMLElement | null>(null);
export const LiveCtx = createContext<Live | null>(null);
export function useLive(): Live {
  const live = useContext(LiveCtx);
  if (!live) throw new Error("health's parts are drawn inside its page");
  return live;
}
export const useSheetHost = () => useContext(SheetHost);

export function Confirm(props: Omit<AlertDialogProps, "container">) {
  return <AlertDialog {...props} container={useSheetHost()} />;
}

const takeFocus = (at: HTMLHeadingElement | null) => {
  if (at && (!at.ownerDocument.activeElement || at.ownerDocument.activeElement === at.ownerDocument.body))
    at.focus({ preventScroll: true });
};

export function TopBar({
  title,
  sub,
  back,
  right,
  onBack,
  wide,
}: {
  title: string | null;
  wide?: string | undefined;
  sub?: string | null | undefined;
  back?: "desk" | "page";
  right?: ReactNode;
  onBack?: () => void;
}) {
  const live = useContext(LiveCtx);
  const switched = back === "desk" && !!live?.switcher;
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
          <h1 ref={takeFocus} tabIndex={-1} className={switched ? "visually-hidden" : undefined} data-wide="">
            <span className="h-top-n">{title}</span>
            <span className="h-top-w">{wide}</span>
          </h1>
        ) : (
          <h1 key={title === null ? "wait" : "name"} ref={takeFocus} tabIndex={-1} className={switched ? "visually-hidden" : undefined}>
            {title ?? (
              <span className="h-top-wait">
                <span className="visually-hidden">{t("Opening…")}</span>
              </span>
            )}
          </h1>
        )}
        {sub ? (
          <p>{sub}</p>
        ) : sub === null ? (
          <p aria-hidden="true">
            <span className="h-top-wait" data-sub="" />
          </p>
        ) : null}
      </div>
      <div className="h-top-r">{right}</div>
    </header>
  );
}

export function RowButton({
  icon,
  label,
  note,
  value,
  tone,
  open,
  onClick,
}: {
  icon?: ReactNode;
  label: string;
  note?: string | undefined;
  value?: ReactNode;
  tone?: "ok" | "warn" | undefined;
  open?: boolean;
  onClick: () => void;
}) {
  return (
    <button type="button" className="h-rowbtn" aria-expanded={open} onClick={onClick}>
      {icon ? (
        <span className="h-rowbtn-i" aria-hidden="true">
          {icon}
        </span>
      ) : null}
      <span className="h-rowbtn-l">
        {label}
        {note ? <small>{note}</small> : null}
      </span>
      {value ? (
        <span className="h-rowbtn-v" data-tone={tone}>
          {value}
        </span>
      ) : null}
      <ChevronRight aria-hidden="true" />
    </button>
  );
}

export function Waiting({ title, note, soon = false, children }: { title: string; note?: string; soon?: boolean; children?: ReactNode }) {
  return (
    <div className="h-notice h-wait" data-soon={soon ? "" : undefined} role="status">
      <DotMark />
      <p className="h-notice-t">{title}</p>
      {note ? <p className="h-note">{note}</p> : null}
      {children}
    </div>
  );
}

const ANY = ["drop", "heart", "moon"] as const;

export const Opening = ({ title = null, back }: { title?: string | null; back: () => void }) => (
  <div className="h-page h-self">
    <TopBar title={title} back="page" onBack={back} />
    <Placeholder shape={ANY} title={t("Opening…")}>
      <BoneTicket />
    </Placeholder>
  </div>
);

export function Failed({ title, retry }: { title: string; retry?: () => void }) {
  return (
    <div className="h-notice" role="alert">
      <p className="h-notice-t">{title}</p>
      {retry ? <Button onClick={retry}>{t("Try Again")}</Button> : null}
    </div>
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
  const body = <span className="h-banner-t">{children}</span>;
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

type Here = At | "all" | "room" | "seca" | "fd" | "bike" | "dynamo" | null;

interface NavRoom {
  room: string;
  name: string;
}

export function SideNav({
  here,
  go,
  room = null,
  roomPast = false,
  roomKnown = true,
  reports = { seca: false, fd: false, bike: false, dynamo: false },
}: {
  here: Here;
  go: (path: string) => void;
  room?: NavRoom | null;
  roomPast?: boolean;
  roomKnown?: boolean;
  reports?: { seca: boolean; fd: boolean; bike: boolean; dynamo?: boolean };
}) {
  const live = useContext(LiveCtx);
  const item = (id: Here, path: string, icon: ReactNode, label: string, note?: string) => (
    <Button key={path} variant="ghost" className="h-side-i" aria-current={here === id ? "page" : undefined} onClick={() => go(path)}>
      {icon}
      <span className="h-side-l" title={label}>
        {label}
      </span>
      {note ? (
        <small className="h-side-n">
          <span className="visually-hidden">, </span>
          {note}
        </small>
      ) : null}
    </Button>
  );
  const top = NAV.filter((n) => n.id !== "more");
  const more = NAV.find((n) => n.id === "more");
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
      {top.map((n) => item(n.id, n.path, n.icon, navLabel(n.id)))}
      {item("all", "health/all", <Layers />, t("All Data"))}
      {roomKnown ? <p className="h-side-g">{t("Sleep Room")}</p> : null}
      {!roomKnown
        ? null
        : room
          ? item("room", "health/sleep-room/stay", <BedDouble />, room.name, t("Checked in"))
          : roomPast
            ? item("room", "health/sleep-room/history", <History />, t("Stay History"))
            : item("room", "health/sleep-room", <BedDouble />, t("About the Sleep Room"))}
      {reports.seca || reports.fd || reports.bike || reports.dynamo ? (
        <>
          <p className="h-side-g">{t("Reports")}</p>
          {reports.seca ? item("seca", "health/seca", <PersonStanding />, deviceTitle("seca")) : null}
          {reports.fd ? item("fd", "health/fd", <ArrowUpFromLine />, deviceTitle("fd")) : null}
          {reports.bike ? item("bike", "health/bike", <Bike />, deviceTitle("bike")) : null}
          {reports.dynamo ? item("dynamo", "health/dynamo", <Gauge />, deviceTitle("dynamo")) : null}
        </>
      ) : null}
      <span className="h-side-sp" />
      {more ? item(more.id, more.path, more.icon, navLabel(more.id)) : null}
    </nav>
  );
}

export function MetricPicker({ db, onPick, label }: { db: Deps["db"]; onPick: (m: MetricHit) => void; label: string }) {
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<MetricHit[] | null>(null);
  const [failed, setFailed] = useState(false);
  const ready = useLive().useDb((x) => x.state === "ready");
  useEffect(() => {
    setFailed(false);
    if (!q.trim() || !ready) return setHits(null);
    let live = true;
    const named = codesNamed(q);
    Promise.all([db.rpc.searchMetrics({ q }), named.length ? db.rpc.metricsByCode({ codes: named }) : Promise.resolve([])])
      .then(([found, local]) => {
        if (!live) return;
        const seen = new Set(local.map((m) => m.code));
        setFailed(false);
        setHits([...local, ...found.filter((m) => !seen.has(m.code))]);
      })
      .catch(() => {
        if (!live) return;
        setHits(null);
        setFailed(true);
      });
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
      {failed ? (
        <p className="h-warn" role="alert">
          {t("Can’t read the data.")}
        </p>
      ) : null}
      {hits && !hits.length ? <p className="h-note">{t("No metrics found")}</p> : null}
      {hits?.length ? (
        <ul className="h-hits">
          {hits.map((m) => (
            <li key={m.code}>
              <Button variant="ghost" className="h-hit" onClick={() => onPick(m)}>
                <span className="h-hit-n">{metricName(m.code, m.name)}</span>
                <span className="h-hit-c">{[lineCode(m.code), m.unit ? unitLabel(m.unit) : null].filter(Boolean).join(" · ")}</span>
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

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

export function MetricName({ term, copy }: { term: MetricTerm; copy?: ((line: string) => void) | undefined }) {
  const tag = termTag(term);
  const full = term.en && term.en !== tag ? term.en : (tag ?? term.local);
  return (
    <span className="h-mn">
      {term.local}
      {copy && (tag || term.en) ? (
        <button
          type="button"
          className="h-mn-x"
          data-tip={`${full}\n${t("Click to copy all its names")}`}
          aria-label={tag ? t("{tag}: {full}. Copy all its names", { tag, full }) : t("{name}. Copy all its names", { name: full })}
          onClick={(e) => {
            e.stopPropagation();
            copy(termLine(term));
          }}
        >
          {tag ?? <Copy aria-hidden="true" />}
        </button>
      ) : tag ? (
        <span className="h-mn-x" title={full}>
          {tag}
        </span>
      ) : null}
    </span>
  );
}

export const copier =
  (deps: Pick<Deps, "copy" | "shell">) =>
  (line: string): void =>
    void deps.copy(line).then((ok) => deps.shell.toast(ok ? t("Copied: {line}", { line }) : t("Couldn’t copy"), !ok));
