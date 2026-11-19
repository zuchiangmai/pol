// 录制's record types, all written to the city by the recorder:
//   tape/take  key newKey; body { event: <event ref>, title, start, end?, mime?, tr? }
//              mime: the recorder's audio type; tr: the language the captions were translated into.
//   tape/mark  key newKey; body { take: <take ref>, at: ms from the start, text? }
//              V0.2's mark is a moment alone; a mark written on the page below also says what happened.
//   tape/part  key <take key>-p<n>; body { take, n, file, size, t0, dur, mime, lv, blob? }: one file of the take
//              (V0.2 cuts one every five minutes). `file` names the bytes: their CID (V0.2 and pol's first
//              version wrote a SHA-256 there, with no file behind it); `blob` is the blob reference that makes
//              the city's host take and keep the file (ctx.files).
//   tape/text  key newKey, or <take key>-p<n> for what the city's speech-to-text service wrote of part n;
//              body { take, segs: [{ t, d, sp, text }], tr? }: sentences of the transcript.
//   arc/item   a finished take put into the archive as a note; key: tape-<take key>.
// Standing is judged where records are read: a take counts only from a
// resident, and a mark, a part or a transcript only from the recorder of its take.

import { type Infer, type Item, record, type Schema, s } from "@pol/app-kit";
import type { BlobRef } from "@pol/zu";

/**
 * A blob reference as a record holds it. Checked by its shape only: its CID is the kernel's, and an app's own copy
 * of @pol/zu would not take it for one of its own (instanceof).
 */
const BlobShape: Schema<BlobRef> = {
  is: (x: unknown): x is BlobRef => {
    if (x === null || typeof x !== "object") return false;
    const map = x as Record<string, unknown>;
    return map.$type === "blob" && typeof map.mime === "string" && typeof map.ref === "object" && map.ref !== null;
  },
};

const TakeBody = s.object({
  event: s.string(600),
  title: s.text(80),
  start: s.int(),
  end: s.optional(s.int()),
  mime: s.optional(s.string(60)),
  tr: s.optional(s.string(16)),
});
const MarkBody = s.object({ take: s.string(600), at: s.int(), text: s.optional(s.text(400)) });
const PartBody = s.object({
  take: s.string(600),
  n: s.int(),
  file: s.string(64),
  size: s.int(),
  t0: s.int(),
  dur: s.int(),
  mime: s.string(60),
  lv: s.string(3600),
  blob: s.optional(BlobShape),
});
const Seg = s.object({ t: s.int(), d: s.int(), sp: s.string(8), text: s.string(2000) });
const TextBody = s.object({ take: s.string(600), segs: s.array(Seg, 2000), tr: s.optional(s.string(20_000)) });

export const Takes = record("tape/take", TakeBody);
export const Marks = record("tape/mark", MarkBody);
export const Parts = record("tape/part", PartBody);
export const Texts = record("tape/text", TextBody);
export type Take = Item<Infer<typeof TakeBody>>;
export type Mark = Item<Infer<typeof MarkBody>>;
export type Part = Item<Infer<typeof PartBody>>;

/** A length of time as mm:ss; the minutes run past 59. */
export const mmss = (ms: number): string => {
  const sec = Math.max(0, Math.floor(ms / 1000));
  return `${String(Math.floor(sec / 60)).padStart(2, "0")}:${String(sec % 60).padStart(2, "0")}`;
};

/** Where a take is put in the archive. */
export const archiveKey = (takeKey: string): string => `tape-${takeKey}`;
