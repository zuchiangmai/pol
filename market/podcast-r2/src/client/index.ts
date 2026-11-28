// Interface plugin for `@pol-market/podcast-r2`: injects into `"podcast.host"`
// declared by `@pol-market/podcast`, driving pure WebCrypto S3/R2 `PUT`
// publishing and chunked `AES-256-GCM` raw stem vault backups.

import type { Context } from "cordis";
import { createR2Face } from "./face.ts";
import { R2HostPanel, R2Page, r2UiStore } from "./panel.tsx";

export type { R2ClientDeps } from "./face.ts";

export const inject = ["slots", "model.podcast-r2"];

export function apply(ctx: Context): void {
  const face = createR2Face(ctx["model.podcast-r2"]);
  const mainStore = r2UiStore();
  ctx.slots.inject("main", () =>
    ctx.slots.register(
      {
        name: "main",
        key: "podcast-r2",
        locale: "podcast-r2",
        store: mainStore,
        inject: () => face,
      },
      R2Page,
    ),
  );
  const hostStore = r2UiStore();
  ctx.slots.inject("podcast.host", () =>
    ctx.slots.register(
      {
        name: "podcast.host",
        id: "podcast-r2",
        locale: "podcast-r2",
        store: hostStore,
        inject: () => face,
      },
      R2HostPanel,
    ),
  );
}
