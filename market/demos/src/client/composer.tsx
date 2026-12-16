import { googleSlidesShortcut, PRESENTATION_ACCEPT, presentationBinary, presentationFile, presentationMime } from "@pol/app-kit";
import { Button } from "@pol/ui-kit/button";
import { Icon } from "@pol/ui-kit/figures";
import { Textarea } from "@pol/ui-kit/textarea";
import { type ChangeEvent, type FormEvent, type KeyboardEvent, type ReactNode, type RefObject, useEffect, useRef, useState } from "react";
import { type projectChat, selectedDraft } from "../chat.ts";
import { gardenAttachments } from "../garden.ts";
import { agentToneOf, botPreviewText, type DemosAttachment, type DemosBot, type DemosSnapshot, type DemosTaskDetail } from "../model.ts";
import { recoveryFor } from "../recovery.ts";
import { eventDraftRequest, privateWritingChat, writingRequest, writingSelection } from "../writing-skill.ts";
import { DrawerIcon } from "./drawer-icon.tsx";
import type { ToggleDrafts } from "./event-drafts.tsx";
import { EventPicker, type HomeContext } from "./event-home.tsx";
import { attachmentMediaBadge, botTitleOf, type DemosFace, type DemosProps, type DemosTranslator, outcomeErrorMessage } from "./shared.ts";
import { type ChatUiState, type DemosUiActions, draftOwner } from "./store.ts";

const MAX_TEXT_FILE_BYTES = 180_000;
const MAX_BINARY_FILE_BYTES = 24 * 1024 * 1024;
const TEXT_EXT = /\.(?:txt|md|markdown|srt|vtt|json|csv|tsv|yaml|yml|html|xml|log)$/i;
const FILE_INPUT_ACCEPT = `audio/*,.mp3,.m4a,.wav,.ogg,.webm,.aac,.flac,${PRESENTATION_ACCEPT},image/*,.txt,.md,.markdown,.srt,.vtt,.json,.csv,.tsv,.yaml,.yml,.html`;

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
): Promise<
  | { readonly ok: true; readonly attachment: DemosAttachment }
  | { readonly ok: false; readonly fileName: string; readonly invalidPresentation?: true }
> {
  const format = presentationFile(file);
  const mime = format ? presentationMime(format) : inferAttachmentMime(file.name, file.type);
  if (format === "gslides") {
    const url = file.size <= 64 * 1024 ? googleSlidesShortcut(new Uint8Array(await file.arrayBuffer())) : undefined;
    if (!url) return { ok: false, fileName: file.name, invalidPresentation: true };
    return { ok: true, attachment: { name: file.name.slice(0, 200), mime, text: JSON.stringify({ url }) } };
  }
  if (!format && isTextFile(file)) {
    if (file.size > MAX_TEXT_FILE_BYTES) return { ok: false, fileName: file.name };
    const text = await file.text();
    return {
      ok: true,
      attachment: { name: file.name.slice(0, 200), mime: mime.slice(0, 120), text: text.slice(0, MAX_TEXT_FILE_BYTES) },
    };
  }
  if (file.size > MAX_BINARY_FILE_BYTES) return { ok: false, fileName: file.name };
  const bytes = new Uint8Array(await file.arrayBuffer());
  if ((format === "key" || format === "ppt") && presentationBinary(bytes) !== format)
    return { ok: false, fileName: file.name, invalidPresentation: true };
  const base64 = bytesToBase64(bytes);
  return {
    ok: true,
    attachment: { name: file.name.slice(0, 200), mime: mime.slice(0, 120), base64 },
  };
}

interface HomeComposerProps {
  readonly gardenDraft?: DemosFace["gardenDraft"] | undefined;
  readonly fromGarden?: boolean | undefined;
  readonly context?: HomeContext | undefined;
  readonly rows: ReturnType<typeof projectChat>["rows"];
  readonly snap: DemosSnapshot;
  readonly activeForCurrentBot?: DemosTaskDetail;
  readonly ui: ChatUiState;
  readonly skipQuestion: boolean;
  readonly isWebLocked: boolean;
  readonly uiActions: DemosUiActions;
  readonly configure: DemosFace["configure"];
  readonly dispatch: DemosFace["dispatch"];
  readonly answer: DemosFace["answer"];
  readonly steer: DemosFace["steer"];
  readonly toggleDrafts?: ToggleDrafts;
  readonly learning?: DemosFace["learning"];
  readonly resume: DemosFace["resume"];
  readonly handoffBot: DemosFace["handoffBot"];
  readonly stop: DemosFace["stop"];
  readonly toast: DemosProps["toast"];
  readonly t: DemosTranslator;
  readonly externalTextareaRef?: RefObject<HTMLTextAreaElement | null>;
}

export function HomeComposer({
  gardenDraft,
  fromGarden,
  context,
  rows,
  snap,
  activeForCurrentBot,
  ui,
  skipQuestion,
  isWebLocked,
  uiActions,
  configure,
  dispatch,
  answer,
  steer,
  toggleDrafts,
  learning,
  resume,
  handoffBot,
  stop,
  toast,
  t,
  externalTextareaRef,
}: HomeComposerProps): ReactNode {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const localTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const textareaRef = externalTextareaRef ?? localTextareaRef;

  const botId = snap.activeBot.id;
  const owner = draftOwner(snap);
  const composing = useRef(false);
  const sending = useRef(false);
  const activeBotTitle = botTitleOf(snap.activeBot, t);
  const activeTone = agentToneOf(snap.activeBot);
  const isRunning = activeForCurrentBot?.state === "queued" || activeForCurrentBot?.state === "running";
  const isWaitingQuestion = Boolean(
    activeForCurrentBot &&
      activeForCurrentBot.state === "waiting_approval" &&
      (activeForCurrentBot.pending ? activeForCurrentBot.pending.tool === "ask_owner" : activeForCurrentBot.question !== undefined),
  );
  const event = context?.calendar.events.find((e) => e.ref === ui.eventRef);
  const quote = event && ui.eventQuestion ? ui.eventQuestion : ui.replyQuote;
  const [garden, setGarden] = useState<{ rev: number; attachments: readonly DemosAttachment[] }>();
  const [gardenPrompt, setGardenPrompt] = useState(fromGarden);
  const [readingGarden, setReadingGarden] = useState(false);
  useEffect(() => {
    if (ui.draftRef) {
      setGarden(undefined);
      setGardenPrompt(false);
    }
  }, [ui.draftRef]);
  const draftRef =
    !garden && snap.mode === "agent" && activeForCurrentBot?.bot === botId && !quote && !ui.includeLocalContext ? ui.draftRef : null;
  const selected = draftRef
    ? selectedDraft(
        activeForCurrentBot,
        draftRef.job === activeForCurrentBot?.job ? activeForCurrentBot : snap.libraryTasks.find((task) => task.job === draftRef.job),
        draftRef,
      )
    : undefined;
  const isPendingToolApproval = Boolean(
    activeForCurrentBot &&
      activeForCurrentBot.state === "waiting_approval" &&
      !isWaitingQuestion &&
      activeForCurrentBot.pending !== undefined,
  );

  const [picker, showPicker] = useState<"upload" | "link">();
  const toolsDisabled = readingGarden || snap.busy || ui.readingFiles || (isWaitingQuestion && !skipQuestion);
  const invalidEvent = Boolean(ui.eventRef && !event);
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

  const dismiss = () => {
    if (ui.plusOpen) uiActions.setPlusOpen(false);
    if (ui.handoffJob) uiActions.closeHandoff();
  };

  const onFilesSelected = async (e: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const fileList = e.target.files;
    if (!fileList || fileList.length === 0 || ui.readingFiles) return;
    const files = Array.from(fileList);
    e.target.value = "";
    uiActions.setPlusOpen(false);
    const names = new Set([...ui.attachments, ...files].map((file) => file.name.slice(0, 200)));
    if (names.size > 20) {
      uiActions.setFileError(owner, t("Attach up to 20 files."));
      return;
    }
    uiActions.setReadingFiles(owner, true);
    try {
      const parsed: DemosAttachment[] = [];
      for (const file of files) {
        const res = await readBrowserFileAttachment(file).catch(() => ({ ok: false, fileName: file.name }));
        if (!res.ok || !("attachment" in res)) {
          const message =
            "invalidPresentation" in res && res.invalidPresentation
              ? t("Couldn’t read {name}. Choose a presentation or paste its sharing link.", { name: res.fileName })
              : presentationFile(file) && file.size > MAX_BINARY_FILE_BYTES && file.size <= 50 * 1024 * 1024
                ? t("{name} is too large for chat. Add it to the event in Archive, then paste the event link here.", { name: res.fileName })
                : t("Couldn’t attach {name}. Choose a smaller file.", { name: res.fileName });
          uiActions.setFileError(owner, message);
          return;
        }
        parsed.push(res.attachment);
      }
      if (parsed.length > 0) uiActions.addAttachments(owner, parsed);
    } finally {
      uiActions.setReadingFiles(owner, false);
    }
  };

  const attachGarden = async () => {
    if (!gardenDraft || toolsDisabled) return;
    uiActions.setPlusOpen(false);
    setReadingGarden(true);
    try {
      const result = await gardenDraft({ bot: botId });
      if (!result.ok) {
        toast(outcomeErrorMessage(result, t("Couldn’t attach Garden.")), true);
        return;
      }
      const { draft } = result.data;
      const attachments = gardenAttachments(draft.files.map((f) => ({ path: f.path, mime: f.type, base64: bytesToBase64(f.bytes) })));
      uiActions.removeDraftReference();
      setGarden({ rev: draft.rev, attachments });
      setGardenPrompt(false);
      textareaRef.current?.focus();
    } finally {
      setReadingGarden(false);
    }
  };

  const submitComposer = async (): Promise<void> => {
    if (readingGarden || invalidEvent || (event && toolsDisabled)) return;
    const message = ui.draft.trim();
    if (!message || ui.readingFiles || sending.current || snap.busy || snap.mode === "none") return;
    const content = quote ? `> ${quote.trim().replace(/\r?\n/g, "\n> ")}\n\n${message}` : message;
    const text = event ? [content, event.ended && event.archive ? event.archive : event.href].join("\n") : content;
    const answerQuestion = isWaitingQuestion && activeForCurrentBot && !skipQuestion;
    const limit = answerQuestion ? 2000 : activeForCurrentBot ? 10_000 : 20_000;
    if (text.length > limit) {
      toast(t("Shorten the message to {limit} characters, including quotes.", { limit: String(limit) }), true);
      return;
    }
    if (
      garden &&
      (snap.scope !== "self" ||
        answerQuestion ||
        ui.includeLocalContext ||
        garden.attachments.length + ui.attachments.length > 20 ||
        ui.draftRef)
    ) {
      toast(t("Send the website separately."), true);
      return;
    }
    const files = garden ? [...garden.attachments, ...ui.attachments] : ui.attachments;
    const attachments = files.length > 0 ? { attachments: files } : {};
    const local = ui.includeLocalContext ? { includeLocalPluginContext: true } : {};
    const sentDraft = {
      eventRef: ui.eventRef,
      eventQuestion: ui.eventQuestion,
      draft: ui.draft,
      replyQuote: ui.replyQuote,
      attachments: ui.attachments,
      includeLocalContext: ui.includeLocalContext,
      fileError: ui.fileError,
      readingFiles: ui.readingFiles,
      revision: ui.revision,
      draftRef: ui.draftRef,
    };
    sending.current = true;
    try {
      const request = writingRequest(message);
      const draftChange = eventDraftRequest(message);
      if (request || draftChange !== undefined) {
        if (
          (draftChange !== undefined && ui.draftRef) ||
          quote ||
          event ||
          garden ||
          files.length ||
          ui.includeLocalContext ||
          ui.handoffJob ||
          isPendingToolApproval ||
          isWaitingQuestion ||
          isRunning
        ) {
          toast(t("Send the writing request on its own."), true);
          return;
        }
        if (draftChange !== undefined) {
          if (!toggleDrafts || !privateWritingChat(snap)) {
            toast(t("Unavailable"), true);
            return;
          }
          if (await toggleDrafts(draftChange)) uiActions.markSent(owner, sentDraft);
          return;
        }
        if (!request) return;
        const action = writingSelection(snap, request, ui.draftRef);
        if (!action || !learning) {
          toast(t("Open one Post draft or use its exact title."), true);
          return;
        }
        const result = await learning(action).catch(() => undefined);
        if (!result?.ok || !result.data.saved) {
          toast(t("Couldn’t update this draft. Reopen it and try again."), true);
          return;
        }
        uiActions.markSent(owner, sentDraft);
        toast(
          action.type === "example"
            ? t("Saved as a writing example.")
            : action.type === "exclude"
              ? t("Excluded from future writing.")
              : t("Using this draft again."),
        );
        return;
      }
      if (
        activeForCurrentBot &&
        !selected &&
        !garden &&
        !event &&
        !ui.attachments.length &&
        !quote &&
        !ui.includeLocalContext &&
        /^(?:继续|繼續|resume|continue)[.!。！]?$/i.test(message)
      ) {
        const action = recoveryFor(activeForCurrentBot);
        if (action.kind === "resume") {
          if (action.after && action.after > Date.now()) {
            toast(t("The task paused at the daily limit."), true);
            return;
          }
          uiActions.markSent(owner, sentDraft);
          const result = await resume({ job: activeForCurrentBot.job, seq: action.seq });
          if (!result.ok) {
            uiActions.restoreDraft(owner, sentDraft);
            toast(outcomeErrorMessage(result, t("Couldn’t resume. Check the task and try again.")), true);
          }
          return;
        }
      }
      if (answerQuestion) {
        const callId = activeForCurrentBot.question?.callId ?? activeForCurrentBot.pending?.callId;
        if (!callId) return;
        const options = activeForCurrentBot.question?.options ?? [];
        const letter = text.normalize("NFKC").toUpperCase();
        const choice = /^[A-Z]$/.test(letter) ? (options[letter.charCodeAt(0) - 65] ?? text) : text;
        uiActions.markSent(owner, sentDraft);
        const res = await answer({ job: activeForCurrentBot.job, choice, callId, allow: true });
        if (!res.ok) {
          uiActions.restoreDraft(owner, sentDraft);
          toast(outcomeErrorMessage(res, t("Couldn’t send answer. Try again.")), true);
        }
        return;
      }

      if (isWaitingQuestion && activeForCurrentBot && skipQuestion) {
        const callId = activeForCurrentBot.pending?.callId ?? activeForCurrentBot.question?.callId;
        if (!callId) return;
        uiActions.markSent(owner, sentDraft);
        const skipped = await answer({ job: activeForCurrentBot.job, callId, allow: false, skip: true });
        if (!skipped.ok) {
          uiActions.restoreDraft(owner, sentDraft);
          toast(outcomeErrorMessage(skipped, t("Couldn’t send message. Try again.")), true);
          return;
        }
      } else {
        uiActions.markSent(owner, sentDraft);
      }

      const continuing = activeForCurrentBot && snap.mode === "agent" && !ui.includeLocalContext;
      if (isPendingToolApproval && activeForCurrentBot?.pending && !continuing) {
        const declined = await answer({
          job: activeForCurrentBot.job,
          callId: activeForCurrentBot.pending.callId,
          choice: "",
          allow: false,
        });
        if (!declined.ok) {
          uiActions.restoreDraft(owner, sentDraft);
          toast(outcomeErrorMessage(declined, t("Couldn’t send message. Try again.")), true);
          return;
        }
      }

      const res = continuing
        ? await steer({ job: activeForCurrentBot.job, text, ...attachments, ...local, ...(selected && draftRef ? { draftRef } : {}) })
        : await dispatch({
            ask: text,
            bot: botId,
            web: effectiveWebEnabled,
            continueBot: !activeForCurrentBot,
            keepSelection: true,
            ...attachments,
            ...local,
          });
      if (!res.ok) {
        uiActions.restoreDraft(owner, sentDraft);
        toast(outcomeErrorMessage(res, t("Couldn’t send message. Try again.")), true);
      } else if (garden) setGarden(undefined);
    } finally {
      sending.current = false;
    }
  };

  const onSendMessage = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    await submitComposer();
  };

  const onComposerKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (e.defaultPrevented || composing.current || e.nativeEvent.isComposing || e.key === "Process" || e.keyCode === 229) return;
    if (e.key === "ArrowUp") {
      if (e.shiftKey || e.altKey || e.ctrlKey || e.metaKey || e.repeat || e.currentTarget.value || ui.draft) return;
      if (event || selected || ui.plusOpen || ui.handoffJob || quote || ui.attachments.length || ui.readingFiles || ui.includeLocalContext)
        return;
      if (!activeForCurrentBot || activeForCurrentBot.bot !== botId || activeForCurrentBot.state === "waiting_approval" || sending.current)
        return;
      const previous = rows.findLast(({ turn }) => turn.kind === "user" && !turn.resumed && turn.text)?.turn;
      if (previous?.kind !== "user") return;
      e.preventDefault();
      uiActions.setDraft(owner, previous.text);
      return;
    }
    if (e.key === "Escape" && selected && !ui.plusOpen) {
      uiActions.removeDraftReference();
      return;
    }
    if (e.key === "Escape" && quote && !ui.plusOpen) {
      uiActions.setReplyQuote(owner, "");
      return;
    }
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      void submitComposer();
    }
  };

  const onConfirmHandoff = async (): Promise<void> => {
    if (sending.current || snap.busy || snap.mode === "none") return;
    const toBot = ui.handoffTargetBot;
    if (!activeForCurrentBot || ui.handoffJob !== activeForCurrentBot.job || !otherBots.some((bot) => bot.id === toBot)) return;
    const summarySource =
      botPreviewText(activeForCurrentBot.text || activeForCurrentBot.ask, activeForCurrentBot.job).slice(0, 280) ||
      botTitleOf(snap.activeBot, t);
    const ask = ui.handoffNote.trim() || t("Continue from {name}’s latest context and prepare the next step.", { name: activeBotTitle });
    sending.current = true;
    try {
      const res = await handoffBot({
        fromBot: snap.activeBot.id,
        fromJob: activeForCurrentBot.job,
        toBot,
        summary: summarySource,
        ask,
        includeWorkspace: ui.handoffIncludeWorkspace,
      });
      if (res.ok) {
        uiActions.closeHandoff(ui);
      } else {
        toast(t("Couldn’t hand off context. Try again."), true);
      }
    } finally {
      sending.current = false;
    }
  };

  const hasChips = ui.attachments.length > 0 || ui.includeLocalContext || isWebLocked || !snap.webEnabled;

  return (
    <form
      className="dm-composer-wrap"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) dismiss();
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape" && (ui.plusOpen || ui.handoffJob)) {
          dismiss();
          textareaRef.current?.focus();
        }
      }}
      onSubmit={(e) => {
        if (e.target === e.currentTarget) void onSendMessage(e);
      }}
    >
      {context && picker && (picker === "link" || context.archive) && (
        <EventPicker
          context={context}
          t={t}
          upload={picker === "upload"}
          selected={event}
          choose={(item) => {
            uiActions.selectEvent(owner, item.ref);
            if (picker === "link") showPicker(undefined);
          }}
          close={() => showPicker(undefined)}
        />
      )}
      {ui.readingFiles ? (
        <span role="status" className="dm-work-sub">
          {t("Preparing files…")}
        </span>
      ) : (snap.connection === "absent" || snap.connection === "offline") &&
        (ui.draft.trim() || ui.attachments.length > 0 || (snap.connection === "offline" && activeForCurrentBot)) ? (
        <div>
          <span role="status" className="dm-work-sub">
            {t("Not connected")}
          </span>
          {snap.connection === "offline" ? (
            <button type="button" className="dm-mini-link" onClick={() => void configure({ refresh: true })}>
              {t("Retry")}
            </button>
          ) : null}
        </div>
      ) : null}
      <input
        ref={fileInputRef}
        className="dm-file-input"
        type="file"
        accept={FILE_INPUT_ACCEPT}
        multiple
        onChange={(e) => void onFilesSelected(e)}
      />

      {gardenDraft && gardenPrompt && !garden && !ui.draftRef && !ui.plusOpen ? (
        <div className="dm-linked-event">
          <button className="dm-linked-name" type="button" disabled={toolsDisabled} onClick={() => void attachGarden()}>
            {t("Attach Garden")}
          </button>
          <button type="button" className="dm-unlink" aria-label={t("Close")} onClick={() => setGardenPrompt(false)}>
            <DrawerIcon icon="close" />
          </button>
        </div>
      ) : null}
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
            {context && <DrawerIcon icon="attachment" />}
            <span>{context ? t("Attach to Chat") : t("Attach Files")}</span>
          </button>
          {gardenDraft && !garden && snap.scope === "self" ? (
            <button
              type="button"
              className="dm-popover-item"
              disabled={toolsDisabled || ui.includeLocalContext}
              onClick={() => void attachGarden()}
            >
              {t("Attach Garden")}
            </button>
          ) : null}
          {context && (
            <>
              {context.archive && (
                <button
                  type="button"
                  className="dm-popover-item dm-upload"
                  disabled={toolsDisabled}
                  onClick={() => {
                    uiActions.setPlusOpen(false);
                    showPicker("upload");
                  }}
                >
                  <DrawerIcon icon="apps" />
                  <span>{t("Upload Materials")}</span>
                </button>
              )}
              <button
                type="button"
                className="dm-popover-item dm-link"
                disabled={toolsDisabled}
                onClick={() => {
                  uiActions.setPlusOpen(false);
                  showPicker("link");
                }}
              >
                <Icon name="a-cal" />
                <span>{event ? t("Change Event") : t("Link Event")}</span>
              </button>
            </>
          )}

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
            onClick={() => uiActions.setIncludeLocalContext(owner, !ui.includeLocalContext)}
          >
            <span>{t("Include Local Plugin Data")}</span>
            {ui.includeLocalContext ? (
              <span className="dm-badge" data-tone="ok">
                {t("On")}
              </span>
            ) : null}
          </button>

          {activeForCurrentBot && otherBots.length > 0 ? (
            <button
              type="button"
              className="dm-popover-item"
              onClick={() => uiActions.openHandoff(activeForCurrentBot.job, otherBots[0]?.id ?? "")}
            >
              <span>↗ {t("Handoff to Agent…")}</span>
            </button>
          ) : null}
        </div>
      ) : null}

      {ui.handoffJob === activeForCurrentBot?.job && otherBots.some((bot) => bot.id === ui.handoffTargetBot) ? (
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
            value={ui.handoffTargetBot}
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
                <button
                  type="button"
                  className="dm-file-rm"
                  aria-label={t("Remove")}
                  onClick={() => uiActions.removeAttachment(owner, att.name)}
                >
                  ×
                </button>
              </span>
            );
          })}

          {ui.includeLocalContext ? (
            <span className="dm-file-chip">
              <span className="dm-file-name">{t("Local Plugin Data")}</span>
              <button
                type="button"
                className="dm-file-rm"
                aria-label={t("Remove")}
                onClick={() => uiActions.setIncludeLocalContext(owner, false)}
              >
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

      {garden ? (
        <div className="dm-composer-quote" title={t("Send with this draft")}>
          <blockquote dir="auto">{t("Garden draft · {version}", { version: String(garden.rev) })}</blockquote>
          <button type="button" className="dm-file-rm" aria-label={t("Remove Draft Reference")} onClick={() => setGarden(undefined)}>
            ×
          </button>
        </div>
      ) : null}
      {selected ? (
        <div className="dm-composer-quote" title={t("Send with this draft")}>
          <blockquote dir="auto">{selected.title}</blockquote>
          <button
            type="button"
            className="dm-file-rm"
            aria-label={t("Remove Draft Reference")}
            onClick={() => uiActions.removeDraftReference()}
          >
            ×
          </button>
        </div>
      ) : null}
      {quote ? (
        <div className="dm-composer-quote">
          <blockquote dir="auto">{quote}</blockquote>
          <button type="button" className="dm-file-rm" aria-label={t("Cancel Reply")} onClick={() => uiActions.setReplyQuote(owner, "")}>
            ×
          </button>
        </div>
      ) : null}
      {context && ui.attachments.length > 0 && <small className="dm-file-hint">{t("Chat attachments won’t be added to the event.")}</small>}
      {ui.eventRef && (
        <div className="dm-linked-event">
          <button type="button" className="dm-linked-name" onClick={() => showPicker("link")} disabled={toolsDisabled || !context}>
            <Icon name="a-cal" />
            <span dir="auto">{event?.title ?? t("Event unavailable")}</span>
          </button>
          {event && context?.archive && context.renderSlot("demos.materials", { sub: event.ref }, { entryKey: "archive" })}
          <button type="button" className="dm-unlink" aria-label={t("Unlink Event")} onClick={() => uiActions.selectEvent(owner, "")}>
            <DrawerIcon icon="close" />
          </button>
        </div>
      )}
      <div className="dm-capsule">
        <button
          type="button"
          className="dm-plus-btn"
          aria-label={context ? t("Composer Options") : t("Attach Files")}
          aria-expanded={ui.plusOpen}
          disabled={ui.readingFiles}
          onClick={(event) => {
            event.currentTarget.focus();
            uiActions.setPlusOpen(!ui.plusOpen);
          }}
        >
          <svg width="20" height="20" viewBox="0 0 20 20" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
            <path d="M10 3.5v13M3.5 10h13" />
          </svg>
        </button>

        <textarea
          ref={textareaRef}
          className="dm-capsule-input"
          rows={1}
          value={ui.draft}
          dir="auto"
          aria-label={t("Message {name}…", { name: activeBotTitle })}
          onCompositionStart={() => {
            composing.current = true;
          }}
          onCompositionEnd={() => {
            composing.current = false;
          }}
          onFocus={() => {
            if (ui.plusOpen) uiActions.setPlusOpen(false);
          }}
          onChange={(e) => {
            uiActions.setDraft(owner, e.target.value);
            syncTextareaHeight(e.currentTarget);
          }}
          onKeyDown={onComposerKeyDown}
          placeholder={
            quote
              ? t("Reply…")
              : isWaitingQuestion && !skipQuestion
                ? t("Answer or skip…")
                : isRunning || isPendingToolApproval
                  ? t("Add an instruction…")
                  : t("Message {name}…", { name: activeBotTitle })
          }
        />

        {activeForCurrentBot && isRunning && !ui.draft.trim() ? (
          <button
            type="button"
            className="dm-send-btn dm-stop-pill"
            disabled={snap.busy}
            aria-label={t("Stop")}
            onClick={() => void stop(activeForCurrentBot.job)}
          >
            <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
              <rect x="1" y="1" width="12" height="12" rx="2" fill="currentColor" />
            </svg>
          </button>
        ) : (
          <button
            type="submit"
            hidden={!context && !ui.draft.trim()}
            className="dm-send-btn"
            data-tone={activeTone}
            aria-label={t("Send")}
            disabled={
              invalidEvent ||
              (Boolean(event) && toolsDisabled) ||
              snap.busy ||
              snap.mode === "none" ||
              ui.readingFiles ||
              ui.draft.trim() === ""
            }
          >
            <svg
              width="20"
              height="20"
              viewBox="0 0 20 20"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M10 16V4m-5.5 5.5L10 4l5.5 5.5" />
            </svg>
          </button>
        )}
      </div>
    </form>
  );
}
