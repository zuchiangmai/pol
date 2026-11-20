// 睡眠: a person's nights. The nights are read from a health export (Apple
// Health, Health Connect) on this device and kept there, sealed, through
// ctx.data (sleep/import); they are never signed. What can leave the device
// is a share: a sleep/share record to the city holding a night's or a week's
// index and V0.2's few numbers beside it, and nothing else; comments on a
// share are sleep/say records. Removing either takes it back. Anyone can sign
// such a record, so only residents' are shown: judged where they are read.
//
// This is the app's object layer, run in its compartment: it keeps the
// nights, works out their index, reads and writes the records, and hands the
// page its model (model.ts, nights.ts, score.ts). Reading an export file
// touches the page, which a compartment cannot see: it is the interface
// plugin's (client/), which came with pol.

import { type AppContext, type Grants, local, PAGE_SERVICES, record, s } from "@pol/app-kit";
import { SAY_MAX } from "./model.ts";
import { type Imported, type KeptNight, type SayRecord, type ShareRecord, sleepOf } from "./nights.ts";

export const name = "sleep";
export const inject = [...PAGE_SERVICES, "data"] as const;
export const grants: Grants = {
  keys: { types: ["sleep/share", "sleep/say"] },
  data: { read: ["sleep/import"], write: ["sleep/import"] },
};

// pol's index, and V0.2's span, day, hours (as minutes) and regularity beside it.
const ShareBody = s.object({
  index: s.int(),
  span: s.optional(s.oneOf("night", "week")),
  day: s.optional(s.string(10)),
  minutes: s.optional(s.int()),
  regular: s.optional(s.int()),
  nights: s.optional(s.int()),
});
export const Shares = record<ShareRecord>("sleep/share", ShareBody);

/** A comment on a share, to the city. */
export const Says = record<SayRecord>("sleep/say", s.object({ on: s.string(1200), text: s.text(SAY_MAX * 2) }));

const KeptNightValue = s.object({
  day: s.string(10),
  s: s.int(),
  e: s.int(),
  off: s.int(),
  src: s.string(500),
  asleep: s.int(),
  awake: s.int(),
  light: s.int(),
  deep: s.int(),
  rem: s.int(),
  eff: s.optional(s.int()),
  mid: s.int(),
  segs: s.array(s.array(s.int(), 3), 10_000),
});
/** The nights read from a health export, all under one key, sealed on this device like the rest of ctx.data. */
export const Imports = local<Imported>(
  "sleep/import",
  s.object({
    at: s.optional(s.int()),
    kind: s.optional(s.string(10)),
    n: s.optional(s.int()),
    nights: s.array<KeptNight>(KeptNightValue, 100_000),
  }),
);

export function apply(ctx: AppContext<(typeof inject)[number]>): void {
  ctx.views.show("sleep", sleepOf(ctx, { Shares, Says, Imports }));
}
