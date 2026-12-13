import type { Context } from "cordis";
import pkg from "../package.json" with { type: "json" };
import { servicesModel } from "./table.ts";

export const name = "app-services";
export const about = {
  title: "Services",
  summary: "Configure service providers and their API keys",
  version: pkg.version,
  home: "/settings/hall/services",
};
export const inject = ["services", "env"];

export async function apply(ctx: Context): Promise<void> {
  const model = servicesModel(ctx);
  await ctx.env.syncFromDisk().catch(() => undefined);
  if (ctx.fiber.uid === null) return;
  ctx.provide("model.services", model);
}
