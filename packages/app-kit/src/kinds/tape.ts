// The record types of a recording (录制), shared by the apps that write or
// play one (录制 writes them, 档案馆 plays a take put into the archive). All
// are written to the city by the recorder:
//
//   tape/take  key newKey; body { event: <event ref>, title, start, end?, mime?, tr? }
//              mime: the recorder's audio type; tr: the language the captions were translated into.
//   tape/mark  key newKey; body { take: <take ref>, at: ms from the start, text? }
//              V0.2's mark is a moment alone; a mark written on 录制's own page also says what happened.
//   tape/part  key <take key>-p<n>; body { take, n, file, size, t0, dur, mime, lv, blob? }: one file of the take
//              (V0.2 cuts one every five minutes). `file` names the bytes: their CID (V0.2 and pol's first
//              version wrote a SHA-256 there, with no file behind it); `blob` is the blob reference that makes
//              the city's host take and keep the file (ctx.files).
//   tape/text  key newKey, or <take key>-p<n> for what the city's speech-to-text service wrote of part n;
//              body { take, segs: [{ t, d, sp, text }], tr? }: sentences of the transcript; tr: the captions'
//              translation of those minutes, in the take's `tr` language.
// Standing is judged where records are read: a take counts only from a
// resident, and a mark, a part or a transcript only from the recorder of its
// take. What the city keeps from V0.2 (kinds/v02.ts) stands as V0.2 showed it.

import { type Item, record } from "../record.ts";
import { type Infer, s } from "../schema.ts";
import { blobSchema } from "./archive.ts";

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
  blob: s.optional(blobSchema),
});
const Seg = s.object({ t: s.int(), d: s.int(), sp: s.string(8), text: s.string(2000) });
const TextBody = s.object({ take: s.string(600), segs: s.array(Seg, 2000), tr: s.optional(s.string(20_000)) });

export const Takes = record("tape/take", TakeBody);
export const TapeMarks = record("tape/mark", MarkBody);
export const Parts = record("tape/part", PartBody);
export const Texts = record("tape/text", TextBody);
export type Take = Item<Infer<typeof TakeBody>>;
export type TapeMark = Item<Infer<typeof MarkBody>>;
export type Part = Item<Infer<typeof PartBody>>;
export type TapeText = Item<Infer<typeof TextBody>>;
