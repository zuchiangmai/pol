import type { CommandInteraction, EditorialInteraction, InteractionField } from "@pol/app-kit";
import { Button } from "@pol/ui-kit/button";
import { Icon } from "@pol/ui-kit/figures";
import { GeneratedCard } from "@pol/ui-kit/generative";
import { Unsent } from "@pol/ui-kit/unsent";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { isPlainRecord } from "../model.ts";
import { fieldNameOf, formatLanguageTag, ReviewValue } from "./action-review.tsx";
import type { DemosFace, DemosProps, DemosTranslator } from "./shared.ts";

const INTERNAL_SUMMARY_KEYS = new Set(["cid", "bytes", "w", "h", "work", "expectedRev", "expectedOwner", "manuscript"]);
const MAX_VISIBLE_THUMBS = 4;
const MAX_EXCERPT_CHARS = 260;

export interface EditorialMediaItem {
  readonly key: string;
  readonly cid?: string | undefined;
  readonly bytes?: Uint8Array | undefined;
  readonly type?: string | undefined;
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'");
}

function stripInlineMarkdown(line: string): string {
  return line
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/\*([^*]+)\*/g, "$1")
    .replace(/~~([^~]+)~~/g, "$1")
    .replace(/\b(?:bafkrei|bafy)[a-z0-9]{10,}\b/gi, "")
    .replace(/\b@\d{1,2}:\d{2}(?::\d{2})?(?:\s+#\d+)?\b/g, "")
    .replace(/\[\d{1,2}:\d{2}(?::\d{2})?\]/g, "")
    .replace(/^\s*#{1,6}\s+/, "")
    .replace(/^\s*>\s?/, "")
    .replace(/^\s*(?:[-*+]|\d+\.)\s+/, "")
    .replace(/\s+/g, " ")
    .trim();
}

function cleanHtmlToProse(html: string): string {
  return decodeHtmlEntities(
    html
      .replace(/<(?:script|style)[^>]*>[\s\S]*?<\/(?:script|style)>/gi, " ")
      .replace(/<img[^>]*>/gi, " ")
      .replace(/<[^>]+>/g, " "),
  )
    .replace(/\s+/g, " ")
    .trim();
}

function parseManuscriptFallback(raw: unknown): {
  readonly title?: string;
  readonly subtitle?: string;
  readonly body?: string;
} {
  if (typeof raw !== "string" || !raw.trim().startsWith("{")) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isPlainRecord(parsed)) return {};
    const title = typeof parsed.title === "string" ? parsed.title.trim() : undefined;
    const subtitle =
      (typeof parsed.subtitle === "string" ? parsed.subtitle.trim() : undefined) ||
      (typeof parsed.lead === "string" ? parsed.lead.trim() : undefined);
    const parts: string[] = [];
    if (typeof parsed.lead === "string" && parsed.lead.trim() && parsed.lead.trim() !== subtitle) {
      parts.push(parsed.lead.trim());
    }
    if (Array.isArray(parsed.sections)) {
      for (const sec of parsed.sections) {
        if (!isPlainRecord(sec) || !Array.isArray(sec.paragraphs)) continue;
        for (const p of sec.paragraphs) {
          if (isPlainRecord(p) && typeof p.text === "string" && p.kind !== "figure" && p.text.trim()) {
            parts.push(p.text.trim());
          }
          if (parts.join(" ").length >= MAX_EXCERPT_CHARS) break;
        }
        if (parts.join(" ").length >= MAX_EXCERPT_CHARS) break;
      }
    }
    return {
      ...(title ? { title } : {}),
      ...(subtitle ? { subtitle } : {}),
      ...(parts.length ? { body: parts.join(" ") } : {}),
    };
  } catch {
    return {};
  }
}

export function extractEditorialPreview(
  args: Readonly<Record<string, unknown>>,
  editorial: EditorialInteraction | undefined,
  fallbackTitle: string,
): {
  readonly headline: string;
  readonly subtitle: string;
  readonly excerpt: string;
  readonly langLabel: string;
} {
  const fromJson = parseManuscriptFallback(args.manuscript);
  const explicitTitle =
    (editorial?.titleField && typeof args[editorial.titleField] === "string" ? String(args[editorial.titleField]).trim() : "") ||
    fromJson.title ||
    "";
  const explicitSubtitle =
    (editorial?.subtitleField && typeof args[editorial.subtitleField] === "string" ? String(args[editorial.subtitleField]).trim() : "") ||
    fromJson.subtitle ||
    "";
  const rawLang =
    (editorial?.langField && typeof args[editorial.langField] === "string" ? String(args[editorial.langField]).trim() : "") ||
    (typeof args.lang === "string" ? args.lang.trim() : "");
  const langLabel = rawLang ? formatLanguageTag(rawLang) : "";

  let rawBody = editorial?.bodyField && typeof args[editorial.bodyField] === "string" ? String(args[editorial.bodyField]) : "";
  if (!rawBody.trim() && fromJson.body) rawBody = fromJson.body;
  if (!rawBody.trim() && Array.isArray(args.segments)) {
    rawBody = args.segments
      .map((seg) => (typeof seg === "string" ? seg : isPlainRecord(seg) && typeof seg.text === "string" ? seg.text : ""))
      .filter((s) => s.trim())
      .join("\n\n");
  }
  if (!rawBody.trim() && typeof args.about === "string") rawBody = args.about;
  if (!rawBody.trim() && typeof args.summary === "string") rawBody = args.summary;

  let headline = explicitTitle;
  let subtitle = explicitSubtitle;
  let excerpt = "";

  if (rawBody.trim()) {
    const looksHtml = /<(?:p|h[1-6]|div|section|article|br|em|strong)\b/i.test(rawBody);
    if (looksHtml) {
      excerpt = cleanHtmlToProse(rawBody);
    } else {
      const lines = rawBody.split(/\r?\n/);
      const proseLines: string[] = [];
      let sawBody = false;
      for (const rawLine of lines) {
        const trimmed = rawLine.trim();
        if (!trimmed) continue;
        if (/^!\[[^\]]*\]\([^)]*\)$/.test(trimmed)) continue;
        const h1 = /^#\s+(.+)$/.exec(trimmed);
        if (h1?.[1]) {
          const cleanH1 = stripInlineMarkdown(h1[1]);
          if (!headline) {
            headline = cleanH1;
            continue;
          }
          if (cleanH1 === headline) continue;
        }
        const h3 = /^###\s+(.+)$/.exec(trimmed);
        if (h3?.[1] && !sawBody) {
          const cleanH3 = stripInlineMarkdown(h3[1]);
          if (!subtitle) {
            subtitle = cleanH3;
            continue;
          }
          if (cleanH3 === subtitle) continue;
        }
        if (/^#{1,6}\s+/.test(trimmed)) {
          const cleanHeading = stripInlineMarkdown(trimmed);
          if (cleanHeading === headline || cleanHeading === subtitle) continue;
          if (proseLines.length > 0) continue;
          continue;
        }
        const cleaned = stripInlineMarkdown(trimmed);
        if (!cleaned || cleaned === headline || cleaned === subtitle) continue;
        sawBody = true;
        proseLines.push(cleaned);
        if (proseLines.join(" ").length >= MAX_EXCERPT_CHARS) break;
      }
      excerpt = proseLines.join(" ").trim();
    }
  }

  if (excerpt.length > MAX_EXCERPT_CHARS) {
    excerpt = `${excerpt.slice(0, MAX_EXCERPT_CHARS - 1).trimEnd()}…`;
  }
  return {
    headline: headline || fallbackTitle,
    subtitle,
    excerpt,
    langLabel,
  };
}

export function extractEditorialMedia(
  args: Readonly<Record<string, unknown>>,
  editorial: EditorialInteraction | undefined,
): readonly EditorialMediaItem[] {
  const out: EditorialMediaItem[] = [];
  const seenCids = new Set<string>();
  const addItem = (raw: unknown, prefix: string) => {
    if (!isPlainRecord(raw)) return;
    const cid = typeof raw.cid === "string" && raw.cid.trim() ? raw.cid.trim() : undefined;
    const bytes = raw.bytes instanceof Uint8Array && raw.bytes.byteLength > 0 ? raw.bytes : undefined;
    const type = typeof raw.type === "string" && raw.type.startsWith("image/") ? raw.type : undefined;
    if (!cid && !bytes) return;
    if (cid) {
      if (seenCids.has(cid)) return;
      seenCids.add(cid);
    }
    out.push({ key: cid ?? `${prefix}-${out.length}`, cid, bytes, type });
  };
  if (editorial?.coverField) addItem(args[editorial.coverField], "cover");
  if (editorial?.figuresField && Array.isArray(args[editorial.figuresField])) {
    for (const fig of args[editorial.figuresField] as readonly unknown[]) {
      addItem(fig, "fig");
    }
  }
  return out;
}

export function EditorialResultPreview({
  job,
  app,
  args,
  editorial,
  fallbackTitle,
  cards,
  t,
}: {
  readonly job: string;
  readonly app: string;
  readonly args: Readonly<Record<string, unknown>>;
  readonly editorial: EditorialInteraction | undefined;
  readonly fallbackTitle: string;
  readonly cards?: DemosFace["cards"];
  readonly t: DemosTranslator;
}): ReactNode {
  const { headline, subtitle, excerpt } = useMemo(
    () => extractEditorialPreview(args, editorial, fallbackTitle),
    [args, editorial, fallbackTitle],
  );
  const media = useMemo(() => extractEditorialMedia(args, editorial), [args, editorial]);
  const visibleMedia = useMemo(() => media.slice(0, MAX_VISIBLE_THUMBS), [media]);
  const mediaKey = useMemo(() => visibleMedia.map((m) => `${m.key}:${m.bytes?.byteLength ?? 0}`).join("|"), [visibleMedia]);
  const visibleMediaRef = useRef(visibleMedia);
  visibleMediaRef.current = visibleMedia;
  const [urls, setUrls] = useState<Readonly<Record<string, string>>>({});

  useEffect(() => {
    const items = visibleMediaRef.current;
    if (!mediaKey || !items.length) {
      setUrls({});
      return;
    }
    let active = true;
    const createdUrls: string[] = [];
    const nextUrls: Record<string, string> = {};
    const makeUrl = (bytes: Uint8Array, type?: string): string | undefined => {
      if (typeof URL === "undefined" || typeof URL.createObjectURL !== "function") return undefined;
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      const url = URL.createObjectURL(new Blob([copy], { type: type ?? "image/png" }));
      createdUrls.push(url);
      return url;
    };
    const pending: Promise<void>[] = [];
    for (const item of items) {
      if (item.bytes) {
        const direct = makeUrl(item.bytes, item.type);
        if (direct) nextUrls[item.key] = direct;
      } else if (item.cid && cards?.readFile) {
        pending.push(
          Promise.resolve(cards.readFile(job, app, item.cid, item.type))
            .then((file) => {
              if (!active || !file) return;
              const url = makeUrl(file.bytes, file.type);
              if (url) {
                nextUrls[item.key] = url;
                setUrls((prev) => ({ ...prev, [item.key]: url }));
              }
            })
            .catch(() => {}),
        );
      }
    }
    setUrls(nextUrls);
    void Promise.all(pending);
    return () => {
      active = false;
      for (const url of createdUrls) {
        if (typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
          URL.revokeObjectURL(url);
        }
      }
    };
  }, [mediaKey, cards, job, app]);

  const overflowCount = media.length - visibleMedia.length;

  return (
    <div className="dm-editorial-card" data-preview="editorial">
      {headline ? (
        <h4 className="dm-editorial-headline" dir="auto">
          {headline}
        </h4>
      ) : null}
      {subtitle ? (
        <p className="dm-editorial-dek" dir="auto">
          {subtitle}
        </p>
      ) : null}
      {excerpt ? (
        <p className="dm-editorial-excerpt" dir="auto">
          {excerpt}
        </p>
      ) : null}
      {media.length > 0 ? (
        <div className="dm-editorial-figures">
          <div className="dm-editorial-strip">
            {visibleMedia.map((item) => {
              const src = Object.hasOwn(urls, item.key) ? urls[item.key] : undefined;
              return src ? (
                <img key={item.key} className="dm-editorial-thumb" src={src} alt="" loading="lazy" />
              ) : (
                <span key={item.key} className="dm-editorial-thumb dm-editorial-thumb-placeholder" aria-hidden="true">
                  <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
                    <rect x="3" y="4.5" width="18" height="15" rx="2.5" />
                    <circle cx="8.5" cy="9.5" r="1.5" />
                    <path d="M4.5 17l5-5 3.5 3.5 3-3 3.5 4.5" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                </span>
              );
            })}
            {overflowCount > 0 ? <span className="dm-editorial-more">+{overflowCount}</span> : null}
          </div>
          <span className="dm-editorial-count">{t("{count} images", { count: media.length })}</span>
        </div>
      ) : null}
    </div>
  );
}

function hostLabel(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return "";
  try {
    const candidate = /^[a-z][a-z0-9+.-]*:/i.test(trimmed) ? trimmed : `https:${String.fromCharCode(47, 47)}${trimmed}`;
    const host = new URL(candidate).hostname.replace(/^www\./i, "");
    if (host) return host;
  } catch {}
  return trimmed;
}

export function GardenSiteResultPreview({
  hasSiteRow,
  handle,
  cardName,
  cardBio,
  formatSubtitle,
  onOpenCanvas,
  nameLabel,
  bioLabel,
  linksLabel,
  nameValue,
  bioValue,
  links,
  t,
}: {
  readonly hasSiteRow: boolean;
  readonly handle: string;
  readonly cardName: string;
  readonly cardBio: string;
  readonly formatSubtitle: string;
  readonly onOpenCanvas?: (() => void) | undefined;
  readonly nameLabel: string;
  readonly bioLabel: string;
  readonly linksLabel: string;
  readonly nameValue: string;
  readonly bioValue: string;
  readonly links: readonly { readonly label: string; readonly url: string }[];
  readonly t: DemosTranslator;
}): ReactNode {
  const hasDetails = Boolean(nameValue || bioValue || links.length > 0);
  return (
    <div className="dm-garden-result" data-preview="garden-site">
      {hasSiteRow ? (
        <div className="dm-garden-site-row">
          <div className="dm-site-mini" aria-hidden="true">
            <strong dir="auto">{cardName || "—"}</strong>
            {cardBio ? <span dir="auto">{cardBio}</span> : null}
          </div>
          <div className="dm-site-meta">
            <strong dir="auto">{handle ? t("@{handle} Personal Page", { handle }) : t("Personal Page")}</strong>
            <span>{t(formatSubtitle)}</span>
          </div>
          {onOpenCanvas ? (
            <Button type="button" onClick={onOpenCanvas}>
              {t("Preview")}
            </Button>
          ) : null}
        </div>
      ) : null}
      {hasDetails ? (
        <div className="dm-summary-list">
          {nameValue ? (
            <div className="dm-summary-row">
              <span className="dm-summary-key">{nameLabel}</span>
              <span className="dm-summary-val" dir="auto">
                {nameValue}
              </span>
            </div>
          ) : null}
          {bioValue ? (
            <div className="dm-summary-row">
              <span className="dm-summary-key">{bioLabel}</span>
              <span className="dm-summary-val" dir="auto">
                {bioValue}
              </span>
            </div>
          ) : null}
          {links.length > 0 ? (
            <div className="dm-summary-row">
              <span className="dm-summary-key">{linksLabel}</span>
              <div className="dm-link-chips">
                {links.map((link) => (
                  <span key={`${link.url}-${link.label}`} className="dm-link-chip" dir="auto" title={link.url}>
                    {link.label || hostLabel(link.url)}
                  </span>
                ))}
              </div>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export interface SummaryFieldEntry {
  readonly key: string;
  readonly label?: string | undefined;
  readonly rule?: InteractionField | undefined;
  readonly value: unknown;
  readonly boolean: boolean;
  readonly complex: boolean;
  readonly text: string;
}

export function SummaryResultPreview({
  fields,
  formatWhen,
  t,
}: {
  readonly fields: readonly SummaryFieldEntry[];
  readonly formatWhen: (ts: unknown) => string;
  readonly t: DemosTranslator;
}): ReactNode {
  const rows = fields.filter((f) => {
    if (INTERNAL_SUMMARY_KEYS.has(f.key)) return false;
    if (f.value === undefined || f.value === null || f.value === "") return false;
    if (Array.isArray(f.value) && f.value.length === 0) return false;
    if (isPlainRecord(f.value) && Object.keys(f.value).length === 0) return false;
    return true;
  });
  if (!rows.length) return null;
  return (
    <div className="dm-summary-list" data-preview="summary">
      {rows.map((f) => {
        const caption = f.label ?? (f.rule?.label ? t(f.rule.label) : fieldNameOf(f.key, t));
        let rendered: ReactNode;
        if (f.rule?.control === "datetime" && typeof f.value === "number") {
          rendered = <span className="dm-summary-val">{formatWhen(f.value) || String(f.value)}</span>;
        } else if (f.boolean) {
          rendered = <span className="dm-summary-val">{f.value === true ? t("Yes") : t("No")}</span>;
        } else if (f.rule?.control === "slots" && typeof f.value === "string" && f.rule.choiceLabels?.[f.value]) {
          rendered = <span className="dm-summary-val">{t(f.rule.choiceLabels[f.value] ?? f.value)}</span>;
        } else if ((f.key === "lang" || f.key === "language") && typeof f.value === "string") {
          rendered = <span className="dm-summary-val">{formatLanguageTag(f.value)}</span>;
        } else if (Array.isArray(f.value) && f.value.every((item): item is string => typeof item === "string")) {
          rendered = (
            <div className="dm-link-chips">
              {f.value.map((chip) => (
                <span key={chip} className="dm-link-chip" dir="auto">
                  {chip}
                </span>
              ))}
            </div>
          );
        } else if (f.complex) {
          rendered = (
            <div className="dm-summary-val">
              <ReviewValue value={f.value} fieldKey={f.key} t={t} />
            </div>
          );
        } else {
          rendered = (
            <span className="dm-summary-val" dir="auto">
              {f.text}
            </span>
          );
        }
        return (
          <div className="dm-summary-row" key={f.key}>
            <span className="dm-summary-key">{caption}</span>
            {rendered}
          </div>
        );
      })}
    </div>
  );
}

export function CompactReceiptCard({
  deliverableId,
  heading,
  targetSummary,
  statusLabel,
  statusTone,
  pending,
  openRoute,
  openLabel,
  go,
  promptHistory,
  t,
}: {
  readonly deliverableId: string;
  readonly heading: string;
  readonly targetSummary?: string | undefined;
  readonly statusLabel: string;
  readonly statusTone?: "ok" | "warn" | undefined;
  readonly pending: boolean;
  readonly openRoute?: string | undefined;
  readonly openLabel: string;
  readonly go?: DemosProps["go"] | undefined;
  readonly promptHistory?: ReactNode;
  readonly t: DemosTranslator;
}): ReactNode {
  const rowContent = (
    <>
      <span className="dm-receipt-check" data-tone={statusTone === "warn" ? "warn" : undefined} aria-hidden="true">
        <Icon name={statusTone === "warn" ? "i-alert" : "i-check"} />
      </span>
      <div className="dm-receipt-main">
        <h3 className="dm-action-title dm-receipt-title" dir="auto">
          {heading}
        </h3>
        {targetSummary ? (
          <span className="dm-receipt-sub dm-booked dm-committed-v" dir="auto">
            {targetSummary}
          </span>
        ) : null}
      </div>
      <span className="dm-receipt-aside">
        <span className="dm-badge" data-tone={statusTone} role="status">
          {statusLabel}
        </span>
        <Unsent pending={pending} />
        {openRoute && go ? (
          <button
            type="button"
            className="dm-receipt-open"
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              go(openRoute);
            }}
          >
            {openLabel}
            <svg className="dm-receipt-arrow" aria-hidden="true" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.5">
              <path d="M3.5 8.5L8.5 3.5M4.5 3.5h4v4" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
        ) : null}
        {promptHistory ? <Icon name="i-down" /> : null}
      </span>
    </>
  );

  return (
    <GeneratedCard
      kind="approval"
      state="ready"
      className="dm-action-box dm-receipt-compact"
      data-control="actions"
      data-committed="true"
      data-deliverable-id={deliverableId}
      tabIndex={-1}
      aria-label={heading}
    >
      {promptHistory ? (
        <details className="dm-prompt-history">
          <summary className="dm-receipt-row" title={t("View Message")}>
            {rowContent}
          </summary>
          {promptHistory}
        </details>
      ) : (
        <div className="dm-receipt-row">{rowContent}</div>
      )}
    </GeneratedCard>
  );
}

export function isPureReadOnlySummary(
  declaration: CommandInteraction | undefined,
  hasChoices: boolean,
  hasFieldsOverride: boolean,
  hasLookupForm: boolean,
  valid: boolean,
): boolean {
  if (hasChoices || hasLookupForm || !valid) return false;
  if (declaration?.previewKind === "summary") return true;
  if (!declaration && !hasFieldsOverride) return true;
  return false;
}
