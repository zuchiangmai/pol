import "./ui.css";
import type { Context } from "cordis";
import { loadRenderer, peekRenderer } from "./dsh.ts";
import { avatarsOf, filesOf, namesOf, standardSources } from "./standard.ts";
import { tilesOf } from "./tile.ts";
import { VERSION } from "./version.ts";

export const name = "ui-renderer";
export const inject: string[] = [];
export const about = { title: "Renderer", summary: "Slot registry and React renderer built on DeepSeek Harness", version: VERSION };

function mountRenderer(ctx: Context, renderer: Awaited<ReturnType<typeof loadRenderer>>): void {
  renderer.apply(ctx);
  const slots = ctx.get("slots", false);
  if (!slots) throw new Error("dsh's renderer did not provide slots");

  ctx.effect(() => {
    if (typeof document === "undefined") return () => {};
    const portals = document.createElement("div");
    portals.className = "ui-portals";
    document.body.append(portals);
    return () => portals.remove();
  }, "ui.portals");

  slots.provideRoot({
    hooks: standardSources(ctx),
    keyedHooks: { name: namesOf(ctx), avatar: avatarsOf(ctx), file: filesOf(ctx), tile: tilesOf(ctx) },
  });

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
