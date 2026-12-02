import { type Infer, LiveHides, LiveReports, record, s } from "@pol/app-kit";

const SayBody = s.object({
  event: s.string(600),
  text: s.text(280),
  re: s.optional(s.string(600)),
  anon: s.optional(s.boolean()),
  seat: s.optional(s.string(128)),
  named: s.optional(s.boolean()),
  seed: s.optional(s.boolean()),
});
export type Say = Infer<typeof SayBody>;
export const Says = record("live/say", SayBody);

const LeanBody = s.object({
  event: s.optional(s.string(600)),
  thought: s.optional(s.string(600)),
  seat: s.optional(s.string(128)),
  at: s.optional(s.int()),
  off: s.optional(s.boolean()),
});
export type Lean = Infer<typeof LeanBody>;
export const Leans = record("live/lean", LeanBody);
export const Hides = LiveHides;
const MarkBody = s.object({ as: s.oneOf("off", "dup"), of: s.optional(s.string(600)) });
export type Mark = Infer<typeof MarkBody>;
export const Marks = record("live/mark", MarkBody);
export const Reports = LiveReports;

const ViewPart = s.object({ id: s.int(), name: s.text(16), say: s.string(80), slot: s.int(), of: s.array(s.string(600), 200) });
const ViewBody = s.object({
  event: s.string(600),
  t: s.int(),
  n: s.int(),
  views: s.array(ViewPart, 5),
  agree: s.optional(s.string(600)),
  off: s.optional(s.array(s.string(600), 200)),
  loose: s.optional(s.array(s.string(600), 200)),
  full: s.optional(s.int()),
  most: s.optional(s.int()),
  readThrough: s.optional(s.object({ at: s.int(), id: s.string(600) })),
  last: s.optional(s.boolean()),
});
export type ViewBody = Infer<typeof ViewBody>;
export const Views = record("live/view", ViewBody);
