import { type RecapSource, recapCueHref, recapSlidesHref } from "@pol/app-kit";
import { Button } from "@pol/ui-kit/button";
import { Icon } from "@pol/ui-kit/figures";
import { GeneratedSurface, readActivity } from "@pol/ui-kit/generative";
import { Popover, PopoverClose, PopoverContent, PopoverTrigger } from "@pol/ui-kit/popover";
import { Unsent } from "@pol/ui-kit/unsent";
import { type ReactNode, useMemo, useState } from "react";
import {
  type AdoptTarget,
  archiveDeckCid,
  type DemosDeliverable,
  type DemosReceipt,
  deliverableLangOf,
  deliverableToCleanArticleText,
  deliverableToMarkdown,
  parseBodyJson,
  previewDeliverable,
  workEditionsOf,
} from "../model.ts";
import { formatLanguageTag } from "./action-review.tsx";
import { ArchivePaper } from "./archive-paper.tsx";
import { ArchiveRecap } from "./archive-recap.tsx";
import { ArticleImage } from "./article-image.tsx";
import { Markdown, RichHtmlBlocks } from "./markdown.tsx";
import {
  adoptNavButtonOf,
  copyToClipboardSafe,
  type DemosFace,
  type DemosProps,
  type DemosTranslator,
  deliverableKindLabel,
  isRecapDeliverable,
  outcomeErrorMessage,
} from "./shared.ts";
import {
  buildZuPostVerifyInput,
  channelRows,
  openZuPostSidePanel,
  useZuPostDraftStatus,
  useZuPostExtension,
  type ZuPostVerifyInput,
} from "./zupost-client.ts";
import "./paper-canvas.css";

interface PaperCanvasProps {
  readonly readDeck?: DemosFace["readDeck"];
  readonly useFile: DemosProps["useFile"];
  readonly job: string;
  readonly deliverable: DemosDeliverable;
  readonly deliverables: readonly DemosDeliverable[];
  readonly imported?: boolean;
  readonly postDraftId?: string | undefined;
  readonly onVerifyZuPost?: ((input: ZuPostVerifyInput) => Promise<boolean>) | undefined;
  readonly canReceive?: boolean;
  readonly pair?: string | undefined;
  readonly source?: RecapSource | undefined;
  readonly receipts: readonly DemosReceipt[];
  readonly canManageCity: boolean;
  readonly cityClosed: boolean;
  readonly busy: boolean;
  readonly adopt: DemosFace["adopt"];
  readonly archiveRecap?: DemosFace["archiveRecap"];
  readonly go: DemosProps["go"];
  readonly toast: DemosProps["toast"];
  readonly onSelectDeliverable: (deliverableId: string) => void;
  readonly onBackToProfile?: (() => void) | undefined;
  readonly actionCard?: ReactNode;
  readonly versions?: ReactNode;
  readonly onClose: () => void;
  readonly t: DemosTranslator;
}

export function resolveRecapEditionDraftId(postDraftId: string | undefined, edition: string | undefined): string | undefined {
  if (!postDraftId || !edition) return postDraftId;
  const match = /^(recap-[0-9a-fA-F]+)-(?:zh-Hans|zh-Hant|zh|en|story|manuscript)$/.exec(postDraftId);
  return match ? `${match[1]}-${edition}` : postDraftId;
}

const EDITION_LANG_LABELS: Readonly<Record<string, string>> = {
  en: "English",
  "zh-Hans": "简体中文",
  "zh-Hant": "繁體中文",
  zh: "简体中文",
  th: "ไทย",
  vi: "Tiếng Việt",
  id: "Bahasa Indonesia",
  ja: "日本語",
  ko: "한국어",
  ru: "Русский",
  es: "Español",
  pt: "Português",
  de: "Deutsch",
  fr: "Français",
  hi: "हिन्दी",
};

function editionLanguageLabel(lang: string, fallback: string): string {
  const clean = lang.trim();
  if (!clean) return fallback;
  return EDITION_LANG_LABELS[clean] ?? (formatLanguageTag(clean) || fallback);
}

function languageEditionsOf(drafts: readonly DemosDeliverable[], selected: DemosDeliverable, paired: boolean) {
  const sameWork = workEditionsOf(drafts, selected);
  if (sameWork.length >= 2) {
    const distinctLangs = new Set(sameWork.map((d) => deliverableLangOf(d)));
    if (distinctLangs.size >= 2) {
      return sameWork.map((d) => {
        const lang = deliverableLangOf(d);
        return { id: d.id, lang, label: editionLanguageLabel(lang, d.title) };
      });
    }
  }
  if (!paired) return undefined;
  const articles = drafts
    .filter((d) => d.kind === "post_article")
    .map((d) => {
      const data = parseBodyJson(d.body);
      if (data?.edition === "manuscript" || data?.verbatim === true) return undefined;
      const lang = deliverableLangOf(d);
      return { id: d.id, lang, label: editionLanguageLabel(lang, d.title) };
    })
    .filter((item): item is { id: string; lang: string; label: string } => item !== undefined);
  return articles.length > 1 ? articles : undefined;
}

function Transcript({ text, timeLabel }: { readonly text: string; readonly timeLabel?: string | undefined }) {
  return Array.from(text.matchAll(/^(.+)$/gm), (match) => {
    const cue = /^\[(\d{1,4}:\d\d(?::\d\d)?)\]\s?/.exec(match[0]);
    const time = cue?.[1] ?? (match.index === 0 ? timeLabel : undefined);
    return (
      <div className="dm-recording-line" key={match.index}>
        <time dir="ltr">{time}</time>
        <p dir="auto">{match[0].slice(cue?.[0].length ?? 0)}</p>
      </div>
    );
  });
}

export function PaperCanvasPane({
  pair,
  imported,
  postDraftId,
  onVerifyZuPost,
  canReceive,
  source,
  useFile,
  readDeck,
  job,
  deliverable,
  deliverables,
  receipts,
  canManageCity,
  cityClosed,
  busy,
  adopt,
  archiveRecap,
  go,
  toast,
  onSelectDeliverable,
  onBackToProfile,
  actionCard,
  versions,
  onClose,
  t,
}: PaperCanvasProps): ReactNode {
  const editions = useMemo(() => languageEditionsOf(deliverables, deliverable, Boolean(pair)), [pair, deliverables, deliverable]);
  const edition = editions?.find((item) => item.id === deliverable.id)?.lang;
  const [copied, setCopied] = useState<{
    id: string;
    format: "text" | "markdown";
  }>();
  const preview = useMemo(() => previewDeliverable(deliverable), [deliverable]);
  const surface = preview.kind === "report" ? readActivity(preview.activity, deliverable.id) : undefined;
  const missing = preview.kind === "report" && !preview.text && !surface;
  const editionIdSet = useMemo(() => (editions ? new Set(editions.map((item) => item.id)) : undefined), [editions]);
  const matchingReceipts = receipts.filter(
    (r) => r.job === job && (r.deliverableId === deliverable.id || (r.target === "archive_item" && editionIdSet?.has(r.deliverableId))),
  );
  const latestReceipt = matchingReceipts[0];
  const hasZuPost = useZuPostExtension();
  const [signedDraft, setSignedDraft] = useState<{ readonly deliverableId: string; readonly key: string }>();
  const [verifyingZuPost, setVerifyingZuPost] = useState(false);
  const receiptDraftId = latestReceipt?.target === "post_draft" ? latestReceipt.targetKeys[0] : undefined;
  const resolvedPostDraftId = pair ? resolveRecapEditionDraftId(postDraftId, edition) : postDraftId;
  const signedDraftId = signedDraft?.deliverableId === deliverable.id ? signedDraft.key : undefined;
  const activeDraftId = pair
    ? (resolvedPostDraftId ?? signedDraftId ?? receiptDraftId)
    : (signedDraftId ?? receiptDraftId ?? resolvedPostDraftId);
  const sourceLang = useMemo(() => parseBodyJson(deliverable.body)?.lang, [deliverable.body]);
  const zuPostStatus = useZuPostDraftStatus(activeDraftId, typeof sourceLang === "string" && sourceLang.trim() ? sourceLang : edition);

  const handleAdopt = async (target: AdoptTarget): Promise<void> => {
    const res = await adopt({ job, deliverableId: deliverable.id, target });
    if (!res.ok) {
      toast(outcomeErrorMessage(res, t("Couldn’t sign off deliverable. Try again.")), true);
      return;
    }
    const nextKey = target === "post_draft" ? res.data.keys[0] : undefined;
    if (nextKey) setSignedDraft({ deliverableId: deliverable.id, key: nextKey });
  };

  const handleOpenInZuPost = async (): Promise<void> => {
    openZuPostSidePanel(activeDraftId ? { draftId: activeDraftId } : undefined);
    if (activeDraftId) return;
    const res = await adopt({ job, deliverableId: deliverable.id, target: "post_draft" });
    if (!res.ok) {
      toast(outcomeErrorMessage(res, t("Couldn’t sign off deliverable. Try again.")), true);
      return;
    }
    const nextKey = res.data.keys[0];
    if (nextKey) {
      setSignedDraft({ deliverableId: deliverable.id, key: nextKey });
      openZuPostSidePanel({ draftId: nextKey });
    }
  };

  const handleVerifyZuPost = async (): Promise<void> => {
    if (!onVerifyZuPost || zuPostStatus.inspections.length === 0 || verifyingZuPost) return;
    setVerifyingZuPost(true);
    try {
      await onVerifyZuPost(
        buildZuPostVerifyInput({
          job,
          deliverableId: deliverable.id,
          title: deliverable.title,
          inspections: zuPostStatus.inspections,
        }),
      );
    } finally {
      setVerifyingZuPost(false);
    }
  };

  const copy = async (format: "text" | "markdown"): Promise<void> => {
    const text = format === "text" ? deliverableToCleanArticleText(deliverable) : deliverableToMarkdown(deliverable);
    if (!(await copyToClipboardSafe(text))) {
      setCopied(undefined);
      toast(t("Couldn’t copy."), true);
    } else if (pair || (preview.kind === "post_article" && format === "markdown")) toast(t("Copied"));
    else setCopied({ id: deliverable.id, format });
  };

  const navSpec =
    latestReceipt && latestReceipt.target !== "plugin_command"
      ? adoptNavButtonOf(latestReceipt.target, t, deliverable.kind === "archive_batch" ? latestReceipt.targetKeys[0] : undefined)
      : undefined;
  const article = preview.kind === "post_article";
  const slides = article ? preview.transcriptSlides : undefined;
  const deck = slides ? source?.pictures.find((p) => p.slide)?.ref : undefined;
  const partial = slides && preview.kind === "post_article" && preview.blocks.filter((b) => b.kind === "image").length < slides;
  const rawBody = parseBodyJson(deliverable.body);
  const isRecapArticle =
    isRecapDeliverable(deliverable) ||
    Boolean(
      pair &&
        preview.kind === "post_article" &&
        rawBody?.workKind !== "article" &&
        rawBody?.edition !== "manuscript" &&
        rawBody?.verbatim !== true,
    );
  const hasRecording = Boolean(
    source && source.from.length >= 1 && (source.audio || source.transcript || source.parts?.length || source.recordingParts?.length),
  );
  const canArchive = canManageCity && !cityClosed && hasRecording;

  return (
    <aside
      className="dm-canvas-pane"
      aria-label={t("Canvas")}
      data-recap={editions ? "" : undefined}
      data-reader={article ? "" : undefined}
    >
      <div className="dm-drawer-top">
        <div className="dm-acts">
          {onBackToProfile ? (
            <button type="button" className={article ? "dm-icon-pill" : "dm-pill-btn"} aria-label={t("Profile")} onClick={onBackToProfile}>
              ← {article ? null : t("Profile")}
            </button>
          ) : null}
          {article ? null : (
            <span className="dm-badge">{isRecapDeliverable(deliverable) ? t("Recap") : deliverableKindLabel(deliverable.kind, t)}</span>
          )}
          {latestReceipt ? (
            <>
              <span className="dm-badge" data-tone="ok">
                {t("Signed Off")}
              </span>
              <Unsent pending={latestReceipt.pending} />
            </>
          ) : null}
        </div>

        {editions ? (
          <nav className="dm-seg-bar dm-canvas-editions" aria-label={t("Language")}>
            {editions.map((item) => (
              <button
                key={item.id}
                type="button"
                className="dm-seg-btn"
                data-lang={item.lang}
                aria-pressed={item.id === deliverable.id}
                onClick={() => onSelectDeliverable(item.id)}
              >
                {item.label}
              </button>
            ))}
          </nav>
        ) : article ? (
          <span className="dm-paper-kind">{isRecapArticle ? t("Recap") : t("Article")}</span>
        ) : null}
        <div className="dm-acts">
          <button type="button" className="dm-icon-pill" aria-label={t("Close")} onClick={onClose}>
            ×
          </button>
        </div>
      </div>

      {!pair && !editions && deliverables.length > 1 ? (
        <div className="dm-canvas-tabs">
          {deliverables.map((d) => (
            <button
              key={d.id}
              title={d.title}
              type="button"
              className="dm-seg-btn"
              aria-pressed={d.id === deliverable.id}
              onClick={() => onSelectDeliverable(d.id)}
            >
              {d.title}
            </button>
          ))}
        </div>
      ) : null}

      <div className="dm-paper-scroll">
        {actionCard ?? (
          <article className="dm-paper-doc" data-article-edition={edition}>
            {preview.kind === "post_article" ? (
              <div className="dm-article">
                <h2 className="dm-article-title" dir="auto">
                  {preview.title}
                </h2>
                {deck && slides ? (
                  <a href={recapSlidesHref(deck)} className="dm-deck-link">
                    {partial ? t("View all {count} slides", { count: slides }) : t("Open Slides")}
                  </a>
                ) : null}
                {preview.lead ? (
                  <p className="dm-article-lead" dir="auto">
                    {preview.lead}
                  </p>
                ) : null}
                {preview.blocks.map((block) => {
                  if (block.kind === "divider") return <hr key={block.id} className="dm-hr" />;
                  if (block.kind === "heading") {
                    return (
                      <h3 key={block.id} className="dm-article-h" dir="auto">
                        {block.text}
                      </h3>
                    );
                  }
                  if (block.kind === "quote") {
                    return (
                      <blockquote key={block.id} className="dm-quote" dir="auto">
                        {block.timeLabel ? (
                          <time className="dm-caption" dir="ltr">
                            {source?.recording ? (
                              <a href={recapCueHref(source.recording, block.timeLabel)}>{block.timeLabel}</a>
                            ) : (
                              block.timeLabel
                            )}
                          </time>
                        ) : null}
                        {block.richBlocks ? <RichHtmlBlocks blocks={block.richBlocks} /> : block.text}
                        {block.cite ? <cite className="dm-cite">{block.cite}</cite> : null}
                      </blockquote>
                    );
                  }
                  if (block.kind === "image" && block.blob) {
                    const isRoomPhoto =
                      !block.slide && (isRecapArticle || Boolean(source?.pictures.some((p) => !p.slide && p.cid === block.blob?.cid)));
                    const caption =
                      slides && block.slide
                        ? t("Slide {number}", { number: block.slide })
                        : isRoomPhoto
                          ? undefined
                          : block.caption?.trim() || undefined;
                    return (
                      <figure key={block.id} className="dm-figure dm-slide-figure">
                        <ArticleImage
                          className="dm-img dm-slide-img"
                          blob={block.blob}
                          alt={caption ?? block.blob.alt ?? preview.title}
                          useFile={useFile}
                        />
                        {caption ? (
                          <figcaption className="dm-caption">
                            {caption}
                            {block.timeLabel ? <time dir="ltr">{block.timeLabel}</time> : null}
                          </figcaption>
                        ) : null}
                      </figure>
                    );
                  }
                  if (slides && block.kind === "paragraph") {
                    return <Transcript key={block.id} text={block.text ?? ""} timeLabel={block.timeLabel} />;
                  }
                  if (block.timeLabel) {
                    return (
                      <div key={block.id}>
                        <time className="dm-caption" dir="ltr">
                          {block.timeLabel}
                        </time>
                        {block.richBlocks ? (
                          <RichHtmlBlocks blocks={block.richBlocks} />
                        ) : (
                          <Markdown text={block.text ?? ""} onNavigate={go} t={t} />
                        )}
                      </div>
                    );
                  }
                  if (block.richBlocks && block.richBlocks.length > 0) {
                    return <RichHtmlBlocks key={block.id} blocks={block.richBlocks} />;
                  }
                  return <Markdown key={block.id} text={block.text ?? ""} onNavigate={go} t={t} />;
                })}
              </div>
            ) : null}

            {preview.kind === "archive_batch" ? (
              <ArchivePaper
                key={JSON.stringify([job, deliverable.id, archiveDeckCid(deliverable)])}
                job={job}
                deliverable={deliverable}
                preview={preview}
                readDeck={readDeck}
                t={t}
              />
            ) : null}

            {preview.kind === "bulletin_notice" ? (
              <div className="dm-article">
                {preview.pinned ? <span className="dm-badge">{t("Pinned Notice")}</span> : null}
                {preview.title ? (
                  <h2 className="dm-article-title" dir="auto">
                    {preview.title}
                  </h2>
                ) : null}
                <Markdown text={preview.text} onNavigate={go} t={t} />
              </div>
            ) : null}

            {preview.kind === "report" ? (
              <div className="dm-article">
                <h2 className="dm-article-title" dir="auto">
                  {preview.title}
                </h2>
                {missing ? <p role="status">{t("Unavailable")}</p> : <Markdown text={preview.text} onNavigate={go} t={t} />}
                {surface ? <GeneratedSurface surface={surface} /> : null}
                {preview.tags.length > 0 ? (
                  <div className="dm-acts">
                    {preview.tags.map((tag) => (
                      <span key={tag} className="dm-badge">
                        #{tag}
                      </span>
                    ))}
                  </div>
                ) : null}
              </div>
            ) : null}
          </article>
        )}
        {versions}
      </div>

      {actionCard || missing ? null : (
        <>
          {hasZuPost && (zuPostStatus.inspections.length > 0 || zuPostStatus.published.length > 0) ? (
            <div className="dm-zupost-bar">
              <div className="dm-acts" aria-live="polite">
                {channelRows(zuPostStatus.inspections).map(({ item, label }) => (
                  <span
                    key={`${item.channel}:${item.accountId}`}
                    className="dm-zupost-chip"
                    data-tone={item.status === "stopped" || item.domAudit.warningText ? "warn" : "ok"}
                  >
                    {item.screenshotDataUrl ? <img className="dm-zupost-thumb" src={item.screenshotDataUrl} alt="" /> : null}
                    <span>
                      {label}
                      {item.activeHandle ? (
                        <>
                          {" "}
                          · <bdi>{item.activeHandle}</bdi>
                        </>
                      ) : null}
                      {" · "}
                      {item.status === "stopped" ? t("Stopped") : item.domAudit.warningText ? t("Needs review") : t("Draft")}
                    </span>
                  </span>
                ))}
                {channelRows(zuPostStatus.published).map(({ item, label }) => (
                  <a
                    key={`${item.channel}:${item.accountId}:pub`}
                    className="dm-badge"
                    data-tone="ok"
                    href={item.publishedUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    <span>
                      {label}
                      {item.activeHandle ? (
                        <>
                          {" "}
                          · <bdi>{item.activeHandle}</bdi>
                        </>
                      ) : null}
                      {" · "}
                      {t("Published")} ↗
                    </span>
                  </a>
                ))}
              </div>
              {onVerifyZuPost && zuPostStatus.inspections.length > 0 ? (
                <Button type="button" variant="ghost" disabled={busy || verifyingZuPost} onClick={() => void handleVerifyZuPost()}>
                  {t("Verify Draft")}
                </Button>
              ) : null}
            </div>
          ) : null}

          <div className="dm-canvas-foot">
            {pair ? (
              <Popover>
                <PopoverTrigger asChild>
                  <Button type="button" variant="ghost">
                    {t("Copy")}
                    <Icon name="i-down" />
                  </Button>
                </PopoverTrigger>
                <PopoverContent side="top" aria-label={t("Copy")}>
                  <PopoverClose asChild>
                    <button type="button" className="dm-dock-menu-item" onClick={() => void copy("text")}>
                      {t("Copy Text")}
                    </button>
                  </PopoverClose>
                  <PopoverClose asChild>
                    <button type="button" className="dm-dock-menu-item" onClick={() => void copy("markdown")}>
                      {t("Copy Markdown")}
                    </button>
                  </PopoverClose>
                </PopoverContent>
              </Popover>
            ) : (
              <div className="dm-acts">
                {preview.kind === "post_article" ? (
                  <Button type="button" variant="ghost" onClick={() => void copy("text")}>
                    {copied?.id === deliverable.id && copied.format === "text" ? t("Copied") : t("Copy Text")}
                  </Button>
                ) : null}
                {article ? (
                  <Popover>
                    <PopoverTrigger asChild>
                      <Button type="button" variant="ghost" aria-label={t("More")}>
                        <Icon name="i-more" />
                      </Button>
                    </PopoverTrigger>
                    <PopoverContent side="top" aria-label={t("More")}>
                      <PopoverClose asChild>
                        <button type="button" className="dm-dock-menu-item" onClick={() => void copy("markdown")}>
                          {t("Copy Markdown")}
                        </button>
                      </PopoverClose>
                      {!cityClosed && canManageCity ? (
                        <PopoverClose asChild>
                          <button
                            type="button"
                            className="dm-dock-menu-item"
                            disabled={busy}
                            onClick={() => void handleAdopt("archive_item")}
                          >
                            {t("Add to Archive")}
                          </button>
                        </PopoverClose>
                      ) : null}
                      {!cityClosed ? (
                        <PopoverClose asChild>
                          <button type="button" className="dm-dock-menu-item" disabled={busy} onClick={() => void handleAdopt("post_note")}>
                            {t("Publish Post")}
                          </button>
                        </PopoverClose>
                      ) : null}
                    </PopoverContent>
                  </Popover>
                ) : (
                  <Button type="button" variant="ghost" onClick={() => void copy("markdown")}>
                    {copied?.id === deliverable.id && copied.format === "markdown" ? t("Copied") : t("Copy Markdown")}
                  </Button>
                )}
              </div>
            )}

            <div className="dm-acts">
              {navSpec && !pair ? (
                <Button type="button" variant={article && !hasZuPost ? "primary" : "ghost"} onClick={() => go(navSpec.route)}>
                  {navSpec.label}
                </Button>
              ) : null}

              {canArchive && source && archiveRecap && isRecapArticle && preview.kind === "post_article" ? (
                <ArchiveRecap
                  key={`${source.id}:${deliverable.id}`}
                  job={job}
                  deliverableId={deliverable.id}
                  article={preview}
                  archiveRecap={archiveRecap}
                  busy={busy}
                  go={go}
                  t={t}
                />
              ) : isRecapArticle && !pair && canManageCity && !cityClosed && !latestReceipt && preview.kind === "post_article" ? (
                <Button type="button" variant="ghost" disabled={busy} onClick={() => void handleAdopt("archive_item")}>
                  {t("Add to Archive")}
                </Button>
              ) : null}

              {pair ? (
                <Button
                  type="button"
                  variant={hasZuPost && article && !cityClosed ? "ghost" : "primary"}
                  disabled={!canReceive}
                  onClick={() => go(edition ? `${pair}/${edition}` : pair)}
                >
                  {imported ? t("Open in Post") : t("Receive in Post")}
                </Button>
              ) : !article || !navSpec ? (
                <Button
                  type="button"
                  variant={article && !hasZuPost ? "primary" : "ghost"}
                  disabled={busy}
                  onClick={() => void handleAdopt("post_draft")}
                >
                  {t("Save Draft")}
                </Button>
              ) : null}

              {hasZuPost && article && !cityClosed ? (
                <Button type="button" variant="primary" disabled={busy} onClick={() => void handleOpenInZuPost()}>
                  {t("Open in ZuPost")}
                </Button>
              ) : null}

              {(deliverable.kind === "archive_batch" || deliverable.kind === "report") && !cityClosed ? (
                <Button type="button" variant="primary" disabled={busy} onClick={() => void handleAdopt("archive_item")}>
                  {t("Sign to Archive")}
                </Button>
              ) : null}

              {deliverable.kind === "bulletin_notice" && canManageCity && !cityClosed ? (
                <Button type="button" variant="primary" disabled={busy} onClick={() => void handleAdopt("bulletin_notice")}>
                  {t("Post to Notices")}
                </Button>
              ) : null}
            </div>
          </div>
        </>
      )}
    </aside>
  );
}
