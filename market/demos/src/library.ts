import { hashCommandInput } from "@pol/app-kit";
import {
  type DemosBlobItem,
  type DemosDeliverable,
  type DemosTaskDetail,
  isPlainRecord,
  previewDeliverable,
  stripStandingInstructionsPrefix,
} from "./model.ts";
import { cleanAttachmentName, parseEventJson } from "./turns.ts";

export const MAX_LIBRARY_STARS = 512;
export const LIBRARY_KEY_PREFIX = "library:";

export function libraryKey(city: string, me: string, bot: string): string {
  return LIBRARY_KEY_PREFIX + hashCommandInput({ city, me, bot });
}

export function readStars(value: unknown): readonly string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((id): id is string => typeof id === "string" && id.length > 0 && id.length <= 1024))].slice(
    0,
    MAX_LIBRARY_STARS,
  );
}

interface LibraryBase {
  readonly id: string;
  readonly title: string;
  readonly at: number;
}

export type LibraryItem = LibraryBase &
  (
    | { readonly kind: "page"; readonly job: string; readonly page: DemosDeliverable }
    | { readonly kind: "file"; readonly job: string; readonly page: DemosDeliverable; readonly blob: DemosBlobItem }
    | { readonly kind: "attachment"; readonly job: string; readonly seq: number; readonly message: string }
  );

export function libraryItems(tasks: readonly DemosTaskDetail[], bot: string): readonly LibraryItem[] {
  const items: LibraryItem[] = [];
  const seenBlobs = new Set<string>();
  for (const task of tasks) {
    if (task.bot !== bot) continue;
    const { job } = task;
    for (const page of task.deliverables) {
      const at = page.createdAt || task.updatedAt;
      items.push({ kind: "page", id: JSON.stringify(["page", job, page.id]), title: page.title, at, page, job });
      const addFile = (blob: DemosBlobItem, caption?: string): void => {
        if (seenBlobs.has(blob.cid)) return;
        seenBlobs.add(blob.cid);
        const basename = blob.path !== blob.cid ? blob.path.split(/[/\\]/).at(-1) : "";
        const title = basename || caption || blob.alt || page.title;
        items.push({ kind: "file", id: JSON.stringify(["file", blob.cid]), title, at, page, job, blob });
      };
      if (page.kind === "post_article") {
        const preview = previewDeliverable(page);
        if (preview.kind === "post_article") {
          for (const block of preview.blocks) {
            if (block.kind === "image" && block.blob) addFile(block.blob, block.caption);
          }
        }
      }
      for (const blob of page.blobs) addFile(blob);
    }
    for (const entry of task.entries ?? []) {
      if (entry.kind !== "user") continue;
      const data = entry.data ? parseEventJson(entry.data) : undefined;
      const rawText = entry.text ?? (typeof data?.text === "string" ? data.text : typeof data?.ask === "string" ? data.ask : "");
      const text = stripStandingInstructionsPrefix(rawText);
      const localContext = data?.localContext === true;
      const attachments = Array.isArray(data?.attachments)
        ? data.attachments
            .map((item) => (typeof item === "string" ? item : isPlainRecord(item) && typeof item.name === "string" ? item.name : ""))
            .filter((item) => item.trim() !== "")
            .map(cleanAttachmentName)
            .filter((name) => !localContext || !name.startsWith("local-") || !name.endsWith(".json"))
        : [];
      for (const [index, title] of attachments.entries()) {
        items.push({
          kind: "attachment",
          id: JSON.stringify(["attachment", job, entry.entryId, index]),
          title,
          at: entry.at,
          job,
          seq: entry.entryId,
          message: text,
        });
      }
    }
  }
  return items;
}
