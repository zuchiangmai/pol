import type { PolLoader } from "@pol/boot";
import { field, fields } from "@pol/boot/config";
import type {} from "@pol/ui-theme";
import type { Component, Context, Fiber } from "cordis";

export const name = "ui-developer-widgets";
export const inject = ["theme", "model.desk", "loader"];

interface Options {
  readonly enabled: boolean;
}

export const Config = fields<Options>({ enabled: field.boolean(false) });

function isPlugin(module: unknown): module is Component {
  return typeof module === "object" && module !== null && "apply" in module && typeof module.apply === "function";
}

export async function apply(ctx: Context, options: Options): Promise<void> {
  const loader = ctx.get("loader") as PolLoader;
  let active: Fiber | undefined;
  let stopped = false;
  const enabled = () => !stopped && (options.enabled || ctx.theme.developerMode());
  const reconcile = async () => {
    if (stopped) return;
    if (!enabled()) {
      const previous = active;
      active = undefined;
      await previous?.dispose();
      return;
    }
    if (active) return;
    const widgets = await loader.import("@pol/ui-widgets/client");
    if (!enabled()) return;
    if (!isPlugin(widgets)) throw new Error("The widgets plugin is unavailable.");
    active = ctx.use(widgets);
    await active;
  };
  ctx.effect(
    () => () => {
      stopped = true;
    },
    "ui-developer-widgets.stop",
  );
  let updates = reconcile();
  ctx.on("theme/dev-mode", () => {
    updates = updates.then(reconcile).catch((error: unknown) => ctx.logger(name).warn(error));
  });
  await updates;
}
