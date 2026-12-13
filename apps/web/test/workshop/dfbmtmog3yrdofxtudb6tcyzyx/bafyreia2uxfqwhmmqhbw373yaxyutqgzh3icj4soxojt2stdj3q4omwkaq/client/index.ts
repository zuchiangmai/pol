import type { MainProps, Source } from "@pol/ui";
import type { Context } from "cordis";

export const name = "ledger";
export const version = "1.0.0";
export const inject = ["slots", "model.ledger"];

interface Face {
  readonly hooks: { readonly count: Source<number> };
}

function LedgerPage({ useCount }: MainProps<Face>) {
  return `Ledger panel ${useCount((value) => value)}`;
}

export function apply(ctx: Context & { readonly "model.ledger": { readonly sources: Face["hooks"] } }) {
  const model = ctx["model.ledger"];
  const face = (): Face => ({ hooks: model.sources });
  ctx.slots.inject("main", () => ctx.slots.register({ name: "main", key: name, inject: face }, LedgerPage));
}
