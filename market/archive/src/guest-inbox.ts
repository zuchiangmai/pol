import { type ActionOutcome, ARCHIVE_TEXT_KINDS, ARCHIVE_TEXT_LIMIT, type Infer, type Schema, type ServiceBridge, s } from "@pol/app-kit";

export const GUEST_PART = 4 * 1024 * 1024;
const event = s.doc(s.text(600), "Canonical event ref");
const id = s.doc(s.text(32), "Random 32-digit hexadecimal submission ID, reused across retries");
const part = s.doc(s.bytes(GUEST_PART), "File bytes for this chunk, up to 4 MiB");
const offset = s.doc(s.int(), "Zero-based byte position in the submitted file");
const metadata = {
  id,
  kind: s.doc(s.oneOf("image", "file", "video", "audio", "link", ...ARCHIVE_TEXT_KINDS), "Material type, using file for a presentation"),
  title: s.doc(s.string(120), "Display title or an empty string to derive it from the submission"),
  size: s.doc(s.int(), "Total file size in bytes, or zero for text and links"),
  name: s.optional(s.doc(s.string(120), "File name without a directory path")),
  mime: s.optional(s.doc(s.string(120), "MIME type of the submitted file")),
  text: s.optional(s.doc(s.string(ARCHIVE_TEXT_LIMIT), "Full text for a note, transcript or questions")),
  url: s.optional(s.doc(s.string(2000), "HTTP or HTTPS address for a link")),
};
const item = s.object({ ...metadata, at: s.int() });
export type GuestItem = Infer<typeof item>;

const submit = s.object({
  ...metadata,
  event,
  offset,
  bytes: s.optional(part),
  w: s.optional(s.doc(s.int(), "Width in pixels")),
  h: s.optional(s.doc(s.int(), "Height in pixels")),
  dur: s.optional(s.doc(s.int(), "Playback duration in milliseconds")),
  pages: s.optional(s.doc(s.int(), "Number of pages in the presentation")),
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
      s.object({
        event,
        limit: s.optional(s.doc(s.int(), "Maximum number of pending items to return, up to 256")),
        cursor: s.optional(s.doc(s.text(32), "Use nextCursor from the previous page for this event")),
      }),
      s.object({ items: s.array(item), nextCursor: s.optional(s.text(32)) }),
    ),
    readGuestFile: command(
      "read",
      "Read a chunk of a guest submission for review.",
      s.object({ event, id, offset }),
      s.object({ bytes: part }),
    ),
    reviewGuestItem: command(
      "review",
      "Publish or decline a guest submission for an event you host.",
      s.object({ event, id, approve: s.doc(s.boolean(), "Publish the item if true or discard it if false") }),
      s.object({ ok: s.boolean() }),
    ),
  };
}
