import { fmt } from "@pol/ui/helpers";
import { type FormEvent, type ReactNode, useState } from "react";
import type { EchoAddLinkOptions, EchoMentionRole, EchoMentionView, EchoStance } from "../model.ts";
import type { T } from "./face.ts";
import { metricName, platformName } from "./lib/ev.ts";

export function PlatformPill({ pf }: { readonly pf: string }): ReactNode {
  return <span className={`ec-pf ec-pf-${pf}`}>{platformName(pf)}</span>;
}

export function RolePill({
  role,
  creatorMode,
  t,
}: {
  readonly role: EchoMentionRole;
  readonly creatorMode?: boolean;
  readonly t: T;
}): ReactNode {
  const label =
    role === "own"
      ? creatorMode
        ? t("Creator’s posts")
        : t("Official")
      : role === "org"
        ? t("Media and organizations")
        : t("Unique participants");
  return <span className={`ec-role ec-role-${role}`}>{label}</span>;
}

export function StancePill({ stance, t }: { readonly stance: EchoStance; readonly t: T }): ReactNode {
  const label =
    stance === "critique"
      ? t("Critique")
      : stance === "question"
        ? t("Practical questions")
        : stance === "extend"
          ? t("Further discussion")
          : t("Support");
  return <span className={`ec-stance ec-stance-${stance}`}>{label}</span>;
}

function PrecisionMark({ m, t }: { readonly m: EchoMentionView; readonly t: T }): ReactNode {
  if (m.precision === "floor") {
    return (
      <span className="ec-prec floor" title={t("Platform shows a lower bound (like 100k+)")}>
        ≥
      </span>
    );
  }
  if (m.precision === "revisit") {
    return (
      <span className="ec-prec revisit" title={t("Tracked with several snapshots")}>
        {t("Tracked")}
      </span>
    );
  }
  return null;
}

export function MetricChips({ m, t }: { readonly m: EchoMentionView; readonly t: T }): ReactNode {
  const parts: string[] = [];
  for (const [k, v] of m.n) {
    if (v > 0) parts.push(`${metricName(k, t)} ${fmt.number(v)}`);
  }
  if ((m.views ?? 0) > 0) {
    parts.push(`${t("Reads")} ${m.floor ? "≥" : ""}${fmt.number(m.views ?? 0)}`);
  }
  if (parts.length === 0 && m.deltaEng === 0) return null;
  return (
    <span className="ec-metrics">
      {parts.join(" · ")}
      {m.deltaEng > 0 ? <em className="ec-delta">+{fmt.number(m.deltaEng)}</em> : null}
      <PrecisionMark m={m} t={t} />
    </span>
  );
}

/** Highlights a verbatim quote substring safely using React elements. */
export function QuoteHighlight({ text, quote }: { readonly text: string; readonly quote: string }): ReactNode {
  if (!text) return null;
  const cleanQuote = quote.trim();
  if (!cleanQuote) return <span>{text}</span>;
  const idx = text.toLowerCase().indexOf(cleanQuote.toLowerCase());
  if (idx < 0) return <span>{text}</span>;
  const before = text.slice(0, idx);
  const hit = text.slice(idx, idx + cleanQuote.length);
  const after = text.slice(idx + cleanQuote.length);
  return (
    <span>
      {before}
      <mark className="ec-mark">{hit}</mark>
      {after}
    </span>
  );
}

/** Shared-scale `D0..D+7` mini bar sparkline for cross-event comparison. */
export function Sparkline7d({ bins, maxScale }: { readonly bins: readonly number[]; readonly maxScale: number }): ReactNode {
  const denom = Math.max(1, maxScale);
  const w = 72;
  const h = 22;
  const gap = 2;
  const count = Math.max(1, bins.length);
  const barW = (w - gap * (count - 1)) / count;

  return (
    <svg className="ec-spark" viewBox={`0 0 ${w} ${h}`} width={w} height={h} aria-hidden="true">
      <line x1={0} y1={h - 1} x2={w} y2={h - 1} stroke="currentColor" strokeOpacity="0.18" strokeWidth="1" />
      {bins.map((val, idx) => {
        const bh = val > 0 ? Math.max(3, Math.round((val / denom) * (h - 3))) : 0;
        const dayKey = `d${idx}`;
        return bh > 0 ? (
          <rect key={dayKey} x={idx * (barW + gap)} y={h - 1 - bh} width={barW} height={bh} rx={1.5} fill="var(--ui-accent)" />
        ) : null;
      })}
    </svg>
  );
}

/** Deterministic 5x5 symmetric sigil badge for creator watches. */
export function CreatorSigil({ seed, size = 36 }: { readonly seed: string; readonly size?: number }): ReactNode {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  const rects: { readonly key: string; readonly x: number; readonly y: number }[] = [];
  for (let y = 0; y < 5; y++) {
    for (let x = 0; x < 3; x++) {
      if (((h >>> (y * 3 + x)) & 1) === 1) {
        rects.push({ key: `${x}-${y}`, x: 1 + x, y: 1 + y });
        if (x < 2) rects.push({ key: `${4 - x}-${y}`, x: 5 - x, y: 1 + y });
      }
    }
  }
  return (
    <svg className="ec-creator-sigil" width={size} height={size} viewBox="0 0 7 7" aria-hidden="true">
      {rects.map((r) => (
        <rect key={r.key} x={r.x} y={r.y} width={1} height={1} fill="currentColor" />
      ))}
    </svg>
  );
}

/** Mini trend polyline used inside the left watch rail. */
export function MiniTrendSvg({ values, kind }: { readonly values: readonly number[]; readonly kind: "event" | "creator" }): ReactNode {
  const safe = values.length >= 2 ? values : [0, values[0] ?? 0];
  const max = Math.max(1, ...safe);
  const min = Math.min(...safe);
  const pts = safe
    .map((v, i) => {
      const x = (i / Math.max(1, safe.length - 1)) * 52;
      const y = 16 - ((v - min) / Math.max(1, max - min)) * 13;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");
  return (
    <svg width={54} height={18} viewBox="0 0 54 18" aria-hidden="true" className="ec-mini-trend">
      <polyline
        fill="none"
        stroke={kind === "event" ? "var(--ui-clay)" : "var(--ui-accent)"}
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
        points={pts}
      />
    </svg>
  );
}

/** Inline link intake bar placed directly inside each specific Event or Creator post collection. */
export function InlineLinkAdder({
  targetId,
  creatorMode,
  canConfirmImmediately,
  value,
  onValueChange,
  roleDraft,
  onRoleDraftChange,
  addLink,
  toast,
  t,
}: {
  readonly targetId: string;
  readonly creatorMode?: boolean;
  readonly canConfirmImmediately: boolean;
  readonly value?: string;
  readonly onValueChange?: (value: string) => void;
  readonly roleDraft?: EchoMentionRole;
  readonly onRoleDraftChange?: (role: EchoMentionRole) => void;
  readonly addLink: (target: string, url: string, opts?: EchoAddLinkOptions) => Promise<void>;
  readonly toast: (msg: string, err?: boolean) => void;
  readonly t: T;
}): ReactNode {
  const [localUrl, setLocalUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const url = value ?? localUrl;
  const setUrl = onValueChange ?? setLocalUrl;
  const selectedRole = roleDraft ?? "person";

  const onSubmit = (ev: FormEvent): void => {
    ev.preventDefault();
    const trimmed = url.trim();
    if (!trimmed || busy) return;
    setBusy(true);
    const opts: EchoAddLinkOptions | undefined = creatorMode ? { role: selectedRole } : undefined;
    void addLink(targetId, trimmed, opts)
      .then(() => {
        setUrl("");
        toast(canConfirmImmediately ? t("Added link to this watch.") : t("Link added. It will show after the host confirms it."));
      })
      .catch((err: unknown) => {
        toast(err instanceof Error ? err.message : String(err), true);
      })
      .finally(() => setBusy(false));
  };

  return (
    <form className="ec-add-link" onSubmit={onSubmit}>
      <input
        type="text"
        className="ec-input"
        value={url}
        onChange={(ev) => setUrl(ev.target.value)}
        placeholder={t("Paste a Xiaohongshu, WeChat, X, Xiaoyuzhou, Bilibili or web link (share text works too)")}
        aria-label={t("Paste link into this watch")}
      />
      {creatorMode && onRoleDraftChange ? (
        <select
          className="ec-select ec-role-select"
          value={selectedRole}
          aria-label={t("Post role")}
          onChange={(ev) => onRoleDraftChange(ev.target.value as EchoMentionRole)}
        >
          <option value="person">{t("As outside echo")}</option>
          <option value="own">{t("As creator’s own post")}</option>
        </select>
      ) : null}
      <button type="submit" className="ec-btn primary" disabled={busy || url.trim() === ""}>
        {busy ? t("Adding…") : t("Paste Link")}
      </button>
    </form>
  );
}

export function dayBadgeText(day: number | null, t: T): string {
  if (day === null) return t("Ongoing");
  if (day === 0) return t("Event day");
  if (day > 0) return t("Day +{n}", { n: day });
  return t("{n} days before", { n: Math.abs(day) });
}

export function pctText(rate: number | null): string {
  return rate === null ? "—" : `${Math.round(rate * 100)}%`;
}
