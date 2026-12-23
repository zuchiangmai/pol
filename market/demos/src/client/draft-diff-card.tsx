import { Button } from "@pol/ui-kit/button";
import { type ReactNode, useRef, useState } from "react";
import { isPlainRecord } from "../model.ts";
import { useActionDraft } from "./action-drafts.tsx";
import type { DemosTranslator } from "./shared.ts";
import "./draft-diff-card.css";

interface WordDiffSegment {
  readonly kind: "equal" | "add" | "del";
  readonly text: string;
}

const wordSegmenter =
  typeof Intl !== "undefined" && typeof Intl.Segmenter === "function" ? new Intl.Segmenter("und", { granularity: "word" }) : undefined;

function segmentTokens(input: string): string[] {
  if (!input) return [];
  if (wordSegmenter) {
    const out: string[] = [];
    for (const part of wordSegmenter.segment(input)) {
      if (part.segment) out.push(part.segment);
    }
    return out;
  }
  return input.split(/(\s+|\b)/).filter(Boolean);
}

function coalesceSegments(raw: readonly WordDiffSegment[]): WordDiffSegment[] {
  const out: WordDiffSegment[] = [];
  for (const seg of raw) {
    if (!seg.text) continue;
    const prev = out.at(-1);
    if (prev && prev.kind === seg.kind) {
      out[out.length - 1] = { kind: prev.kind, text: prev.text + seg.text };
    } else {
      out.push(seg);
    }
  }
  return out;
}

function lcsDiffTokens(a: readonly string[], b: readonly string[]): WordDiffSegment[] {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const prefix: WordDiffSegment[] = start > 0 ? [{ kind: "equal", text: a.slice(0, start).join("") }] : [];
  const suffix: WordDiffSegment[] = endA < a.length ? [{ kind: "equal", text: a.slice(endA).join("") }] : [];
  const midA = a.slice(start, endA);
  const midB = b.slice(start, endB);
  if (midA.length === 0 && midB.length === 0) return coalesceSegments([...prefix, ...suffix]);
  if (midA.length === 0) return coalesceSegments([...prefix, { kind: "add", text: midB.join("") }, ...suffix]);
  if (midB.length === 0) return coalesceSegments([...prefix, { kind: "del", text: midA.join("") }, ...suffix]);

  const m = midA.length;
  const n = midB.length;
  if (m * n > 40_000) {
    return coalesceSegments([...prefix, { kind: "del", text: midA.join("") }, { kind: "add", text: midB.join("") }, ...suffix]);
  }

  const width = n + 1;
  const dp = new Uint16Array((m + 1) * width);
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      if (midA[i] === midB[j]) {
        dp[i * width + j] = (dp[(i + 1) * width + j + 1] ?? 0) + 1;
      } else {
        const down = dp[(i + 1) * width + j] ?? 0;
        const right = dp[i * width + j + 1] ?? 0;
        dp[i * width + j] = down >= right ? down : right;
      }
    }
  }

  const middle: WordDiffSegment[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (midA[i] === midB[j]) {
      middle.push({ kind: "equal", text: midA[i] ?? "" });
      i++;
      j++;
    } else if ((dp[(i + 1) * width + j] ?? 0) >= (dp[i * width + j + 1] ?? 0)) {
      middle.push({ kind: "del", text: midA[i] ?? "" });
      i++;
    } else {
      middle.push({ kind: "add", text: midB[j] ?? "" });
      j++;
    }
  }
  while (i < m) {
    middle.push({ kind: "del", text: midA[i] ?? "" });
    i++;
  }
  while (j < n) {
    middle.push({ kind: "add", text: midB[j] ?? "" });
    j++;
  }
  return coalesceSegments([...prefix, ...middle, ...suffix]);
}

export function computeWordDiff(before: string, after: string): readonly WordDiffSegment[] {
  if (before === after) return after ? [{ kind: "equal", text: after }] : [];
  if (!before) return after ? [{ kind: "add", text: after }] : [];
  if (!after) return [{ kind: "del", text: before }];
  return lcsDiffTokens(segmentTokens(before), segmentTokens(after));
}

function WordDiffView({ before, after }: { readonly before: string; readonly after: string }): ReactNode {
  const segments = computeWordDiff(before, after);
  return (
    <div className="dm-diff-body" data-diff-view="word" dir="auto">
      {segments.map((seg, idx) => {
        const key = `${seg.kind}-${idx}`;
        if (seg.kind === "add") {
          return (
            <ins key={key} className="dm-diff-add">
              {seg.text}
            </ins>
          );
        }
        if (seg.kind === "del") {
          return (
            <del key={key} className="dm-diff-del">
              {seg.text}
            </del>
          );
        }
        return <span key={key}>{seg.text}</span>;
      })}
    </div>
  );
}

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
  readonly beforeText: string;
  readonly initialText: string;
  readonly disabled?: boolean | undefined;
  readonly committedLabel?: string | undefined;
  readonly defaultEditing?: boolean | undefined;
  readonly onApply?: ((editedText: string) => Promise<boolean | void>) | undefined;
  readonly onSaveDraft?: ((editedText: string) => Promise<boolean | void>) | undefined;
  readonly onDiscard?: (() => Promise<boolean | void>) | undefined;
  readonly t: DemosTranslator;
}

export function DraftDiffCard({
  draftKey,
  title,
  badge,
  beforeText,
  initialText,
  disabled = false,
  committedLabel,
  defaultEditing = false,
  onApply,
  onSaveDraft,
  onDiscard,
  t,
}: DraftDiffCardProps): ReactNode {
  const session = useActionDraft(draftKey, true, Boolean(committedLabel));
  const [draftTexts, setDraftTexts] = session.field("draftTexts");
  const [discardedDrafts, setDiscardedDrafts] = session.field("discardedDrafts");
  const [editing, setEditing] = useState(defaultEditing);
  const [working, setWorking] = useState(false);
  const lockedRef = useRef(false);

  const discarded = discardedDrafts.has(draftKey);
  if (discarded) return null;

  const currentText = Object.hasOwn(draftTexts, draftKey) ? (draftTexts[draftKey] ?? "") : initialText;
  const baseline = beforeText || (currentText !== initialText ? initialText : "");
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
        const res = await onApply(currentText);
        if (res !== false) setEditing(false);
        return;
      }
      if (kind === "save" && onSaveDraft) {
        const res = await onSaveDraft(currentText);
        if (res !== false) setEditing(false);
      }
    } finally {
      setWorking(false);
      lockedRef.current = false;
    }
  };

  return (
    <section
      className="dm-action-box dm-diff-card"
      data-control="draft-diff"
      data-committed={committedLabel ? "true" : "false"}
      aria-label={title}
    >
      <div className="dm-diff-head">
        <h3 className="dm-action-title" dir="auto">
          {title}
        </h3>
        <div className="dm-diff-head-actions">
          {!committedLabel ? (
            <Button type="button" variant="ghost" disabled={locked} aria-expanded={editing} onClick={() => setEditing((prev) => !prev)}>
              {editing ? t("Done") : t("Edit")}
            </Button>
          ) : null}
          {committedLabel || badge ? (
            <span className="dm-badge" data-tone={committedLabel ? "ok" : undefined} role={committedLabel ? "status" : undefined}>
              {committedLabel ?? badge}
            </span>
          ) : null}
        </div>
      </div>

      <WordDiffView before={baseline} after={currentText} />

      {editing && !committedLabel ? (
        <textarea
          className="dm-diff-editor"
          aria-label={t("Draft text")}
          dir="auto"
          disabled={locked}
          value={currentText}
          onChange={(e) => {
            const nextValue = e.target.value;
            setDraftTexts((prev) => ({ ...prev, [draftKey]: nextValue }));
          }}
        />
      ) : null}

      {!committedLabel ? (
        <div className="dm-acts">
          {onApply ? (
            <Button type="button" variant="primary" disabled={locked || !currentText.trim()} onClick={() => void run("apply")}>
              {t("Apply")}
            </Button>
          ) : null}
          {onSaveDraft ? (
            <Button
              type="button"
              variant={onApply ? "secondary" : "primary"}
              disabled={locked || !currentText.trim()}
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
      ) : null}
    </section>
  );
}

interface SkillDiffSide {
  readonly name?: string | undefined;
  readonly summary?: string | undefined;
  readonly steps?: readonly string[] | undefined;
}

export function SkillDiffPreview({
  before,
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
  const beforeName = before?.name ?? "";
  const beforeSummary = before?.summary ?? "";
  const afterSummary = after.summary ?? "";
  const beforeSteps = (before?.steps ?? []).join("\n");
  const afterSteps = (after.steps ?? []).join("\n");

  return (
    <div className="dm-skill-diff" data-skill-diff="">
      <div className="dm-diff-head">
        <span className="dm-skill-diff-title" dir="auto">
          {beforeName && beforeName !== after.name ? <WordDiffView before={beforeName} after={after.name} /> : after.name}
        </span>
        {canRevert && onRevert ? (
          <Button type="button" variant="ghost" disabled={busy} onClick={() => void onRevert()}>
            {t("Revert")}
          </Button>
        ) : null}
      </div>
      {afterSummary || beforeSummary ? (
        <div>
          <span className="dm-skill-diff-label">{t("Summary")}</span>
          <WordDiffView before={beforeSummary} after={afterSummary} />
        </div>
      ) : null}
      {afterSteps || beforeSteps ? (
        <div>
          <span className="dm-skill-diff-label">{t("Steps")}</span>
          <WordDiffView before={beforeSteps} after={afterSteps} />
        </div>
      ) : null}
    </div>
  );
}
