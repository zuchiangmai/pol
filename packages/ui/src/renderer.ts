import type { Context } from "cordis";
import { renderer } from "./dsh.ts";
import { VERSION } from "./version.ts";

export const name = "ui-renderer";
export const inject: string[] = [];
export const about = { title: "渲染器", summary: "插槽注册表与 React 渲染器，照 DeepSeek Harness", version: VERSION };

export function apply(ctx: Context): void {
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
