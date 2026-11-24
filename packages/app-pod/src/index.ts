// Pod: personal data vault and sovereignty center. Runs in the device tree
// (`pol-device`) with its real ctx and provides `model.pod` for `@pol/app-pod/client`.

import type { Context } from "cordis";
import pkg from "../package.json" with { type: "json" };
import { POD_HOME } from "./model.ts";
import { podModel } from "./pod.ts";

export type * from "./model.ts";
export { POD_HOME } from "./model.ts";
export { isPortableForCity } from "./pod.ts";
export { podRecordsUnit } from "./unit.ts";

export const name = "app-pod";
export const about = {
  title: "Pod",
  summary: "个人数据舱：三圈数据主权可视化、.car 归档导入导出与本地文件夹实时同步",
  version: pkg.version,
  home: POD_HOME,
};
export const inject = ["store"];

export function apply(ctx: Context): void {
  ctx.provide("model.pod", podModel(ctx));
}
