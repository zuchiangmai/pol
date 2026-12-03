import type { KeyService } from "@pol/device";
import { withSaid } from "@pol/ui/helpers";
import type { Context } from "cordis";
import type { LocalModel } from "../model.ts";
import { nearbyOf } from "./nearby.ts";
import { type LocalFace, LocalPage, localUiStore } from "./page.tsx";

export const inject = ["slots", "model.local"];

export function apply(ctx: Context): void {
  const rawModel = ctx["model.local"];
  const model: LocalModel = withSaid(
    {
      sources: rawModel.sources,
      note: rawModel.note,
      open: async (options) => withSaid(await rawModel.open(options), "local"),
    },
    "local",
  );
  const near = nearbyOf(model, () => (ctx.get("keys", false) as KeyService | undefined)?.did());
  ctx.effect(() => near.dispose, "local.near");
  ctx.on("keys/loaded", () => near.retry());
  const face = (): LocalFace => ({
    hooks: { history: model.sources.history, nearby: near.source },
    setCode: near.setCode,
    sendFile: near.sendFile,
    sendText: near.sendText,
    save: near.save,
    copy: near.copy,
  });
  const store = localUiStore();
  ctx.slots.inject("main", () => ctx.slots.register({ name: "main", key: "local", locale: "local", store, inject: face }, LocalPage));
}
