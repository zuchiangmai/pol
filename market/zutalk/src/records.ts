import { type Infer, record, s } from "@pol/app-kit";

export const GrantBodySchema = s.object({
  to: s.text(256),
  cents: s.int(),
  until: s.int(),
});

export type GrantBody = Infer<typeof GrantBodySchema>;

export const Grants = record("talk/grant", GrantBodySchema);
