import { Button } from "@pol/ui-kit/button";
import { Textarea } from "@pol/ui-kit/textarea";
import { type ChangeEvent, type FormEvent, type KeyboardEvent, type ReactNode, type RefObject, useEffect, useRef } from "react";
import { agentToneOf, type DemosAttachment, type DemosBot, type DemosSnapshot, type DemosTaskDetail } from "../model.ts";
import { attachmentMediaBadge, botTitleOf, type DemosFace, type DemosProps, type DemosTranslator, outcomeErrorMessage } from "./shared.ts";
import type { DemosUiActions, DemosUiState } from "./store.ts";

const MAX_TEXT_FILE_BYTES = 180_000;
const MAX_BINARY_FILE_BYTES = 24 * 1024 * 1024;
const TEXT_EXT = /\.(?:txt|md|markdown|srt|vtt|json|csv|tsv|yaml|yml|html|xml|log)$/i;
const FILE_INPUT_ACCEPT =
  "audio/*,.mp3,.m4a,.wav,.ogg,.webm,.aac,.flac,.pptx,.pdf,application/pdf,application/vnd.openxmlformats-officedocument.presentationml.presentation,image/*,.txt,.md,.markdown,.srt,.vtt,.json,.csv,.tsv,.yaml,.yml,.html";

function inferAttachmentMime(fileName: string, rawType: string): string {
  const trimmed = rawType.trim();
  if (trimmed) return trimmed;
  const lower = fileName.trim().toLowerCase();
  if (lower.endsWith(".m4a")) return "audio/mp4";
  if (lower.endsWith(".mp3")) return "audio/mpeg";
  if (lower.endsWith(".wav")) return "audio/wav";
  if (lower.endsWith(".ogg")) return "audio/ogg";
  if (lower.endsWith(".aac")) return "audio/aac";
  if (lower.endsWith(".flac")) return "audio/flac";
  if (lower.endsWith(".webm")) return "audio/webm";
  if (lower.endsWith(".pptx")) return "application/vnd.openxmlformats-officedocument.presentationml.presentation";
  if (lower.endsWith(".pdf")) return "application/pdf";
  if (lower.endsWith(".svg")) return "image/svg+xml";
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  if (lower.endsWith(".webp")) return "image/webp";
  if (TEXT_EXT.test(lower)) return "text/plain";
  return "application/octet-stream";
}

function isTextFile(file: File): boolean {
  if (file.type.startsWith("text/")) return true;
  if (file.type === "application/json" || file.type === "application/xml") return true;
  return TEXT_EXT.test(file.name);
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

export async function readBrowserFileAttachment(
  file: File,
): Promise<{ readonly ok: true; readonly attachment: DemosAttachment } | { readonly ok: false; readonly fileName: string }> {
  const mime = inferAttachmentMime(file.name, file.type);
  if (isTextFile(file)) {
    if (file.size > MAX_TEXT_FILE_BYTES) return { ok: false, fileName: file.name };
    const text = await file.text();
    return {
      ok: true,
      attachment: { name: file.name.slice(0, 200), mime: mime.slice(0, 120), text: text.slice(0, MAX_TEXT_FILE_BYTES) },
    };
  }
  if (file.size > MAX_BINARY_FILE_BYTES) return { ok: false, fileName: file.name };
  const buf = await file.arrayBuffer();
  const base64 = bytesToBase64(new Uint8Array(buf));
  return {
    ok: true,
    attachment: { name: file.name.slice(0, 200), mime: mime.slice(0, 120), base64 },
  };
}

interface HomeComposerProps {
  readonly snap: DemosSnapshot;
  readonly activeForCurrentBot?: DemosTaskDetail;
  readonly ui: DemosUiState;
  readonly uiActions: DemosUiActions;
  readonly configure: DemosFace["configure"];
  readonly dispatch: DemosFace["dispatch"];
  readonly answer: DemosFace["answer"];
  readonly steer: DemosFace["steer"];
  readonly handoffBot: DemosFace["handoffBot"];
  readonly stop: DemosFace["stop"];
  readonly toast: DemosProps["toast"];
  readonly t: DemosTranslator;
  readonly externalFileInputRef?: RefObject<HTMLInputElement | null>;
  readonly externalTextareaRef?: RefObject<HTMLTextAreaElement | null>;
}

export function HomeComposer({
  snap,
  activeForCurrentBot,
  ui,
  uiActions,
  configure,
  dispatch,
  answer,
  steer,
  handoffBot,
  stop,
  toast,
  t,
  externalFileInputRef,
  externalTextareaRef,
}: HomeComposerProps): ReactNode {
  const localFileInputRef = useRef<HTMLInputElement | null>(null);
  const localTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = externalFileInputRef ?? localFileInputRef;
  const textareaRef = externalTextareaRef ?? localTextareaRef;

  const activeBotTitle = botTitleOf(snap.activeBot, t);
  const activeTone = agentToneOf(snap.activeBot);
  const isRunning = activeForCurrentBot?.state === "queued" || activeForCurrentBot?.state === "running";
  const isWaiting = activeForCurrentBot?.state === "waiting_approval";
  const isWaitingQuestion = Boolean(
    activeForCurrentBot &&
      activeForCurrentBot.state === "waiting_approval" &&
      (activeForCurrentBot.question !== undefined || activeForCurrentBot.pending?.tool === "ask_owner"),
  );
  const isPendingToolApproval = Boolean(
    activeForCurrentBot &&
      activeForCurrentBot.state === "waiting_approval" &&
      !isWaitingQuestion &&
      activeForCurrentBot.pending !== undefined,
  );

  const isWebLocked = Boolean(activeForCurrentBot?.tainted || snap.botStatuses[snap.activeBot.id]?.tainted) || ui.includeLocalContext;
  const effectiveWebEnabled = snap.webEnabled && !isWebLocked;

  const otherBots: readonly DemosBot[] = snap.bots.filter((b) => b.id !== snap.activeBot.id);

  const syncTextareaHeight = (el: HTMLTextAreaElement | null): void => {
    if (!el) return;
    el.style.height = "auto";
    const nextHeight = Math.min(132, Math.max(36, el.scrollHeight || 36));
    el.style.height = `${nextHeight}px`;
  };

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    if (ui.draft === "") {
      el.style.height = "36px";
      return;
    }
    el.style.height = "auto";
    const nextHeight = Math.min(132, Math.max(36, el.scrollHeight || 36));
    el.style.height = `${nextHeight}px`;
  }, [textareaRef, ui.draft]);

  const onFilesSelected = async (e: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const fileList = e.target.files;
    if (!fileList || fileList.length === 0) return;
    const files = Array.from(fileList);
    e.target.value = "";
    const parsed: DemosAttachment[] = [];
    for (const file of files) {
      const res = await readBrowserFileAttachment(file);
      if (!res.ok) {
        uiActions.setFileError(t("Couldn’t attach {name}. Choose a smaller file.", { name: res.fileName }));
        return;
      }
      parsed.push(res.attachment);
    }
    if (parsed.length > 0) uiActions.addAttachments(parsed);
  };

  const submitComposer = async (): Promise<void> => {
    const text = ui.draft.trim();
    if (!text || snap.busy || snap.mode === "none" || isPendingToolApproval) return;

    if (isWaitingQuestion && activeForCurrentBot) {
      const callId = activeForCurrentBot.question?.callId ?? activeForCurrentBot.pending?.callId;
      const res = await answer({
        job: activeForCurrentBot.job,
        choice: text,
        ...(callId !== undefined ? { callId } : {}),
        allow: true,
      });
      if (res.ok) {
        uiActions.setDraft("");
        uiActions.setPlusOpen(false);
      } else {
        toast(outcomeErrorMessage(res, t("Couldn’t send answer. Try again.")), true);
      }
      return;
    }

    if (
      activeForCurrentBot &&
      snap.mode === "agent" &&
      activeForCurrentBot.state !== "failed" &&
      activeForCurrentBot.state !== "stopped" &&
      !ui.includeLocalContext
    ) {
      const res = await steer({
        job: activeForCurrentBot.job,
        text,
        ...(ui.attachments.length > 0 ? { attachments: ui.attachments } : {}),
      });
      if (res.ok) {
        uiActions.setDraft("");
        uiActions.clearAttachments();
        uiActions.setPlusOpen(false);
      } else {
        toast(outcomeErrorMessage(res, t("Couldn’t send message. Try again.")), true);
      }
      return;
    }

    const res = await dispatch({
      ask: text,
      bot: snap.activeBot.id,
      web: effectiveWebEnabled,
      continueBot: true,
      ...(ui.includeLocalContext ? { includeLocalPluginContext: true } : {}),
      ...(ui.attachments.length > 0 ? { attachments: ui.attachments } : {}),
    });
    if (res.ok) {
      uiActions.setDraft("");
      uiActions.clearAttachments();
      uiActions.setIncludeLocalContext(false);
      uiActions.setPlusOpen(false);
    } else {
      toast(outcomeErrorMessage(res, t("Couldn’t dispatch task. Try again.")), true);
    }
  };

  const onSendMessage = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    await submitComposer();
  };

  const onComposerKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void submitComposer();
    }
  };

  const onConfirmHandoff = async (): Promise<void> => {
    const toBot = ui.handoffTargetBot || otherBots[0]?.id || "";
    if (!toBot) return;
    const summarySource =
      activeForCurrentBot?.text?.trim().slice(0, 280) || activeForCurrentBot?.ask?.trim().slice(0, 280) || botTitleOf(snap.activeBot, t);
    const ask =
      ui.handoffNote.trim() ||
      ui.draft.trim() ||
      t("Continue from {name}’s latest context and prepare the next step.", { name: activeBotTitle });
    const res = await handoffBot({
      fromBot: snap.activeBot.id,
      ...(activeForCurrentBot ? { fromJob: activeForCurrentBot.job } : {}),
      toBot,
      summary: summarySource,
      ask,
      includeWorkspace: ui.handoffIncludeWorkspace,
    });
    if (res.ok) {
      uiActions.closeHandoff();
      uiActions.setDraft("");
    } else {
      toast(outcomeErrorMessage(res, t("Couldn’t hand off context. Try again.")), true);
    }
  };

  const hasChips = ui.attachments.length > 0 || ui.includeLocalContext || isWebLocked || !snap.webEnabled;

  return (
    <form className="dm-composer-wrap" onSubmit={(e) => void onSendMessage(e)}>
      <input
        ref={fileInputRef}
        className="dm-file-input"
        type="file"
        accept={FILE_INPUT_ACCEPT}
        multiple
        onChange={(e) => void onFilesSelected(e)}
      />

      {ui.plusOpen ? (
        <div className="dm-plus-popover" role="menu" aria-label={t("Composer Options")}>
          <button
            type="button"
            className="dm-popover-item"
            onClick={() => {
              uiActions.setPlusOpen(false);
              fileInputRef.current?.click();
            }}
          >
            <span>+ {t("Attach Recording & PPT")}</span>
          </button>

          <button
            type="button"
            className="dm-popover-item"
            onClick={() => {
              uiActions.setPlusOpen(false);
              fileInputRef.current?.click();
            }}
          >
            <span>+ {t("Attach Files")}</span>
          </button>

          <button
            type="button"
            className="dm-popover-item"
            aria-pressed={effectiveWebEnabled}
            disabled={isWebLocked}
            onClick={() => void configure({ webEnabled: !snap.webEnabled })}
          >
            <span>{isWebLocked ? t("Web Locked") : t("Web Search")}</span>
            <span className="dm-badge" data-tone={effectiveWebEnabled ? "ok" : isWebLocked ? "warn" : undefined}>
              {isWebLocked ? t("Locked") : effectiveWebEnabled ? t("On") : t("Off")}
            </span>
          </button>

          <button
            type="button"
            className="dm-popover-item"
            aria-pressed={ui.includeLocalContext}
            onClick={() => uiActions.setIncludeLocalContext(!ui.includeLocalContext)}
          >
            <span>{t("Include Local Plugin Data")}</span>
            {ui.includeLocalContext ? (
              <span className="dm-badge" data-tone="ok">
                {t("On")}
              </span>
            ) : null}
          </button>

          {otherBots.length > 0 ? (
            <button type="button" className="dm-popover-item" onClick={() => uiActions.openHandoff(otherBots[0]?.id ?? "")}>
              <span>↗ {t("Handoff to Agent…")}</span>
            </button>
          ) : null}
        </div>
      ) : null}

      {ui.handoffOpen && otherBots.length > 0 ? (
        <section className="dm-handoff-popover" aria-label={t("Handoff")}>
          <div className="dm-row">
            <strong>{t("Handoff to Agent")}</strong>
            <button type="button" className="dm-icon-pill" aria-label={t("Cancel")} onClick={() => uiActions.closeHandoff()}>
              ×
            </button>
          </div>
          <select
            className="dm-select"
            aria-label={t("Destination Agent")}
            value={ui.handoffTargetBot || otherBots[0]?.id || ""}
            onChange={(e) => uiActions.patchHandoff({ targetBot: e.target.value })}
          >
            {otherBots.map((b) => (
              <option key={b.id} value={b.id}>
                {botTitleOf(b, t)}
              </option>
            ))}
          </select>
          <Textarea
            className="dm-textarea-compact"
            rows={2}
            value={ui.handoffNote}
            placeholder={t("Instructions for destination Agent…")}
            onChange={(e) => uiActions.patchHandoff({ note: e.target.value })}
          />
          <div className="dm-row">
            <label className="dm-check-label">
              <input
                type="checkbox"
                checked={ui.handoffIncludeWorkspace}
                onChange={(e) => uiActions.patchHandoff({ includeWorkspace: e.target.checked })}
              />
              <span>{t("Include Workspace")}</span>
            </label>
            <div className="dm-acts">
              <Button type="button" variant="ghost" onClick={() => uiActions.closeHandoff()}>
                {t("Cancel")}
              </Button>
              <Button type="button" variant="primary" disabled={snap.busy || snap.mode === "none"} onClick={() => void onConfirmHandoff()}>
                {t("Send Handoff")}
              </Button>
            </div>
          </div>
        </section>
      ) : null}

      {hasChips ? (
        <div className="dm-files">
          {ui.attachments.map((att) => {
            const mediaBadge = attachmentMediaBadge(att, t);
            return (
              <span key={att.name} className="dm-file-chip">
                {mediaBadge ? <span className="dm-file-kind">{mediaBadge}</span> : null}
                <span className="dm-file-name">{att.name}</span>
                <button type="button" className="dm-file-rm" aria-label={t("Remove")} onClick={() => uiActions.removeAttachment(att.name)}>
                  ×
                </button>
              </span>
            );
          })}

          {ui.includeLocalContext ? (
            <span className="dm-file-chip">
              <span className="dm-file-name">{t("Local Plugin Data")}</span>
              <button type="button" className="dm-file-rm" aria-label={t("Remove")} onClick={() => uiActions.setIncludeLocalContext(false)}>
                ×
              </button>
            </span>
          ) : null}

          {isWebLocked ? (
            <button type="button" className="dm-web-chip" aria-pressed="false" disabled>
              {t("Web Locked")}
            </button>
          ) : !snap.webEnabled ? (
            <button type="button" className="dm-web-chip" aria-pressed="false" onClick={() => void configure({ webEnabled: true })}>
              {t("Web Off")}
            </button>
          ) : null}
        </div>
      ) : null}

      <div className="dm-capsule">
        <button
          type="button"
          className="dm-plus-btn"
          aria-label={t("Attach Files")}
          aria-expanded={ui.plusOpen}
          onClick={() => uiActions.setPlusOpen(!ui.plusOpen)}
        >
          +
        </button>

        <textarea
          ref={textareaRef}
          className="dm-capsule-input"
          rows={1}
          value={ui.draft}
          disabled={isPendingToolApproval}
          onChange={(e) => {
            uiActions.setDraft(e.target.value);
            syncTextareaHeight(e.currentTarget);
          }}
          onKeyDown={onComposerKeyDown}
          placeholder={
            isPendingToolApproval ? t("Approve or deny the pending action above…") : t("Message {name}…", { name: activeBotTitle })
          }
        />

        {activeForCurrentBot && (isRunning || isWaiting) ? (
          <button
            type="button"
            className="dm-stop-pill"
            disabled={snap.busy}
            aria-label={t("Stop")}
            onClick={() => void stop(activeForCurrentBot.job)}
          >
            ■ {t("Stop")}
          </button>
        ) : null}

        <button
          type="submit"
          className="dm-send-btn"
          data-tone={activeTone}
          aria-label={t("Send")}
          disabled={snap.busy || snap.mode === "none" || isPendingToolApproval || ui.draft.trim() === ""}
        >
          <span aria-hidden="true">↑</span>
          <span className="dm-sr-only">{t("Send")}</span>
        </button>
      </div>
    </form>
  );
}
