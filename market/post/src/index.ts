// 发布 (`@pol-market/post`): multi-platform thread composer, queue scheduler,
// and unified reply inbox for X, Instagram, Bluesky, and Farcaster.
//
// Object layer run inside an SES compartment: reads `post/note` via a pure
// projection unit, keeps encrypted drafts (`post/draft`) and schedule slots
// (`post/slot`) in `ctx.data`, keeps the person's connected accounts as their own sealed Pod rows (`post/account`), calls optional `svc.{x,ins,bsky,farcaster}` and
// `svc.ai`, and hands `{ sources, actions }` to `ctx.views.show("post", model)`.

import { type Grants, PAGE_SERVICES } from "@pol/app-kit";
import { type PostCtx, postStudio } from "./studio.ts";

export { types } from "./types.ts";

export const name = "post";

export const inject = {
  required: [...PAGE_SERVICES, "data", "files", "pod"],
  optional: ["svc.x", "svc.ins", "svc.bsky", "svc.farcaster", "svc.ai"],
} as const;

export const grants: Grants = {
  keys: { types: ["post/note"] },
  data: { read: ["post/draft", "post/slot", "post/account"], write: ["post/draft", "post/slot", "post/account"] },
  files: { write: ["image/*"] },
};

export function apply(ctx: PostCtx): void {
  ctx.views.show("post", postStudio(ctx));
}
