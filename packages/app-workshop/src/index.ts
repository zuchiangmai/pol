// 工坊 (zumind 0123–0127, 0133): a city's apps, published by its residents
// through 出品 (@pol/app-push), installed onto this device. It reads app/*
// records and publishes nothing itself, but for a coordinator's app/default
// and app/takedown. It belongs to the boot group, so it runs with its real ctx
// (0132), and it provides its model itself as the service model.workshop
// (workshop.ts); its page is the interface plugin @pol/app-workshop/client,
// which draws that model. It does not configure services (0126); problems
// show where they happen (0127).

import { field, fields } from "@pol/boot/config";
import type { Context } from "cordis";
import pkg from "../package.json" with { type: "json" };
import { workshopOf } from "./workshop.ts";

export type * from "./model.ts";
export { POL } from "./model.ts";

export const name = "app-workshop";
export const about = { title: "工坊", summary: "浏览和安装城里的应用", version: pkg.version, home: "/workshop" };
export const inject = ["store", "projections", "apps", "services"];

export interface Config {
  /** The city this device lives in. */
  readonly city: string;
  /** Its name, as people say it. */
  readonly label: string;
  /** Where the page serves the apps that came with pol (market/dist): the address of its index.json; empty when it serves none. */
  readonly catalog: string;
  /** How long after the device is up the market is first read, so that installed apps follow their publishers; 0 reads it only when the page is opened. */
  readonly followAfterMs: number;
}

export const Config = fields<Config>({
  city: field.string(""),
  label: field.string("本城"),
  catalog: field.string(""),
  followAfterMs: field.integer(0, 600_000, 0),
});

export function apply(ctx: Context, config: Config): void {
  // On this row's own fiber: the model goes when the row unloads, and the interface plugin with it.
  ctx.provide("model.workshop", workshopOf(ctx, config));
}
