import { Button } from "@pol/ui-kit/button";
import { Unsent } from "@pol/ui-kit/unsent";
import { type ReactNode, useState } from "react";
import {
  type AdoptTarget,
  type DemosDeliverable,
  type DemosReceipt,
  deliverableToCleanArticleText,
  deliverableToMarkdown,
  parseBodyJson,
  previewDeliverable,
} from "../model.ts";
import { ArticleImage } from "./article-image.tsx";
import { Markdown, RichHtmlBlocks } from "./markdown.tsx";
import {
  adoptNavButtonOf,
  copyToClipboardSafe,
  type DemosFace,
  type DemosProps,
  type DemosTranslator,
  deliverableKindLabel,
  outcomeErrorMessage,
} from "./shared.ts";

interface PaperCanvasProps {
  readonly useFile: DemosProps["useFile"];
  readonly job: string;
  readonly deliverable: DemosDeliverable;
  readonly deliverables: readonly DemosDeliverable[];
  readonly pair?: string | undefined;
  readonly receipts: readonly DemosReceipt[];
  readonly canManageCity: boolean;
  readonly cityClosed: boolean;
  readonly busy: boolean;
  readonly adopt: DemosFace["adopt"];
  readonly go: DemosProps["go"];
  readonly toast: DemosProps["toast"];
  readonly onSelectDeliverable: (deliverableId: string) => void;
  readonly onBackToProfile?: (() => void) | undefined;
  readonly actionCard?: ReactNode;
  readonly onClose: () => void;
  readonly t: DemosTranslator;
}

export function PaperCanvasPane({
  pair,
  useFile,
  job,
  deliverable,
  deliverables,
  receipts,
  canManageCity,
  cityClosed,
  busy,
  adopt,
  go,
  toast,
  onSelectDeliverable,
  onBackToProfile,
  actionCard,
  onClose,
  t,
}: PaperCanvasProps): ReactNode {
  const [view, setView] = useState<"illustrated" | "manuscript">("illustrated");
  const edition = pair ? (parseBodyJson(deliverable.body)?.edition === "manuscript" ? "manuscript" : "illustrated") : view;
  const selectEdition = (next: "illustrated" | "manuscript") => {
    if (!pair) {
      setView(next);
      return;
    }
    const target = deliverables.find((item) => parseBodyJson(item.body)?.edition === (next === "illustrated" ? "story" : "manuscript"));
    if (target) onSelectDeliverable(target.id);
  };
  const [copiedMdId, setCopiedMdId] = useState<string | null>(null);
  const [copiedTextId, setCopiedTextId] = useState<string | null>(null);
  const preview = previewDeliverable(deliverable);
  const matchingReceipts = receipts.filter((r) => r.job === job && r.deliverableId === deliverable.id);
  const latestReceipt = matchingReceipts[0];

  const handleAdopt = async (target: AdoptTarget): Promise<void> => {
    const res = await adopt({ job, deliverableId: deliverable.id, target });
    if (!res.ok) {
      toast(outcomeErrorMessage(res, t("Couldn’t sign off deliverable. Try again.")), true);
    }
  };

  const handleCopyMarkdown = async (): Promise<void> => {
    const md = deliverableToMarkdown(deliverable);
    await copyToClipboardSafe(md);
    setCopiedMdId(deliverable.id);
  };

  const handleCopyCleanText = async (): Promise<void> => {
    const cleanText = deliverableToCleanArticleText(deliverable);
    await copyToClipboardSafe(cleanText);
    setCopiedTextId(deliverable.id);
  };

  const navSpec = latestReceipt && latestReceipt.target !== "plugin_command" ? adoptNavButtonOf(latestReceipt.target, t) : undefined;
  const articleBlocks =
    preview.kind === "post_article"
      ? !pair && edition === "manuscript"
        ? preview.blocks.filter((b) => b.kind !== "image" && b.kind !== "divider")
        : preview.blocks
      : [];

  return (
    <aside className="dm-canvas-pane" aria-label={t("Canvas")}>
      <div className="dm-drawer-top">
        <div className="dm-acts">
          {onBackToProfile ? (
            <button type="button" className="dm-pill-btn" onClick={onBackToProfile}>
              ← {t("Profile")}
            </button>
          ) : null}
          <span className="dm-badge">{deliverableKindLabel(deliverable.kind, t)}</span>
          {latestReceipt ? (
            <>
              <span className="dm-badge" data-tone="ok">
                {t("Signed Off")}
              </span>
              <Unsent pending={latestReceipt.pending} />
            </>
          ) : null}
        </div>

        <div className="dm-acts">
          {preview.kind === "post_article" ? (
            <nav className="dm-seg-bar dm-canvas-editions" aria-label={t("Article Edition")}>
              <button
                type="button"
                className="dm-seg-btn"
                data-edition="illustrated"
                aria-pressed={edition === "illustrated"}
                onClick={() => selectEdition("illustrated")}
              >
                {t("Illustrated")}
              </button>
              <button
                type="button"
                className="dm-seg-btn"
                data-edition="manuscript"
                aria-pressed={edition === "manuscript"}
                onClick={() => selectEdition("manuscript")}
              >
                {t("Manuscript")}
              </button>
            </nav>
          ) : null}
          <button type="button" className="dm-icon-pill" aria-label={t("Close")} onClick={onClose}>
            ×
          </button>
        </div>
      </div>

      {!pair && deliverables.length > 1 ? (
        <div className="dm-canvas-tabs">
          {deliverables.map((d) => (
            <button
              key={d.id}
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
          <article className="dm-paper-doc" data-article-edition={preview.kind === "post_article" ? edition : undefined}>
            {preview.kind === "post_article" ? (
              <div className="dm-article">
                <h2 className="dm-article-title" dir="auto">
                  {preview.title}
                </h2>
                {preview.lead ? (
                  <p className="dm-article-lead" dir="auto">
                    {preview.lead}
                  </p>
                ) : null}
                {articleBlocks.map((block) => {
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
                            {block.timeLabel}
                          </time>
                        ) : null}
                        {block.richBlocks ? <RichHtmlBlocks blocks={block.richBlocks} /> : block.text}
                        {block.cite ? <cite className="dm-cite">{block.cite}</cite> : null}
                      </blockquote>
                    );
                  }
                  if (block.kind === "image" && block.blob) {
                    return (
                      <figure key={block.id} className="dm-figure dm-slide-figure">
                        <ArticleImage
                          className="dm-img dm-slide-img"
                          blob={block.blob}
                          alt={block.caption ?? block.blob.alt ?? preview.title}
                          useFile={useFile}
                        />
                        {block.caption ? <figcaption className="dm-caption">{block.caption}</figcaption> : null}
                      </figure>
                    );
                  }
                  if (block.timeLabel) {
                    return (
                      <div key={block.id}>
                        <time className="dm-caption" dir="ltr">
                          {block.timeLabel}
                        </time>
                        {block.richBlocks ? <RichHtmlBlocks blocks={block.richBlocks} /> : <Markdown text={block.text ?? ""} t={t} />}
                      </div>
                    );
                  }
                  if (block.richBlocks && block.richBlocks.length > 0) {
                    return <RichHtmlBlocks key={block.id} blocks={block.richBlocks} />;
                  }
                  return <Markdown key={block.id} text={block.text ?? ""} t={t} />;
                })}
              </div>
            ) : null}

            {preview.kind === "archive_batch" ? (
              <div className="dm-article">
                <h2 className="dm-article-title" dir="auto">
                  {deliverable.title}
                </h2>
                <ul className="dm-batch">
                  {preview.items.map((item) => (
                    <li key={item.id} className="dm-batch-item">
                      <strong dir="auto">{item.title}</strong>
                      {item.url ? (
                        <a className="dm-md-link" href={item.url} target="_blank" rel="noreferrer">
                          {item.url}
                        </a>
                      ) : null}
                      {item.text ? <Markdown text={item.text} t={t} /> : null}
                      {item.tags.length > 0 ? (
                        <div className="dm-acts">
                          {item.tags.map((tag) => (
                            <span key={tag} className="dm-badge">
                              #{tag}
                            </span>
                          ))}
                        </div>
                      ) : null}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}

            {preview.kind === "bulletin_notice" ? (
              <div className="dm-article">
                {preview.pinned ? <span className="dm-badge">{t("Pinned Notice")}</span> : null}
                {preview.title ? (
                  <h2 className="dm-article-title" dir="auto">
                    {preview.title}
                  </h2>
                ) : null}
                <Markdown text={preview.text} t={t} />
              </div>
            ) : null}

            {preview.kind === "report" ? (
              <div className="dm-article">
                <h2 className="dm-article-title" dir="auto">
                  {preview.title}
                </h2>
                <Markdown text={preview.text} t={t} />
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
      </div>

      {actionCard ? null : (
        <div className="dm-canvas-foot">
          <div className="dm-acts">
            {preview.kind === "post_article" ? (
              <Button type="button" variant="ghost" onClick={() => void handleCopyCleanText()}>
                {copiedTextId === deliverable.id ? t("Copied") : t("Copy Text")}
              </Button>
            ) : null}
            <Button type="button" variant="ghost" onClick={() => void handleCopyMarkdown()}>
              {copiedMdId === deliverable.id ? t("Copied") : t("Copy Markdown")}
            </Button>
          </div>

          <div className="dm-acts">
            {navSpec ? (
              <Button type="button" variant="ghost" onClick={() => go(navSpec.route)}>
                {navSpec.label}
              </Button>
            ) : null}

            {pair ? (
              <Button type="button" variant="primary" onClick={() => go(pair)}>
                {t("Open in Post")}
              </Button>
            ) : (
              <Button type="button" variant="ghost" disabled={busy} onClick={() => void handleAdopt("post_draft")}>
                {t("Save Draft")}
              </Button>
            )}

            {!pair && deliverable.kind === "post_article" && !cityClosed ? (
              <Button type="button" variant="primary" disabled={busy} onClick={() => void handleAdopt("post_note")}>
                {t("Publish Note")}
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
      )}
    </aside>
  );
}
