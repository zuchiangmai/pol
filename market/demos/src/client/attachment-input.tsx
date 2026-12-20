import { googleSlidesShortcut, PRESENTATION_ACCEPT, presentationBinary, presentationFile, presentationMime } from "@pol/app-kit";
import { containsTelegramToken } from "@pol/contract/svc/telegram";
import { type ClipboardEvent, type DragEvent, useRef, useState } from "react";
import type { DemosAttachment, DemosSnapshot } from "../model.ts";
import type { DemosTranslator } from "./shared.ts";
import { type ChatUiState, type DemosUiActions, draftOwner } from "./store.ts";

const MAX_TEXT_FILE_BYTES = 180_000;
const MAX_BINARY_FILE_BYTES = 24 * 1024 * 1024;
const TEXT_EXT = /\.(?:txt|md|markdown|srt|vtt|json|csv|tsv|yaml|yml|html|xml|log)$/i;
export const FILE_INPUT_ACCEPT = `audio/*,.mp3,.m4a,.wav,.ogg,.webm,.aac,.flac,${PRESENTATION_ACCEPT},image/*,.pdf,.doc,.docx,.xls,.xlsx,.txt,.md,.markdown,.srt,.vtt,.json,.csv,.tsv,.yaml,.yml,.html`;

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
  if (lower.endsWith(".gif")) return "image/gif";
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

export function bytesToBase64(bytes: Uint8Array): string {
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
  const name = file.name.trim().slice(0, 200) || "attachment";
  const format = presentationFile(file);
  const mime = format ? presentationMime(format) : inferAttachmentMime(file.name, file.type);
  if (format === "gslides") {
    const url = file.size <= 64 * 1024 ? googleSlidesShortcut(new Uint8Array(await file.arrayBuffer())) : undefined;
    if (!url) return { ok: false, fileName: file.name, invalidPresentation: true };
    return { ok: true, attachment: { name, mime, text: JSON.stringify({ url }) } };
  }
  if (!format && isTextFile(file)) {
    if (file.size > MAX_TEXT_FILE_BYTES) return { ok: false, fileName: file.name };
    const text = await file.text();
    return {
      ok: true,
      attachment: { name, mime: mime.slice(0, 120), text: text.slice(0, MAX_TEXT_FILE_BYTES) },
    };
  }
  if (!file.size || file.size > MAX_BINARY_FILE_BYTES) return { ok: false, fileName: file.name };
  const bytes = new Uint8Array(await file.arrayBuffer());
  if ((format === "key" || format === "ppt") && presentationBinary(bytes) !== format)
    return { ok: false, fileName: file.name, invalidPresentation: true };
  const base64 = bytesToBase64(bytes);
  return {
    ok: true,
    attachment: { name, mime: mime.slice(0, 120), base64 },
  };
}

function transferredFiles(data: DataTransfer): File[] {
  if (data.files?.length) return Array.from(data.files);
  return Array.from(data.items ?? []).flatMap((item) => {
    const file = item.kind === "file" && item.getAsFile();
    return file ? [file] : [];
  });
}

export function useAttachmentInput(take: (files: File[]) => void, disabled: boolean) {
  const [over, setOver] = useState(false);
  const onPaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    if (event.defaultPrevented || !event.clipboardData) return;
    const files = transferredFiles(event.clipboardData);
    if (!files.length) return;
    event.preventDefault();
    if (!disabled) take(files);
  };
  const hover = (event: DragEvent<HTMLElement>) => {
    if (event.defaultPrevented || !Array.from(event.dataTransfer.types).includes("Files")) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = disabled ? "none" : "copy";
    setOver(!disabled);
  };
  const drop = {
    "data-file-drop": (over && !disabled) || undefined,
    onDragEnter: hover,
    onDragOver: hover,
    onDragLeave(event: DragEvent<HTMLElement>) {
      if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) setOver(false);
    },
    onDrop(event: DragEvent<HTMLElement>) {
      setOver(false);
      if (event.defaultPrevented) return;
      const files = transferredFiles(event.dataTransfer);
      if (!files.length) return;
      event.preventDefault();
      if (!disabled) take(files);
    },
  };
  return { drop, onPaste, takeFiles: take };
}

export function AttachmentThumbnail({ attachment }: { attachment: DemosAttachment }) {
  const { mime, base64 } = attachment;
  if (!base64 || !/^image\/(png|jpe?g|webp|gif|bmp|avif|apng)$/i.test(mime)) return null;
  return (
    <img
      onError={(e) => {
        e.currentTarget.hidden = true;
      }}
      className="dm-attachment-thumb"
      src={`data:${mime};base64,${base64}`}
      alt=""
      draggable={false}
    />
  );
}

const MAX_TOTAL_BYTES = 32 * 1024 * 1024;

function attachmentBytes(file: DemosAttachment) {
  if (!file.base64) return new TextEncoder().encode(file.text).length;
  const padding = file.base64.endsWith("==") ? 2 : file.base64.endsWith("=") ? 1 : 0;
  return (file.base64.length * 3) / 4 - padding;
}

export function useChatAttachments(snap: DemosSnapshot, ui: ChatUiState, uiActions: DemosUiActions, t: DemosTranslator) {
  const pending = useRef<File[]>([]);
  const owner = draftOwner(snap);
  const take = async (files: File[]) => {
    if (!files.length || snap.cityClosed) return;
    const batch = pending.current;
    if (ui.readingFiles && !batch.length) return;
    if (ui.attachments.length + batch.length + files.length > 20) {
      uiActions.setFileError(owner, t("Attach up to 20 files."));
      return;
    }
    const total =
      ui.attachments.reduce((n, file) => n + attachmentBytes(file), 0) +
      [...batch, ...files].reduce((n, file) => (file.size > MAX_BINARY_FILE_BYTES ? n : n + file.size), 0);
    if (total > MAX_TOTAL_BYTES) {
      uiActions.setFileError(owner, t("Keep attachments under 32 MB in total."));
      return;
    }
    const running = batch.length > 0;
    batch.push(...files);
    if (running) return;
    uiActions.setPlusOpen(false);
    uiActions.setReadingFiles(owner, true);
    const parsed: DemosAttachment[] = [];
    let error = "";
    for (const file of batch) {
      if (containsTelegramToken(file.name)) {
        error = t("Use Connect Apps to enter your Telegram token.");
        continue;
      }
      const res = await readBrowserFileAttachment(file).catch(() => undefined);
      if (!res?.ok) {
        error = !file.size
          ? t("{name} is empty. Choose another file.", { name: file.name })
          : res?.invalidPresentation
            ? t("Couldn’t read {name}. Choose a presentation or paste its sharing link.", { name: file.name })
            : presentationFile(file) && file.size > MAX_BINARY_FILE_BYTES && file.size <= 50 * 1024 * 1024
              ? t("{name} is too large for chat. Add it to the event in Archive, then paste the event link here.", { name: file.name })
              : t("Couldn’t attach {name}. Choose a smaller file.", { name: file.name });
        continue;
      }
      if (containsTelegramToken(res.attachment.text ?? "")) {
        error = t("Use Connect Apps to enter your Telegram token.");
        continue;
      }
      parsed.push(res.attachment);
    }
    pending.current = [];
    uiActions.addAttachments(owner, parsed, { account: ui.account, error });
  };
  return useAttachmentInput(take, snap.cityClosed);
}
