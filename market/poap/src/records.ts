import { FileRefSchema, type Infer, record, s } from "@pol/app-kit";

export type PoapFrame = "stamp" | "badge" | "date";

export type PoapMode = "checkin" | "secret" | "manual";

const DropBody = s.object({
  title: s.string(80),
  about: s.optional(s.string(500)),
  event: s.optional(s.string(200)),
  frame: s.optional(s.oneOf("stamp", "badge", "date")),
  image: s.optional(FileRefSchema),
  mode: s.optional(s.oneOf("checkin", "secret", "manual")),
  secret: s.optional(s.string(64)),
  active: s.optional(s.boolean()),
});

export type DropBody = Infer<typeof DropBody>;

const ClaimBody = s.object({
  code: s.optional(s.string(64)),
});

export type ClaimBody = Infer<typeof ClaimBody>;

const GrantBody = s.object({
  drop: s.string(200),
  who: s.string(200),
  ok: s.boolean(),
  note: s.optional(s.string(200)),
});

export type GrantBody = Infer<typeof GrantBody>;

export const Drops = record("poap/drop", DropBody);

export const Claims = record("poap/claim", ClaimBody);

export const Grants = record("poap/grant", GrantBody);
