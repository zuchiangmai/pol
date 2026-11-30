import type { Context } from "cordis";
import { loadRenderer, peekRenderer } from "./dsh.ts";
import { VERSION } from "./version.ts";

export const name = "ui-renderer";
export const inject: string[] = [];
export const about = { title: "渲染器", summary: "插槽注册表与 React 渲染器，照 DeepSeek Harness", version: VERSION };

function mountRenderer(ctx: Context, renderer: Awaited<ReturnType<typeof loadRenderer>>): void {
  renderer.apply(ctx);
  const slots = ctx.get("slots", false);
  if (!slots) throw new Error("dsh's renderer did not provide slots");
  const log = ctx.logger("ui");

  ctx.effect(
    () =>
      slots.onEntryError((key, registration, error, info) => {
        const who = registration.registrant ?? "an entry";
        log.warn(
          `${who} in ${key} failed${info.abdicated ? " and was taken out" : ""}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }),
    "ui.entry-errors",
  );
}

/** Preloads dsh's renderer chunk so `apply` activates synchronously once imported through `uiModules`. */
export async function prepare(): Promise<void> {
  await loadRenderer();
}

export function apply(ctx: Context): void | Promise<void> {
  const ready = peekRenderer();
  if (ready) {
    mountRenderer(ctx, ready);
    return;
  }
  return loadRenderer().then((loaded) => mountRenderer(ctx, loaded));
}
