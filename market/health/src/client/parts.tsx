import { domain } from "@pol/locale/words";
import { AlertDialog, type AlertDialogProps } from "@pol/ui-kit/alert-dialog";
import { Button } from "@pol/ui-kit/button";
import { Chevron } from "@pol/ui-kit/chevron";
import { ChevronLeft, ChevronRight, Copy } from "lucide-react";
import { createContext, type ReactNode, useContext } from "react";
import { BoneTicket, Placeholder } from "./bones.tsx";
import type { Deps } from "./deps.ts";
import type { Live } from "./face.ts";
import { DotMark } from "./loading/dots.tsx";
import { type MetricTerm, termLine, termTag } from "./names.ts";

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

export function Dotted({ text }: { text: string }) {
  const parts = text.split(" · ");
  if (parts.length < 2) return text;
  return (
    <>
      <span className="visually-hidden">{text}</span>
      <span className="h-parts" aria-hidden="true">
        <span>
          {[...parts.entries()].map(([i, part]) => (
            <span key={`${i}:${part}`}>
              <i>{i ? " · " : null}</i>
              <span>{part}</span>
            </span>
          ))}
        </span>
      </span>
    </>
  );
}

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
          <p>
            <Dotted text={sub} />
          </p>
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
          {typeof value === "string" ? <Dotted text={value} /> : value}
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
