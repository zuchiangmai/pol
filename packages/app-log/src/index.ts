import type { Context } from "cordis";
import pkg from "../package.json" with { type: "json" };
import { logModel } from "./book.ts";

export const name = "app-log";
export const about = { title: "日志", summary: "全部已签名记录的查验、导出与导入", version: pkg.version, home: "/settings/log" };
export const inject = ["store"];

export function apply(ctx: Context): void {
  ctx.provide("model.log", logModel(ctx));
}
