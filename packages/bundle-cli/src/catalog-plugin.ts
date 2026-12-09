import type {} from "@pol/command";
import type { Context } from "cordis";
import { APP_CATALOG, findAppMeta, loadAllAppSchemas, loadAppSchema } from "./catalog.ts";

export const name = "command-catalog";

export const about = {
  title: "Command Catalog",
  summary: "Supplies the static shipped app and command schema catalog to CommandService",
  version: "0.1.0",
};

export function apply(ctx: Context): void {
  ctx.provide("commandCatalog", {
    catalog: APP_CATALOG,
    loadAppSchema,
    loadAllAppSchemas,
    findAppMeta,
  });
}
