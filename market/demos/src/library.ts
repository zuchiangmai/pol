import { type DemosBlobItem, type DemosDeliverable, type DemosMemoryItem, type DemosTaskDetail, previewDeliverable } from "./model.ts";
import { parseUserEventPayload } from "./turns.ts";

export const MAX_LIBRARY_STARS = 512;
export const LIBRARY_KEY_PREFIX = "library:";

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
    | { readonly kind: "memory"; readonly memory: DemosMemoryItem; readonly skill: boolean }
  );

export function libraryItems(tasks: readonly DemosTaskDetail[], memories: readonly DemosMemoryItem[], bot: string): readonly LibraryItem[] {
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
    for (const ev of task.events) {
      if (ev.kind !== "user" && ev.kind !== "steer") continue;
      const { attachments, text } = parseUserEventPayload(ev.data);
      for (const [index, title] of attachments.entries()) {
        items.push({
          kind: "attachment",
          id: JSON.stringify(["attachment", job, ev.seq, index]),
          title,
          at: ev.at,
          job,
          seq: ev.seq,
          message: text,
        });
      }
    }
  }
  for (const memory of memories) {
    if (memory.bot !== bot) continue;
    const skill = /^skill:\s*/i.test(memory.topic);
    const title = (skill && memory.topic.replace(/^skill:\s*/i, "").trim()) || memory.text;
    items.push({ kind: "memory", id: JSON.stringify(["memory", memory.id]), title, at: memory.updatedAt, memory, skill });
  }
  return items;
}
