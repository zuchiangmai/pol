import type { CityNow, SourceHook } from "@pol/ui";
import { fmt } from "@pol/ui/helpers";
import { Icon } from "@pol/ui-kit/figures";
import { Picture } from "@pol/ui-kit/page-bar";
import { Popover, PopoverContent, PopoverTrigger } from "@pol/ui-kit/popover";
import { type CSSProperties, type ReactNode, type Ref, useRef } from "react";
import type { BarPicture, CityMark, CityWord, CityWords, Say } from "../model.ts";
import { markClass, markColors, markIcon, NO_MARK } from "./marks.ts";

const RING_RADIUS = 9;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;
const DOT_KEYS = ["d1", "d2", "d3"] as const;

type StatusKind = "off" | "seek" | "both" | "send" | "busy" | "done" | "sent" | "bad";

export function ClosedNote({
  useCity,
  t,
}: {
  readonly useCity: SourceHook<CityNow>;
  readonly t: (key: string, params?: Readonly<Record<string, unknown>>) => string;
}): ReactNode {
  const closed = useCity((c) => c.closed);
  if (closed === undefined) return null;
  return (
    <p className="city-closed-note" role="note">
      {t("This city closed on {date}. You can only view it.", { date: fmt.date(closed) })}
    </p>
  );
}

export function Word({
  word,
  words,
  ref,
}: {
  readonly word: CityWord | undefined;
  readonly words: CityWords;
  readonly ref?: Ref<HTMLSpanElement>;
}): ReactNode {
  return (
    <span ref={ref} className={word ? `city-word ${word.tone}` : "city-word"} hidden={word === undefined} aria-live="polite">
      {word?.tone === "dot" ? <span className="visually-hidden">{words.os("New messages")}</span> : word?.text}
    </span>
  );
}

export function Line(): ReactNode {
  return <div className="city-line" aria-hidden="true" />;
}

export function BarImage({ picture, title }: { readonly picture: BarPicture; readonly title: string | undefined }): ReactNode {
  if ("art" in picture) {
    return (
      <Picture
        art={picture.art}
        {...(title === undefined ? {} : { title })}
        {...(picture.ground === undefined ? {} : { ground: picture.ground })}
      />
    );
  }
  const app = picture.app;
  const colors = app ? markColors(app) : undefined;
  return (
    <span
      className={`dot ${app ? markClass(app) : "app"}`}
      style={colors ? ({ "--c": colors.c, "--l": colors.l } as CSSProperties) : undefined}
      title={title}
    >
      <Icon name={markIcon(app ?? NO_MARK)} />
    </span>
  );
}

export function useWordPress(word: CityWord | undefined, need: () => void, open: () => void) {
  const box = useRef<HTMLSpanElement>(null);
  const press = (event: { readonly target: EventTarget }): void => {
    if (word?.tone === "bad" && event.target instanceof Node && box.current?.contains(event.target)) need();
    else open();
  };
  return { box, press };
}

function StatusGlyph({
  kind,
  progress = 0,
  popover = false,
}: {
  readonly kind: StatusKind;
  readonly progress?: number;
  readonly popover?: boolean;
}): ReactNode {
  if (kind === "bad") {
    return (
      <svg
        className="city-status-svg"
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        aria-hidden="true"
      >
        <circle cx="8" cy="8" r="6" />
        <path d="M8 4.8v3.6" />
        <circle cx="8" cy="11.2" r="0.8" fill="currentColor" stroke="none" />
      </svg>
    );
  }
  if (kind === "off") {
    return (
      <svg
        className="city-status-svg"
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <circle className={popover ? undefined : "city-ico-desk"} cx="8" cy="8" r="4.75" />
        {popover ? null : (
          <g className="city-ico-mob">
            <path d="M13.5 11a2.7 2.7 0 0 0-1.6-4.7 3.8 3.8 0 0 0-5.4-2.1" />
            <path d="M4.2 6.4A2.9 2.9 0 0 0 5 12h5.2" />
            <path d="m2.5 2.5 11 11" />
          </g>
        )}
      </svg>
    );
  }
  if (kind === "both") {
    const clamped = Math.max(0, Math.min(1, progress));
    const offset = RING_CIRCUMFERENCE * (1 - clamped);
    return (
      <svg className="city-status-svg" viewBox="0 0 24 24" aria-hidden="true">
        <circle className="city-ring-track" cx="12" cy="12" r={RING_RADIUS} />
        <circle
          className="city-ring-fill"
          cx="12"
          cy="12"
          r={RING_RADIUS}
          strokeDasharray={RING_CIRCUMFERENCE}
          strokeDashoffset={offset}
          transform="rotate(-90 12 12)"
        />
      </svg>
    );
  }
  if (kind === "done" || kind === "sent") {
    return (
      <svg
        className="city-status-svg"
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M3.2 8.4 6.4 11.5 12.8 4.8" />
      </svg>
    );
  }
  return (
    <svg className="city-status-svg city-status-spin" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <circle cx="8" cy="8" r="5.5" stroke="currentColor" strokeOpacity="0.22" strokeWidth="1.6" />
      <path d="M8 2.5a5.5 5.5 0 0 1 5.5 5.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}

export function BarStatus({
  useMark,
  need,
  t,
}: {
  readonly useMark: SourceHook<CityMark>;
  readonly need: () => void;
  readonly t: Say;
}): ReactNode {
  const word = useMark((m) => m.word);
  const line = useMark((m) => m.line);
  const syncedWhen = useMark((m) => m.syncedWhen);
  const pending = useMark((m) => m.pending);
  const cut = useMark((m) => m.cut);
  const said = word?.tone === "dot" ? undefined : word;

  if (said === undefined && line === undefined) {
    return <span className="city-bar-word" aria-live="polite" />;
  }

  if (said?.tone === "bad") {
    return (
      <span className="city-bar-word" aria-live="polite">
        <button type="button" className="city-status-pill bad" data-flow={line?.flow ?? "wait"} onClick={need}>
          <span className="city-status-ico" aria-hidden="true">
            <StatusGlyph kind="bad" />
          </span>
          <span className="city-status-label">
            <span className="city-status-main">{said.text}</span>
          </span>
          {pending ? <span className="city-status-count">{pending}</span> : null}
        </button>
      </span>
    );
  }

  const flow = line?.flow;
  const kind: StatusKind =
    flow === "off"
      ? "off"
      : flow === "seek"
        ? "seek"
        : flow === "both"
          ? "both"
          : flow === "done"
            ? "done"
            : flow === "sent"
              ? "sent"
              : flow === "send"
                ? "send"
                : "busy";

  const progress = line?.progress ?? 0;
  const pct = Math.round(progress * 100);
  const syncLabel = line?.text || t("Syncing…");
  const compactSync = syncLabel.replace(/…$/, "");

  const primaryText =
    kind === "both"
      ? compactSync
      : kind === "done"
        ? t("Synced")
        : kind === "sent"
          ? t("Sent")
          : (said?.text ?? (kind === "seek" ? t("Connecting…") : ""));

  const secondaryText = kind === "off" ? syncedWhen : kind === "both" ? `${pct}%` : undefined;
  const secondarySep = kind === "off" ? " · " : " ";

  const popTitle =
    kind === "both"
      ? `${syncLabel} · ${pct}%`
      : kind === "done"
        ? t("Synced")
        : kind === "sent"
          ? t("Sent")
          : kind === "off" || kind === "seek"
            ? line?.text
              ? `${primaryText} · ${line.text}`
              : primaryText
            : primaryText;

  const showCount = pending !== undefined && pending > 0 && (kind === "off" || kind === "seek");
  const iconProps =
    kind === "both"
      ? {
          role: "progressbar" as const,
          "aria-label": syncLabel,
          "aria-valuemin": 0,
          "aria-valuemax": 100,
          "aria-valuenow": pct,
        }
      : { "aria-hidden": true as const };

  return (
    <span className="city-bar-word" aria-live="polite">
      <Popover>
        <PopoverTrigger asChild>
          <button type="button" className={`city-status-pill ${kind}`} data-flow={flow ?? "busy"}>
            <span className="city-status-ico" {...iconProps}>
              <StatusGlyph kind={kind} progress={progress} />
              {kind === "both" ? (
                <span className="city-status-pct" aria-hidden="true">
                  {pct}
                </span>
              ) : null}
            </span>
            <span className="city-status-label">
              <span className="city-status-main">{primaryText}</span>
              {secondaryText ? (
                <span className="city-status-meta">
                  {secondarySep}
                  {secondaryText}
                </span>
              ) : null}
            </span>
            {showCount ? <span className="city-status-count">{pending}</span> : null}
          </button>
        </PopoverTrigger>
        <PopoverContent className="city-status-pop" align="end" sideOffset={8} collisionPadding={12}>
          <div className="city-status-pop-head">
            <span className={`city-status-pop-ico ${kind}`} aria-hidden="true">
              <StatusGlyph kind={kind} progress={progress} popover />
            </span>
            <span className="city-status-pop-title">{popTitle}</span>
          </div>
          {kind === "both" ? (
            <div className="city-status-pop-track" aria-hidden="true">
              <span className="city-status-pop-fill" style={{ width: `${pct}%` }} />
            </div>
          ) : null}
          {kind === "off" ? <p className="city-status-pop-note">{t("Changes save on this device and sync later.")}</p> : null}
          {pending ? (
            <div className="city-status-pop-foot">
              <span className="city-status-dots" aria-hidden="true">
                {DOT_KEYS.slice(0, Math.min(pending, 3)).map((dotKey) => (
                  <i key={dotKey} />
                ))}
              </span>
              <span>{t("{n, plural, one {# item} other {# items}} not sent", { n: pending })}</span>
            </div>
          ) : null}
          {cut ? <p className="city-status-pop-cut">{t("Showing recent records only")}</p> : null}
        </PopoverContent>
      </Popover>
    </span>
  );
}
