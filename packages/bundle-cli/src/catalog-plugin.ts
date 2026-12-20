import type {} from "@pol/command";
import { boardAccess } from "@pol/contract/market";
import type { Context } from "cordis";
import { APP_CATALOG, findAppMeta, loadAllAppSchemas, loadAppSchema } from "./catalog.ts";

export const name = "command-catalog";

export const about = {
  title: "Command Catalog",
  summary: "Supplies the static shipped app and command schema catalog to CommandService",
  version: "0.1.0",
};

export function apply(ctx: Context): void {
  const canManage = () => boardAccess(ctx.get("city", false)?.now());
  ctx.provide("commandCatalog", {
    catalog: APP_CATALOG,
    loadAppSchema: (app) => loadAppSchema(app, canManage()),
    loadAllAppSchemas: () => loadAllAppSchemas(canManage()),
    findAppMeta: (app) => findAppMeta(app, canManage()),
  });
}
