// Record schemas and constants for `@pol-market/plaza`.

import { type Infer, record, s } from "@pol/app-kit";

export const CONFIG_KEY = "_config";
export const SERIES_PREFIX = "series~";

export const RuleBody = s.object({
  id: s.string(80),
  label: s.text(60),
  kind: s.oneOf("topic", "organizer", "group", "tag", "resident", "person"),
  value: s.string(200),
  on: s.boolean(),
});

export const ShowBody = s.object({
  on: s.optional(s.boolean()),
  pin: s.optional(s.boolean()),
  order: s.optional(s.int()),
  cover: s.optional(s.string(600)),
  mode: s.optional(s.oneOf("smart", "manual")),
  media: s.optional(s.oneOf("photos", "covers")),
  dedup: s.optional(s.boolean()),
  showResidents: s.optional(s.boolean()),
  showSoon: s.optional(s.boolean()),
  showStats: s.optional(s.boolean()),
  rules: s.optional(s.array(RuleBody, 24)),
});

export type ShowChoice = Infer<typeof ShowBody>;

export const Shows = record("plaza/show", ShowBody);
