import { field, fields } from "@pol/boot/config";
import type { Context } from "cordis";
import pkg from "../package.json" with { type: "json" };
import { workshopOf } from "./workshop.ts";

export { type WorkshopCommandOps, type WorkshopCommands, workshopCommands } from "./commands.ts";
export type * from "./model.ts";
export { POL } from "./model.ts";

export const name = "app-workshop";
export const about = { title: "Workshop", summary: "Browse and install apps in the city", version: pkg.version, home: "/workshop" };
export const inject = ["store", "projections", "apps", "services"];

export interface Config {
  readonly city: string;
  readonly label: string;
}

export const Config = fields<Config>({
  city: field.string(""),
  label: field.string("This city"),
});

export function apply(ctx: Context, config: Config): void {
  ctx.provide("model.workshop", workshopOf(ctx, config));
}
