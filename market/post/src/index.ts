import { cell, derive, type Grants, PAGE_SERVICES } from "@pol/app-kit";
import { type PostCtx, postStudio } from "./studio.ts";

export { types } from "./types.ts";

export const name = "post";

export const inject = {
  required: [...PAGE_SERVICES, "data", "files", "pod"],
  optional: [
    "svc.x",
    "svc.ins",
    "svc.fb",
    "svc.threads",
    "svc.bsky",
    "svc.farcaster",
    "svc.ai",
    "svc.demos",
    "domain.services",
    "domain.events",
  ],
} as const;

export const grants: Grants = {
  keys: { types: ["post/note", "social/grant"] },
  data: { read: ["post/draft", "post/slot", "post/account"], write: ["post/draft", "post/slot", "post/account"] },
  files: { write: ["image/*", "video/*"] },
};

export function apply(ctx: PostCtx): void {
  const edits = cell(0);
  ctx.provide("domain.post", { edits: derive([edits], (value) => value) });
  ctx.provide(
    "model.post",
    postStudio(ctx, () => edits.set(edits.getSnapshot() + 1)),
  );
}
