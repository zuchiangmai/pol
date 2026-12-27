import { deliveryStatusCopy, hashCommandInput, serviceReadinessCopy } from "@pol/app-kit";
import {
  AGENT_ATTACHMENT_INLINE_MAX_BYTES,
  agentAttachmentChunkBytes,
  agentAttachmentMaxBytes,
  agentAttachmentMaxCount,
} from "@pol/contract/svc/demos";
import { containsTelegramToken } from "@pol/contract/svc/telegram";
import { Button } from "@pol/ui-kit/button";
import { Icon } from "@pol/ui-kit/figures";
import {
  type ChangeEvent,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { type projectChat, selectedDraft } from "../chat.ts";
import { gardenAttachments } from "../garden.ts";
import { withoutMention } from "../mention-bindings.ts";
import { agentToneOf, type DemosAttachment, type DemosSnapshot, type DemosTaskDetail } from "../model.ts";
import { recoveryFor } from "../recovery.ts";
import { eventDraftRequest, privateWritingChat } from "../writing-skill.ts";
import { AppBadge, type ShellAppLike } from "./app-badge.tsx";
import {
  AttachmentThumbnail,
  FILE_INPUT_ACCEPT,
  getStagedAttachmentBlob,
  prepareWireAttachments,
  releaseStagedAttachment,
  releaseStagedAttachments,
  stageBytesAttachment,
  type useAttachmentInput,
} from "./attachment-input.tsx";
import { DrawerIcon } from "./drawer-icon.tsx";
import type { ToggleDrafts } from "./event-drafts.tsx";
import { EventPicker, type HomeContext } from "./event-home.tsx";
import type { MentionSkillInput } from "./mention-capsule.tsx";
import { useMentionConnections } from "./mention-connections.tsx";
import { chatMentions, useInstalledMentionSkills, useMentions } from "./mentions.tsx";
import { attachmentMediaBadge, botTitleOf, type DemosFace, type DemosProps, type DemosTranslator, outcomeErrorMessage } from "./shared.ts";
import { type ChatUiState, type DemosUiActions, draftOwner, outgoingDraft } from "./store.ts";

interface HomeComposerProps {
  readonly runRoutine?: DemosFace["runRoutine"];
  readonly saveBot?: DemosFace["saveBot"] | undefined;
  readonly onTelegram?: ((text: string, bound?: boolean) => Promise<boolean | "busy">) | undefined;
  readonly chatFileInput?: RefObject<HTMLInputElement | null>;
  readonly attachmentInput: Pick<ReturnType<typeof useAttachmentInput>, "takeFiles" | "onPaste">;
  readonly gardenDraft?: DemosFace["gardenDraft"] | undefined;
  readonly gardenSeats?: DemosFace["gardenSeats"] | undefined;
  readonly fromGarden?: boolean | undefined;
  readonly fromGardenSeat?: string | undefined;
  readonly onAttachVisa?: ((handle: string | undefined) => void) | undefined;
  readonly context?: HomeContext | undefined;
  readonly rows: ReturnType<typeof projectChat>["rows"];
  readonly snap: DemosSnapshot;
  readonly shellApps?: readonly ShellAppLike[] | undefined;
  readonly skills?: readonly MentionSkillInput[] | undefined;
  readonly activeForCurrentBot?: DemosTaskDetail;
  readonly ui: ChatUiState;
  readonly skipQuestion: boolean;
  readonly uiActions: DemosUiActions;
  readonly configure: DemosFace["configure"];
  readonly dispatch: DemosFace["dispatch"];
  readonly answer: DemosFace["answer"];
  readonly steer: DemosFace["steer"];
  readonly uploadAttachment?: DemosFace["uploadAttachment"] | undefined;
  readonly toggleDrafts?: ToggleDrafts;
  readonly resume: DemosFace["resume"];
  readonly stop: DemosFace["stop"];
  readonly toast: DemosProps["toast"];
  readonly t: DemosTranslator;
  readonly externalTextareaRef?: RefObject<HTMLTextAreaElement | null>;
}

function attachmentKeyOf(att: DemosAttachment): string | undefined {
  return att.localId ?? att.cid;
}

export function HomeComposer({
  runRoutine,
  saveBot,
  onTelegram,
  chatFileInput,
  attachmentInput,
  gardenDraft,
  gardenSeats,
  fromGarden,
  fromGardenSeat,
  onAttachVisa,
  context,
  rows,
  snap,
  shellApps,
  skills,
  activeForCurrentBot,
  ui,
  skipQuestion,
  uiActions,
  configure,
  dispatch,
  answer,
  steer,
  uploadAttachment,
  toggleDrafts,
  resume,
  stop,
  toast,
  t,
  externalTextareaRef,
}: HomeComposerProps): ReactNode {
  const localFileInput = useRef<HTMLInputElement | null>(null);
  const fileInputRef = chatFileInput ?? localFileInput;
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
  const [garden, setGarden] = useState<{ rev: number; handle?: string; attachments: readonly DemosAttachment[] }>();
  const [gardenPrompt, setGardenPrompt] = useState(fromGarden);
  const [readingGarden, setReadingGarden] = useState(false);
  const [visaOpen, setVisaOpen] = useState(false);
  const [visaInput, setVisaInput] = useState(fromGardenSeat ?? "");
  const [visaSeats, setVisaSeats] = useState<readonly { readonly cid: string; readonly name: string }[]>([]);
  const visaListId = useId();
  useEffect(() => {
    if (fromGardenSeat) {
      setGardenPrompt(true);
      setVisaInput(fromGardenSeat);
    }
  }, [fromGardenSeat]);
  useEffect(() => {
    if (ui.draftRef) {
      setGarden((prev) => {
        if (prev) releaseStagedAttachments(prev.attachments);
        return undefined;
      });
      setGardenPrompt(false);
      setVisaOpen(false);
    }
  }, [ui.draftRef]);
  const clearGarden = () => {
    setGarden((prev) => {
      if (prev) releaseStagedAttachments(prev.attachments);
      return undefined;
    });
  };
  const gardenAttachmentsRef = useRef<readonly DemosAttachment[]>([]);
  gardenAttachmentsRef.current = garden?.attachments ?? [];
  const inFlightKeysRef = useRef(new Set<string>());
  const prevAttachmentKeysRef = useRef<readonly string[]>([]);
  const uploadedAttachmentsRef = useRef(
    new Map<string, { readonly uploadId: string; readonly artifactId?: string; readonly mime: string }>(),
  );
  const [uploadProgress, setUploadProgress] = useState<{ readonly name: string; readonly pct: number }>();
  const uploadScopeHash = hashCommandInput({ city: snap.city ?? "", me: snap.me, owner }).slice(0, 24);
  useEffect(() => {
    const currentKeys = ui.attachments.flatMap((att) => {
      const k = attachmentKeyOf(att);
      return k ? [k] : [];
    });
    const remaining = new Map<string, number>();
    for (const key of currentKeys) remaining.set(key, (remaining.get(key) ?? 0) + 1);
    for (const key of prevAttachmentKeysRef.current) {
      const count = remaining.get(key) ?? 0;
      if (count > 0) {
        remaining.set(key, count - 1);
      } else if (!inFlightKeysRef.current.has(key)) {
        releaseStagedAttachment(key);
        uploadedAttachmentsRef.current.delete(`${uploadScopeHash}:${key}`);
      }
    }
    prevAttachmentKeysRef.current = currentKeys;
  }, [ui.attachments, uploadScopeHash]);
  useEffect(
    () => () => {
      if (gardenAttachmentsRef.current.length > 0) {
        releaseStagedAttachments(gardenAttachmentsRef.current);
      }
    },
    [],
  );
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
  const effectiveWebEnabled = snap.webEnabled;
  const mentionQueryActive = ui.draft.includes("@") || ui.draft.includes("＠");
  const installedSkills = useInstalledMentionSkills(snap, mentionQueryActive, skills);
  const items = () => chatMentions(snap, t, Boolean(onTelegram), shellApps, installedSkills);
  const bindings = ui.bindings ?? [];
  const connections = useMentionConnections({
    snap,
    shellApps,
    bindings,
    t,
    configure,
    saveBot,
    onTelegram,
    open: () => uiActions.setConnectorsOpen(true),
  });
  const hasAllMention = bindings.some((b) => b.kind === "all");
  const explicitBots = [...new Set(bindings.filter((b) => b.kind === "bot").map((b) => b.id))];
  const allPeerBots = hasAllMention
    ? snap.bots.filter((b) => b.scope === "self" && b.id !== botId && !b.restored && !b.pending).map((b) => b.id)
    : [];
  const bots = [...new Set([...explicitBots, ...allPeerBots])].slice(0, 3);
  const selectedSkills = [...new Set(bindings.filter((b) => b.kind === "skill").map((b) => b.id))];
  const selectedApps = [...new Set(bindings.filter((b) => b.kind === "app").map((b) => b.id))];
  const delegation = {
    ...(bots.length ? { collaborators: bots } : {}),
    ...(selectedApps.length ? { selectedApps } : {}),
  };
  const mentions = useMentions({
    input: textareaRef,
    value: ui.draft,
    t,
    bindings,
    items: () => (ui.plusOpen || visaOpen ? [] : items()),
    change: (draft, links) => uiActions.setDraft(owner, draft, links),
  });
  const hasMessage = Boolean(ui.draft.trim() || ui.attachments.length);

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
    if (visaOpen) setVisaOpen(false);
  };

  const onFilesSelected = (e: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    e.target.value = "";
    attachmentInput.takeFiles(files);
  };

  const blockTelegramToken = (value: string) => {
    if (!containsTelegramToken(value)) return false;
    const blocked = () => toast(t("Use Connect Apps to enter your Telegram token."), true);
    if (onTelegram)
      void onTelegram("[redacted]").then((handled) => {
        if (!handled) blocked();
      }, blocked);
    else blocked();
    return true;
  };

  const attachGarden = async (seat?: string) => {
    if (!gardenDraft || toolsDisabled) return;
    const targetSeat = seat?.trim() ?? "";
    uiActions.setPlusOpen(false);
    setReadingGarden(true);
    try {
      const result = await gardenDraft(targetSeat ? { bot: botId, seat: targetSeat } : { bot: botId });
      if (!result.ok) {
        toast(outcomeErrorMessage(result, t("Couldn’t attach Garden.")), true);
        return;
      }
      const { draft } = result.data;
      const cleanHandle =
        draft.handle?.trim() || (targetSeat.startsWith("@") ? targetSeat.replace(/^@+/, "").toLowerCase() : undefined) || undefined;
      const attachments = gardenAttachments(
        draft.files.map((f) => {
          const staged = stageBytesAttachment({ name: f.path, mime: f.type, bytes: f.bytes });
          return { path: f.path, mime: staged.mime, ...(staged.localId ? { localId: staged.localId } : {}) };
        }),
      );
      uiActions.removeDraftReference();
      setGarden((prev) => {
        if (prev) releaseStagedAttachments(prev.attachments);
        return { rev: draft.rev, ...(cleanHandle ? { handle: cleanHandle } : {}), attachments };
      });
      onAttachVisa?.(cleanHandle);
      setVisaOpen(false);
      setGardenPrompt(false);
      textareaRef.current?.focus();
    } finally {
      setReadingGarden(false);
    }
  };

  const submitComposer = async (): Promise<void> => {
    if (readingGarden || invalidEvent || (event && toolsDisabled)) return;
    const message =
      ui.draft.trim() ||
      (ui.attachments.length === 1 ? t("Review the attachment.") : ui.attachments.length ? t("Review the attachments.") : "");
    if (!message || ui.readingFiles || sending.current || snap.busy || snap.mode === "none") return;
    const content = quote ? `> ${quote.trim().replace(/\r?\n/g, "\n> ")}\n\n${message}` : message;
    const text = event ? [content, event.ended && event.archive ? event.archive : event.href].join("\n") : content;
    if (blockTelegramToken(text)) return;
    const answerQuestion = isWaitingQuestion && activeForCurrentBot && !skipQuestion;
    const limit = answerQuestion ? 2000 : activeForCurrentBot ? 10_000 : 20_000;
    if (text.length > limit) {
      toast(t("Shorten the message to {limit} characters, including quotes.", { limit: String(limit) }), true);
      return;
    }
    const maxAttachmentCount = agentAttachmentMaxCount(snap);
    if (
      garden &&
      (snap.scope !== "self" ||
        answerQuestion ||
        ui.includeLocalContext ||
        garden.attachments.length + ui.attachments.length > maxAttachmentCount ||
        ui.draftRef)
    ) {
      toast(t("Send the website separately."), true);
      return;
    }
    const files = garden ? [...garden.attachments, ...ui.attachments] : ui.attachments;
    if (files.some((file) => blockTelegramToken(file.name) || blockTelegramToken(file.text ?? ""))) return;
    const local = ui.includeLocalContext ? { includeLocalPluginContext: true } : {};
    const field = textareaRef.current;
    const stillHere = () => field?.isConnected && textareaRef.current === field;
    const sentDraft = outgoingDraft(ui, owner);
    const inFlightKeys = ui.attachments.flatMap((att) => {
      const k = attachmentKeyOf(att);
      return k ? [k] : [];
    });
    for (const key of inFlightKeys) inFlightKeysRef.current.add(key);
    let releaseSentFiles = false;
    sending.current = true;
    try {
      if (bindings.length) {
        const available = items();
        const routes = bindings.filter((b) => b.kind === "routine");
        const route = routes[0];
        const invalid = () => toast(t("Check the recipient and try again."), true);
        if (
          routes.length > 1 ||
          bindings.some((b) => !available.some((row) => row.kind === b.kind && row.id === b.id && row.name === b.name))
        )
          return invalid();
        if (connections.blocked) return;
        if (connections.telegram) {
          if (
            route ||
            bindings.length !== 1 ||
            quote ||
            event ||
            garden ||
            files.length ||
            ui.includeLocalContext ||
            ui.draftRef ||
            isWaitingQuestion ||
            isPendingToolApproval ||
            isRunning ||
            !onTelegram
          )
            return invalid();
          const handled = await onTelegram(message, true);
          if (handled === true) uiActions.markSent(owner, sentDraft);
          return;
        }
        if (selectedApps.length && (route || selectedApps.length > 32 || answerQuestion || isPendingToolApproval)) return invalid();
        if (
          !route &&
          (explicitBots.length > 3 ||
            ((bots.length || hasAllMention || selectedSkills.length) && (answerQuestion || isPendingToolApproval)))
        )
          return invalid();
        if (route) {
          if (
            hasAllMention ||
            explicitBots.length ||
            selectedSkills.length ||
            quote ||
            event ||
            garden ||
            files.length ||
            ui.includeLocalContext ||
            ui.draftRef ||
            isWaitingQuestion ||
            isPendingToolApproval
          )
            return invalid();
          const body = withoutMention(ui.draft, route);
          if (!runRoutine || body) return invalid();
          const result = await runRoutine({ id: route.id, bot: botId });
          if (!result.ok || result.data.skipped) {
            if (!stillHere()) return;
            toast(result.ok ? t("Unavailable") : outcomeErrorMessage(result, t("Task failed")), true);
            return;
          }
          uiActions.markSent(owner, sentDraft);
          return;
        }
      }
      if (
        !bindings.length &&
        onTelegram &&
        !quote &&
        !event &&
        !garden &&
        !files.length &&
        !ui.includeLocalContext &&
        !ui.draftRef &&
        !isWaitingQuestion &&
        !isPendingToolApproval &&
        !isRunning
      ) {
        const handled = await onTelegram(message);
        if (handled === "busy" || (!handled && !stillHere())) return;
        if (handled) {
          uiActions.markSent(owner, sentDraft);
          return;
        }
      }
      const draftChange = eventDraftRequest(message);
      if (draftChange !== undefined) {
        if (
          ui.draftRef ||
          quote ||
          event ||
          garden ||
          files.length ||
          ui.includeLocalContext ||
          isPendingToolApproval ||
          isWaitingQuestion ||
          isRunning
        ) {
          toast(t("Send the writing request on its own."), true);
          return;
        }
        if (!toggleDrafts || !privateWritingChat(snap)) {
          toast(t("Unavailable"), true);
          return;
        }
        if (await toggleDrafts(draftChange)) uiActions.markSent(owner, sentDraft);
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

      const supplyingFiles = files.length && !ui.includeLocalContext && activeForCurrentBot?.pending?.callId.startsWith("inputs-");
      if (isWaitingQuestion && activeForCurrentBot && skipQuestion && !supplyingFiles) {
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

      let wireFiles: DemosAttachment[] = [];
      if (files.length > 0) {
        if (uploadAttachment) {
          for (const item of files) {
            if (item.artifactId !== undefined || item.uploadId !== undefined) {
              wireFiles.push({
                name: item.name,
                mime: item.mime,
                ...(item.uploadId !== undefined ? { uploadId: item.uploadId } : {}),
                ...(item.artifactId !== undefined ? { artifactId: item.artifactId } : {}),
              });
              continue;
            }
            if (item.text !== undefined) {
              wireFiles.push({ name: item.name, mime: item.mime, text: item.text });
              continue;
            }
            if (item.localId !== undefined) {
              const cacheKey = `${uploadScopeHash}:${item.localId}`;
              const cached = uploadedAttachmentsRef.current.get(cacheKey);
              if (cached) {
                wireFiles.push({
                  name: item.name,
                  mime: cached.mime,
                  uploadId: cached.uploadId,
                  ...(cached.artifactId ? { artifactId: cached.artifactId } : {}),
                });
                continue;
              }
              const staged = getStagedAttachmentBlob(item.localId);
              if (!staged) {
                uiActions.restoreDraft(owner, sentDraft);
                toast(t("Attachment expired. Attach the file again."), true);
                return;
              }
              const chunkBytes = agentAttachmentChunkBytes(snap);
              const maxBytes = agentAttachmentMaxBytes(snap);
              const supportsChunking = snap.maxAttachmentChunkBytes !== undefined || maxBytes > AGENT_ATTACHMENT_INLINE_MAX_BYTES;
              const totalSize = staged.blob.size;
              const threadHint = activeForCurrentBot?.job ? { threadId: activeForCurrentBot.job } : {};
              let entry: { readonly uploadId: string; readonly artifactId?: string; readonly mime: string } | undefined;
              if (!supportsChunking || totalSize <= chunkBytes) {
                const bytes = new Uint8Array(await staged.blob.arrayBuffer());
                const uploaded = await uploadAttachment({
                  name: item.name,
                  mime: staged.mime,
                  bytes,
                  bot: botId,
                  ...threadHint,
                  clientNonce: `attachment:${cacheKey}`,
                });
                if (!uploaded.ok) {
                  uiActions.restoreDraft(owner, sentDraft);
                  toast(outcomeErrorMessage(uploaded, t("Couldn’t send message. Try again.")), true);
                  return;
                }
                entry = {
                  uploadId: uploaded.data.uploadId,
                  ...(uploaded.data.artifactId ? { artifactId: uploaded.data.artifactId } : {}),
                  mime: uploaded.data.mime,
                };
              } else {
                setUploadProgress({ name: item.name, pct: 0 });
                let uploadId: string | undefined;
                let artifactId: string | undefined;
                let offset = 0;
                let finalMime = staged.mime;
                while (offset < totalSize) {
                  const end = Math.min(totalSize, offset + chunkBytes);
                  const done = end >= totalSize;
                  const chunk = new Uint8Array(await staged.blob.slice(offset, end).arrayBuffer());
                  let uploaded: Awaited<ReturnType<typeof uploadAttachment>> | undefined;
                  for (let attempt = 0; attempt < 3; attempt++) {
                    uploaded = await uploadAttachment({
                      name: item.name,
                      mime: staged.mime,
                      bytes: chunk,
                      bot: botId,
                      ...threadHint,
                      offset,
                      totalSize,
                      done,
                      ...(uploadId ? { uploadId } : {}),
                      ...(offset === 0 ? { clientNonce: `attachment:${cacheKey}` } : {}),
                    });
                    if (uploaded.ok || !uploaded.error.retryable || attempt >= 2) break;
                  }
                  if (!uploaded?.ok) {
                    setUploadProgress(undefined);
                    uiActions.restoreDraft(owner, sentDraft);
                    toast(
                      uploaded
                        ? outcomeErrorMessage(uploaded, t("Couldn’t send message. Try again."))
                        : t("Couldn’t send message. Try again."),
                      true,
                    );
                    return;
                  }
                  uploadId = uploaded.data.uploadId;
                  if (uploaded.data.artifactId) artifactId = uploaded.data.artifactId;
                  finalMime = uploaded.data.mime;
                  const nextOffset = uploaded.data.offset ?? end;
                  offset = Math.max(end, nextOffset);
                  setUploadProgress({
                    name: item.name,
                    pct: Math.min(100, Math.round((offset / totalSize) * 100)),
                  });
                  if (uploaded.data.complete === true) break;
                }
                setUploadProgress(undefined);
                entry = {
                  uploadId: uploadId ?? "",
                  ...(artifactId ? { artifactId } : {}),
                  mime: finalMime,
                };
              }
              uploadedAttachmentsRef.current.set(cacheKey, entry);
              wireFiles.push({
                name: item.name,
                mime: entry.mime,
                uploadId: entry.uploadId,
                ...(entry.artifactId ? { artifactId: entry.artifactId } : {}),
              });
              continue;
            }
            if (item.base64 !== undefined) {
              wireFiles.push({
                name: item.name,
                mime: item.mime,
                base64: item.base64,
                ...(item.cid !== undefined ? { cid: item.cid } : {}),
              });
              continue;
            }
            if (item.cid !== undefined) {
              wireFiles.push({ name: item.name, mime: item.mime, cid: item.cid });
              continue;
            }
            wireFiles.push({ name: item.name, mime: item.mime });
          }
        } else {
          wireFiles = await prepareWireAttachments(files);
        }
      }
      const attachments = wireFiles.length > 0 ? { attachments: wireFiles } : {};
      const res = continuing
        ? await steer({
            job: activeForCurrentBot.job,
            text,
            ...delegation,
            ...attachments,
            ...local,
            ...(selected && draftRef ? { draftRef } : {}),
          })
        : await dispatch({
            ask: text,
            ...delegation,
            bot: botId,
            web: effectiveWebEnabled,
            continueBot: !activeForCurrentBot,
            keepSelection: true,
            ...attachments,
            ...local,
          });
      if (!res.ok) {
        if (res.error.code !== "outcome_unknown") {
          uiActions.restoreDraft(owner, sentDraft);
          toast(outcomeErrorMessage(res, t("Couldn’t send message. Try again.")), true);
        } else {
          releaseSentFiles = true;
          for (const item of files) {
            if (item.localId) uploadedAttachmentsRef.current.delete(`${uploadScopeHash}:${item.localId}`);
          }
          if (garden) clearGarden();
        }
      } else {
        releaseSentFiles = true;
        for (const item of files) {
          if (item.localId) uploadedAttachmentsRef.current.delete(`${uploadScopeHash}:${item.localId}`);
        }
        if (garden) clearGarden();
      }
    } finally {
      setUploadProgress(undefined);
      for (const key of inFlightKeys) {
        inFlightKeysRef.current.delete(key);
        if (releaseSentFiles) releaseStagedAttachment(key);
      }
      if (releaseSentFiles) {
        prevAttachmentKeysRef.current = prevAttachmentKeysRef.current.filter((key) => !inFlightKeys.includes(key));
      }
      sending.current = false;
    }
  };

  const onSendMessage = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    await submitComposer();
  };

  const onComposerKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (e.defaultPrevented || composing.current || e.nativeEvent.isComposing || e.key === "Process" || e.keyCode === 229) return;
    if (mentions.keyDown(e)) return;
    if (e.key === "ArrowUp") {
      if (e.shiftKey || e.altKey || e.ctrlKey || e.metaKey || e.repeat || e.currentTarget.value || ui.draft) return;
      if (event || selected || ui.plusOpen || quote || ui.attachments.length || ui.readingFiles || ui.includeLocalContext) return;
      if (!activeForCurrentBot || activeForCurrentBot.bot !== botId || activeForCurrentBot.state === "waiting_approval" || sending.current)
        return;
      const previous = rows.findLast(({ turn }) => turn.kind === "user" && !turn.resumed && turn.text)?.turn;
      if (previous?.kind !== "user") return;
      e.preventDefault();
      if (!blockTelegramToken(previous.text)) uiActions.setDraft(owner, previous.text);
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
    if (e.key === "Escape" && activeForCurrentBot && isRunning && !hasMessage && !ui.plusOpen && !snap.busy && !e.repeat) {
      e.preventDefault();
      void stop(activeForCurrentBot.job);
      return;
    }
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      void submitComposer();
    }
  };

  const hasChips = ui.attachments.length > 0 || ui.includeLocalContext || !snap.webEnabled;
  const showStop = Boolean(activeForCurrentBot && isRunning);
  const showSend = !showStop || hasMessage;
  const hasComposerDraft = Boolean(ui.draft.trim() || ui.attachments.length > 0);
  const isNotDeliveredPending = (s: { readonly delivery: string; readonly errorCode?: string | undefined }): boolean =>
    s.delivery === "unsent" && (!s.errorCode || s.errorCode === "not_delivered");
  const hasUncertainPending = Boolean(snap.pendingSubmissions?.some((s) => s.delivery === "unknown" || isNotDeliveredPending(s)));
  const failedPending = snap.pendingSubmissions?.findLast(
    (s) => s.delivery === "rejected" || (s.delivery === "unsent" && !isNotDeliveredPending(s)),
  );
  const readinessAlert =
    snap.readiness === "auth_expired" || snap.readiness === "forbidden" || snap.readiness === "unavailable" ? snap.readiness : undefined;

  return (
    <form
      className="dm-composer-wrap"
      onBlur={(event) => {
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) dismiss();
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape" && (ui.plusOpen || visaOpen)) {
          dismiss();
          textareaRef.current?.focus();
        }
      }}
      onSubmit={(e) => {
        if (e.target === e.currentTarget) void onSendMessage(e);
      }}
    >
      {mentions.popup}
      {connections.node}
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
      {ui.fileError ? (
        <p className="dm-alert" role="alert">
          {ui.fileError}
        </p>
      ) : null}

      {uploadProgress ? (
        <span role="status" className="dm-work-sub">
          {t("Uploading {name} ({pct}%)…", { name: uploadProgress.name, pct: String(uploadProgress.pct) })}
        </span>
      ) : ui.readingFiles ? (
        <span role="status" className="dm-work-sub">
          {t("Preparing files…")}
        </span>
      ) : readinessAlert && hasComposerDraft ? (
        <div>
          <span role="status" className="dm-work-sub">
            {t(serviceReadinessCopy(readinessAlert))}
          </span>
          {readinessAlert === "unavailable" ? (
            <button type="button" className="dm-mini-link" onClick={() => void configure({ refresh: true })}>
              {t("Retry")}
            </button>
          ) : null}
        </div>
      ) : failedPending && hasComposerDraft ? (
        <div>
          <span role="status" className="dm-work-sub">
            {t(deliveryStatusCopy(failedPending, snap.readiness))}
          </span>
          {snap.connection === "offline" ? (
            <button type="button" className="dm-mini-link" onClick={() => void configure({ refresh: true })}>
              {t("Retry")}
            </button>
          ) : null}
        </div>
      ) : (snap.connection === "absent" || snap.connection === "offline") &&
        (hasComposerDraft || (snap.connection === "offline" && activeForCurrentBot && !hasUncertainPending)) ? (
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
      <input ref={fileInputRef} className="dm-file-input" type="file" accept={FILE_INPUT_ACCEPT} multiple onChange={onFilesSelected} />

      {gardenDraft && gardenPrompt && !garden && !ui.draftRef && !ui.plusOpen && !visaOpen ? (
        <div className="dm-linked-event">
          <button className="dm-linked-name" type="button" disabled={toolsDisabled} onClick={() => void attachGarden(fromGardenSeat)}>
            {fromGardenSeat ? t("Attach @{handle}", { handle: fromGardenSeat.replace(/^@+/, "") }) : t("Attach Garden")}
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
            <span className="dm-popover-icon" aria-hidden="true">
              <DrawerIcon icon="attachment" />
            </span>
            <span className="dm-popover-label">{context ? t("Attach to Chat") : t("Attach Files")}</span>
          </button>
          {gardenDraft && !garden && snap.scope === "self" ? (
            <>
              <button
                type="button"
                className="dm-popover-item"
                disabled={toolsDisabled || ui.includeLocalContext}
                onClick={() => void attachGarden()}
              >
                <AppBadge app="garden" plugins={snap.plugins} shellApps={shellApps} size="sm" />
                <span className="dm-popover-label">{t("Attach Garden")}</span>
              </button>
              {gardenSeats ? (
                <button
                  type="button"
                  className="dm-popover-item"
                  disabled={toolsDisabled || ui.includeLocalContext}
                  onClick={() => {
                    uiActions.setPlusOpen(false);
                    setVisaOpen(true);
                    void gardenSeats({})
                      .then((res) => {
                        if (res.ok) setVisaSeats(res.data.seats);
                      })
                      .catch(() => {});
                  }}
                >
                  <AppBadge app="passport" plugins={snap.plugins} shellApps={shellApps} size="sm" />
                  <span className="dm-popover-label">{t("Attach Visa Page")}</span>
                </button>
              ) : null}
            </>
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
                  <span className="dm-popover-icon" aria-hidden="true">
                    <DrawerIcon icon="file" />
                  </span>
                  <span className="dm-popover-label">{t("Upload Materials")}</span>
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
                <AppBadge app="events" plugins={snap.plugins} shellApps={shellApps} size="sm" />
                <span className="dm-popover-label">{event ? t("Change Event") : t("Link Event")}</span>
              </button>
            </>
          )}

          <button
            type="button"
            className="dm-popover-item"
            aria-pressed={effectiveWebEnabled}
            onClick={() => void configure({ webEnabled: !snap.webEnabled })}
          >
            <span className="dm-popover-icon" aria-hidden="true">
              <DrawerIcon icon="globe" />
            </span>
            <span className="dm-popover-label">{t("Web Search")}</span>
            <span className="dm-badge" data-tone={effectiveWebEnabled ? "ok" : undefined}>
              {effectiveWebEnabled ? t("On") : t("Off")}
            </span>
          </button>

          <button
            type="button"
            className="dm-popover-item"
            aria-pressed={ui.includeLocalContext}
            onClick={() => uiActions.setIncludeLocalContext(owner, !ui.includeLocalContext)}
          >
            <span className="dm-popover-icon" aria-hidden="true">
              <DrawerIcon icon="apps" />
            </span>
            <span className="dm-popover-label">{t("Include Local Plugin Data")}</span>
            {ui.includeLocalContext ? (
              <span className="dm-badge" data-tone="ok">
                {t("On")}
              </span>
            ) : null}
          </button>
        </div>
      ) : null}

      {visaOpen && !garden ? (
        <section className="dm-handoff-popover" aria-label={t("Attach Visa Page")}>
          <div className="dm-row">
            <strong>{t("Attach Visa Page")}</strong>
            <button type="button" className="dm-icon-pill" aria-label={t("Cancel")} onClick={() => setVisaOpen(false)}>
              ×
            </button>
          </div>
          {visaSeats.length > 0 ? (
            <div className="dm-files">
              {visaSeats.slice(0, 8).map((item) => (
                <button
                  key={item.cid}
                  type="button"
                  className="dm-web-chip"
                  disabled={toolsDisabled}
                  onClick={() => void attachGarden(`@${item.name}`)}
                >
                  @{item.name}
                </button>
              ))}
            </div>
          ) : null}
          <input
            className="ui-field-box"
            list={visaListId}
            aria-label={t("Handle")}
            placeholder="@handle"
            value={visaInput}
            disabled={toolsDisabled}
            onChange={(e) => setVisaInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && visaInput.trim()) {
                e.preventDefault();
                e.stopPropagation();
                void attachGarden(visaInput.trim());
              }
            }}
          />
          <datalist id={visaListId}>
            {visaSeats.map((item) => (
              <option key={item.cid} value={`@${item.name}`} />
            ))}
          </datalist>
          <div className="dm-row">
            <span />
            <div className="dm-acts">
              <Button type="button" variant="ghost" onClick={() => setVisaOpen(false)}>
                {t("Cancel")}
              </Button>
              <Button
                type="button"
                variant="primary"
                disabled={!visaInput.trim() || toolsDisabled}
                onClick={() => void attachGarden(visaInput.trim())}
              >
                {t("Attach")}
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
                <AttachmentThumbnail attachment={att} />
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

          {!snap.webEnabled ? (
            <button type="button" className="dm-web-chip" aria-pressed="false" onClick={() => void configure({ webEnabled: true })}>
              {t("Web Off")}
            </button>
          ) : null}
        </div>
      ) : null}

      {garden ? (
        <div className="dm-composer-quote" title={t("Send with this draft")}>
          <blockquote dir="auto">
            {garden.handle
              ? t("Garden · @{handle}", { handle: garden.handle })
              : t("Garden draft · {version}", { version: String(garden.rev) })}
          </blockquote>
          <button type="button" className="dm-file-rm" aria-label={t("Remove Draft Reference")} onClick={clearGarden}>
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

        <div className="dm-mention-field">
          {mentions.highlights}
          <textarea
            ref={textareaRef}
            className="dm-capsule-input"
            onPaste={(e) => {
              if (blockTelegramToken(e.clipboardData?.getData?.("text/plain") ?? "")) {
                e.preventDefault();
                e.stopPropagation();
              } else attachmentInput.onPaste(e);
            }}
            rows={1}
            value={ui.draft}
            dir="auto"
            aria-label={t("Message {name}…", { name: activeBotTitle })}
            {...mentions.attrs}
            onCompositionStart={() => {
              mentions.attrs.onCompositionStart();
              composing.current = true;
            }}
            onCompositionEnd={() => {
              composing.current = false;
              mentions.attrs.onCompositionEnd();
            }}
            onFocus={() => {
              if (ui.plusOpen) uiActions.setPlusOpen(false);
            }}
            onChange={(e) => {
              if (blockTelegramToken(e.target.value)) return;
              mentions.edit(e.currentTarget);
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
        </div>

        {showStop && activeForCurrentBot ? (
          <button
            type="button"
            className="dm-stop-pill"
            disabled={snap.busy}
            aria-label={t("Stop")}
            onClick={() => void stop(activeForCurrentBot.job)}
          >
            <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
              <rect x="1" y="1" width="12" height="12" rx="2" fill="currentColor" />
            </svg>
          </button>
        ) : null}
        {showSend ? (
          <button
            type="submit"
            hidden={!context && !hasMessage}
            className="dm-send-btn"
            data-tone={activeTone}
            aria-label={t("Send")}
            onMouseDown={(e) => e.preventDefault()}
            onClick={(e) => {
              e.preventDefault();
              void submitComposer();
            }}
            disabled={
              connections.blocked ||
              invalidEvent ||
              (Boolean(event) && toolsDisabled) ||
              snap.busy ||
              snap.mode === "none" ||
              ui.readingFiles ||
              !hasMessage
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
        ) : null}
      </div>
    </form>
  );
}
