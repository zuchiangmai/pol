import { type Infer, s } from "@pol/app-kit";

const preferences = {
  notify: s.optional(s.doc(s.oneOf("review", "all", "reply"), "Notify on reviews, all activity, or replies only")),
  inlineApproval: s.optional(s.doc(s.boolean(), "Allow approval actions in the linked Telegram chat")),
  routedBots: s.optional(s.doc(s.array(s.text(64), 512), "Personal bot identifiers selected from the reviewed channel targets")),
};

export const telegramPrompt = s.object({
  bot: s.doc(s.text(64), "Personal bot identifier for this conversation"),
  text: s.doc(s.text(5000), "Message to interpret for the next Telegram setup or review step"),
  step: s.optional(s.doc(s.string(32), "Current step from the previous guide turn")),
  username: s.optional(s.doc(s.string(64), "Telegram bot username under consideration")),
  display: s.optional(s.doc(s.string(128), "Proposed Telegram bot display name")),
  occupied: s.optional(s.doc(s.array(s.string(64), 64), "Unavailable Telegram usernames to exclude from suggestions")),
  handle: s.optional(s.doc(s.string(128), "Account handle to use when suggesting bot usernames")),
});

export const telegramReview = s.object({
  bot: s.doc(s.text(64), "Bot identifier from the reviewed Telegram turn"),
  step: s.doc(s.oneOf("edit", "disconnect", "send"), "Action the owner reviewed for this channel"),
  ticket: s.doc(s.text(64), "Single-use ticket from the matching guide turn"),
  message: s.optional(s.doc(s.string(4096), "Final text approved by the owner for the reviewed recipient")),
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
