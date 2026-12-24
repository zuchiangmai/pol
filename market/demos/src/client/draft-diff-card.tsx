import { Button } from "@pol/ui-kit/button";
import { Icon } from "@pol/ui-kit/figures";
import { type ReactNode, useRef, useState } from "react";
import { isPlainRecord } from "../model.ts";
import { useActionDraft } from "./action-drafts.tsx";
import type { DemosTranslator } from "./shared.ts";
import "./draft-diff-card.css";

const PROPOSAL_OBJECT_TEXT_FIELDS = ["text", "content", "markdown", "body", "summary"] as const;
const PROPOSAL_ROOT_TEXT_FIELDS = ["text", "content", "markdown", "body"] as const;

function stripProposalDiffBaseline(record: Record<string, unknown>): Record<string, unknown> {
  const copy: Record<string, unknown> = { ...record };
  delete copy.previous;
  delete copy.before;
  return copy;
}

export function extractProposalDraft(raw: Record<string, unknown>): {
  readonly title: string;
  readonly beforeText: string;
  readonly initialText: string;
} {
  const bodyObj = isPlainRecord(raw.body) ? raw.body : undefined;
  const draftObj = isPlainRecord(raw.draft) ? raw.draft : undefined;
  const title =
    (typeof raw.title === "string" && raw.title.trim()) ||
    (typeof bodyObj?.title === "string" && bodyObj.title.trim()) ||
    (typeof draftObj?.title === "string" && draftObj.title.trim()) ||
    (typeof raw.summary === "string" && raw.summary.trim()) ||
    "";
  const beforeText =
    (typeof raw.previous === "string" ? raw.previous : undefined) ??
    (typeof raw.before === "string" ? raw.before : undefined) ??
    (typeof raw.original === "string" ? raw.original : undefined) ??
    (typeof bodyObj?.previous === "string" ? bodyObj.previous : undefined) ??
    (typeof bodyObj?.before === "string" ? bodyObj.before : undefined) ??
    (typeof bodyObj?.original === "string" ? bodyObj.original : undefined) ??
    (typeof draftObj?.previous === "string" ? draftObj.previous : undefined) ??
    (typeof draftObj?.before === "string" ? draftObj.before : undefined) ??
    (typeof draftObj?.original === "string" ? draftObj.original : undefined) ??
    "";
  let initialText = "";
  if (bodyObj) {
    for (const field of PROPOSAL_OBJECT_TEXT_FIELDS) {
      if (typeof bodyObj[field] === "string" && bodyObj[field].trim()) {
        initialText = bodyObj[field];
        break;
      }
    }
  }
  if (!initialText && draftObj) {
    for (const field of PROPOSAL_OBJECT_TEXT_FIELDS) {
      if (typeof draftObj[field] === "string" && draftObj[field].trim()) {
        initialText = draftObj[field];
        break;
      }
    }
  }
  if (!initialText) {
    for (const field of PROPOSAL_ROOT_TEXT_FIELDS) {
      if (typeof raw[field] === "string" && raw[field].trim()) {
        initialText = raw[field];
        break;
      }
    }
  }
  if (!initialText && typeof raw.draft === "string") initialText = raw.draft;
  if (!initialText && typeof raw.summary === "string") initialText = raw.summary;
  return { title, beforeText, initialText };
}

export function applyEditedProposal(raw: Record<string, unknown>, editedText: string): Record<string, unknown> {
  const next = stripProposalDiffBaseline(raw);
  let updated = false;
  for (const field of PROPOSAL_ROOT_TEXT_FIELDS) {
    if (typeof next[field] === "string") {
      next[field] = editedText;
      updated = true;
      break;
    }
  }
  if (isPlainRecord(next.body)) {
    const bodyCopy = stripProposalDiffBaseline(next.body);
    let bodyUpdated = false;
    for (const field of PROPOSAL_OBJECT_TEXT_FIELDS) {
      if (typeof bodyCopy[field] === "string") {
        bodyCopy[field] = editedText;
        bodyUpdated = true;
        break;
      }
    }
    if (!bodyUpdated && !updated && !isPlainRecord(next.draft)) {
      bodyCopy.text = editedText;
      if (typeof next.summary === "string") next.summary = editedText;
      bodyUpdated = true;
    }
    next.body = bodyCopy;
    if (bodyUpdated) updated = true;
  }
  if (isPlainRecord(next.draft)) {
    const draftCopy = stripProposalDiffBaseline(next.draft);
    let draftUpdated = false;
    for (const field of PROPOSAL_OBJECT_TEXT_FIELDS) {
      if (typeof draftCopy[field] === "string") {
        draftCopy[field] = editedText;
        draftUpdated = true;
        break;
      }
    }
    if (!draftUpdated && !updated) {
      draftCopy.text = editedText;
      draftUpdated = true;
    }
    next.draft = draftCopy;
    if (draftUpdated) updated = true;
  } else if (typeof next.draft === "string") {
    next.draft = editedText;
    updated = true;
  }
  if (!updated) {
    if (typeof next.summary === "string") next.summary = editedText;
    next.text = editedText;
  }
  return next;
}

interface DraftDiffCardProps {
  readonly draftKey: string;
  readonly title: string;
  readonly badge?: string | undefined;
  readonly beforeText?: string | undefined;
  readonly initialText: string;
  readonly disabled?: boolean | undefined;
  readonly committedLabel?: string | undefined;
  readonly onApply?: ((editedText: string) => Promise<boolean | undefined> | Promise<void>) | undefined;
  readonly onSaveDraft?: ((editedText: string) => Promise<boolean | undefined> | Promise<void>) | undefined;
  readonly onDiscard?: (() => Promise<boolean | undefined> | Promise<void>) | undefined;
  readonly t: DemosTranslator;
}

export function DraftDiffCard({
  draftKey,
  title,
  badge,
  initialText,
  disabled = false,
  committedLabel,
  onApply,
  onSaveDraft,
  onDiscard,
  t,
}: DraftDiffCardProps): ReactNode {
  const session = useActionDraft(draftKey, true, Boolean(committedLabel));
  const [discardedDrafts, setDiscardedDrafts] = session.field("discardedDrafts");
  const [working, setWorking] = useState(false);
  const lockedRef = useRef(false);

  const discarded = discardedDrafts.has(draftKey);
  if (discarded) return null;

  const locked = disabled || working || Boolean(committedLabel);

  const run = async (kind: "apply" | "save" | "discard") => {
    if (lockedRef.current || locked) return;
    lockedRef.current = true;
    setWorking(true);
    try {
      if (kind === "discard") {
        const res = await onDiscard?.();
        if (res !== false) {
          setDiscardedDrafts((prev) => new Set([...prev, draftKey]));
        }
        return;
      }
      if (kind === "apply" && onApply) {
        await onApply(initialText);
        return;
      }
      if (kind === "save" && onSaveDraft) {
        await onSaveDraft(initialText);
      }
    } finally {
      setWorking(false);
      lockedRef.current = false;
    }
  };

  if (committedLabel) {
    return (
      <section className="dm-action-box dm-diff-card dm-receipt-compact" data-control="draft-diff" data-committed="true" aria-label={title}>
        <div className="dm-receipt-row">
          <span className="dm-receipt-check" aria-hidden="true">
            <Icon name="i-check" />
          </span>
          <span className="dm-receipt-title" dir="auto">
            {title}
          </span>
          <span className="dm-badge" data-tone="ok" role="status">
            {committedLabel}
          </span>
        </div>
      </section>
    );
  }

  return (
    <section className="dm-action-box dm-diff-card" data-control="draft-diff" data-committed="false" aria-label={title}>
      <div className="dm-diff-head">
        <h3 className="dm-action-title" dir="auto">
          {title}
        </h3>
        {badge ? <span className="dm-badge">{badge}</span> : null}
      </div>

      {initialText.trim() ? (
        <div className="dm-diff-body" dir="auto">
          {initialText}
        </div>
      ) : null}

      <div className="dm-acts dm-diff-foot">
        {onApply ? (
          <Button type="button" variant="primary" disabled={locked || !initialText.trim()} onClick={() => void run("apply")}>
            {t("Confirm")}
          </Button>
        ) : null}
        {onSaveDraft ? (
          <Button
            type="button"
            variant={onApply ? "secondary" : "primary"}
            disabled={locked || !initialText.trim()}
            onClick={() => void run("save")}
          >
            {t("Save Draft")}
          </Button>
        ) : null}
        {onDiscard ? (
          <Button type="button" variant="ghost" disabled={locked} onClick={() => void run("discard")}>
            {t("Discard")}
          </Button>
        ) : null}
      </div>
    </section>
  );
}

interface SkillDiffSide {
  readonly name?: string | undefined;
  readonly summary?: string | undefined;
  readonly steps?: readonly string[] | undefined;
}

export function SkillDiffPreview({
  after,
  canRevert,
  busy,
  onRevert,
  t,
}: {
  readonly before?: SkillDiffSide | undefined;
  readonly after: { readonly name: string; readonly summary?: string | undefined; readonly steps?: readonly string[] | undefined };
  readonly canRevert?: boolean | undefined;
  readonly busy?: boolean | undefined;
  readonly onRevert?: (() => void | Promise<void>) | undefined;
  readonly t: DemosTranslator;
}): ReactNode {
  const summary = after.summary?.trim() ?? "";
  const steps = (after.steps ?? []).map((step) => step.trim()).filter(Boolean);

  return (
    <div className="dm-skill-diff" data-skill-diff="">
      <div className="dm-diff-head">
        <span className="dm-skill-diff-title" dir="auto">
          {after.name}
        </span>
        {canRevert && onRevert ? (
          <Button type="button" variant="ghost" disabled={busy} onClick={() => void onRevert()}>
            {t("Revert")}
          </Button>
        ) : null}
      </div>
      {summary ? (
        <div className="dm-skill-preview-block">
          <span className="dm-skill-diff-label">{t("Summary")}</span>
          <p className="dm-skill-preview-text" dir="auto">
            {summary}
          </p>
        </div>
      ) : null}
      {steps.length > 0 ? (
        <div className="dm-skill-preview-block">
          <span className="dm-skill-diff-label">{t("Steps")}</span>
          <ol className="dm-skill-preview-steps">
            {Object.entries(steps).map(([slot, step]) => (
              <li key={slot} dir="auto">
                {step}
              </li>
            ))}
          </ol>
        </div>
      ) : null}
    </div>
  );
}
