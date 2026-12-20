import type { CallShape, FieldValue } from "@pol/zu";

export function validTelegramUsername(value: string): boolean {
  return /^[a-z][a-z0-9_]{0,27}_bot$/.test(value);
}

export function containsTelegramToken(text: string): boolean {
  return /\d{5,20}:[a-zA-Z0-9_-]{16,}/.test(text);
}

const word = { type: "string" } as const;
const words = { type: "list", items: word } as const;
const preferences = { notify: word, inlineApproval: { type: "boolean" }, routedBots: words } as const;

export const guideTelegram = {
  doc: "Prepare the next owner-only conversation turn without provisioning or sending.",
  args: {
    type: "map",
    req: ["bot", "text"],
    fields: {
      bot: word,
      text: word,
      step: word,
      username: word,
      display: word,
      occupied: words,
      main: word,
      handle: word,
      bots: { type: "list", items: { type: "map", req: ["id", "name"], fields: { id: word, name: word } } },
    },
  },
  ret: {
    type: "map",
    req: ["bot", "step"],
    fields: {
      bot: word,
      step: word,
      card: word,
      fields: words,
      targets: words,
      display: word,
      username: word,
      candidates: words,
      occupied: words,
      message: word,
      ticket: word,
      recipient: word,
      ...preferences,
    },
  },
} as const satisfies CallShape;

export const confirmTelegram = {
  doc: "Execute a reviewed Telegram action once for the same owner and binding.",
  args: {
    type: "map",
    req: ["bot", "ticket", "step"],
    fields: { bot: word, ticket: word, step: word, message: word, ...preferences },
  },
  ret: { type: "map", req: ["status"], fields: { status: word } },
} as const satisfies CallShape;

export type TelegramRequest = FieldValue<typeof guideTelegram.args>;
export type TelegramTurn = FieldValue<typeof guideTelegram.ret>;
export type TelegramConfirmation = FieldValue<typeof confirmTelegram.args>;
