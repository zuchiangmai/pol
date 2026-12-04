import type { Context } from "cordis";
import pkg from "../package.json" with { type: "json" };
import { VAULT_HOME } from "./model.ts";
import { vaultModel } from "./vault.ts";

export type * from "./model.ts";
export { VAULT_HOME } from "./model.ts";
export { vaultRecordsUnit } from "./unit.ts";
export { isPortableForCity } from "./vault.ts";

export const name = "app-vault";
export const about = {
  title: "Vault",
  summary: "Import, export, and mirror your personal Pod data to disk",
  version: pkg.version,
  home: VAULT_HOME,
};
export const inject = ["store", "pod"];

export function apply(ctx: Context): void {
  ctx.provide("model.vault", vaultModel(ctx));
}
