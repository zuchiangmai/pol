import { FileRefSchema, type Infer, record, s } from "@pol/app-kit";

/** Visual frame style for rendering a POAP keepsake. */
export type PoapFrame = "stamp" | "badge" | "date";

/** Distribution mode controlling how recipients obtain a POAP. */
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

/** Body schema for a `poap/drop` record. */
export type DropBody = Infer<typeof DropBody>;

const ClaimBody = s.object({
  code: s.optional(s.string(64)),
});

/** Body schema for a `poap/claim` record. */
export type ClaimBody = Infer<typeof ClaimBody>;

const GrantBody = s.object({
  drop: s.string(200),
  who: s.string(200),
  ok: s.boolean(),
  note: s.optional(s.string(200)),
});

/** Body schema for a `poap/grant` record. */
export type GrantBody = Infer<typeof GrantBody>;

/** Record definition for POAP drop configurations. */
export const Drops = record("poap/drop", DropBody);

/** Record definition for self-claimed POAPs. */
export const Claims = record("poap/claim", ClaimBody);

/** Record definition for host or coordinator POAP airdrops and revocations. */
export const Grants = record("poap/grant", GrantBody);
