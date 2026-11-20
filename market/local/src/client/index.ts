// 在地传输's interface plugin, as DeepSeek Harness writes one: it injects the
// slot registry and the model the door provides for the app, and registers
// the app's page under its name in `main`. What touches the browser is here,
// not in a component (dsh's interface adapter; zumind 0160): the page's hold
// on the device's 同网 while it is open, the device's place, the files picked
// and the ones received, the clipboard (nearby.ts). The page is given them as
// the source `nearby` and actions, beside the model's `history`, and draws.

import type { KeyService } from "@pol/device";
import type { Context } from "cordis";
import { nearbyOf } from "./nearby.ts";
import { type LocalFace, LocalPage } from "./page.tsx";

export const inject = ["slots", "model.local"];

export function apply(ctx: Context): void {
  const model = ctx["model.local"];
  const near = nearbyOf(model, () => (ctx.get("keys", false) as KeyService | undefined)?.did());
  ctx.effect(() => near.dispose, "local.near");
  // The person may have an identity now: a page open with none goes on the channel.
  ctx.on("keys/loaded", () => near.retry());
  const face = (): LocalFace => ({
    hooks: { history: model.sources.history, nearby: near.source },
    setCode: near.setCode,
    sendFile: near.sendFile,
    sendText: near.sendText,
    save: near.save,
    copy: near.copy,
  });
  ctx.slots.inject("main", () => ctx.slots.register({ name: "main", key: "local", locale: "local", inject: face }, LocalPage));
}
