import type { Context } from "cordis";
import pkg from "../package.json" with { type: "json" };
import { logModel } from "./book.ts";

export const name = "app-log";
export const about = {
  title: "Log",
  summary: "Verify, export, and import all signed records",
  version: pkg.version,
  home: "/settings/log",
};
export const inject = ["store"];

export function apply(ctx: Context): void {
  ctx.provide("model.log", logModel(ctx));
}
