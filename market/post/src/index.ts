// 发布 (`@pol-market/post`): multi-platform thread composer, queue scheduler,
// and unified reply inbox for Bluesky, Farcaster, X, Instagram, and the
// resident's own Garden.
//
// Object layer run inside an SES compartment: reads `post/note` via a pure
// projection unit, keeps encrypted drafts (`post/draft`) and schedule slots
// (`post/slot`) in `ctx.data`, calls optional `svc.{bsky,farcaster,x,ins}` and
// `svc.ai`, and hands `{ sources, actions }` to `ctx.views.show("post", model)`.

import { type Grants, PAGE_SERVICES } from "@pol/app-kit";
import { type PostCtx, postStudio } from "./studio.ts";

export { types } from "./types.ts";

export const name = "post";

export const inject = {
  required: [...PAGE_SERVICES, "data", "files"],
  optional: ["svc.bsky", "svc.farcaster", "svc.x", "svc.ins", "svc.ai", "garden"],
} as const;

export const grants: Grants = {
  keys: { types: ["post/note", "site/page"] },
  data: { read: ["post/draft", "post/slot"], write: ["post/draft", "post/slot"] },
  files: { write: ["image/*"] },
};

export function apply(ctx: PostCtx): void {
  ctx.views.show("post", postStudio(ctx));
}
