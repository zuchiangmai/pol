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

export function apply(ctx: Context): void {
  ctx.provide("model.services", servicesModel(ctx));
}
