import { type ActionOutcome, ARCHIVE_TEXT_KINDS, ARCHIVE_TEXT_LIMIT, type Infer, type Schema, type ServiceBridge, s } from "@pol/app-kit";

export const GUEST_PART = 4 * 1024 * 1024;
const event = s.doc(s.text(600), "Canonical event ref");
const id = s.doc(s.text(32), "Random 32-digit hexadecimal submission ID, reused across retries");
const part = s.bytes(GUEST_PART);
const metadata = {
  id,
  kind: s.oneOf("image", "file", "video", "audio", "link", ...ARCHIVE_TEXT_KINDS),
  title: s.string(120),
  size: s.int(),
  name: s.optional(s.string(120)),
  mime: s.optional(s.string(120)),
  text: s.optional(s.string(ARCHIVE_TEXT_LIMIT)),
  url: s.optional(s.string(2000)),
};
const item = s.object({ ...metadata, at: s.int() });
export type GuestItem = Infer<typeof item>;

const submit = s.object({
  ...metadata,
  event,
  offset: s.int(),
  bytes: s.optional(part),
  w: s.optional(s.int()),
  h: s.optional(s.int()),
  dur: s.optional(s.int()),
  pages: s.optional(s.int()),
});

const unavailable = "Couldn’t reach the event inbox. Check your connection and try again.";

export function guestInboxCommands(service: () => ServiceBridge | undefined) {
  function command<A extends Parameters<ServiceBridge["call"]>[1], R>(
    name: "submit" | "list" | "read" | "review",
    doc: string,
    args: Schema<A>,
    ret: Schema<R>,
  ) {
    return {
      doc,
      effect: name === "submit" || name === "review" ? ("write" as const) : ("read" as const),
      args,
      ret,
      errs: { forbidden: "You don’t have permission.", unavailable, invalid: "Check the file or link and try again." },
      async run(input: A): Promise<ActionOutcome<R>> {
        const retry = { ok: false, error: { code: "unavailable", messageKey: unavailable, retryable: true } } as const;
        const inbox = service();
        if (!inbox) return retry;
        try {
          const result = await inbox.call(name, input);
          if (!ret.is(result)) return retry;
          return { ok: true, data: result };
        } catch (err) {
          const word = err && typeof err === "object" && "word" in err ? err.word : undefined;
          if (word === "deny" || word === "off" || word === "closed" || word === "gone") {
            return {
              ok: false,
              error: {
                code: "forbidden",
                messageKey: name === "submit" ? "This event isn’t accepting uploads." : "You don’t have permission.",
                retryable: false,
              },
            };
          }
          if (word === "big" || word === "bad") {
            return { ok: false, error: { code: "invalid", messageKey: "Check the file or link and try again.", retryable: false } };
          }
          if (word === "full" || word === "busy") {
            return { ok: false, error: { code: "unavailable", messageKey: "The event inbox is busy. Try again later.", retryable: true } };
          }
          return retry;
        }
      },
    };
  }
  return {
    submitGuestItem: command(
      "submit",
      "Submit one guest item for event host review. Send files in 4 MiB chunks, or use size and offset zero for text and links.",
      submit,
      s.object({ id, next: s.int() }),
    ),
    guestItems: command(
      "list",
      "List guest submissions awaiting review for an event you host.",
      s.object({ event }),
      s.object({ items: s.array(item) }),
    ),
    readGuestFile: command(
      "read",
      "Read a chunk of a guest submission for review.",
      s.object({ event, id, offset: s.int() }),
      s.object({ bytes: part }),
    ),
    reviewGuestItem: command(
      "review",
      "Publish or decline a guest submission for an event you host.",
      s.object({ event, id, approve: s.boolean() }),
      s.object({ ok: s.boolean() }),
    ),
  };
}
