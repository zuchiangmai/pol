import type { Context } from "cordis";
import pkg from "../package.json" with { type: "json" };
import { servicesModel } from "./table.ts";

export const name = "app-services";
export const about = {
  title: "服务",
  summary: "每种服务用哪个来源，和各来源要的密钥",
  version: pkg.version,
  home: "/settings/hall/services",
};
export const inject = ["services", "env"];

export function apply(ctx: Context): void {
  ctx.provide("model.services", servicesModel(ctx));
}
