// 现场's record types, all written to the city:
//
//   live/say   by a resident; key: its own; body: the event's ref and the text
//   live/lean  by anyone; key: the say's ref; put = like, remove = take back
//   live/hide  key: the say's ref; counts only when signed by the event's
//              host or by a curator or coordinator in office now
//
// Anyone can sign any of these, so standing is judged where they are read:
// a say from a non-resident is left out, a hide from anyone else is ignored.

import { type Infer, record, s } from "@pol/app-kit";

const SayBody = s.object({ event: s.string(600), text: s.text(280) });
export type Say = Infer<typeof SayBody>;
export const Says = record("live/say", SayBody);
export const Leans = record("live/lean", s.object({}));
export const Hides = record("live/hide", s.object({}));

// The room's views, summarised by the city's AI (V0.2's live view, #460). V0.2's server asked the model and the
// city signed what it said; in pol the device of someone who moderates the event asks the city's AI service and
// signs the summary itself, so every device draws the same one:
//
//   live/view  by a host or moderator of the event; key: the event's ref; body: the event's ref, when it was
//              made (t), how many thoughts were out (n), the views and the thought the room agrees on
//
// It counts only when its signer moderates the event (room.ts's moderates); the newest that counts is drawn.
const ViewPart = s.object({ id: s.int(), name: s.text(16), say: s.string(80), slot: s.int(), of: s.array(s.string(8), 200) });
const ViewBody = s.object({
  event: s.string(600),
  t: s.int(),
  n: s.int(),
  views: s.array(ViewPart, 5),
  agree: s.optional(s.string(8)),
});
export type ViewBody = Infer<typeof ViewBody>;
export const Views = record("live/view", ViewBody);

// 录制's records, read only to tell whether someone records the event now (V0.2's onAir). They are 录制's own
// (market/tape/src/records.ts); these are the fields 现场 reads, and a record with more fits them.
const TakeBody = s.object({ event: s.string(600), start: s.int(), end: s.optional(s.int()) });
const PartBody = s.object({ take: s.string(600), t0: s.int(), dur: s.int() });
export const Takes = record("tape/take", TakeBody);
export const Parts = record("tape/part", PartBody);
