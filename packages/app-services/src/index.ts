// 「服务」(zumind 0128, 0129): the device's service table and variable store,
// as a section of 设置. It belongs to the boot group, so it runs with its real
// ctx (zumind 0132) and provides its model itself, as a DeepSeek Harness
// plugin provides its object layer's service: `model.services` (model.ts,
// table.ts), for as long as it stays loaded. Its interface plugin (client/)
// injects that service and draws the section into 设置's place hall.section.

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
