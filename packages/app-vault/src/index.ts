// Vault (数据舱): personal data vault. Runs in the device tree (`pol-device`) with its real ctx
// and provides `model.vault` for `@pol/app-vault/client`.

import type { Context } from "cordis";
import pkg from "../package.json" with { type: "json" };
import { VAULT_HOME } from "./model.ts";
import { vaultModel } from "./vault.ts";

export { didDirName, extForMime, mimeForExt } from "./archive.ts";
export type * from "./model.ts";
export { VAULT_HOME } from "./model.ts";
export { vaultRecordsUnit } from "./unit.ts";
export { isPortableForCity } from "./vault.ts";

export const name = "app-vault";
export const about = {
  title: "数据舱",
  summary: "个人数据导入、导出与本机磁盘镜像",
  version: pkg.version,
  home: VAULT_HOME,
};
export const inject = ["store", "pod"];

export function apply(ctx: Context): void {
  ctx.provide("model.vault", vaultModel(ctx));
}
