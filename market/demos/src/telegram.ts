import { type Infer, s } from "@pol/app-kit";

const preferences = {
  notify: s.optional(s.oneOf("review", "all", "reply")),
  inlineApproval: s.optional(s.boolean()),
  routedBots: s.optional(s.array(s.text(64), 512)),
};

export const telegramPrompt = s.object({
  bot: s.text(64),
  text: s.text(5000),
  step: s.optional(s.string(32)),
  username: s.optional(s.string(64)),
  display: s.optional(s.string(128)),
  occupied: s.optional(s.array(s.string(64), 64)),
  handle: s.optional(s.string(128)),
});

export const telegramReview = s.object({
  bot: s.text(64),
  step: s.oneOf("edit", "disconnect", "send"),
  ticket: s.text(64),
  message: s.optional(s.string(4096)),
  ...preferences,
});

export const telegramTurn = s.object({
  bot: s.text(64),
  step: s.oneOf(
    "pass",
    "scope",
    "mode",
    "token",
    "create",
    "claim",
    "prefs",
    "edit",
    "send",
    "disconnect",
    "paused",
    "missing",
    "compose",
    "cancel",
    "recipient",
  ),
  fields: s.optional(s.array(s.oneOf("routedBots", "notify", "inlineApproval"), 3)),
  targets: s.optional(s.array(s.text(64), 512)),
  card: s.optional(s.oneOf("form", "tg_claim", "secret_input")),
  username: s.optional(s.string(64)),
  display: s.optional(s.string(160)),
  candidates: s.optional(s.array(s.string(32), 16)),
  occupied: s.optional(s.array(s.string(64), 576)),
  ticket: s.optional(s.text(64)),
  message: s.optional(s.string(5000)),
  recipient: s.optional(s.string(256)),
  ...preferences,
});

export type GuideInput = Infer<typeof telegramPrompt>;
export type GuideTurn = Infer<typeof telegramTurn>;
export type ReviewInput = Infer<typeof telegramReview>;
