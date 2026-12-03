import { describe } from "@pol/locale/perm";
import { withSaid } from "@pol/ui/helpers";
import type {} from "@pol/ui-layout";
import type { Context } from "cordis";
import type {} from "../model.ts";
import { pushStore } from "./draft.ts";
import { DOMAINS, type PushFace, type Say } from "./face.ts";

export const inject = ["slots", "layout", "locale", "model.push"];

export async function apply(ctx: Context): Promise<void> {
  const { PushPage } = await import("./page.tsx");
  if (!ctx.fiber.uid) return;
  const model = ctx["model.push"];
  const words = Object.fromEntries(DOMAINS.map((d) => [d, ctx.locale.bind(d) as Say])) as PushFace["words"];
  const own = ctx.locale.bind("pol-push") as Say;
  const actions = withSaid({ publish: model.publish, release: model.release, withdraw: model.withdraw }, "pol-push");
  const face = (): PushFace => ({
    hooks: model.sources,
    words,
    describe,
    host: globalThis.location?.host ?? "",
    readFile: async (file) => model.inspect({ name: file.name, size: file.size, text: await file.text() }),
    ...actions,
  });
  ctx.layout.page({ key: "push", exact: ["/push"], title: () => own("出品"), wide: true });
  const store = pushStore();
  ctx.slots.inject("main", () => ctx.slots.register({ name: "main", key: "push", locale: "pol-push", store, inject: face }, PushPage));
}
