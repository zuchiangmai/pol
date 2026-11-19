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
