import { googleSlidesShortcut, isArchiveText, presentationFile, presentationMime } from "@pol/app-kit";
import { type bindUnwrappedCommands, sayError } from "@pol/ui/helpers";
import type { ArchiveCommands } from "../commands.ts";
import { GUEST_PART, type GuestItem } from "../guest-inbox.ts";
import { bytesOf, shrink } from "./lib/image.ts";
import { ATTACH_MAX, audioType, type IntakeItem, videoType } from "./lib/intake.ts";

export type { GuestItem };
export interface GuestActions {
  submit(event: string, item: IntakeItem): Promise<string>;
  list(event: string): Promise<readonly GuestItem[]>;
  read(event: string, item: GuestItem): Promise<Blob>;
  review(event: string, id: string, approve: boolean): Promise<void>;
}

type Commands = Pick<
  ReturnType<typeof bindUnwrappedCommands<ArchiveCommands>>,
  "submitGuestItem" | "guestItems" | "readGuestFile" | "reviewGuestItem"
>;
type Part = Parameters<Commands["submitGuestItem"]>[0];

async function prepare(event: string, item: IntakeItem): Promise<{ meta: Omit<Part, "offset" | "bytes">; file?: Blob }> {
  const { id, kind } = item;
  const base = { event, id, title: item.title.trim().slice(0, 120), size: 0 };
  if (isArchiveText(kind)) return { meta: { ...base, kind, text: item.body || item.title } };
  if (kind === "link") return { meta: { ...base, kind, url: item.url ?? "" } };
  const file = item.file;
  if (!file?.size) throw new Error("Can’t read this file.");
  if (file.size > ATTACH_MAX) throw new Error("This file is over the 200 MB limit.");
  const name = file.name.replace(/[\\/\p{Cc}]/gu, "_").slice(0, 120);
  if (kind === "image") {
    const { src, w, h } = await shrink(file);
    const picture = bytesOf(src, "Couldn’t read this image.");
    const blob = new Blob([Uint8Array.from(picture.bytes)], { type: picture.type });
    return {
      meta: { ...base, kind, w, h, name: `${name.replace(/\.[^.]*$/, "").slice(0, 116)}.jpg`, mime: blob.type, size: blob.size },
      file: blob,
    };
  }
  const format = kind === "file" ? presentationFile(file) : undefined;
  if (format === "gslides") {
    const url = file.size <= 64 * 1024 ? googleSlidesShortcut(new Uint8Array(await file.arrayBuffer())) : undefined;
    if (!url) throw new Error("Can’t read this file.");
    return { meta: { ...base, kind: "link", url } };
  }
  const mime = format ? presentationMime(format) : kind === "video" ? videoType(file) : kind === "audio" ? audioType(file) : "";
  if (!mime) throw new Error("Choose an image, video, recording, or presentation.");
  return { meta: { ...base, kind, name, mime, size: file.size }, file };
}

export async function submitGuestItem(send: Commands["submitGuestItem"], event: string, item: IntakeItem): Promise<string> {
  try {
    const { meta, file } = await prepare(event, item);
    let offset = 0;
    do {
      const end = Math.min(offset + GUEST_PART, meta.size);
      const bytes = file ? new Uint8Array(await file.slice(offset, end).arrayBuffer()) : undefined;
      const result = await send({ ...meta, offset, ...(bytes ? { bytes } : {}) });
      if (result.id !== meta.id || result.next !== end) throw new Error("Couldn’t confirm the upload. Try again.");
      offset = end;
    } while (offset < meta.size);
    return meta.id;
  } catch (err) {
    throw sayError("archive", err);
  }
}

export function guestActions(cmds: Commands): GuestActions {
  return {
    submit: (event, item) => submitGuestItem(cmds.submitGuestItem, event, item),
    async list(event) {
      return (await cmds.guestItems({ event })).items;
    },
    async read(event, item) {
      const parts: BlobPart[] = [];
      if (item.size <= 0 || item.size > ATTACH_MAX) throw new Error("Can’t read this file.");
      for (let offset = 0; offset < item.size; ) {
        const { bytes } = await cmds.readGuestFile({ event, id: item.id, offset });
        if (!bytes.length || offset + bytes.length > item.size) throw new Error("Can’t read this file.");
        parts.push(Uint8Array.from(bytes));
        offset += bytes.length;
      }
      return new Blob(parts, { type: item.mime ?? "application/octet-stream" });
    },
    async review(event, id, approve) {
      const res = await cmds.reviewGuestItem({ event, id, approve });
      if (!res.ok) throw new Error("Couldn’t review this item. Try again.");
    },
  };
}
