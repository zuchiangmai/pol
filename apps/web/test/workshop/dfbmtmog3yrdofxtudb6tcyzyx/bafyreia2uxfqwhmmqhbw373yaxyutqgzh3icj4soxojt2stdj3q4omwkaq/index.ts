import { type AppContext, cell, defineCommands, s } from "@pol/app-kit";

export const name = "ledger";
export const version = "1.0.0";
export const inject = ["views"];

export function apply(ctx: AppContext<"views">) {
  const count = cell(0);
  const commands = defineCommands(
    {
      add: {
        doc: "Add an amount to this ledger.",
        effect: "write",
        confirm: true,
        args: s.object({ amount: s.int() }),
        ret: s.object({ count: s.int() }),
        run: async ({ amount }) => {
          count.set(count.getSnapshot() + amount);
          ctx.views.refresh();
          return { ok: true, data: { count: count.getSnapshot() } };
        },
      },
    },
    { app: name },
  );
  ctx.provide("model.ledger", { sources: { count }, commands });
  ctx.views.register("app.page", () => `Ledger total ${count.getSnapshot()}`);
}
