// Shared presentational building blocks for `@pol-market/echo`:
// shared-scale `T+7d` sparklines, platform/role/precision badges, safe verbatim
// `<mark>` quote highlighter, and inline resident link submission bar.

import { fmt } from "@pol/ui/helpers";
import { type FormEvent, type ReactNode, useState } from "react";
import type { EchoMentionRole, EchoMentionView } from "../model.ts";
import type { T } from "./face.ts";
import { METRIC_NAMES, PLATFORM_NAMES } from "./lib/ev.ts";

export function PlatformPill({ pf }: { readonly pf: string }): ReactNode {
  return <span className={`ec-pf ec-pf-${pf}`}>{PLATFORM_NAMES[pf] ?? pf}</span>;
}

export function RolePill({ role, t }: { readonly role: EchoMentionRole; readonly t: T }): ReactNode {
  const label = role === "own" ? t("官方发布") : role === "org" ? t("媒体与机构") : t("独立参与者");
  return <span className={`ec-role ec-role-${role}`}>{label}</span>;
}

export function PrecisionMark({ m, t }: { readonly m: EchoMentionView; readonly t: T }): ReactNode {
  if (m.precision === "floor") {
    return (
      <span className="ec-prec floor" title={t("平台返回下界值（如 10万+）")}>
        ≥
      </span>
    );
  }
  if (m.precision === "revisit") {
    return (
      <span className="ec-prec revisit" title={t("多时间点快照追踪")}>
        {t("已追踪")}
      </span>
    );
  }
  return null;
}

export function MetricChips({ m, t }: { readonly m: EchoMentionView; readonly t: T }): ReactNode {
  const parts: string[] = [];
  for (const [k, v] of m.n) {
    if (v > 0) parts.push(`${METRIC_NAMES[k] ?? k} ${fmt.number(v)}`);
  }
  if ((m.views ?? 0) > 0) {
    parts.push(`${t("阅读")} ${m.floor ? "≥" : ""}${fmt.number(m.views ?? 0)}`);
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

/** Highlights a verbatim quote substring safely using React elements (zero HTML injection). */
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

/** Inline bar letting any signed-in resident paste an external post/article link. */
export function InlineLinkAdder({
  eventId,
  canConfirmImmediately,
  value,
  onValueChange,
  addLink,
  toast,
  t,
}: {
  readonly eventId: string;
  readonly canConfirmImmediately: boolean;
  readonly value?: string;
  readonly onValueChange?: (value: string) => void;
  readonly addLink: (event: string, url: string) => Promise<void>;
  readonly toast: (msg: string, err?: boolean) => void;
  readonly t: T;
}): ReactNode {
  const [localUrl, setLocalUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const url = value ?? localUrl;
  const setUrl = onValueChange ?? setLocalUrl;

  const onSubmit = (ev: FormEvent): void => {
    ev.preventDefault();
    const trimmed = url.trim();
    if (!trimmed || busy) return;
    setBusy(true);
    void addLink(eventId, trimmed)
      .then(() => {
        setUrl("");
        toast(canConfirmImmediately ? t("已收录外部回声链接") : t("已提交链接，待本场发起人确认后公开展示"));
      })
      .catch((err: unknown) => {
        toast(err instanceof Error ? err.message : String(err), true);
      })
      .finally(() => setBusy(false));
  };

  return (
    <form className="ec-add-link" onSubmit={onSubmit}>
      <input
        type="url"
        className="ec-input"
        value={url}
        onChange={(ev) => setUrl(ev.target.value)}
        placeholder={t("粘贴小红书、X、公众号、博客或视频链接…")}
        aria-label={t("补充相关外部链接")}
      />
      <button type="submit" className="ec-btn" disabled={busy || url.trim() === ""}>
        {busy ? t("提交中…") : t("补充链接")}
      </button>
    </form>
  );
}

export function dayBadgeText(day: number | null, t: T): string {
  if (day === null) return t("日期未知");
  if (day === 0) return t("活动当天");
  if (day > 0) return t("第 +{n} 天", { n: day });
  return t("前 {n} 天", { n: Math.abs(day) });
}

export function pctText(rate: number | null): string {
  return rate === null ? "—" : `${Math.round(rate * 100)}%`;
}
