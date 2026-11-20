// 日志 (V0.2's log app): every signed record this device holds, in a list a
// person can filter and open one by one; every record checked again; the
// records written to a file the person keeps, and read back from one. A
// plugin that came with pol, in the boot group, so it runs with its real ctx
// and uses the kernel's store directly (zumind 0132), and provides its model
// itself, as a DeepSeek Harness plugin provides its object layer's service:
// `model.log` (model.ts, book.ts), for as long as it stays loaded. Its
// interface plugin (client/) injects that service and draws the page the
// shell shows at /settings/log.

import type { Context } from "cordis";
import pkg from "../package.json" with { type: "json" };
import { logModel } from "./book.ts";

export const name = "app-log";
export const about = { title: "日志", summary: "全部已签名记录的查验、导出与导入", version: pkg.version, home: "/settings/log" };
export const inject = ["store"];

export function apply(ctx: Context): void {
  ctx.provide("model.log", logModel(ctx));
}
